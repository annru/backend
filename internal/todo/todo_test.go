package todo

import (
	"bytes"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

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

func TestTennisAppointmentAutoSync(t *testing.T) {
	tmp := t.TempDir()
	todoDB, err := db.Open(filepath.Join(tmp, "todo.db"))
	if err != nil {
		t.Fatalf("open todo db: %v", err)
	}
	t.Cleanup(func() { todoDB.Close() })

	tennisDB, err := db.Open(filepath.Join(tmp, "tennis.db"))
	if err != nil {
		t.Fatalf("open tennis db: %v", err)
	}
	t.Cleanup(func() { tennisDB.Close() })

	_, err = tennisDB.Exec(`
		CREATE TABLE courts (
			id INTEGER PRIMARY KEY,
			name TEXT NOT NULL DEFAULT '',
			location TEXT NOT NULL DEFAULT ''
		);
		CREATE TABLE tennis_records (
			id INTEGER PRIMARY KEY,
			timestamp INTEGER NOT NULL,
			duration_minutes INTEGER NOT NULL DEFAULT 0,
			court_id INTEGER NOT NULL DEFAULT 0,
			court_name_custom TEXT NOT NULL DEFAULT '',
			partner TEXT NOT NULL DEFAULT '',
			type TEXT NOT NULL DEFAULT '',
			appoint_type TEXT NOT NULL DEFAULT '约球',
			fee REAL NOT NULL DEFAULT 0,
			notes TEXT NOT NULL DEFAULT '',
			is_cancelled INTEGER NOT NULL DEFAULT 0
		);
	`)
	if err != nil {
		t.Fatalf("init tennis schema: %v", err)
	}

	now := time.Date(2026, 12, 27, 16, 30, 0, 0, time.Local)
	pastTs := time.Date(2026, 12, 27, 13, 0, 0, 0, time.Local).UnixMilli()     // 已结束（13:00-14:00）
	future1Ts := time.Date(2026, 12, 28, 18, 0, 0, 0, time.Local).UnixMilli()  // 明天约球
	future2Ts := time.Date(2026, 12, 29, 20, 0, 0, 0, time.Local).UnixMilli()  // 后天陪练
	cancelTs := time.Date(2026, 12, 30, 19, 0, 0, 0, time.Local).UnixMilli()   // 已取消

	_, _ = tennisDB.Exec(`INSERT INTO courts(id, name, location) VALUES (1, '伟劲', '闵行区'), (2, '七宝焱网', '七宝')`)
	_, _ = tennisDB.Exec(`
		INSERT INTO tennis_records(id, timestamp, duration_minutes, court_id, partner, type, appoint_type, fee, notes, is_cancelled)
		VALUES
			(101, ?, 60,  2, '陈嘉言', '', '陪练', 60,  '', 0),
			(102, ?, 120, 1, 'Hui Liu', '单打', '约球', 220, '记得带新球', 0),
			(103, ?, 60,  2, '小陈', '', '陪练', 70,  '', 0),
			(104, ?, 60,  1, '张三', '双打', '约球', 100, '', 1)
	`, pastTs, future1Ts, future2Ts, cancelTs)

	InitSchema(todoDB)
	syncTennisAppointmentsAt(todoDB, tennisDB, now)

	tasks, err := loadAllTasks(todoDB)
	if err != nil {
		t.Fatalf("loadAllTasks: %v", err)
	}
	// 只有 102 和 103 两条未来未取消约球被写入
	if len(tasks) != 2 {
		t.Fatalf("expected 2 synced tasks, got %d: %+v", len(tasks), tasks)
	}

	byExt := map[string]Task{}
	for _, tk := range tasks {
		byExt[tk.ExternalID] = tk
	}
	t102, ok := byExt["tennis_appt_102"]
	if !ok {
		t.Fatalf("missing tennis_appt_102: %+v", tasks)
	}
	if t102.Category != "网球" || t102.DueDate != "2026-12-28" || t102.ReminderTime != "18:00" || t102.IsDone || t102.Source != tennisSyncSource {
		t.Fatalf("unexpected t102: %+v", t102)
	}
	if !strings.Contains(t102.Title, "Hui Liu") || !strings.Contains(t102.Title, "伟劲") || !strings.Contains(t102.Description, "记得带新球") {
		t.Fatalf("unexpected t102 title/desc: %q / %q", t102.Title, t102.Description)
	}

	// 更新 102 时间与备注，并取消 103
	newFuture1Ts := time.Date(2026, 12, 28, 19, 30, 0, 0, time.Local).UnixMilli()
	_, _ = tennisDB.Exec(`UPDATE tennis_records SET timestamp = ?, notes = '改到7点半' WHERE id = 102`, newFuture1Ts)
	_, _ = tennisDB.Exec(`UPDATE tennis_records SET is_cancelled = 1 WHERE id = 103`)

	syncTennisAppointmentsAt(todoDB, tennisDB, now)
	tasks, _ = loadAllTasks(todoDB)
	if len(tasks) != 1 || tasks[0].ExternalID != "tennis_appt_102" || tasks[0].ReminderTime != "19:30" || !strings.Contains(tasks[0].Description, "改到7点半") {
		t.Fatalf("expected updated 102 and removed 103, got %+v", tasks)
	}

	// 时间推进到 102 结束后（21:30 之后），应自动标为已完成
	afterMatch := time.Date(2026, 12, 28, 22, 0, 0, 0, time.Local)
	syncTennisAppointmentsAt(todoDB, tennisDB, afterMatch)
	tasks, _ = loadAllTasks(todoDB)
	if len(tasks) != 1 || !tasks[0].IsDone || tasks[0].CompletedAt == 0 {
		t.Fatalf("expected 102 auto-completed after match end, got %+v", tasks)
	}

	// 测试手动删除同步待办后，不再重复写入
	future3Ts := time.Date(2026, 12, 31, 18, 0, 0, 0, time.Local).UnixMilli()
	_, _ = tennisDB.Exec(`INSERT INTO tennis_records(id, timestamp, duration_minutes, court_id, partner, appoint_type, is_cancelled) VALUES (105, ?, 60, 1, '球友B', '约球', 0)`, future3Ts)
	mux := http.NewServeMux()
	RegisterWithTennis(mux, todoDB, tennisDB)
	syncTennisAppointmentsAt(todoDB, tennisDB, now)

	tasks, _ = loadAllTasks(todoDB)
	var id105 int64
	for _, tk := range tasks {
		if tk.ExternalID == "tennis_appt_105" {
			id105 = tk.ID
		}
	}
	if id105 == 0 {
		t.Fatalf("expected tennis_appt_105 synced")
	}
	recDel := httptest.NewRecorder()
	mux.ServeHTTP(recDel, httptest.NewRequest(http.MethodDelete, fmt.Sprintf("/api/todo/tasks/%d", id105), nil))
	if recDel.Code != 200 {
		t.Fatalf("delete 105 failed: %d %s", recDel.Code, recDel.Body.String())
	}
	syncTennisAppointmentsAt(todoDB, tennisDB, now)
	tasks, _ = loadAllTasks(todoDB)
	for _, tk := range tasks {
		if tk.ExternalID == "tennis_appt_105" {
			t.Fatalf("expected dismissed tennis_appt_105 not re-inserted")
		}
	}
}
