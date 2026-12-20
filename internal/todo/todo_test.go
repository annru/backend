package todo

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"homeserver/internal/db"
)

func setupTestMux(t *testing.T) *http.ServeMux {
	t.Helper()
	tmp := t.TempDir()
	sqlDB, err := db.Open(filepath.Join(tmp, "todo.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() { sqlDB.Close() })
	mux := http.NewServeMux()
	Register(mux, sqlDB)
	return mux
}

func TestTodoCRUDAndTags(t *testing.T) {
	mux := setupTestMux(t)

	body := `{"category":"网球","title":"周五打球 #YT长盘赛","description":"带两桶球","due_date":"2026-12-25","reminder_time":"18:30","priority":3,"subtasks":[{"title":"订场地","done":true},{"title":"带水","done":false}]}`
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/todo/tasks", bytes.NewBufferString(body)))
	if rec.Code != 200 {
		t.Fatalf("create status=%d body=%s", rec.Code, rec.Body.String())
	}
	var created struct {
		Task Task `json:"task"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &created)
	if created.Task.ID <= 0 || len(created.Task.Tags) != 1 || created.Task.Tags[0] != "YT长盘赛" || len(created.Task.Subtasks) != 2 {
		t.Fatalf("unexpected created task: %+v", created.Task)
	}

	// Mark done via PUT
	created.Task.IsDone = true
	updBytes, _ := json.Marshal(created.Task)
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "/api/todo/tasks/1", bytes.NewReader(updBytes)))
	if rec.Code != 200 {
		t.Fatalf("update status=%d body=%s", rec.Code, rec.Body.String())
	}

	// List & stats
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/todo/tasks?status=done&category=网球", nil))
	var listed struct {
		Tasks []Task `json:"tasks"`
		Stats Stats  `json:"stats"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &listed)
	if len(listed.Tasks) != 1 || listed.Stats.Done != 1 || listed.Stats.CompletionRate != 100 {
		t.Fatalf("unexpected list/stats: %+v", listed)
	}

	// Delete
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/api/todo/tasks/1", nil))
	if rec.Code != 200 {
		t.Fatalf("delete status=%d", rec.Code)
	}
}

func TestTodoCSVImportAndDedup(t *testing.T) {
	mux := setupTestMux(t)

	csvText := "taskId,日期,分类,事件内容,描述,子任务,是否完成,工作量,提醒时间\n" +
		"tid_1,2025-09-20,网球,明天双打 #YT长盘赛,10点出发,,true,2,10:20:00\n" +
		"tid_2,1970-01-01,出行,找一个周末去爬佘山,,买水\n准备鞋,false,3,0\n"

	// Quote multi-line subtask properly
	csvText = "taskId,日期,分类,事件内容,描述,子任务,是否完成,工作量,提醒时间\n" +
		"tid_1,2025-09-20,网球,明天双打 #YT长盘赛,10点出发,,true,2,10:20:00\n" +
		"tid_2,1970-01-01,出行,找一个周末去爬佘山,,\"买水\n准备鞋\",false,3,0\n"

	payload, _ := json.Marshal(map[string]any{"mode": "merge", "format": "csv", "content": csvText})
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/todo/import", bytes.NewReader(payload)))
	if rec.Code != 200 {
		t.Fatalf("import status=%d body=%s", rec.Code, rec.Body.String())
	}
	var res importResult
	_ = json.Unmarshal(rec.Body.Bytes(), &res)
	if res.Inserted != 2 {
		t.Fatalf("expected inserted=2, got %+v", res)
	}

	// Re-import dedup
	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, httptest.NewRequest(http.MethodPost, "/api/todo/import", bytes.NewReader(payload)))
	var res2 importResult
	_ = json.Unmarshal(rec2.Body.Bytes(), &res2)
	if res2.Inserted != 0 || res2.Updated != 2 {
		t.Fatalf("expected dedup updated=2, got %+v", res2)
	}
}

func TestRealXLSParseIfPresent(t *testing.T) {
	sample := filepath.Join("..", "..", "..", "todoListExport_2026-12-19_1797659025370.xls")
	data, err := os.ReadFile(sample)
	if err != nil {
		t.Skip("real sample .xls not present")
	}
	mux := setupTestMux(t)
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	_ = mw.WriteField("mode", "merge")
	fw, _ := mw.CreateFormFile("file", filepath.Base(sample))
	_, _ = fw.Write(data)
	_ = mw.Close()

	req := httptest.NewRequest(http.MethodPost, "/api/todo/import", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("xls import status=%d body=%s", rec.Code, rec.Body.String())
	}
	var res importResult
	_ = json.Unmarshal(rec.Body.Bytes(), &res)
	if res.Inserted != 286 {
		t.Fatalf("expected 286 inserted from real xls, got %+v", res)
	}
}
