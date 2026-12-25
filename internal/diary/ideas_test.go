package diary

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"testing"

	"homeserver/internal/db"
)

func TestDiaryIdeasCRUD(t *testing.T) {
	d, err := db.Open(filepath.Join(t.TempDir(), "diary.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer d.Close()

	mux := http.NewServeMux()
	Register(mux, d, t.TempDir())

	// 1. Create idea
	body, _ := json.Marshal(map[string]any{
		"content": "突然想到可以用全网调研做一个每日热点简报",
		"tags":    []string{"#灵感", "产品", "灵感"},
	})
	req := httptest.NewRequest(http.MethodPost, "/api/diary/ideas", bytes.NewReader(body))
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("create idea code=%d body=%s", rec.Code, rec.Body.String())
	}
	var created Idea
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if created.ID <= 0 || len(created.Tags) != 2 || created.Tags[0] != "灵感" {
		t.Fatalf("unexpected created idea: %+v", created)
	}

	// 2. List ideas filtered by tag
	req2 := httptest.NewRequest(http.MethodGet, "/api/diary/ideas?tag=%E7%81%B5%E6%84%9F", nil)
	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, req2)
	if rec2.Code != 200 {
		t.Fatalf("list code=%d", rec2.Code)
	}
	var listResp struct {
		Ideas []Idea `json:"ideas"`
	}
	json.Unmarshal(rec2.Body.Bytes(), &listResp)
	if len(listResp.Ideas) != 1 {
		t.Fatalf("expected 1 idea, got %d", len(listResp.Ideas))
	}

	// 3. Pin & update content
	pinBody, _ := json.Marshal(map[string]any{
		"is_pinned": true,
		"content":   "修改后的灵感内容",
	})
	req3 := httptest.NewRequest(http.MethodPut, "/api/diary/ideas/"+strconv.FormatInt(created.ID, 10), bytes.NewReader(pinBody))
	rec3 := httptest.NewRecorder()
	mux.ServeHTTP(rec3, req3)
	if rec3.Code != 200 {
		t.Fatalf("update code=%d body=%s", rec3.Code, rec3.Body.String())
	}
	var updated Idea
	json.Unmarshal(rec3.Body.Bytes(), &updated)
	if !updated.IsPinned || updated.Content != "修改后的灵感内容" {
		t.Fatalf("unexpected updated idea: %+v", updated)
	}

	// 4. Delete
	req4 := httptest.NewRequest(http.MethodDelete, "/api/diary/ideas/"+strconv.FormatInt(created.ID, 10), nil)
	rec4 := httptest.NewRecorder()
	mux.ServeHTTP(rec4, req4)
	if rec4.Code != 200 {
		t.Fatalf("delete code=%d", rec4.Code)
	}
}
