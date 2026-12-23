package wechat

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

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
