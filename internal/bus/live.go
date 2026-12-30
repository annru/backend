package bus

import (
	"compress/gzip"
	"crypto/aes"
	"crypto/md5"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	chelaileBaseURL  = "https://web.chelaile.net.cn/api"
	chelaileSignSalt = "qwihrnbtmj"
	chelaileAESKey   = "FF32AE65FBFD19414EAAFF6291A54B42"
	defaultCityID    = "034" // 上海
)

type kv struct {
	k, v string
}

var chelaileDefaultParams = []kv{
	{"s", "h5"},
	{"wxs", "wx_app"},
	{"sign", "1"},
	{"h5RealData", "1"},
	{"v", "3.11.28"},
	{"src", "weixinapp_cx"},
	{"ctm_mp", "mp_wx"},
	{"vc", "2"},
	{"favoriteGray", "1"},
	{"gpstype", "wgs"},
	{"geo_type", "wgs"},
	{"scene", "1256"},
}

type LiveBusItem struct {
	Minutes    int    `json:"minutes"`
	Seconds    int    `json:"seconds"`
	Stops      int    `json:"stops"`
	DistanceM  int    `json:"distance_m"`
	DistText   string `json:"dist_text"`
	Arrival    string `json:"arrival"`
	SyncSec    int    `json:"sync_sec"`
	IsArriving bool   `json:"is_arriving"`
}

type resolvedRoute struct {
	ConfigKey   string
	CityID      string
	LineName    string
	LineID      string
	StartSn     string
	EndSn       string
	StationID   string
	StationName string
	TargetOrder int
	Lat         float64
	Lng         float64
	ResolvedAt  time.Time
}

type liveFetcher struct {
	db     *sql.DB
	client *http.Client

	mu           sync.Mutex
	resolved     *resolvedRoute
	lastFetchAt  time.Time
	lastSuccess  time.Time
	lastErr      string
	lastBuses    []LiveBusItem
	lastDepDesc  string
	lastTipDesc  string
	fetching     bool
}

func newLiveFetcher(db *sql.DB) *liveFetcher {
	return &liveFetcher{
		db: db,
		client: &http.Client{
			Timeout:   10 * time.Second,
			Transport: &http.Transport{Proxy: http.ProxyFromEnvironment},
		},
	}
}

func (f *liveFetcher) invalidateCache() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.resolved = nil
	f.lastFetchAt = time.Time{}
	f.lastBuses = nil
	f.lastErr = ""
}

func (f *liveFetcher) startBackgroundLoop() {
	go func() {
		// 启动后稍等 2 秒，如果当前正处于监控时段，立刻拉取一次
		time.Sleep(2 * time.Second)
		f.pollIfInWindow()
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for range ticker.C {
			f.pollIfInWindow()
		}
	}()
}

func (f *liveFetcher) pollIfInWindow() {
	cfg, err := loadConfig(f.db)
	if err != nil {
		return
	}
	if !isInWatchWindow(cfg, time.Now()) {
		return
	}
	_, _ = f.fetchLive(cfg, false)
}

func (f *liveFetcher) snapshot() (buses []LiveBusItem, depDesc string, tipDesc string, resolvedEnd string, resolvedStart string, lastErr string, lastSuccess time.Time) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.lastBuses) > 0 {
		buses = append([]LiveBusItem(nil), f.lastBuses...)
	}
	depDesc = f.lastDepDesc
	tipDesc = f.lastTipDesc
	if f.resolved != nil {
		resolvedEnd = f.resolved.EndSn
		resolvedStart = f.resolved.StartSn
	}
	lastErr = f.lastErr
	lastSuccess = f.lastSuccess
	return
}

