package relation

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
	"time"

	"homeserver/internal/db"
)

func setupTestServer(t *testing.T) (*http.ServeMux, string) {
	t.Helper()
	dir := t.TempDir()
	sqlDB, err := db.Open(filepath.Join(dir, "relations.db"))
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

func TestRelationCRUDInteractionsAndStats(t *testing.T) {
	mux, storageRoot := setupTestServer(t)

	// 1. 上传头像
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	part, _ := mw.CreateFormFile("file", "zhang.png")
	part.Write([]byte("fake-avatar"))
	mw.Close()
	req := httptest.NewRequest(http.MethodPost, "/api/relation/avatar/upload", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	rrAv := httptest.NewRecorder()
	mux.ServeHTTP(rrAv, req)
	if rrAv.Code != 200 {
		t.Fatalf("upload avatar failed: %d %s", rrAv.Code, rrAv.Body.String())
	}
	var avResp map[string]string
	json.Unmarshal(rrAv.Body.Bytes(), &avResp)
	avatarPath := avResp["path"]
	if !strings.HasPrefix(avatarPath, "relations/avatars/") {
		t.Fatalf("unexpected avatar path: %s", avatarPath)
	}

	// 2. 创建人物（带近期生日与提醒周期）
	bdaySoon := time.Now().AddDate(0, 0, 5).Format("01-02")
	rrCreate := doJSON(t, mux, http.MethodPost, "/api/relation/people", map[string]any{
		"name":        "张教练",
		"nickname":    "老张",
		"avatar":      avatarPath,
		"gender":      "male",
		"intimacy":    75,
		"category":    "球友搭子",
		"industry":    "体育/健身",
		"company":     "橙亿网球",
		"role":        "网球教练",
		"city":        "上海",
		"interests":   []string{"网球", "手冲咖啡"},
		"tags":        []string{"靠谱", "专业大牛"},
		"birthday":    bdaySoon,
		"remind_days": 30,
		"is_favorite": true,
	})
	if rrCreate.Code != 201 {
		t.Fatalf("create person failed: %d %s", rrCreate.Code, rrCreate.Body.String())
	}
	var p Person
	json.Unmarshal(rrCreate.Body.Bytes(), &p)
	if p.ID == 0 || p.Intimacy != 75 || len(p.Interests) != 2 {
		t.Fatalf("unexpected person: %+v", p)
	}

	// 3. 多维筛选
	rrList := doJSON(t, mux, http.MethodGet, "/api/relation/people?category=球友搭子&industry=体育/健身&interest=网球&tier=close", nil)
	var list []Person
	json.Unmarshal(rrList.Body.Bytes(), &list)
	if len(list) != 1 || list[0].ID != p.ID {
		t.Fatalf("expected 1 filtered person, got %d", len(list))
	}

	// 4. 记一笔来往互动（+12 升温 -> 75+12=87，升入挚友圈）
	rrInter := doJSON(t, mux, http.MethodPost, "/api/relation/people/1/interactions", map[string]any{
		"event_date":     "2026-12-10",
		"kind":           "打球运动",
		"title":          "一起练发球并喝手冲",
		"content":        "指点了一发抛球位置，收获很大",
		"location":       "仙霞网球中心",
		"intimacy_delta": 12,
		"gift_note":      "我请喝咖啡",
	})
	if rrInter.Code != 201 {
		t.Fatalf("create interaction failed: %d %s", rrInter.Code, rrInter.Body.String())
	}
	var inter Interaction
	json.Unmarshal(rrInter.Body.Bytes(), &inter)
	if inter.IntimacyAfter != 87 {
		t.Fatalf("expected intimacy_after=87, got %d", inter.IntimacyAfter)
	}

	// 验证详情里的亲密度和统计同步更新
	rrDetail := doJSON(t, mux, http.MethodGet, "/api/relation/people/1", nil)
	var detail struct {
		Person       Person        `json:"person"`
		Interactions []Interaction `json:"interactions"`
	}
	json.Unmarshal(rrDetail.Body.Bytes(), &detail)
	if detail.Person.Intimacy != 87 || detail.Person.ContactCount != 1 || detail.Person.LastContactAt != "2026-12-10" || len(detail.Interactions) != 1 {
		t.Fatalf("unexpected detail: %+v", detail)
	}

	// 5. 统计接口（核心圈人数=1，近期生日=1）
	rrStats := doJSON(t, mux, http.MethodGet, "/api/relation/stats", nil)
	var stats map[string]any
	json.Unmarshal(rrStats.Body.Bytes(), &stats)
	if stats["core_count"].(float64) != 1 || len(stats["upcoming_birthdays"].([]any)) != 1 {
		t.Fatalf("unexpected stats: %v", stats)
	}

	// 6. 导出 Markdown
	rrMD := doJSON(t, mux, http.MethodGet, "/api/relation/export?format=md", nil)
	if rrMD.Code != 200 || !strings.Contains(rrMD.Body.String(), "张教练") {
		t.Fatalf("export md failed: %d", rrMD.Code)
	}

	// 7. 删除人物应清理关联互动与头像文件
	rrDel := doJSON(t, mux, http.MethodDelete, "/api/relation/people/1", nil)
	if rrDel.Code != 200 {
		t.Fatalf("delete person failed: %d", rrDel.Code)
	}
	if _, err := os.Stat(filepath.Join(storageRoot, filepath.FromSlash(avatarPath))); !os.IsNotExist(err) {
		t.Fatalf("expected avatar cleaned up, err=%v", err)
	}
}
