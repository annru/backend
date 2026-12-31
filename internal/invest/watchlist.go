package invest

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

type WatchItem struct {
	Code          string  `json:"code"`
	Name          string  `json:"name"`
	Sector        string  `json:"sector"`
	Note          string  `json:"note"`
	IsHolding     bool    `json:"is_holding"`
	IsWatched     bool    `json:"is_watched"`
	HoldingShares float64 `json:"holding_shares"`
	AvgCost       float64 `json:"avg_cost"`
	CurrentPrice  float64 `json:"current_price"`
	PrevClose     float64 `json:"prev_close"`
	ChangePct     float64 `json:"change_pct"`
	TodayPnL      float64 `json:"today_pnl"`
	QuoteTime         string  `json:"quote_time"`
	QuoteLive         bool    `json:"quote_live"`
	prevShares        float64
	todayBuyCost      float64
	todaySellProceeds float64
}

type NewsItem struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	Summary string `json:"summary"`
	Date    string `json:"date"`
	Keyword string `json:"keyword"`
	URL     string `json:"url"`
}

var (
	sectorMu    sync.Mutex
	sectorCache = map[string]string{}

	newsMu    sync.Mutex
	newsCache = map[string]newsCacheEntry{}
	reEmTag   = regexp.MustCompile(`(?is)</?em>`)
)

type newsCacheEntry struct {
	items     []NewsItem
	fetchedAt time.Time
}