// fetchLive 拉取实时公交；force=false 时 20 秒内复用缓存，force=true 时 5 秒最小防抖。
func (f *liveFetcher) fetchLive(cfg RouteConfig, force bool) (bool, error) {
	now := time.Now()
	f.mu.Lock()
	minGap := 20 * time.Second
	if force {
		minGap = 5 * time.Second
	}
	if f.fetching || (!f.lastFetchAt.IsZero() && now.Sub(f.lastFetchAt) < minGap) {
		f.mu.Unlock()
		return false, nil
	}
	f.fetching = true
	f.lastFetchAt = now
	cached := f.resolved
	f.mu.Unlock()

	defer func() {
		f.mu.Lock()
		f.fetching = false
		f.mu.Unlock()
	}()

	cfgKey := fmt.Sprintf("%s|%s|%s", strings.TrimSpace(cfg.Line), strings.TrimSpace(cfg.Direction), strings.TrimSpace(cfg.Station))
	if cached == nil || cached.ConfigKey != cfgKey || now.Sub(cached.ResolvedAt) > 12*time.Hour {
		res, err := f.resolveRoute(cfg, cfgKey)
		if err != nil {
			f.mu.Lock()
			f.lastErr = err.Error()
			f.mu.Unlock()
			return false, err
		}
		cached = res
		f.mu.Lock()
		f.resolved = res
		f.mu.Unlock()
	}

	buses, depDesc, tipDesc, err := f.queryRealtimeBuses(cached)
	if err != nil {
		f.mu.Lock()
		f.lastErr = err.Error()
		f.mu.Unlock()
		return false, err
	}

	f.mu.Lock()
	f.lastBuses = buses
	f.lastDepDesc = depDesc
	f.lastTipDesc = tipDesc
	f.lastErr = ""
	f.lastSuccess = time.Now()
	f.mu.Unlock()

	// 写入 bus_reports，沿用原有告警与展示管道
	if len(buses) > 0 {
		b1 := buses[0]
		n1 := b1.Minutes
		s1 := b1.Stops
		d1 := b1.DistText
		var n2, s2 *int
		var d2 string
		if len(buses) > 1 {
			v := buses[1].Minutes
			sv := buses[1].Stops
			n2 = &v
			s2 = &sv
			d2 = buses[1].DistText
		}
		rawSummary := tipDesc
		if rawSummary == "" && depDesc != "" {
			rawSummary = depDesc
		}
		nowMs := time.Now().UnixMilli()
		_, _ = f.db.Exec(`
			INSERT INTO bus_reports (route_id, next1_min, next2_min, next1_stops, next2_stops, next1_dist, next2_dist, source, raw_text, reported_at)
			VALUES (1, ?, ?, ?, ?, ?, ?, 'live', ?, ?)
		`, n1, n2, s1, s2, d1, d2, rawSummary, nowMs)
		_, _ = f.db.Exec(`DELETE FROM bus_reports WHERE id NOT IN (SELECT id FROM bus_reports ORDER BY id DESC LIMIT 200)`)
	}

	return true, nil
}

var reNonLineToken = regexp.MustCompile(`^(上海|上海市)\s*`)

func extractLineKeyword(rawLine string) string {
	s := strings.TrimSpace(rawLine)
	s = reNonLineToken.ReplaceAllString(s, "")
	s = strings.TrimSpace(s)
	s = strings.TrimSuffix(s, "路")
	s = strings.TrimSpace(s)
	if s == "" {
		return "706"
	}
	return s
}

func normalizeName(s string) string {
	r := strings.NewReplacer("（", "(", "）", ")", " ", "", "　", "", "站", "")
	return strings.ToLower(strings.TrimSpace(r.Replace(s)))
}

func commonPrefixScore(a, b string) int {
	ra := []rune(normalizeName(a))
	rb := []rune(normalizeName(b))
	if len(ra) == 0 || len(rb) == 0 {
		return 0
	}
	sa, sb := string(ra), string(rb)
	if sa == sb {
		return 100
	}
	if strings.Contains(sa, sb) || strings.Contains(sb, sa) {
		return 60
	}
	// 统计共有汉字数（例如「九亭地铁站」与「九亭汽车站」共享「九亭」）
	set := map[rune]bool{}
	for _, ch := range rb {
		set[ch] = true
	}
	score := 0
	for _, ch := range ra {
		if set[ch] {
			score += 10
		}
	}
	return score
}

