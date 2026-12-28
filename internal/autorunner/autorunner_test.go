package autorunner

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"homeserver/internal/db"
)

func TestAutoRunnerLogsAndRemoteCommand(t *testing.T) {
	d, err := db.Open(filepath.Join(t.TempDir(), "autorunner.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer d.Close()

	mux := http.NewServeMux()
	Register(mux, d, "")

	// 1. Push logs from phone 1
	pushBody, _ := json.Marshal(map[string]any{
		"device_id":   "phone_a",
		"device_name": "三星 S24",
		"logs": []map[string]any{
			{"client_log_id": 1, "task_id": 10, "task_name": "早高峰", "level": "INFO", "message": "已打开钉钉", "created_at": 1700000000000},
		},
	})
	req1 := httptest.NewRequest(http.MethodPost, "/api/autorunner/logs/push", bytes.NewReader(pushBody))
	rec1 := httptest.NewRecorder()
	mux.ServeHTTP(rec1, req1)
	if rec1.Code != 200 {
		t.Fatalf("push code=%d body=%s", rec1.Code, rec1.Body.String())
	}

	// 2. Create remote command from phone 2 -> phone 1
	cmdBody, _ := json.Marshal(map[string]any{
		"from_device_id":   "phone_b",
		"from_device_name": "备用机",
		"to_device_id":     "phone_a",
		"target_package":   "com.alibaba.android.rimet",
		"target_app_name":  "钉钉",
		"click_keyword":    "考勤打卡",
	})
	req2 := httptest.NewRequest(http.MethodPost, "/api/autorunner/commands", bytes.NewReader(cmdBody))
	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, req2)
	if rec2.Code != 200 {
		t.Fatalf("create cmd code=%d body=%s", rec2.Code, rec2.Body.String())
	}

	// 3. Poll command on phone 1
	req3 := httptest.NewRequest(http.MethodGet, "/api/autorunner/commands/poll?device_id=phone_a&device_name=%E4%B8%89%E6%98%9FS24", nil)
	rec3 := httptest.NewRecorder()
	mux.ServeHTTP(rec3, req3)
	var pollResp struct {
		Commands []RemoteCommand `json:"commands"`
	}
	json.Unmarshal(rec3.Body.Bytes(), &pollResp)
	if len(pollResp.Commands) != 1 || pollResp.Commands[0].TargetPackage != "com.alibaba.android.rimet" {
		t.Fatalf("unexpected poll result: %+v", pollResp.Commands)
	}
}
