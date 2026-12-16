package diary

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"homeserver/internal/db"
)

func setupTestServer(t *testing.T) (*http.ServeMux, string) {
	t.Helper()
	dir := t.TempDir()
	sqlDB, err := db.Open(filepath.Join(dir, "diary.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() { sqlDB.Close() })

	mux := http.NewServeMux()
	Register(mux, sqlDB, dir)
	return mux, dir
}

func doJSON(t *testing.T, mux *http.ServeMux, method, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var reader *bytes.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal: %v", err)
		}
		reader = bytes.NewReader(b)
	} else {
		reader = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, path, reader)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	rr := httptest.NewRecorder()
	mux.ServeHTTP(rr, req)
	return rr
}

func TestDiaryCRUDAndFilters(t *testing.T) {
	mux, _ := setupTestServer(t)

	// 创建日记
	rr := doJSON(t, mux, http.MethodPost, "/api/diary/entries", map[string]any{
		"diary_date":  "2026-12-16",
		"title":       "晴朗的一天",
		"content":     "今天去了公园散步，心情很不错。",
		"mood":        "happy",
		"weather":     "☀️ 晴 18°C",
		"location":    "上海",
		"tags":        []string{"生活", "散步"},
		"is_favorite": true,
		"is_pinned":   false,
	})
	if rr.Code != http.StatusCreated {
		t.Fatalf("create status = %d, body = %s", rr.Code, rr.Body.String())
	}
	var created Entry
	if err := json.Unmarshal(rr.Body.Bytes(), &created); err != nil {
		t.Fatalf("unmarshal created: %v", err)
	}
	if created.ID == 0 || created.WordCount == 0 || !created.IsFavorite {
		t.Fatalf("unexpected created entry: %+v", created)
	}

	// 自动补齐自定义标签 "散步"
	rrTags := doJSON(t, mux, http.MethodGet, "/api/diary/tags", nil)
	if rrTags.Code != 200 {
		t.Fatalf("list tags status = %d", rrTags.Code)
	}
	var tags []Tag
	json.Unmarshal(rrTags.Body.Bytes(), &tags)
	foundCustom := false
	for _, tg := range tags {
		if tg.Name == "散步" && tg.Count == 1 {
			foundCustom = true
		}
	}
	if !foundCustom {
		t.Fatalf("expected custom tag '散步' with count 1, got %+v", tags)
	}

	// 按关键词/心情/标签筛选
	rrList := doJSON(t, mux, http.MethodGet, "/api/diary/entries?q=公园&mood=happy&tag=散步&favorite=1", nil)
	if rrList.Code != 200 {
		t.Fatalf("list status = %d", rrList.Code)
	}
	var list []Entry
	json.Unmarshal(rrList.Body.Bytes(), &list)
	if len(list) != 1 || list[0].ID != created.ID {
		t.Fatalf("expected 1 filtered entry, got %d", len(list))
	}

	// PATCH 置顶
	rrPatch := doJSON(t, mux, http.MethodPatch, "/api/diary/entries/1", map[string]any{"is_pinned": true})
	if rrPatch.Code != 200 {
		t.Fatalf("patch status = %d", rrPatch.Code)
	}
	var patched Entry
	json.Unmarshal(rrPatch.Body.Bytes(), &patched)
	if !patched.IsPinned || !patched.IsFavorite {
		t.Fatalf("expected pinned=true favorite=true, got %+v", patched)
	}

	// PUT 更新
	rrPut := doJSON(t, mux, http.MethodPut, "/api/diary/entries/1", map[string]any{
		"diary_date":  "2026-12-16",
		"title":       "晴朗的一天（修改）",
		"content":     "晚上还看了场电影。",
		"mood":        "calm",
		"tags":        []string{"生活"},
		"is_favorite": false,
		"is_pinned":   false,
	})
	if rrPut.Code != 200 {
		t.Fatalf("put status = %d, body = %s", rrPut.Code, rrPut.Body.String())
	}

	// 统计接口
	rrStats := doJSON(t, mux, http.MethodGet, "/api/diary/stats", nil)
	if rrStats.Code != 200 {
		t.Fatalf("stats status = %d", rrStats.Code)
	}
	var stats map[string]any
	json.Unmarshal(rrStats.Body.Bytes(), &stats)
	if stats["total_entries"].(float64) != 1 {
		t.Fatalf("expected total_entries=1, got %v", stats["total_entries"])
	}

	// 导出 Markdown
	rrMD := doJSON(t, mux, http.MethodGet, "/api/diary/export?format=md", nil)
	if rrMD.Code != 200 || !strings.Contains(rrMD.Body.String(), "晴朗的一天（修改）") {
		t.Fatalf("export md failed: status=%d body=%s", rrMD.Code, rrMD.Body.String())
	}

	// 删除日记
	rrDel := doJSON(t, mux, http.MethodDelete, "/api/diary/entries/1", nil)
	if rrDel.Code != 200 {
		t.Fatalf("delete status = %d", rrDel.Code)
	}
	rrGet := doJSON(t, mux, http.MethodGet, "/api/diary/entries/1", nil)
	if rrGet.Code != 404 {
		t.Fatalf("expected 404 after delete, got %d", rrGet.Code)
	}
}