func (f *liveFetcher) resolveRoute(cfg RouteConfig, cfgKey string) (*resolvedRoute, error) {
	keyword := extractLineKeyword(cfg.Line)
	searchRaw, err := f.chelaileGet("/bus/query!nSearch.action", []kv{
		{"cityId", defaultCityID},
		{"localCityId", defaultCityID},
		{"key", keyword},
		{"supportPhyStn", "true"},
	})
	if err != nil {
		return nil, fmt.Errorf("搜索线路 %s 失败: %w", keyword, err)
	}

	var sr struct {
		Result struct {
			Lines []struct {
				Name      string `json:"name"`
				LineID    string `json:"lineId"`
				Direction int    `json:"direction"`
				StartSn   string `json:"startSn"`
				EndSn     string `json:"endSn"`
				SubwayV2  int    `json:"subwayV2"`
			} `json:"lines"`
		} `json:"result"`
	}
	if err := json.Unmarshal(searchRaw, &sr); err != nil {
		return nil, fmt.Errorf("解析线路搜索结果失败: %w", err)
	}

	type cand struct {
		name    string
		lineID  string
		startSn string
		endSn   string
		score   int
	}
	var cands []cand
	wantKey := strings.ToLower(keyword)
	for _, l := range sr.Result.Lines {
		if l.SubwayV2 == 1 || l.LineID == "" {
			continue
		}
		lname := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(l.Name), "路"))
		if lname != wantKey && !strings.Contains(lname, wantKey) {
			continue
		}
		sc := 0
		if lname == wantKey {
			sc += 200
		}
		sc += commonPrefixScore(l.EndSn, cfg.Direction)
		cands = append(cands, cand{
			name:    l.Name,
			lineID:  l.LineID,
			startSn: l.StartSn,
			endSn:   l.EndSn,
			score:   sc,
		})
	}
	if len(cands) == 0 {
		return nil, fmt.Errorf("未找到公交线路: %s", cfg.Line)
	}
	sort.SliceStable(cands, func(i, j int) bool { return cands[i].score > cands[j].score })

	// 按候选方向逐个查站点，找到最匹配上车站点的一条
	wantStation := strings.TrimSpace(cfg.Station)
	wantStationNorm := normalizeName(wantStation)
	wantStationBase := strings.Split(wantStationNorm, "(")[0]

	var best *resolvedRoute
	bestScore := -1

	for _, c := range cands {
		detailRaw, err := f.chelaileGet("/bus/line!encryptedLineDetail.action", []kv{
			{"cityId", defaultCityID},
			{"localCityId", defaultCityID},
			{"lineId", c.lineID},
			{"lat", ""},
			{"lng", ""},
			{"geo_lat", ""},
			{"geo_lng", ""},
		})
		if err != nil {
			continue
		}
		var ld struct {
			Line struct {
				Name    string `json:"name"`
				LineID  string `json:"lineId"`
				StartSn string `json:"startSn"`
				EndSn   string `json:"endSn"`
			} `json:"line"`
			Stations []struct {
				SId    string  `json:"sId"`
				Sn     string  `json:"sn"`
				Order  int     `json:"order"`
				WgsLat float64 `json:"wgsLat"`
				WgsLng float64 `json:"wgsLng"`
				Lat    float64 `json:"lat"`
				Lng    float64 `json:"lng"`
			} `json:"stations"`
		}
		if err := json.Unmarshal(detailRaw, &ld); err != nil || len(ld.Stations) == 0 {
			continue
		}

		// 检查方向词是否出现在后续站点（例如「九亭地铁站」在「九杜路涞坊路（北）」之后）
		dirBonus := c.score
		for _, st := range ld.Stations {
			stNorm := normalizeName(st.Sn)
			stBase := strings.Split(stNorm, "(")[0]
			stScore := 0
			switch {
			case stNorm == wantStationNorm:
				stScore = 1000
			case wantStationBase != "" && stBase == wantStationBase:
				stScore = 700
			case wantStationBase != "" && (strings.Contains(stNorm, wantStationBase) || strings.Contains(wantStationBase, stBase)):
				stScore = 300
			default:
				continue
			}
			// 若方向关键词出现在该站之后，额外加分避免选反方向
			for _, after := range ld.Stations {
				if after.Order > st.Order && commonPrefixScore(after.Sn, cfg.Direction) >= 20 {
					stScore += 150
					break
				}
			}
			total := dirBonus + stScore
			if total > bestScore {
				lat, lng := st.WgsLat, st.WgsLng
				if lat == 0 {
					lat, lng = st.Lat, st.Lng
				}
				bestScore = total
				best = &resolvedRoute{
					ConfigKey:   cfgKey,
					CityID:      defaultCityID,
					LineName:    ld.Line.Name,
					LineID:      c.lineID,
					StartSn:     c.startSn,
					EndSn:       c.endSn,
					StationID:   st.SId,
					StationName: st.Sn,
					TargetOrder: st.Order,
					Lat:         lat,
					Lng:         lng,
					ResolvedAt:  time.Now(),
				}
			}
		}
		// 若已经找到精确站名 + 匹配方向，无需再查其他方向
		if bestScore >= 1200 {
			break
		}
	}

	if best == nil {
		return nil, fmt.Errorf("未在线路 %s 中匹配到站点 %s", cfg.Line, cfg.Station)
	}
	log.Printf("  🚌 已解析实时公交线路：%s（%s → %s）站点：%s (order=%d, sId=%s)",
		best.LineName, best.StartSn, best.EndSn, best.StationName, best.TargetOrder, best.StationID)
	return best, nil
}

