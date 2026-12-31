package ac

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"homeserver/internal/db"
)

func TestMiioEncryptDecryptAndTimers(t *testing.T) {
	c, err := NewMiioClient("192.168.1.50", "0123456789abcdef0123456789abcdef")
	if err != nil {
		t.Fatalf("NewMiioClient: %v", err)
	}
	plain := []byte(`{"id":1,"method":"get_properties","params":[]}`)
	enc, err := c.encrypt(plain)
	if err != nil {
		t.Fatalf("encrypt: %v", err)
	}
	dec, err := c.decrypt(enc)
	if err != nil {
		t.Fatalf("decrypt: %v", err)
	}
	if !bytes.Equal(dec, plain) {
		t.Fatalf("mismatch: got %s, want %s", dec, plain)
	}

	d, err := db.Open(filepath.Join(t.TempDir(), "ac.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer d.Close()

	mux := http.NewServeMux()
	Register(mux, d)

	// Create countdown timer
	req := httptest.NewRequest(http.MethodPost, "/api/ac/timers", bytes.NewBufferString(`{"action":"off","kind":"countdown","minutes":30}`))
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("create timer code=%d body=%s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Timers []ACTimer `json:"timers"`
	}
	json.Unmarshal(rec.Body.Bytes(), &resp)
	if len(resp.Timers) != 1 || resp.Timers[0].Action != "off" {
		t.Fatalf("unexpected timers: %+v", resp.Timers)
	}
}

func TestMiCloudRC4ProtocolAndDeviceFetch(t *testing.T) {
	// Verify large numeric userId is preserved without scientific notation
	if got := parseJSONID(json.RawMessage(`1234567890`)); got != "1234567890" {
		t.Fatalf("parseJSONID numeric = %q, want 1234567890", got)
	}
	if got := parseJSONID(json.RawMessage(`"1234567890"`)); got != "1234567890" {
		t.Fatalf("parseJSONID string = %q, want 1234567890", got)
	}

	ssecurity := base64.StdEncoding.EncodeToString([]byte("0123456789abcdef"))

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("MIOT-ENCRYPT-ALGORITHM") != "ENCRYPT-RC4" {
			t.Errorf("missing MIOT-ENCRYPT-ALGORITHM header")
			http.Error(w, "missing header", http.StatusBadRequest)
			return
		}
		if r.Header.Get("x-xiaomi-protocal-flag-cli") != "PROTOCAL-HTTP2" {
			t.Errorf("missing x-xiaomi-protocal-flag-cli header")
			http.Error(w, "missing header", http.StatusBadRequest)
			return
		}
		if !strings.Contains(r.Header.Get("Cookie"), "userId=1234567890;") {
			t.Errorf("unexpected cookie: %s", r.Header.Get("Cookie"))
			http.Error(w, "bad cookie", http.StatusUnauthorized)
			return
		}
		if err := r.ParseForm(); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		nonce := r.Form.Get("_nonce")
		encData := r.Form.Get("data")
		encHash := r.Form.Get("rc4_hash__")
		sig := r.Form.Get("signature")
		if r.Form.Get("ssecurity") != ssecurity {
			t.Errorf("missing or wrong ssecurity form field")
			http.Error(w, "bad ssecurity", http.StatusBadRequest)
			return
		}
		nonceBytes, err := base64.StdEncoding.DecodeString(nonce)
		if err != nil || len(nonceBytes) != 12 {
			t.Errorf("invalid nonce len=%d err=%v", len(nonceBytes), err)
			http.Error(w, "bad nonce", http.StatusBadRequest)
			return
		}
		signedNonce, signedNonceBytes, err := signMiCloudNonce(ssecurity, nonceBytes)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}

		// Verify outer signature on encrypted params
		uriPath := strings.TrimPrefix(r.URL.Path, "/app")
		wantSig := generateMiCloudEncSignature(uriPath, http.MethodPost, signedNonce, [][2]string{
			{"data", encData},
			{"rc4_hash__", encHash},
		})
		if sig != wantSig {
			t.Errorf("signature mismatch on %s: got %s want %s", uriPath, sig, wantSig)
			http.Error(w, "bad sig", http.StatusForbidden)
			return
		}

		// Decrypt data & rc4_hash__ and verify inner hash
		plainData, err := miCloudRC4DecryptBase64(signedNonceBytes, encData)
		if err != nil {
			http.Error(w, "decrypt data failed", http.StatusBadRequest)
			return
		}
		plainHash, err := miCloudRC4DecryptBase64(signedNonceBytes, encHash)
		if err != nil {
			http.Error(w, "decrypt hash failed", http.StatusBadRequest)
			return
		}
		wantHash := generateMiCloudEncSignature(uriPath, http.MethodPost, signedNonce, [][2]string{
			{"data", string(plainData)},
		})
		if string(plainHash) != wantHash {
			t.Errorf("rc4_hash__ mismatch on %s: got %s want %s", uriPath, plainHash, wantHash)
			http.Error(w, "bad hash", http.StatusForbidden)
			return
		}

		var respJSON string
		switch uriPath {
		case "/home/device_list":
			respJSON = `{"code":0,"message":"ok","result":{"list":[{"name":"台灯","model":"yeelink.light.lamp1","localip":"192.168.1.20","token":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","did":"101"}]}}`
		case "/v2/homeroom/gethome":
			respJSON = `{"code":0,"message":"ok","result":{"homelist":[{"id":"555001","uid":1234567890}]}}`
		case "/v2/home/home_device_list":
			respJSON = `{"code":0,"message":"ok","result":{"device_info":[{"name":"客厅空调伴侣","model":"lumi.acpartner.mcn02","localip":"192.168.1.50","token":"0123456789abcdef0123456789abcdef","did":"202"}],"has_more":false}}`
		default:
			http.Error(w, "not found", http.StatusNotFound)
			return
		}
		encResp, _ := miCloudRC4EncryptBase64(signedNonceBytes, []byte(respJSON))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(encResp))
	}))
	defer srv.Close()

	devs, err := fetchXiaomiDevicesFromBase(srv.Client(), srv.URL+"/app", "1234567890", "c_uid_xyz", "svc_tok", ssecurity, "DEV123")
	if err != nil {
		t.Fatalf("fetchXiaomiDevicesFromBase: %v", err)
	}
	if len(devs) != 2 {
		t.Fatalf("got %d devices, want 2: %+v", len(devs), devs)
	}
	// AC partner should be sorted first
	if devs[0]["model"] != "lumi.acpartner.mcn02" || devs[0]["token"] != "0123456789abcdef0123456789abcdef" {
		t.Fatalf("unexpected first device: %+v", devs[0])
	}
}