func (s *service) fetchSector(code string) string {
	code = normalizeCode(code)
	if code == "" {
		return ""
	}
	sectorMu.Lock()
	if sec, ok := sectorCache[code]; ok {
		sectorMu.Unlock()
		return sec
	}
	sectorMu.Unlock()

	secid := "0." + code
	if inferMarket(code) == "SH" {
		secid = "1." + code
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		"https://push2.eastmoney.com/api/qt/stock/get?secid="+secid+"&fields=f57,f58,f127,f128", nil)
	if err != nil {
		return ""
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	var parsed struct {
		Data struct {
			F127 string `json:"f127"`
			F128 string `json:"f128"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return ""
	}
	sec := strings.TrimSpace(parsed.Data.F127)
	if sec == "" && (strings.HasPrefix(code, "5") || strings.HasPrefix(code, "15") || strings.HasPrefix(code, "16")) {
		sec = "ETF基金"
	}
	if sec != "" {
		sectorMu.Lock()
		sectorCache[code] = sec
		sectorMu.Unlock()
	}
	return sec
}

func (s *service) listWatchlistRaw() (map[string]WatchItem, error) {
	rows, err := s.db.Query(`SELECT code, name, sector, note FROM invest_watchlist ORDER BY created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]WatchItem{}
	for rows.Next() {
		var w WatchItem
		if err := rows.Scan(&w.Code, &w.Name, &w.Sector, &w.Note); err != nil {
			return nil, err
		}
		w.IsWatched = true
		out[w.Code] = w
	}
	return out, rows.Err()
}

func (s *service) buildWatchlist() ([]WatchItem, error) {
	_, positions, _, err := s.computePortfolio(false)
	if err != nil {
		return nil, err
	}
	watched, err := s.listWatchlistRaw()
	if err != nil {
		return nil, err
	}

	merged := map[string]*WatchItem{}
	for _, p := range positions {
		if p.HoldingShares <= 0 {
			continue
		}
		item := &WatchItem{
			Code:              p.Code,
			Name:              p.Name,
			IsHolding:         true,
			HoldingShares:     p.HoldingShares,
			AvgCost:           p.AvgCost,
			prevShares:        p.prevShares,
			todayBuyCost:      p.todayBuyCost,
			todaySellProceeds: p.todaySellProceeds,
		}
		if w, ok := watched[p.Code]; ok {
			item.IsWatched = true
			item.Sector = w.Sector
			item.Note = w.Note
		}
		merged[p.Code] = item
	}
	for code, w := range watched {
		if _, ok := merged[code]; !ok {
			cp := w
			merged[code] = &cp
		}
	}

	var codes []string
	for c := range merged {
		codes = append(codes, c)
	}
	quotes := map[string]Quote{}
	if len(codes) > 0 {
		quotes = s.fetchQuotes(codes)
	}

	var list []WatchItem
	for _, item := range merged {
		if q, ok := quotes[item.Code]; ok && q.Price > 0 {
			item.CurrentPrice = q.Price
			item.PrevClose = q.PrevClose
			item.ChangePct = q.ChangePct
			item.QuoteTime = q.QuoteTime
			item.QuoteLive = true
			if item.Name == "" && q.Name != "" {
				item.Name = q.Name
			}
			if item.IsHolding {
				item.TodayPnL = calcTodayPnL(item.HoldingShares, item.prevShares, item.todayBuyCost, item.todaySellProceeds, q.Price, q.PrevClose)
			}
		}
		if item.Sector == "" {
			if sec := s.fetchSector(item.Code); sec != "" {
				item.Sector = sec
			}
		}
		list = append(list, *item)
	}

	sort.Slice(list, func(i, j int) bool {
		if list[i].IsHolding != list[j].IsHolding {
			return list[i].IsHolding
		}
		return list[i].Code < list[j].Code
	})
	return list, nil
}

func (s *service) handleWatchlist(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		list, err := s.buildWatchlist()
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": list})

	case http.MethodPost:
		var req struct {
			Code   string `json:"code"`
			Name   string `json:"name"`
			Sector string `json:"sector"`
			Note   string `json:"note"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "无效的 JSON"})
			return
		}
		code := normalizeCode(req.Code)
		if len(code) < 5 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请输入正确的股票/ETF代码（如 600519 或 588000）"})
			return
		}
		name := strings.TrimSpace(req.Name)
		if name == "" {
			if qs := s.fetchQuotes([]string{code}); qs[code].Name != "" {
				name = qs[code].Name
			}
		}
		sector := strings.TrimSpace(req.Sector)
		if sector == "" {
			sector = s.fetchSector(code)
		}
		now := time.Now().UnixMilli()
		_, err := s.db.Exec(`INSERT INTO invest_watchlist(code, name, sector, note, created_at)
			VALUES (?,?,?,?,?)
			ON CONFLICT(code) DO UPDATE SET
			  name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE invest_watchlist.name END,
			  sector=CASE WHEN excluded.sector<>'' THEN excluded.sector ELSE invest_watchlist.sector END,
			  note=excluded.note`,
			code, name, sector, strings.TrimSpace(req.Note), now)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "code": code, "name": name, "sector": sector})

	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
	}
}

func (s *service) handleWatchlistByCode(w http.ResponseWriter, r *http.Request) {
	code := normalizeCode(strings.TrimPrefix(r.URL.Path, "/api/invest/watchlist/"))
	if code == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid code"})
		return
	}
	if r.Method != http.MethodDelete {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	_, _ = s.db.Exec(`DELETE FROM invest_watchlist WHERE code = ?`, code)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func fetchEastmoneyNews(keyword string, pageSize int) []NewsItem {
	kw := strings.TrimSpace(keyword)
	if kw == "" {
		return nil
	}
	newsMu.Lock()
	if ent, ok := newsCache[kw]; ok && time.Since(ent.fetchedAt) < 60*time.Second {
		newsMu.Unlock()
		return ent.items
	}
	newsMu.Unlock()

	param := fmt.Sprintf(`{"uid":"","keyword":%q,"type":["cmsArticleWebOld"],"client":"web","clientType":"web","clientVersion":"curr","param":{"cmsArticleWebOld":{"searchScope":"default","sort":"default","pageIndex":1,"pageSize":%d}}}`, kw, pageSize)
	endpoint := "https://search-api-web.eastmoney.com/search/jsonp?cb=j&param=" + url.QueryEscape(param)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	if err != nil {
		return nil
	}
	txt := strings.TrimSpace(string(raw))
	if strings.HasPrefix(txt, "j(") && strings.HasSuffix(txt, ")") {
		txt = txt[2 : len(txt)-1]
	}

	var parsed struct {
		Result struct {
			CmsArticleWebOld []struct {
				Code    string `json:"code"`
				Title   string `json:"title"`
				Content string `json:"content"`
				Date    string `json:"date"`
				URL     string `json:"url"`
			} `json:"cmsArticleWebOld"`
		} `json:"result"`
	}
	if err := json.Unmarshal([]byte(txt), &parsed); err != nil {
		return nil
	}

	var items []NewsItem
	for _, a := range parsed.Result.CmsArticleWebOld {
		title := strings.TrimSpace(reEmTag.ReplaceAllString(a.Title, ""))
		summary := strings.TrimSpace(reEmTag.ReplaceAllString(a.Content, ""))
		link := strings.TrimSpace(a.URL)
		if link == "" && a.Code != "" {
			link = fmt.Sprintf("https://finance.eastmoney.com/a/%s.html", a.Code)
		}
		if title == "" {
			continue
		}
		items = append(items, NewsItem{
			ID:      a.Code,
			Title:   title,
			Summary: summary,
			Date:    a.Date,
			Keyword: kw,
			URL:     link,
		})
	}

	newsMu.Lock()
	newsCache[kw] = newsCacheEntry{items: items, fetchedAt: time.Now()}
	newsMu.Unlock()
	return items
}

func (s *service) handleNews(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	var keywords []string
	if q != "" {
		keywords = []string{q}
	} else {
		list, err := s.buildWatchlist()
		if err == nil {
			seenKw := map[string]bool{}
			for _, it := range list {
				kw := strings.TrimSpace(it.Sector)
				if kw != "" && kw != "ETF基金" && !seenKw[kw] {
					seenKw[kw] = true
					keywords = append(keywords, kw)
				}
				nameKw := strings.TrimSpace(it.Name)
				if nameKw == "" {
					nameKw = it.Code
				}
				if nameKw != "" && !seenKw[nameKw] {
					seenKw[nameKw] = true
					keywords = append(keywords, nameKw)
				}
				if len(keywords) >= 6 {
					break
				}
			}
		}
		if len(keywords) == 0 {
			keywords = []string{"A股 行业 板块"}
		}
	}

	seen := map[string]bool{}
	var all []NewsItem
	for _, kw := range keywords {
		for _, item := range fetchEastmoneyNews(kw, 6) {
			key := item.ID
			if key == "" {
				key = item.Title
			}
			if seen[key] {
				continue
			}
			seen[key] = true
			all = append(all, item)
		}
	}
	sort.Slice(all, func(i, j int) bool {
		return all[i].Date > all[j].Date
	})
	if len(all) > 30 {
		all = all[:30]
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"keywords": keywords,
		"items":    all,
	})
}