func (f *liveFetcher) queryRealtimeBuses(r *resolvedRoute) ([]LiveBusItem, string, string, error) {
	rtRaw, err := f.chelaileGet("/bus/line!encryptedBusDetail.action", []kv{
		{"cshow", "busDetail"},
		{"specail", "0"},
		{"specialType", "undefined"},
		{"cityId", r.CityID},
		{"localCityId", r.CityID},
		{"lineId", r.LineID},
		{"targetOrder", fmt.Sprintf("%d", r.TargetOrder)},
		{"specialTargetOrder", fmt.Sprintf("%d", r.TargetOrder)},
		{"stationId", r.StationID},
		{"lat", fmt.Sprintf("%.6f", r.Lat)},
		{"lng", fmt.Sprintf("%.6f", r.Lng)},
		{"geo_lat", fmt.Sprintf("%.6f", r.Lat)},
		{"geo_lng", fmt.Sprintf("%.6f", r.Lng)},
		{"userId", ""},
		{"h5Id", ""},
		{"unionId", ""},
		{"accountId", ""},
		{"secret", ""},
	})
	if err != nil {
		return nil, "", "", fmt.Errorf("拉取实时公交失败: %w", err)
	}

	var resp struct {
		TargetOrder int    `json:"targetOrder"`
		DepDesc     string `json:"depDesc"`
		Tip         struct {
			Desc string `json:"desc"`
		} `json:"tip"`
		Buses []struct {
			Order             int `json:"order"`
			DistanceToWaitStn int `json:"distanceToWaitStn"`
			SyncTime          int `json:"syncTime"`
			State             int `json:"state"`
			Travels           []struct {
				Order       int    `json:"order"`
				TravelTime  int    `json:"travelTime"`
				ArrivalTime int64  `json:"arrivalTime"`
				RecommTip   string `json:"recommTip"`
			} `json:"travels"`
		} `json:"buses"`
	}
	if err := json.Unmarshal(rtRaw, &resp); err != nil {
		return nil, "", "", fmt.Errorf("解析实时公交响应失败: %w", err)
	}

	targetOrder := r.TargetOrder
	if resp.TargetOrder > 0 {
		targetOrder = resp.TargetOrder
	}

	now := time.Now()
	var items []LiveBusItem
	for _, b := range resp.Buses {
		// 已经过站的车辆（distanceToWaitStn < 0 且无 travel 预测）直接忽略
		var travelSec = -1
		var arrivalStr string
		for _, tr := range b.Travels {
			if tr.Order == targetOrder || travelSec < 0 {
				travelSec = tr.TravelTime
				if tr.RecommTip != "" {
					arrivalStr = tr.RecommTip
				} else if tr.ArrivalTime > 0 {
					arrivalStr = time.UnixMilli(tr.ArrivalTime).Format("15:04")
				}
			}
		}
		if travelSec < 0 {
			if b.DistanceToWaitStn < 0 || b.Order > targetOrder {
				continue
			}
			// 极少数刚发车暂无 travelTime 时，按平均 250m/min 粗估
			travelSec = int(math.Round(float64(b.DistanceToWaitStn) / 4.2))
		}

		stops := targetOrder - b.Order
		if stops < 0 {
			stops = 0
		}
		mins := int(math.Round(float64(travelSec) / 60.0))
		if mins < 0 {
			mins = 0
		}
		if arrivalStr == "" {
			arrivalStr = now.Add(time.Duration(travelSec) * time.Second).Format("15:04")
		}
		isArriving := travelSec <= 60 || (b.DistanceToWaitStn >= 0 && b.DistanceToWaitStn <= 150)

		items = append(items, LiveBusItem{
			Minutes:    mins,
			Seconds:    travelSec,
			Stops:      stops,
			DistanceM:  b.DistanceToWaitStn,
			DistText:   formatMeters(b.DistanceToWaitStn),
			Arrival:    arrivalStr,
			SyncSec:    b.SyncTime,
			IsArriving: isArriving,
		})
	}

	sort.Slice(items, func(i, j int) bool {
		if items[i].Seconds != items[j].Seconds {
			return items[i].Seconds < items[j].Seconds
		}
		return items[i].DistanceM < items[j].DistanceM
	})
	if len(items) > 8 {
		items = items[:8]
	}

	return items, strings.TrimSpace(resp.DepDesc), strings.TrimSpace(resp.Tip.Desc), nil
}

