package bus

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"homeserver/internal/db"
)

func TestBusReportAndStatus(t *testing.T) {
	d, err := db.Open(filepath.Join(t.TempDir(), "bus.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer d.Close()

	mux := http.NewServeMux()
	Register(mux, d)

	// 1. Default status
	req := httptest.NewRequest(http.MethodGet, "/api/bus/status", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("status code=%d", rec.Code)
	}
	var st StatusView
	if err := json.Unmarshal(rec.Body.Bytes(), &st); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if st.Config.Line != "上海 706路" || st.Config.Station != "九杜路涞坊路（北）" {
		t.Fatalf("unexpected default config: %+v", st.Config)
	}

	// 2. Phone report
	body, _ := json.Marshal(map[string]any{
		"next1_min":   4,
		"next2_min":   16,
		"next1_stops": 2,
		"source":      "phone",
		"raw_text":    "706路 4分钟 2站",
	})
	req2 := httptest.NewRequest(http.MethodPost, "/api/bus/report", bytes.NewReader(body))
	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, req2)
	if rec2.Code != 200 {
		t.Fatalf("report code=%d body=%s", rec2.Code, rec2.Body.String())
	}
	var st2 StatusView
	json.Unmarshal(rec2.Body.Bytes(), &st2)
	if st2.Next1Min == nil || *st2.Next1Min != 4 || st2.Next2Min == nil || *st2.Next2Min != 16 || !st2.IsLive {
		t.Fatalf("unexpected reported status: %+v", st2)
	}
}
