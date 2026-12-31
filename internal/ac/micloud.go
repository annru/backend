package ac

import (
	"bytes"
	"compress/gzip"
	"crypto/rand"
	"crypto/rc4"
	"crypto/sha1"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"homeserver/internal/util"
)

const miCloudUA = "APP/com.xiaomi.mihome APPV/6.0.103 iosPassportSDK/3.9.0 iOS/14.4 miHSTS"

type qrSession struct {
	ID       string
	LoginLP  string
	DeviceID string
	Client   *http.Client
	Created  time.Time

	mu      sync.Mutex
	polling bool
	done    bool
	status  int
	payload map[string]any
}

type MiCloudAuth struct {
	UserID       string `json:"user_id"`
	CUserID      string `json:"c_user_id,omitempty"`
	ServiceToken string `json:"service_token"`
	Ssecurity    string `json:"ssecurity"`
	DeviceID     string `json:"device_id"`
	UpdatedAt    int64  `json:"updated_at"`
}

type CloudTimer struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Action    string `json:"action"` // "on" | "off" | "both" | "other"
	Kind      string `json:"kind"`   // "countdown" | "schedule"
	Enabled   bool   `json:"enabled"`
	TimeLabel string `json:"time_label"`
	TriggerAt int64  `json:"trigger_at,omitempty"`
	OnTime    string `json:"on_time,omitempty"`
	OffTime   string `json:"off_time,omitempty"`
}

type CloudTimerSync struct {
	Connected bool         `json:"connected"`
	HasDID    bool         `json:"has_did"`
	UserID    string       `json:"user_id,omitempty"`
	Expired   bool         `json:"expired,omitempty"`
	Error     string       `json:"error,omitempty"`
	UpdatedAt int64        `json:"updated_at,omitempty"`
	Timers    []CloudTimer `json:"timers"`
}

var (
	qrMu       sync.Mutex
	qrSessions = map[string]*qrSession{}

	cloudCacheMu sync.Mutex
	cloudCache   struct {
		key       string
		fetchedAt time.Time
		data      CloudTimerSync
	}
)

const cloudTimerCacheTTL = 60 * time.Second

func invalidateCloudTimerCache() {
	cloudCacheMu.Lock()
	cloudCache.key = ""
	cloudCache.fetchedAt = time.Time{}
	cloudCacheMu.Unlock()
}

func loadMiCloudAuth(db *sql.DB) *MiCloudAuth {
	if db == nil {
		return nil
	}
	var raw string
	if db.QueryRow(`SELECT value FROM ac_meta WHERE key = 'micloud_auth'`).Scan(&raw) != nil || strings.TrimSpace(raw) == "" {
		return nil
	}
	var auth MiCloudAuth
	if err := json.Unmarshal([]byte(raw), &auth); err != nil {
		return nil
	}
	if strings.TrimSpace(auth.UserID) == "" || strings.TrimSpace(auth.ServiceToken) == "" || strings.TrimSpace(auth.Ssecurity) == "" {
		return nil
	}
	return &auth
}