func formatMeters(m int) string {
	if m < 0 {
		return ""
	}
	if m < 1000 {
		return fmt.Sprintf("%d米", m)
	}
	return fmt.Sprintf("%.1f公里", float64(m)/1000.0)
}

func chelaileCryptoSign(params []kv) string {
	parts := make([]string, len(params))
	for i, p := range params {
		parts[i] = fmt.Sprintf(`"%s"="%s"`, p.k, p.v)
	}
	raw := strings.Join(parts, "&") + chelaileSignSalt
	sum := md5.Sum([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func decryptChelaileAESECB(b64 string) ([]byte, error) {
	ct, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher([]byte(chelaileAESKey))
	if err != nil {
		return nil, err
	}
	bs := block.BlockSize()
	if len(ct) == 0 || len(ct)%bs != 0 {
		return nil, fmt.Errorf("invalid ciphertext len %d", len(ct))
	}
	pt := make([]byte, len(ct))
	for i := 0; i < len(ct); i += bs {
		block.Decrypt(pt[i:i+bs], ct[i:i+bs])
	}
	pad := int(pt[len(pt)-1])
	if pad <= 0 || pad > bs || pad > len(pt) {
		return nil, fmt.Errorf("invalid pkcs7 pad %d", pad)
	}
	return pt[:len(pt)-pad], nil
}

func (f *liveFetcher) chelaileGet(endpoint string, extra []kv) (json.RawMessage, error) {
	params := append([]kv{}, chelaileDefaultParams...)
	params = append(params, extra...)
	sig := chelaileCryptoSign(params)
	params = append(params, kv{"cryptoSign", sig})

	qParts := make([]string, len(params))
	for i, p := range params {
		qParts[i] = url.QueryEscape(p.k) + "=" + url.QueryEscape(p.v)
	}
	fullURL := chelaileBaseURL + endpoint + "?" + strings.Join(qParts, "&")

	req, err := http.NewRequest(http.MethodGet, fullURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36 MicroMessenger/7.0.20.1781(0x6700143B) NetType/WIFI MiniProgramEnv/Windows WindowsWechat/WMPF WindowsWechat(0x63090a13) UnifiedPCWindowsWechat(0xf254160a) XWEB/18055")
	req.Header.Set("xweb_xhr", "1")
	req.Header.Set("Content-Type", "text")
	req.Header.Set("Accept", "*/*")
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	req.Header.Set("Sec-Fetch-Mode", "cors")
	req.Header.Set("Sec-Fetch-Dest", "empty")
	req.Header.Set("Referer", "https://servicewechat.com/wx71d589ea01ce3321/814/page-frame.html")
	req.Header.Set("Accept-Encoding", "gzip")
	req.Header.Set("Accept-Language", "zh-CN,zh;q=0.9")

	resp, err := f.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	var reader io.Reader = resp.Body
	if strings.EqualFold(resp.Header.Get("Content-Encoding"), "gzip") {
		gz, err := gzip.NewReader(resp.Body)
		if err != nil {
			return nil, err
		}
		defer gz.Close()
		reader = gz
	}
	rawBytes, err := io.ReadAll(io.LimitReader(reader, 2<<20))
	if err != nil {
		return nil, err
	}
	raw := string(rawBytes)
	start := strings.IndexByte(raw, '{')
	if start < 0 {
		return nil, fmt.Errorf("upstream non-json (HTTP %d)", resp.StatusCode)
	}
	depth := 0
	end := start
	for i := start; i < len(raw); i++ {
		if raw[i] == '{' {
			depth++
		} else if raw[i] == '}' {
			depth--
			if depth == 0 {
				end = i + 1
				break
			}
		}
	}
	var env struct {
		Jsonr struct {
			Status string          `json:"status"`
			Errmsg string          `json:"errmsg"`
			Data   json.RawMessage `json:"data"`
		} `json:"jsonr"`
	}
	if err := json.Unmarshal([]byte(raw[start:end]), &env); err != nil {
		return nil, fmt.Errorf("parse envelope: %w", err)
	}
	if len(env.Jsonr.Data) == 0 {
		return nil, fmt.Errorf("upstream empty data (status=%s %s)", env.Jsonr.Status, env.Jsonr.Errmsg)
	}
	var wrap struct {
		EncryptResult string `json:"encryptResult"`
	}
	if json.Unmarshal(env.Jsonr.Data, &wrap) == nil && wrap.EncryptResult != "" {
		pt, err := decryptChelaileAESECB(wrap.EncryptResult)
		if err != nil {
			return nil, err
		}
		return json.RawMessage(pt), nil
	}
	return env.Jsonr.Data, nil
}
