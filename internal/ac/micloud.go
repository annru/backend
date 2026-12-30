package ac

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/rc4"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"strings"
	"sync"
	"time"

	"homeserver/internal/util"
)

type qrSession struct {
	ID      string
	LoginLP string
	Client  *http.Client
	Created time.Time
}

var (
	qrMu       sync.Mutex
	qrSessions = map[string]*qrSession{}
)

func registerMiCloudRoutes(mux *http.ServeMux, _ *sql.DB) {
	mux.HandleFunc("/api/ac/micloud/qr", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		jar, _ := cookiejar.New(nil)
		client := &http.Client{Timeout: 12 * time.Second, Jar: jar}

		u := "https://account.xiaomi.com/longPolling/loginUrl?_group=DEFAULT&_qrsize=240&qs=%3Fsid%3Dxiaomiio%26_json%3Dtrue&bizType=&_hasLogo=false&serviceParam=%7B%22checkSafePhone%22%3Afalse%2C%22checkSafeAddress%22%3Afalse%2C%22lsrp_score%22%3A0.0%7D&sid=xiaomiio&_dc=" + fmt.Sprint(time.Now().UnixMilli())
		req, _ := http.NewRequest(http.MethodGet, u, nil)
		req.Header.Set("User-Agent", "APP/com.xiaomi.mihome APPV/6.0.103 iosPassportSDK/3.9.0 iOS/14.4 miHSTS")
		resp, err := client.Do(req)
		if err != nil {
			util.WriteJSON(w, 502, map[string]any{"error": "请求小米扫码接口失败: " + err.Error()})
			return
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		cleaned := strings.TrimPrefix(string(b), "&&&START&&&")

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
		qrMu.Lock()
		qrSessions[sid] = &qrSession{ID: sid, LoginLP: res.LP, Client: client, Created: time.Now()}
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

		c := &http.Client{Timeout: 8 * time.Second, Jar: sess.Client.Jar}
		req, _ := http.NewRequest(http.MethodGet, sess.LoginLP, nil)
		req.Header.Set("User-Agent", "APP/com.xiaomi.mihome APPV/6.0.103 iosPassportSDK/3.9.0 iOS/14.4 miHSTS")
		resp, err := c.Do(req)
		if err != nil {
			util.WriteJSON(w, 200, map[string]any{"status": "waiting"})
			return
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		cleaned := strings.TrimPrefix(string(b), "&&&START&&&")
		var lpRes struct {
			Code      int    `json:"code"`
			Location  string `json:"location"`
			Ssecurity string `json:"ssecurity"`
			UserID    any    `json:"userId"`
		}
		if json.Unmarshal([]byte(cleaned), &lpRes) != nil || lpRes.Location == "" {
			util.WriteJSON(w, 200, map[string]any{"status": "waiting"})
			return
		}

		// Follow location to get serviceToken cookie
		locResp, err := sess.Client.Get(lpRes.Location)
		if err != nil {
			util.WriteJSON(w, 502, map[string]any{"error": "获取 serviceToken 失败"})
			return
		}
		locResp.Body.Close()

		apiURL, _ := url.Parse("https://api.io.mi.com")
		var serviceToken string
		for _, ck := range sess.Client.Jar.Cookies(apiURL) {
			if ck.Name == "serviceToken" {
				serviceToken = ck.Value
			}
		}
		if serviceToken == "" {
			locU, _ := url.Parse(lpRes.Location)
			for _, ck := range sess.Client.Jar.Cookies(locU) {
				if ck.Name == "serviceToken" {
					serviceToken = ck.Value
				}
			}
		}
		if serviceToken == "" || lpRes.Ssecurity == "" {
			util.WriteJSON(w, 502, map[string]any{"error": "未获取到小米 serviceToken，请改用手动填写"})
			return
		}

		devices, err := fetchXiaomiDevices(sess.Client, fmt.Sprint(lpRes.UserID), serviceToken, lpRes.Ssecurity)
		if err != nil {
			util.WriteJSON(w, 502, map[string]any{"error": err.Error()})
			return
		}
		qrMu.Lock()
		delete(qrSessions, sid)
		qrMu.Unlock()
		util.WriteJSON(w, 200, map[string]any{"status": "ok", "devices": devices})
	})
}

func fetchXiaomiDevices(client *http.Client, userID, serviceToken, ssecurity string) ([]map[string]any, error) {
	uriPath := "/home/device_list"
	dataStr := `{"getVirtualModel":false,"getHuamiDevices":0}`

	nonceBytes := make([]byte, 12)
	_, _ = rand.Read(nonceBytes)
	nonce := base64.StdEncoding.EncodeToString(nonceBytes)

	secBytes, _ := base64.StdEncoding.DecodeString(ssecurity)
	h := sha256.New()
	h.Write(secBytes)
	h.Write(nonceBytes)
	signedNonce := base64.StdEncoding.EncodeToString(h.Sum(nil))
	signedNonceBytes, _ := base64.StdEncoding.DecodeString(signedNonce)

	// RC4 encrypt params
	rc4Enc := func(s string) string {
		cp, _ := rc4.NewCipher(signedNonceBytes)
		drop := make([]byte, 1024)
		cp.XORKeyStream(drop, drop)
		dst := make([]byte, len(s))
		cp.XORKeyStream(dst, []byte(s))
		return base64.StdEncoding.EncodeToString(dst)
	}

	encData := rc4Enc(dataStr)
	sigStr := fmt.Sprintf("POST&%s&data=%s&rc4_hash__=%s&%s", uriPath, encData, rc4Enc(dataStr), signedNonce)
	mac := hmac.New(sha256.New, signedNonceBytes)
	mac.Write([]byte(sigStr))
	sig := base64.StdEncoding.EncodeToString(mac.Sum(nil))

	form := url.Values{}
	form.Set("_nonce", nonce)
	form.Set("data", encData)
	form.Set("rc4_hash__", rc4Enc(dataStr))
	form.Set("signature", sig)

	req, _ := http.NewRequest(http.MethodPost, "https://api.io.mi.com/app"+uriPath, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("User-Agent", "APP/com.xiaomi.mihome APPV/6.0.103")
	req.Header.Set("Cookie", fmt.Sprintf("userId=%s; serviceToken=%s;", userID, serviceToken))
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)

	// Decrypt RC4 response
	cp, _ := rc4.NewCipher(signedNonceBytes)
	drop := make([]byte, 1024)
	cp.XORKeyStream(drop, drop)
	rawEnc, err := base64.StdEncoding.DecodeString(string(b))
	if err != nil {
		return nil, fmt.Errorf("解析小米设备列表失败")
	}
	plain := make([]byte, len(rawEnc))
	cp.XORKeyStream(plain, rawEnc)

	var devResp struct {
		Result struct {
			List []struct {
				Name    string `json:"name"`
				Model   string `json:"model"`
				LocalIP string `json:"localip"`
				Token   string `json:"token"`
				DID     string `json:"did"`
			} `json:"list"`
		} `json:"result"`
	}
	if err := json.Unmarshal(plain, &devResp); err != nil {
		return nil, err
	}
	out := []map[string]any{}
	for _, d := range devResp.Result.List {
		if d.Token == "" {
			continue
		}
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