func saveMiCloudAuth(db *sql.DB, auth MiCloudAuth) {
	if db == nil {
		return
	}
	auth.UpdatedAt = time.Now().UnixMilli()
	b, _ := json.Marshal(auth)
	_, _ = db.Exec(`INSERT INTO ac_meta (key, value) VALUES ('micloud_auth', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, string(b))
}

func clearMiCloudAuth(db *sql.DB) {
	if db == nil {
		return
	}
	_, _ = db.Exec(`DELETE FROM ac_meta WHERE key = 'micloud_auth'`)
	invalidateCloudTimerCache()
}

func randomHexUpper(n int) string {
	const chars = "0123456789ABCDEF"
	b := make([]byte, n)
	_, _ = rand.Read(b)
	for i := range b {
		b[i] = chars[int(b[i])%len(chars)]
	}
	return string(b)
}

func pruneQRSessionsLocked(now time.Time) {
	for id, s := range qrSessions {
		if now.Sub(s.Created) > 10*time.Minute {
			delete(qrSessions, id)
		}
	}
}

func registerMiCloudRoutes(mux *http.ServeMux, db *sql.DB) {
	mux.HandleFunc("/api/ac/micloud/auth", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodDelete {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		clearMiCloudAuth(db)
		util.WriteJSON(w, 200, map[string]any{"ok": true})
	})

	mux.HandleFunc("/api/ac/micloud/qr", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		jar, _ := cookiejar.New(nil)
		client := &http.Client{Timeout: 12 * time.Second, Jar: jar}

		u := "https://account.xiaomi.com/longPolling/loginUrl?_group=DEFAULT&_qrsize=240&qs=%3Fsid%3Dxiaomiio%26_json%3Dtrue&bizType=&_hasLogo=false&serviceParam=%7B%22checkSafePhone%22%3Afalse%2C%22checkSafeAddress%22%3Afalse%2C%22lsrp_score%22%3A0.0%7D&sid=xiaomiio&_dc=" + fmt.Sprint(time.Now().UnixMilli())
		req, _ := http.NewRequest(http.MethodGet, u, nil)
		req.Header.Set("User-Agent", miCloudUA)
		resp, err := client.Do(req)
		if err != nil {
			util.WriteJSON(w, 502, map[string]any{"error": "请求小米扫码接口失败: " + err.Error()})
			return
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		cleaned := strings.TrimPrefix(strings.TrimSpace(string(b)), "&&&START&&&")

		var res struct {
			Code     int    `json:"code"`
			Desc     string `json:"desc"`
			LoginUrl string `json:"loginUrl"`
			QR       string `json:"qr"`
			LP       string `json:"lp"`
		}
		if err := json.Unmarshal([]byte(cleaned), &res); err != nil || res.QR == "" || res.LP == "" {
			util.WriteJSON(w, 502, map[string]any{"error": "解析小米二维码失败（可直接手动填入 IP 与 Token）"})
			return
		}

		sid := fmt.Sprintf("qr_%d", time.Now().UnixNano())
		devID := randomHexUpper(16)
		qrMu.Lock()
		pruneQRSessionsLocked(time.Now())
		qrSessions[sid] = &qrSession{
			ID:       sid,
			LoginLP:  res.LP,
			DeviceID: devID,
			Client:   client,
			Created:  time.Now(),
		}
		qrMu.Unlock()

		util.WriteJSON(w, 200, map[string]any{
			"session_id": sid,
			"qr_url":     res.QR,
			"login_url":  res.LoginUrl,
		})
	})

	mux.HandleFunc("/api/ac/micloud/poll", func(w http.ResponseWriter, r *http.Request) {
		sid := strings.TrimSpace(r.URL.Query().Get("session_id"))
		qrMu.Lock()
		sess := qrSessions[sid]
		qrMu.Unlock()
		if sess == nil {
			util.WriteJSON(w, 404, map[string]any{"error": "扫码会话不存在或已过期"})
			return
		}

		sess.mu.Lock()
		if sess.done {
			code, payload := sess.status, sess.payload
			sess.mu.Unlock()
			util.WriteJSON(w, code, payload)
			return
		}
		if sess.polling {
			sess.mu.Unlock()
			util.WriteJSON(w, 200, map[string]any{"status": "waiting"})
			return
		}
		sess.polling = true
		sess.mu.Unlock()

		defer func() {
			sess.mu.Lock()
			sess.polling = false
			sess.mu.Unlock()
		}()

		finish := func(code int, payload map[string]any) {
			sess.mu.Lock()
			sess.done = true
			sess.status = code
			sess.payload = payload
			sess.mu.Unlock()
			util.WriteJSON(w, code, payload)
		}

		c := &http.Client{Timeout: 8 * time.Second, Jar: sess.Client.Jar}
		req, _ := http.NewRequest(http.MethodGet, sess.LoginLP, nil)
		req.Header.Set("User-Agent", miCloudUA)
		resp, err := c.Do(req)
		if err != nil {
			util.WriteJSON(w, 200, map[string]any{"status": "waiting"})
			return
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		cleaned := strings.TrimPrefix(strings.TrimSpace(string(b)), "&&&START&&&")

		var lpRes struct {
			Code      int             `json:"code"`
			Desc      string          `json:"desc"`
			Location  string          `json:"location"`
			Ssecurity string          `json:"ssecurity"`
			UserID    json.RawMessage `json:"userId"`
			CUserID   string          `json:"cUserId"`
		}
		if json.Unmarshal([]byte(cleaned), &lpRes) != nil || lpRes.Location == "" {
			util.WriteJSON(w, 200, map[string]any{"status": "waiting"})
			return
		}

		// Follow location to get serviceToken cookie
		locReq, err := http.NewRequest(http.MethodGet, lpRes.Location, nil)
		if err != nil {
			finish(502, map[string]any{"error": "无效的小米回调地址"})
			return
		}
		locReq.Header.Set("User-Agent", miCloudUA)
		locResp, err := sess.Client.Do(locReq)
		if err != nil {
			finish(502, map[string]any{"error": "获取 serviceToken 失败: " + err.Error()})
			return
		}
		_, _ = io.Copy(io.Discard, locResp.Body)
		locResp.Body.Close()

		userID := parseJSONID(lpRes.UserID)
		cUserID := strings.TrimSpace(lpRes.CUserID)
		serviceToken := ""
		collectCookies := func(cks []*http.Cookie) {
			for _, ck := range cks {
				switch ck.Name {
				case "serviceToken":
					if ck.Value != "" {
						serviceToken = ck.Value
					}
				case "userId":
					if userID == "" && ck.Value != "" {
						userID = ck.Value
					}
				case "cUserId":
					if cUserID == "" && ck.Value != "" {
						cUserID = ck.Value
					}
				}
			}
		}

		apiURL, _ := url.Parse("https://api.io.mi.com")
		collectCookies(sess.Client.Jar.Cookies(apiURL))
		if locU, err := url.Parse(lpRes.Location); err == nil {
			collectCookies(sess.Client.Jar.Cookies(locU))
		}
		collectCookies(locResp.Cookies())

		if serviceToken == "" || lpRes.Ssecurity == "" || userID == "" {
			log.Printf("[ac/micloud] 登录回调缺少必要凭据: hasToken=%v hasSsecurity=%v userID=%q status=%d", serviceToken != "", lpRes.Ssecurity != "", userID, locResp.StatusCode)
			finish(502, map[string]any{"error": "未获取到小米 serviceToken，请重试或手动填写"})
			return
		}

		devices, err := fetchXiaomiDevices(userID, cUserID, serviceToken, lpRes.Ssecurity, sess.DeviceID)
		if err != nil {
			log.Printf("[ac/micloud] 拉取小米设备列表失败: %v", err)
			finish(502, map[string]any{"error": err.Error()})
			return
		}

		// Persist MiCloud session for read-only Mijia timer sync
		saveMiCloudAuth(db, MiCloudAuth{
			UserID:       userID,
			CUserID:      cUserID,
			ServiceToken: serviceToken,
			Ssecurity:    lpRes.Ssecurity,
			DeviceID:     sess.DeviceID,
		})
		boundDID := autoBindACDeviceDID(db, devices)
		invalidateCloudTimerCache()

		finish(200, map[string]any{
			"status":         "ok",
			"devices":        devices,
			"auto_bound_did": boundDID,
		})
	})
}

func parseJSONID(raw json.RawMessage) string {
	s := strings.TrimSpace(string(raw))
	if s == "" || s == "null" {
		return ""
	}
	if strings.HasPrefix(s, "\"") && strings.HasSuffix(s, "\"") {
		var str string
		if json.Unmarshal(raw, &str) == nil {
			return strings.TrimSpace(str)
		}
		return strings.Trim(s, "\"")
	}
	return s
}

func generateMiCloudNonce(nowMs int64) (string, []byte) {
	nonceBytes := make([]byte, 12)
	_, _ = rand.Read(nonceBytes[:8])
	binary.BigEndian.PutUint32(nonceBytes[8:12], uint32(nowMs/60000))
	return base64.StdEncoding.EncodeToString(nonceBytes), nonceBytes
}

func signMiCloudNonce(ssecurity string, nonceBytes []byte) (string, []byte, error) {
	secBytes, err := base64.StdEncoding.DecodeString(strings.TrimSpace(ssecurity))
	if err != nil {
		return "", nil, fmt.Errorf("ssecurity 解码失败: %w", err)
	}
	h := sha256.New()
	h.Write(secBytes)
	h.Write(nonceBytes)
	signedBytes := h.Sum(nil)
	return base64.StdEncoding.EncodeToString(signedBytes), signedBytes, nil
}

func generateMiCloudEncSignature(uriPath, method, signedNonce string, params [][2]string) string {
	parts := make([]string, 0, len(params)+3)
	parts = append(parts, strings.ToUpper(method), uriPath)
	for _, kv := range params {
		parts = append(parts, kv[0]+"="+kv[1])
	}
	parts = append(parts, signedNonce)
	sum := sha1.Sum([]byte(strings.Join(parts, "&")))
	return base64.StdEncoding.EncodeToString(sum[:])
}

func miCloudRC4EncryptBase64(key, plain []byte) (string, error) {
	cp, err := rc4.NewCipher(key)
	if err != nil {
		return "", err
	}
	drop := make([]byte, 1024)
	cp.XORKeyStream(drop, drop)
	dst := make([]byte, len(plain))
	cp.XORKeyStream(dst, plain)
	return base64.StdEncoding.EncodeToString(dst), nil
}

func miCloudRC4DecryptBase64(key []byte, b64Text string) ([]byte, error) {
	rawEnc, err := base64.StdEncoding.DecodeString(strings.TrimSpace(b64Text))
	if err != nil {
		return nil, err
	}
	cp, err := rc4.NewCipher(key)
	if err != nil {
		return nil, err
	}
	drop := make([]byte, 1024)
	cp.XORKeyStream(drop, drop)
	plain := make([]byte, len(rawEnc))
	cp.XORKeyStream(plain, rawEnc)
	if len(plain) >= 2 && plain[0] == 0x1f && plain[1] == 0x8b {
		gz, err := gzip.NewReader(bytes.NewReader(plain))
		if err == nil {
			defer gz.Close()
			if unz, err := io.ReadAll(gz); err == nil {
				return unz, nil
			}
		}
	}
	return plain, nil
}

func buildMiCloudEncForm(uriPath, dataStr, ssecurity, nonce string, nonceBytes []byte) (url.Values, []byte, error) {
	signedNonce, signedNonceBytes, err := signMiCloudNonce(ssecurity, nonceBytes)
	if err != nil {
		return nil, nil, err
	}

	plainHash := generateMiCloudEncSignature(uriPath, http.MethodPost, signedNonce, [][2]string{
		{"data", dataStr},
	})
	encData, err := miCloudRC4EncryptBase64(signedNonceBytes, []byte(dataStr))
	if err != nil {
		return nil, nil, err
	}
	encHash, err := miCloudRC4EncryptBase64(signedNonceBytes, []byte(plainHash))
	if err != nil {
		return nil, nil, err
	}
	sig := generateMiCloudEncSignature(uriPath, http.MethodPost, signedNonce, [][2]string{
		{"data", encData},
		{"rc4_hash__", encHash},
	})

	form := url.Values{}
	form.Set("data", encData)
	form.Set("rc4_hash__", encHash)
	form.Set("signature", sig)
	form.Set("ssecurity", ssecurity)
	form.Set("_nonce", nonce)
	return form, signedNonceBytes, nil
}

func miCloudPostRC4(client *http.Client, baseURL, uriPath, dataStr, userID, cUserID, serviceToken, ssecurity, deviceID string) ([]byte, error) {
	nonce, nonceBytes := generateMiCloudNonce(time.Now().UnixMilli())
	form, signedNonceBytes, err := buildMiCloudEncForm(uriPath, dataStr, ssecurity, nonce, nonceBytes)
	if err != nil {
		return nil, err
	}

	req, err := http.NewRequest(http.MethodPost, strings.TrimRight(baseURL, "/")+uriPath, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept-Encoding", "identity")
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("User-Agent", miCloudUA)
	req.Header.Set("x-xiaomi-protocal-flag-cli", "PROTOCAL-HTTP2")
	req.Header.Set("MIOT-ENCRYPT-ALGORITHM", "ENCRYPT-RC4")
	cookieStr := fmt.Sprintf(
		"userId=%s; serviceToken=%s; yetAnotherServiceToken=%s; PassportDeviceId=%s; locale=zh_CN; timezone=GMT+08:00; is_daylight=0; dst_offset=0; channel=MI_APP_STORE",
		userID, serviceToken, serviceToken, deviceID,
	)
	if cUserID != "" {
		cookieStr = "cUserId=" + cUserID + "; " + cookieStr
	}
	req.Header.Set("Cookie", cookieStr)

	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("请求小米云接口失败: %w", err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	trimmed := strings.TrimSpace(string(b))

	if resp.StatusCode != http.StatusOK {
		snippet := trimmed
		if len(snippet) > 200 {
			snippet = snippet[:200]
		}
		return nil, fmt.Errorf("小米云接口(%s)返回 HTTP %d: %s", uriPath, resp.StatusCode, snippet)
	}

	// If server returned plaintext JSON (e.g. error response), handle it directly
	if strings.HasPrefix(trimmed, "{") {
		return []byte(trimmed), nil
	}

	plain, err := miCloudRC4DecryptBase64(signedNonceBytes, trimmed)
	if err != nil {
		snippet := trimmed
		if len(snippet) > 120 {
			snippet = snippet[:120]
		}
		return nil, fmt.Errorf("解析小米设备列表失败（响应解密异常: %s）", snippet)
	}
	return plain, nil
}

type miCloudDevice struct {
	Name    string `json:"name"`
	Model   string `json:"model"`
	LocalIP string `json:"localip"`
	Token   string `json:"token"`
	DID     string `json:"did"`
}

func fetchXiaomiDevices(userID, cUserID, serviceToken, ssecurity, deviceID string) ([]map[string]any, error) {
	return fetchXiaomiDevicesFromBase(&http.Client{Timeout: 15 * time.Second}, "https://api.io.mi.com/app", userID, cUserID, serviceToken, ssecurity, deviceID)
}

func fetchXiaomiDevicesFromBase(client *http.Client, baseURL, userID, cUserID, serviceToken, ssecurity, deviceID string) ([]map[string]any, error) {
	if deviceID == "" {
		deviceID = randomHexUpper(16)
	}

	seen := map[string]miCloudDevice{}
	addDevices := func(list []miCloudDevice) {
		for _, d := range list {
			if strings.TrimSpace(d.Token) == "" {
				continue
			}
			key := d.DID
			if key == "" {
				key = d.Model + "|" + d.LocalIP + "|" + d.Token
			}
			if prev, ok := seen[key]; !ok || (prev.LocalIP == "" && d.LocalIP != "") {
				seen[key] = d
			}
		}
	}

	var errs []string

	// 1. Primary endpoint: /home/device_list
	plain, err := miCloudPostRC4(
		client,
		baseURL,
		"/home/device_list",
		`{"getVirtualModel":true,"getHuamiDevices":1,"get_split_device":false,"support_smart_home":true}`,
		userID, cUserID, serviceToken, ssecurity, deviceID,
	)
	if err != nil {
		errs = append(errs, err.Error())
	} else {
		var devResp struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
			Result  struct {
				List []miCloudDevice `json:"list"`
			} `json:"result"`
		}
		if err := json.Unmarshal(plain, &devResp); err != nil {
			errs = append(errs, "解析 /home/device_list JSON 失败: "+err.Error())
		} else if devResp.Code != 0 {
			errs = append(errs, fmt.Sprintf("小米云返回错误(%d): %s", devResp.Code, devResp.Message))
		} else {
			addDevices(devResp.Result.List)
		}
	}

	// 2. Also query /v2/homeroom/gethome + /v2/home/home_device_list to cover homes & shared devices
	homePlain, homeErr := miCloudPostRC4(
		client,
		baseURL,
		"/v2/homeroom/gethome",
		`{"fg":true,"fetch_share":true,"fetch_share_dev":true,"limit":300,"app_ver":7}`,
		userID, cUserID, serviceToken, ssecurity, deviceID,
	)
	if homeErr == nil {
		var homeResp struct {
			Code   int `json:"code"`
			Result struct {
				HomeList []struct {
					ID  json.RawMessage `json:"id"`
					UID json.RawMessage `json:"uid"`
				} `json:"homelist"`
				ShareHomeList []struct {
					ID  json.RawMessage `json:"id"`
					UID json.RawMessage `json:"uid"`
				} `json:"share_home_list"`
			} `json:"result"`
		}
		if json.Unmarshal(homePlain, &homeResp) == nil && homeResp.Code == 0 {
			homes := append(homeResp.Result.HomeList, homeResp.Result.ShareHomeList...)
			for _, h := range homes {
				homeID, err1 := strconv.ParseInt(parseJSONID(h.ID), 10, 64)
				ownerUID, err2 := strconv.ParseInt(parseJSONID(h.UID), 10, 64)
				if err1 != nil || err2 != nil || homeID <= 0 || ownerUID <= 0 {
					continue
				}
				startDID := ""
				for page := 0; page < 5; page++ {
					payloadObj := map[string]any{
						"home_owner":         ownerUID,
						"home_id":            homeID,
						"limit":              200,
						"start_did":          startDID,
						"get_split_device":   true,
						"support_smart_home": true,
					}
					payloadBytes, _ := json.Marshal(payloadObj)
					dlPlain, dlErr := miCloudPostRC4(
						client,
						baseURL,
						"/v2/home/home_device_list",
						string(payloadBytes),
						userID, cUserID, serviceToken, ssecurity, deviceID,
					)
					if dlErr != nil {
						break
					}
					var dlResp struct {
						Code   int `json:"code"`
						Result struct {
							DeviceInfo []miCloudDevice `json:"device_info"`
							HasMore    bool            `json:"has_more"`
							MaxDID     string          `json:"max_did"`
						} `json:"result"`
					}
					if json.Unmarshal(dlPlain, &dlResp) != nil || dlResp.Code != 0 {
						break
					}
					addDevices(dlResp.Result.DeviceInfo)
					if !dlResp.Result.HasMore || dlResp.Result.MaxDID == "" || dlResp.Result.MaxDID == startDID {
						break
					}
					startDID = dlResp.Result.MaxDID
				}
			}
		}
	} else if len(seen) == 0 {
		errs = append(errs, homeErr.Error())
	}

	if len(seen) == 0 && len(errs) > 0 {
		return nil, fmt.Errorf("%s", errs[0])
	}

	list := make([]miCloudDevice, 0, len(seen))
	for _, d := range seen {
		list = append(list, d)
	}
	// Put AC partner / air-conditioner devices first, then devices with localip
	score := func(d miCloudDevice) int {
		s := 0
		m := strings.ToLower(d.Model)
		if strings.Contains(m, "acpartner") || strings.Contains(m, "aircondition") || strings.Contains(d.Name, "空调") {
			s += 10
		}
		if strings.TrimSpace(d.LocalIP) != "" {
			s += 2
		}
		return s
	}
	sort.Slice(list, func(i, j int) bool {
		si, sj := score(list[i]), score(list[j])
		if si != sj {
			return si > sj
		}
		return list[i].Name < list[j].Name
	})

	out := make([]map[string]any, 0, len(list))
	for _, d := range list {
		out = append(out, map[string]any{
			"name":    d.Name,
			"model":   d.Model,
			"localip": d.LocalIP,
			"token":   d.Token,
			"did":     d.DID,
		})
	}
	return out, nil
}

func autoBindACDeviceDID(db *sql.DB, devices []map[string]any) string {
	if db == nil || len(devices) == 0 {
		return ""
	}
	cfg := loadConfig(db)
	if strings.TrimSpace(cfg.IP) == "" && strings.TrimSpace(cfg.Token) == "" {
		return ""
	}
	strField := func(m map[string]any, k string) string {
		s, _ := m[k].(string)
		return strings.TrimSpace(s)
	}

	matchedDID := ""
	// 1. Exact token match
	if cfg.Token != "" {
		for _, d := range devices {
			if did := strField(d, "did"); did != "" && strings.EqualFold(strField(d, "token"), cfg.Token) {
				matchedDID = did
				break
			}
		}
	}
	// 2. Exact local IP match
	if matchedDID == "" && cfg.IP != "" {
		for _, d := range devices {
			if did := strField(d, "did"); did != "" && strField(d, "localip") == cfg.IP {
				matchedDID = did
				break
			}
		}
	}
	// 3. Fallback: single AC partner device when DID not yet set
	if matchedDID == "" && cfg.DID == "" {
		var acCandidates []string
		for _, d := range devices {
			did := strField(d, "did")
			model := strings.ToLower(strField(d, "model"))
			if did != "" && (strings.Contains(model, "acpartner") || strings.Contains(model, "aircondition")) {
				acCandidates = append(acCandidates, did)
			}
		}
		if len(acCandidates) == 1 {
			matchedDID = acCandidates[0]
		}
	}

	if matchedDID != "" && matchedDID != cfg.DID {
		cfg.DID = matchedDID
		saveConfig(db, cfg)
	}
	return matchedDID
}

func fetchCloudTimersCached(db *sql.DB, cfg ACConfig, force bool) CloudTimerSync {
	auth := loadMiCloudAuth(db)
	did := strings.TrimSpace(cfg.DID)
	if auth == nil {
		return CloudTimerSync{
			Connected: false,
			HasDID:    did != "",
			Timers:    []CloudTimer{},
		}
	}
	if did == "" {
		return CloudTimerSync{
			Connected: true,
			HasDID:    false,
			UserID:    auth.UserID,
			Timers:    []CloudTimer{},
		}
	}

	cacheKey := auth.UserID + "|" + did
	if !force {
		cloudCacheMu.Lock()
		if cloudCache.key == cacheKey && time.Since(cloudCache.fetchedAt) < cloudTimerCacheTTL {
			cached := cloudCache.data
			cloudCacheMu.Unlock()
			return cached
		}
		cloudCacheMu.Unlock()
	}

	res := fetchCloudTimersFromBase(
		&http.Client{Timeout: 8 * time.Second},
		"https://api.io.mi.com/app",
		*auth,
		did,
		time.Now(),
	)

	ttl := cloudTimerCacheTTL
	if res.Error != "" && !res.Expired {
		// Short cache for transient network errors so recovery is quick
		ttl = 15 * time.Second
	}
	cloudCacheMu.Lock()
	cloudCache.key = cacheKey
	cloudCache.fetchedAt = time.Now().Add(-(cloudTimerCacheTTL - ttl))
	cloudCache.data = res
	cloudCacheMu.Unlock()
	return res
}

func isMiCloudAuthError(code int, msg string) bool {
	if code == 401 || code == 403 || code == -1 || code == -2 || code == -3 || code == 2 || code == 3 {
		return true
	}
	low := strings.ToLower(msg)
	for _, kw := range []string{"http 401", "http 403", "unauthorized", "invalid token", "service token", "servicetoken", "not login", "auth fail", "expired"} {
		if strings.Contains(low, kw) {
			return true
		}
	}
	return false
}

type miCloudScene struct {
	USID     json.RawMessage `json:"us_id"`
	Name     string          `json:"name"`
	Identify string          `json:"identify"`
	STID     json.RawMessage `json:"st_id"`
	Status   json.RawMessage `json:"status"`
	Setting  map[string]any  `json:"setting"`
}

func fetchCloudTimersFromBase(client *http.Client, baseURL string, auth MiCloudAuth, did string, now time.Time) CloudTimerSync {
	syncRes := CloudTimerSync{
		Connected: true,
		HasDID:    did != "",
		UserID:    auth.UserID,
		UpdatedAt: now.UnixMilli(),
		Timers:    []CloudTimer{},
	}
	if did == "" {
		return syncRes
	}
	devID := auth.DeviceID
	if devID == "" {
		devID = randomHexUpper(16)
	}

	payload, _ := json.Marshal(map[string]any{
		"did":   did,
		"st_id": "8",
	})
	plain, err := miCloudPostRC4(
		client,
		baseURL,
		"/scene/list",
		string(payload),
		auth.UserID,
		auth.CUserID,
		auth.ServiceToken,
		auth.Ssecurity,
		devID,
	)
	if err != nil {
		if isMiCloudAuthError(0, err.Error()) {
			syncRes.Expired = true
			syncRes.Error = "米家登录态已过期，请重新扫码绑定"
		} else {
			syncRes.Error = err.Error()
		}
		return syncRes
	}

	var resp struct {
		Code    int             `json:"code"`
		Message string          `json:"message"`
		Result  json.RawMessage `json:"result"`
	}
	if err := json.Unmarshal(plain, &resp); err != nil {
		syncRes.Error = "解析米家定时响应失败"
		return syncRes
	}
	if resp.Code != 0 {
		if isMiCloudAuthError(resp.Code, resp.Message) {
			syncRes.Expired = true
			syncRes.Error = "米家登录态已过期，请重新扫码绑定"
		} else {
			syncRes.Error = fmt.Sprintf("米家云端返回错误(%d): %s", resp.Code, resp.Message)
		}
		return syncRes
	}

	scenes := parseSceneListResult(resp.Result)
	timers := make([]CloudTimer, 0, len(scenes))
	for _, sc := range scenes {
		if ct, ok := parseCloudTimerScene(sc, now); ok {
			timers = append(timers, ct)
		}
	}

	sort.Slice(timers, func(i, j int) bool {
		if timers[i].Enabled != timers[j].Enabled {
			return timers[i].Enabled
		}
		if timers[i].Kind != timers[j].Kind {
			return timers[i].Kind == "countdown"
		}
		if timers[i].TimeLabel != timers[j].TimeLabel {
			return timers[i].TimeLabel < timers[j].TimeLabel
		}
		return timers[i].ID < timers[j].ID
	})

	syncRes.Timers = timers
	return syncRes
}

func parseSceneListResult(raw json.RawMessage) []miCloudScene {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return nil
	}
	// Format 1: JSON array
	if trimmed[0] == '[' {
		var list []miCloudScene
		if json.Unmarshal(trimmed, &list) == nil {
			return list
		}
		return nil
	}
	// Format 2: wrapper object { "scenes": [...] } or { "list": [...] }
	// or Format 3 (classic Xiaomi /scene/list): map { "0": {...}, "1": {...} }
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &obj); err != nil {
		return nil
	}
	for _, key := range []string{"scenes", "list", "scene_list"} {
		if sub, ok := obj[key]; ok {
			var list []miCloudScene
			if json.Unmarshal(sub, &list) == nil {
				return list
			}
		}
	}
	keys := make([]string, 0, len(obj))
	for k := range obj {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := make([]miCloudScene, 0, len(keys))
	for _, k := range keys {
		var sc miCloudScene
		if json.Unmarshal(obj[k], &sc) == nil && (len(sc.Setting) > 0 || parseJSONID(sc.USID) != "") {
			out = append(out, sc)
		}
	}
	return out
}

func asString(v any) string {
	switch x := v.(type) {
	case string:
		return x
	case float64:
		if x == float64(int64(x)) {
			return strconv.FormatInt(int64(x), 10)
		}
		return strconv.FormatFloat(x, 'f', -1, 64)
	case int:
		return strconv.Itoa(x)
	case int64:
		return strconv.FormatInt(x, 10)
	case bool:
		if x {
			return "true"
		}
		return "false"
	default:
		return ""
	}
}

func parseFlexibleBool(v any, defaultVal bool) bool {
	if v == nil {
		return defaultVal
	}
	switch x := v.(type) {
	case bool:
		return x
	case float64:
		return x != 0
	case int:
		return x != 0
	case string:
		s := strings.ToLower(strings.TrimSpace(x))
		switch s {
		case "1", "true", "yes", "on":
			return true
		case "0", "false", "no", "off", "":
			return false
		default:
			return defaultVal
		}
	default:
		return defaultVal
	}
}

func parseCloudTimerScene(sc miCloudScene, now time.Time) (CloudTimer, bool) {
	setting := sc.Setting
	if len(setting) == 0 {
		return CloudTimer{}, false
	}

	enableTimer := parseFlexibleBool(setting["enable_timer"], true)
	_, hasEnableOn := setting["enable_timer_on"]
	_, hasEnableOff := setting["enable_timer_off"]
	enableOn := parseFlexibleBool(setting["enable_timer_on"], false)
	enableOff := parseFlexibleBool(setting["enable_timer_off"], false)
	onTime := strings.TrimSpace(asString(setting["on_time"]))
	offTime := strings.TrimSpace(asString(setting["off_time"]))
	onFilter := strings.TrimSpace(asString(setting["on_filter"]))
	offFilter := strings.TrimSpace(asString(setting["off_filter"]))
	timerType := strings.TrimSpace(asString(setting["timer_type"]))

	kind := "schedule"
	if timerType == "1" || strings.Contains(strings.ToLower(sc.Identify), "countdown") {
		kind = "countdown"
	}

	onHHMM, onRepeat, onTrig, onValid := parseXiaomiCron(onTime, onFilter, now)
	offHHMM, offRepeat, offTrig, offValid := parseXiaomiCron(offTime, offFilter, now)

	if !hasEnableOn && !hasEnableOff {
		enableOn = onValid
		enableOff = offValid
	}

	useOn := enableOn && onValid
	useOff := enableOff && offValid
	// If timer is disabled and both sub-flags are false, fall back to whichever cron is valid so disabled schedules still display meaningfully
	if !useOn && !useOff {
		useOn = onValid
		useOff = offValid
	}
	if !useOn && !useOff {
		return CloudTimer{}, false
	}

	action := "off"
	var timeLabel string
	var triggerAt int64
	switch {
	case useOn && useOff:
		action = "both"
		if onRepeat == offRepeat && onRepeat != "" {
			timeLabel = fmt.Sprintf("%s 开 · %s 关 %s", onHHMM, offHHMM, onRepeat)
		} else {
			timeLabel = fmt.Sprintf("%s %s 开 · %s %s 关", onHHMM, onRepeat, offHHMM, offRepeat)
		}
	case useOn:
		action = "on"
		timeLabel = strings.TrimSpace(onHHMM + " " + onRepeat)
		triggerAt = onTrig
	case useOff:
		action = "off"
		timeLabel = strings.TrimSpace(offHHMM + " " + offRepeat)
		triggerAt = offTrig
	}

	// Hide expired historical countdown timers
	if kind == "countdown" {
		if !enableTimer {
			return CloudTimer{}, false
		}
		if triggerAt > 0 && triggerAt < now.Add(-2*time.Minute).UnixMilli() {
			return CloudTimer{}, false
		}
	}

	// For non-repeating one-shot regular schedules that are disabled and already in the past, skip clutter
	if kind == "schedule" && !enableTimer && triggerAt > 0 && triggerAt < now.Add(-5*time.Minute).UnixMilli() {
		return CloudTimer{}, false
	}

	name := strings.TrimSpace(sc.Name)
	if name == "" || name == sc.Identify || strings.EqualFold(name, "timer") || name == "定时" {
		switch {
		case kind == "countdown" && action == "on":
			name = "倒计时开启"
		case kind == "countdown":
			name = "倒计时关闭"
		case action == "both":
			name = "定时开关"
		case action == "on":
			name = "定时开启"
		default:
			name = "定时关闭"
		}
	}

	id := parseJSONID(sc.USID)
	if id == "" {
		id = sc.Identify + "|" + onTime + "|" + offTime
	}

	return CloudTimer{
		ID:        id,
		Name:      name,
		Action:    action,
		Kind:      kind,
		Enabled:   enableTimer && (enableOn || enableOff),
		TimeLabel: timeLabel,
		TriggerAt: triggerAt,
		OnTime:    onTime,
		OffTime:   offTime,
	}, true
}

func parseXiaomiCron(expr, filter string, now time.Time) (hhmm, repeatLabel string, triggerAtMs int64, ok bool) {
	fields := strings.Fields(strings.TrimSpace(expr))
	if len(fields) < 5 {
		return "", "", 0, false
	}
	minVal, err1 := strconv.Atoi(fields[0])
	hourVal, err2 := strconv.Atoi(fields[1])
	if err1 != nil || err2 != nil || minVal < 0 || minVal > 59 || hourVal < 0 || hourVal > 23 {
		return "", "", 0, false
	}
	hhmm = fmt.Sprintf("%02d:%02d", hourVal, minVal)

	dayField, monthField, weekField := fields[2], fields[3], fields[4]

	switch strings.ToLower(strings.TrimSpace(filter)) {
	case "cn_workday":
		return hhmm, "法定工作日", 0, true
	case "cn_freeday":
		return hhmm, "法定节假日", 0, true
	}

	// Specific month & day (one-shot or countdown)
	if dayField != "*" && monthField != "*" {
		dayVal, errD := strconv.Atoi(dayField)
		monVal, errM := strconv.Atoi(monthField)
		if errD == nil && errM == nil && dayVal >= 1 && dayVal <= 31 && monVal >= 1 && monVal <= 12 {
			year := now.Year()
			if len(fields) >= 6 {
				if y, errY := strconv.Atoi(fields[5]); errY == nil && y >= 2000 && y <= 2100 {
					year = y
				}
			} else {
				// Handle Dec -> Jan year rollover
				if now.Month() == time.December && monVal == 1 {
					year++
				} else if now.Month() == time.January && monVal == 12 {
					year--
				}
			}
			cand := time.Date(year, time.Month(monVal), dayVal, hourVal, minVal, 0, 0, now.Location())
			triggerAtMs = cand.UnixMilli()

			nowY, nowM, nowD := now.Date()
			today := time.Date(nowY, nowM, nowD, 0, 0, 0, 0, now.Location())
			candDay := time.Date(year, time.Month(monVal), dayVal, 0, 0, 0, 0, now.Location())
			diffDays := int(candDay.Sub(today).Hours() / 24)
			switch diffDays {
			case 0:
				repeatLabel = "今天"
			case 1:
				repeatLabel = "明天"
			default:
				repeatLabel = fmt.Sprintf("%d月%d日", monVal, dayVal)
			}
			return hhmm, repeatLabel, triggerAtMs, true
		}
	}

	return hhmm, formatCronWeekdays(weekField), 0, true
}

func formatCronWeekdays(weekField string) string {
	w := strings.TrimSpace(weekField)
	if w == "" || w == "*" || w == "?" {
		return "每天"
	}
	parts := strings.Split(w, ",")
	seen := map[int]bool{}
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if strings.Contains(p, "-") {
			bounds := strings.SplitN(p, "-", 2)
			a, errA := strconv.Atoi(strings.TrimSpace(bounds[0]))
			b, errB := strconv.Atoi(strings.TrimSpace(bounds[1]))
			if errA == nil && errB == nil && a <= b {
				for d := a; d <= b; d++ {
					seen[d%7] = true
				}
			}
			continue
		}
		if d, err := strconv.Atoi(p); err == nil && d >= 0 && d <= 7 {
			seen[d%7] = true
		}
	}
	if len(seen) == 0 || len(seen) == 7 {
		return "每天"
	}
	if len(seen) == 5 && seen[1] && seen[2] && seen[3] && seen[4] && seen[5] {
		return "工作日"
	}
	if len(seen) == 2 && seen[0] && seen[6] {
		return "周末"
	}
	order := []struct {
		d    int
		name string
	}{
		{1, "周一"}, {2, "周二"}, {3, "周三"}, {4, "周四"}, {5, "周五"}, {6, "周六"}, {0, "周日"},
	}
	names := make([]string, 0, len(seen))
	for _, item := range order {
		if seen[item.d] {
			names = append(names, item.name)
		}
	}
	if len(names) == 0 {
		return "每天"
	}
	return strings.Join(names, "、")
}