func TestMediaUploadAndCleanup(t *testing.T) {
	mux, storageRoot := setupTestServer(t)

	// 上传一张测试图片
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	part, err := mw.CreateFormFile("file", "photo.png")
	if err != nil {
		t.Fatal(err)
	}
	part.Write([]byte("fake-png-bytes"))
	mw.Close()

	req := httptest.NewRequest(http.MethodPost, "/api/diary/media/upload", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	rr := httptest.NewRecorder()
	mux.ServeHTTP(rr, req)
	if rr.Code != 200 {
		t.Fatalf("upload status = %d, body = %s", rr.Code, rr.Body.String())
	}

	var uploaded []struct {
		Path string `json:"path"`
	}
	json.Unmarshal(rr.Body.Bytes(), &uploaded)
	if len(uploaded) != 1 || !strings.HasPrefix(uploaded[0].Path, "diary/media/") {
		t.Fatalf("unexpected upload resp: %+v", uploaded)
	}
	absPath := filepath.Join(storageRoot, filepath.FromSlash(uploaded[0].Path))
	if _, err := os.Stat(absPath); err != nil {
		t.Fatalf("uploaded file missing on disk: %v", err)
	}

	// 创建带图片的日记并删除，确认图片文件被安全清理
	rrCreate := doJSON(t, mux, http.MethodPost, "/api/diary/entries", map[string]any{
		"diary_date": "2026-12-16",
		"content":    "带图测试",
		"images":     []string{uploaded[0].Path},
	})
	if rrCreate.Code != 201 {
		t.Fatalf("create failed: %d", rrCreate.Code)
	}
	rrDel := doJSON(t, mux, http.MethodDelete, "/api/diary/entries/1", nil)
	if rrDel.Code != 200 {
		t.Fatalf("delete failed: %d", rrDel.Code)
	}
	if _, err := os.Stat(absPath); !os.IsNotExist(err) {
		t.Fatalf("expected orphaned media file to be removed, err=%v", err)
	}
}

func TestTagRenameAndDeleteCascade(t *testing.T) {
	mux, _ := setupTestServer(t)

	// 创建新标签
	rrCreateTag := doJSON(t, mux, http.MethodPost, "/api/diary/tags", map[string]any{
		"name":  "旧标签",
		"icon":  "🌟",
		"color": "#f59e0b",
	})
	if rrCreateTag.Code != 201 {
		t.Fatalf("create tag failed: %d %s", rrCreateTag.Code, rrCreateTag.Body.String())
	}
	var tg Tag
	json.Unmarshal(rrCreateTag.Body.Bytes(), &tg)

	// 创建包含该标签的日记
	doJSON(t, mux, http.MethodPost, "/api/diary/entries", map[string]any{
		"diary_date": "2026-12-16",
		"content":    "测试标签同步",
		"tags":       []string{"旧标签"},
	})

	// 重命名标签
	rrRename := doJSON(t, mux, http.MethodPut, "/api/diary/tags/"+stringInt(tg.ID), map[string]any{
		"name":  "新标签",
		"icon":  "🌟",
		"color": "#f59e0b",
	})
	if rrRename.Code != 200 {
		t.Fatalf("rename tag failed: %d %s", rrRename.Code, rrRename.Body.String())
	}
	rrGet := doJSON(t, mux, http.MethodGet, "/api/diary/entries/1", nil)
	var e Entry
	json.Unmarshal(rrGet.Body.Bytes(), &e)
	if len(e.Tags) != 1 || e.Tags[0] != "新标签" {
		t.Fatalf("expected tag renamed to '新标签', got %+v", e.Tags)
	}

	// 删除标签应同步从日记移除
	rrDelTag := doJSON(t, mux, http.MethodDelete, "/api/diary/tags/"+stringInt(tg.ID), nil)
	if rrDelTag.Code != 200 {
		t.Fatalf("delete tag failed: %d", rrDelTag.Code)
	}
	rrGet2 := doJSON(t, mux, http.MethodGet, "/api/diary/entries/1", nil)
	var e2 Entry
	json.Unmarshal(rrGet2.Body.Bytes(), &e2)
	if len(e2.Tags) != 0 {
		t.Fatalf("expected tag removed from diary, got %+v", e2.Tags)
	}
}

func stringInt(n int64) string {
	b, _ := json.Marshal(n)
	return string(b)
}