func TestParseMcn02PropResult(t *testing.T) {
	var st ACState
	raw := json.RawMessage(`["off","heat",30,"small_fan","on",6.00]`)
	if err := parseMcn02PropResult(raw, &st); err != nil {
		t.Fatalf("parseMcn02PropResult: %v", err)
	}
	if !st.Online || st.Power != false || st.Mode != 1 || st.Temp != 30 || st.Fan != 1 || st.PowerW != 6 {
		t.Fatalf("unexpected parsed state: %+v", st)
	}
	if formatMcn02Mode(st.Mode) != "heat" || formatMcn02Fan(st.Fan) != "small_fan" {
		t.Fatalf("roundtrip mismatch")
	}
}

func TestCloudTimerFetchParseAndAuthPersistence(t *testing.T) {
	ssecurity := base64.StdEncoding.EncodeToString([]byte("fedcba9876543210"))
	loc := time.FixedZone("CST", 8*3600)
	now := time.Date(2026, 12, 31, 8, 0, 0, 0, loc)

	var forceUnauthorized bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if forceUnauthorized {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		if err := r.ParseForm(); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		nonceBytes, _ := base64.StdEncoding.DecodeString(r.Form.Get("_nonce"))
		_, signedNonceBytes, err := signMiCloudNonce(ssecurity, nonceBytes)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		uriPath := strings.TrimPrefix(r.URL.Path, "/app")
		if uriPath != "/scene/list" {
			http.Error(w, "not found", http.StatusNotFound)
			return
		}
		respJSON := `{
			"code": 0,
			"message": "ok",
			"result": {
				"0": {
					"us_id": "1001",
					"name": "夜间关机",
					"identify": "202",
					"st_id": "8",
					"setting": {
						"enable_timer": "1",
						"enable_timer_on": "0",
						"enable_timer_off": "1",
						"off_time": "30 23 * * *",
						"timer_type": "0"
					}
				},
				"1": {
					"us_id": 1002,
					"name": "",
					"identify": "lumi_acpartner_countdown",
					"st_id": "8",
					"setting": {
						"enable_timer": true,
						"enable_timer_off": true,
						"off_time": "45 8 31 12 *",
						"timer_type": "1"
					}
				},
				"2": {
					"us_id": "1003",
					"name": "已过期倒计时",
					"identify": "lumi_acpartner_countdown",
					"st_id": "8",
					"setting": {
						"enable_timer": true,
						"enable_timer_off": true,
						"off_time": "30 7 31 12 *",
						"timer_type": "1"
					}
				},
				"3": {
					"us_id": "1004",
					"name": "工作日早间",
					"identify": "202",
					"st_id": "8",
					"setting": {
						"enable_timer": false,
						"enable_timer_on": true,
						"on_time": "0 7 * * 1,2,3,4,5",
						"on_filter": "cn_workday"
					}
				}
			}
		}`
		encResp, _ := miCloudRC4EncryptBase64(signedNonceBytes, []byte(respJSON))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(encResp))
	}))
	defer srv.Close()

	auth := MiCloudAuth{
		UserID:       "1234567890",
		ServiceToken: "svc_tok",
		Ssecurity:    ssecurity,
		DeviceID:     "DEV001",
	}

	syncRes := fetchCloudTimersFromBase(srv.Client(), srv.URL+"/app", auth, "202", now)
	if !syncRes.Connected || !syncRes.HasDID || syncRes.Expired || syncRes.Error != "" {
		t.Fatalf("unexpected sync status: %+v", syncRes)
	}
	// Expired countdown (1003) should be omitted -> 3 timers left
	if len(syncRes.Timers) != 3 {
		t.Fatalf("got %d timers, want 3: %+v", len(syncRes.Timers), syncRes.Timers)
	}
	// Sorted: enabled countdown first (1002), then enabled schedule (1001), then disabled schedule (1004)
	if syncRes.Timers[0].ID != "1002" || syncRes.Timers[0].Kind != "countdown" || !syncRes.Timers[0].Enabled || syncRes.Timers[0].TriggerAt == 0 {
		t.Fatalf("unexpected timer[0]: %+v", syncRes.Timers[0])
	}
	if syncRes.Timers[1].ID != "1001" || syncRes.Timers[1].TimeLabel != "23:30 每天" || !syncRes.Timers[1].Enabled {
		t.Fatalf("unexpected timer[1]: %+v", syncRes.Timers[1])
	}
	if syncRes.Timers[2].ID != "1004" || syncRes.Timers[2].TimeLabel != "07:00 法定工作日" || syncRes.Timers[2].Enabled {
		t.Fatalf("unexpected timer[2]: %+v", syncRes.Timers[2])
	}

	// Verify expired token handling
	forceUnauthorized = true
	expRes := fetchCloudTimersFromBase(srv.Client(), srv.URL+"/app", auth, "202", now)
	if !expRes.Expired {
		t.Fatalf("expected Expired=true on HTTP 401, got %+v", expRes)
	}

	// Verify DB persistence, autoBindACDeviceDID, and DELETE /api/ac/micloud/auth
	d, err := db.Open(filepath.Join(t.TempDir(), "ac.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer d.Close()

	mux := http.NewServeMux()
	Register(mux, d)

	saveConfig(d, ACConfig{
		Name:  "客厅空调",
		IP:    "192.168.1.50",
		Token: "0123456789abcdef0123456789abcdef",
		Model: "lumi.acpartner.mcn02",
	})
	bound := autoBindACDeviceDID(d, []map[string]any{
		{"name": "客厅空调", "model": "lumi.acpartner.mcn02", "localip": "192.168.1.50", "token": "0123456789abcdef0123456789abcdef", "did": "202"},
	})
	if bound != "202" || loadConfig(d).DID != "202" {
		t.Fatalf("autoBindACDeviceDID failed: bound=%q cfg=%+v", bound, loadConfig(d))
	}

	saveMiCloudAuth(d, auth)
	if loaded := loadMiCloudAuth(d); loaded == nil || loaded.UserID != "1234567890" {
		t.Fatalf("loadMiCloudAuth failed: %+v", loaded)
	}

	req := httptest.NewRequest(http.MethodDelete, "/api/ac/micloud/auth", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != 200 || loadMiCloudAuth(d) != nil {
		t.Fatalf("unbind failed: code=%d loaded=%+v", rec.Code, loadMiCloudAuth(d))
	}
}
