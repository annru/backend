package wechat

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"homeserver/internal/db"
)

func TestWeChatIngestRulesAndSummary(t *testing.T) {
	tmp := t.TempDir()
	sqlDB, err := db.Open(filepath.Join(tmp, "wechat.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer sqlDB.Close()

	mux := http.NewServeMux()
	Register(mux, sqlDB, "8080")

	// 1. 获取自动生成的 Bridge Token
	req := httptest.NewRequest(http.MethodGet, "/api/wechat/settings", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("settings status=%d body=%s", rec.Code, rec.Body.String())
	}
	var st Settings
	if err := json.Unmarshal(rec.Body.Bytes(), &st); err != nil {
		t.Fatalf("decode settings: %v", err)
	}
	if st.BridgeToken == "" || !st.RequireToken {
		t.Fatalf("expected non-empty bridge token and require_token=true, got %+v", st)
	}

	// 2. 无 Token 应拒绝 401
	badReq := httptest.NewRequest(http.MethodPost, "/api/wechat/ingest", bytes.NewBufferString(`{"content":"hi","chat_title":"A"}`))
	badRec := httptest.NewRecorder()
	mux.ServeHTTP(badRec, badReq)
	if badRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", badRec.Code)
	}

	// 3. 新增一条针对 dual 账号的 drop 规则
	ruleBody := `{"name":"丢弃广告","enabled":true,"action":"drop","priority":5,"account_id":"dual","content_pattern":"re:限时特惠|领券"}`
	rReq := httptest.NewRequest(http.MethodPost, "/api/wechat/rules", bytes.NewBufferString(ruleBody))
	rRec := httptest.NewRecorder()
	mux.ServeHTTP(rRec, rReq)
	if rRec.Code != 200 {
		t.Fatalf("add rule failed: %d %s", rRec.Code, rRec.Body.String())
	}

	// 4. 批量推送 4 条消息（1 条重点、1 条静默、1 条丢弃、1 条重复）
	ingestBody := `{
		"device": "Samsung SM-S9210",
		"messages": [
			{"account_id":"main","chat_title":"核心群","sender":"老板","is_group":true,"content":"[有人@我] 马上看下线上","msg_time":1700000000000,"dedup_key":"k1"},
			{"account_id":"main","chat_title":"核心群","sender":"老板","is_group":true,"content":"[有人@我] 马上看下线上","msg_time":1700000000000,"dedup_key":"k1"},
			{"account_id":"dual","chat_title":"拼多多群","sender":"路人","is_group":true,"content":"帮我点一下砍一刀","msg_time":1700000001000,"dedup_key":"k2"},
			{"account_id":"dual","chat_title":"广告号","sender":"广告号","is_group":false,"content":"今日限时特惠立减100","msg_time":1700000002000,"dedup_key":"k3"}
		]
	}`
	inReq := httptest.NewRequest(http.MethodPost, "/api/wechat/ingest", bytes.NewBufferString(ingestBody))
	inReq.Header.Set("X-WeChat-Token", st.BridgeToken)
	inRec := httptest.NewRecorder()
	mux.ServeHTTP(inRec, inReq)
	if inRec.Code != 200 {
		t.Fatalf("ingest status=%d body=%s", inRec.Code, inRec.Body.String())
	}
	var inResp struct {
		OK         bool      `json:"ok"`
		Accepted   int       `json:"accepted"`
		Duplicated int       `json:"duplicated"`
		Dropped    int       `json:"dropped"`
		Messages   []Message `json:"messages"`
	}
	if err := json.Unmarshal(inRec.Body.Bytes(), &inResp); err != nil {
		t.Fatalf("decode ingest resp: %v", err)
	}
	if inResp.Accepted != 2 || inResp.Duplicated != 1 || inResp.Dropped != 1 {
		t.Fatalf("unexpected counts: %+v", inResp)
	}
	if inResp.Messages[0].Level != "important" || inResp.Messages[1].Level != "muted" {
		t.Fatalf("unexpected levels: %+v", inResp.Messages)
	}

	// 5. 校验 summary
	sReq := httptest.NewRequest(http.MethodGet, "/api/wechat/summary", nil)
	sRec := httptest.NewRecorder()
	mux.ServeHTTP(sRec, sReq)
	var sum map[string]any
	_ = json.Unmarshal(sRec.Body.Bytes(), &sum)
	if int(sum["important_unread"].(float64)) != 1 || int(sum["unread_count"].(float64)) != 1 {
		t.Fatalf("unexpected summary: %s", sRec.Body.String())
	}
}

func TestBatteryTelemetryAndWatchWindow(t *testing.T) {
	tmp := t.TempDir()
	sqlDB, err := db.Open(filepath.Join(tmp, "wechat.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer sqlDB.Close()

	svc := &service{
		db:      sqlDB,
		port:    "8080",
		clients: make(map[chan []byte]struct{}),
	}
	if err := svc.initSchema(); err != nil {
		t.Fatalf("initSchema: %v", err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/api/wechat/heartbeat", svc.handleHeartbeat)
	mux.HandleFunc("/api/wechat/battery", svc.handleBattery)
	mux.HandleFunc("/api/wechat/battery/config", svc.handleBatteryConfig)

	token := svc.getSetting("bridge_token")

	// 1. 心跳上报 22% 未充电
	hbReq := httptest.NewRequest(http.MethodPost, "/api/wechat/heartbeat",
		bytes.NewBufferString(`{"device":"samsung SM-S9210","battery_level":22,"battery_charging":false,"battery_plugged":"none"}`))
	hbReq.Header.Set("X-WeChat-Token", token)
	hbRec := httptest.NewRecorder()
	mux.ServeHTTP(hbRec, hbReq)
	if hbRec.Code != 200 {
		t.Fatalf("heartbeat failed: %d %s", hbRec.Code, hbRec.Body.String())
	}

	// 2. 验证工作日 08:15 应触发报警
	loc := time.Local
	weekdayMorning := time.Date(2026, 12, 29, 8, 15, 0, 0, loc) // Tuesday
	_ = svc.setSetting("battery_updated_at", strconv.FormatInt(weekdayMorning.UnixMilli(), 10))
	st := svc.buildBatteryStatus(weekdayMorning)
	if !st.InWatchWindow || !st.AlertActive || st.Level != 22 || st.Charging {
		t.Fatalf("expected weekday morning alert active, got %+v", st)
	}

	// 3. 验证工作日 10:00 不触发报警
	weekdayLate := time.Date(2026, 12, 29, 10, 0, 0, 0, loc)
	_ = svc.setSetting("battery_updated_at", strconv.FormatInt(weekdayLate.UnixMilli(), 10))
	stLate := svc.buildBatteryStatus(weekdayLate)
	if stLate.InWatchWindow || stLate.AlertActive {
		t.Fatalf("expected no alert outside 07:00-09:00, got %+v", stLate)
	}

	// 4. 验证周末 08:15 不触发报警
	weekendMorning := time.Date(2026, 12, 27, 8, 15, 0, 0, loc) // Sunday
	_ = svc.setSetting("battery_updated_at", strconv.FormatInt(weekendMorning.UnixMilli(), 10))
	stWeekend := svc.buildBatteryStatus(weekendMorning)
	if stWeekend.InWatchWindow || stWeekend.AlertActive {
		t.Fatalf("expected no alert on weekend, got %+v", stWeekend)
	}

	// 5. 插上充电后 22% 不应再报警
	hbChg := httptest.NewRequest(http.MethodPost, "/api/wechat/heartbeat",
		bytes.NewBufferString(`{"device":"samsung SM-S9210","battery_level":22,"battery_charging":true,"battery_plugged":"ac"}`))
	hbChg.Header.Set("X-WeChat-Token", token)
	hbChgRec := httptest.NewRecorder()
	mux.ServeHTTP(hbChgRec, hbChg)
	_ = svc.setSetting("battery_updated_at", strconv.FormatInt(weekdayMorning.UnixMilli(), 10))
	stChg := svc.buildBatteryStatus(weekdayMorning)
	if stChg.AlertActive || !stChg.Charging || stChg.Plugged != "ac" {
		t.Fatalf("expected no alert while charging, got %+v", stChg)
	}

	// 5.5 公司配置上报低电量时，因默认 home_only=true 不应触发报警
	hbComp := httptest.NewRequest(http.MethodPost, "/api/wechat/heartbeat",
		bytes.NewBufferString(`{"device":"samsung SM-S9210","profile":"company","battery_level":18,"battery_charging":false,"battery_plugged":"none"}`))
	hbComp.Header.Set("X-WeChat-Token", token)
	hbCompRec := httptest.NewRecorder()
	mux.ServeHTTP(hbCompRec, hbComp)
	_ = svc.setSetting("battery_updated_at", strconv.FormatInt(weekdayMorning.UnixMilli(), 10))
	stComp := svc.buildBatteryStatus(weekdayMorning)
	if stComp.AlertActive || stComp.Profile != "company" {
		t.Fatalf("expected company profile suppressed when home_only=true, got %+v", stComp)
	}

	// 6. 更新配置接口
	cfgReq := httptest.NewRequest(http.MethodPut, "/api/wechat/battery/config",
		bytes.NewBufferString(`{"enabled":true,"threshold":40,"watch_start":"06:30","watch_end":"09:30","workdays_only":false,"stale_minutes":20}`))
	cfgRec := httptest.NewRecorder()
	mux.ServeHTTP(cfgRec, cfgReq)
	if cfgRec.Code != 200 {
		t.Fatalf("config update failed: %d %s", cfgRec.Code, cfgRec.Body.String())
	}
	var updated BatteryStatus
	if err := json.Unmarshal(cfgRec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("decode updated battery status: %v", err)
	}
	if updated.Config.Threshold != 40 || updated.Config.WatchStart != "06:30" || updated.Config.WorkdaysOnly {
		t.Fatalf("unexpected updated config: %+v", updated.Config)
	}
}
