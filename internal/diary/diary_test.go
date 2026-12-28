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

func TestAttachmentUploadAndCleanup(t *testing.T) {
	mux, storageRoot := setupTestServer(t)

	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	part, err := mw.CreateFormFile("file", "voice_note.m4a")
	if err != nil {
		t.Fatal(err)
	}
	part.Write([]byte("fake-m4a-audio-bytes"))
	mw.Close()

	req := httptest.NewRequest(http.MethodPost, "/api/diary/attachments/upload", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	rr := httptest.NewRecorder()
	mux.ServeHTTP(rr, req)
	if rr.Code != 200 {
		t.Fatalf("upload attachment status = %d, body = %s", rr.Code, rr.Body.String())
	}

	var uploaded []Attachment
	if err := json.Unmarshal(rr.Body.Bytes(), &uploaded); err != nil {
		t.Fatalf("unmarshal uploaded: %v", err)
	}
	if len(uploaded) != 1 || uploaded[0].Kind != "audio" || !strings.HasPrefix(uploaded[0].Path, "diary/attachments/") {
		t.Fatalf("unexpected uploaded attachment: %+v", uploaded)
	}
	absPath := filepath.Join(storageRoot, filepath.FromSlash(uploaded[0].Path))
	if _, err := os.Stat(absPath); err != nil {
		t.Fatalf("uploaded attachment missing: %v", err)
	}

	// 创建带录音附件的日记并删除，确认附件被清理
	rrCreate := doJSON(t, mux, http.MethodPost, "/api/diary/entries", map[string]any{
		"diary_date":  "2026-12-16",
		"content":     "带录音测试",
		"attachments": uploaded,
	})
	if rrCreate.Code != 201 {
		t.Fatalf("create failed: %d %s", rrCreate.Code, rrCreate.Body.String())
	}
	var created Entry
	json.Unmarshal(rrCreate.Body.Bytes(), &created)
	if len(created.Attachments) != 1 || created.Attachments[0].Name != "voice_note.m4a" {
		t.Fatalf("unexpected entry attachments: %+v", created.Attachments)
	}

	rrDel := doJSON(t, mux, http.MethodDelete, "/api/diary/entries/"+stringInt(created.ID), nil)
	if rrDel.Code != 200 {
		t.Fatalf("delete failed: %d", rrDel.Code)
	}
	if _, err := os.Stat(absPath); !os.IsNotExist(err) {
		t.Fatalf("expected orphaned attachment removed, err=%v", err)
	}
}

func TestEDiaryImportAndDedup(t *testing.T) {
	mux, storageRoot := setupTestServer(t)

	// 构造临时 eDiary 导出目录
	exportRoot := t.TempDir()
	diaryDayDir := filepath.Join(exportRoot, "日记", "2026-12-04")
	if err := os.MkdirAll(diaryDayDir, 0o755); err != nil {
		t.Fatal(err)
	}
	// 1x1 PNG base64
	tinyPNG := "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
	diaryHTML := `<!DOCTYPE html><html><body>
<p><span>2026年12月4日2026年12月4日 星期五 08:54 &nbsp;(上海市) 多云 16℃~19℃ &lt;3级风</span></p>
<p><br></p>
<p><span>测试日记标题</span></p>
<p><br></p>
<p><span>今天测试导入功能。</span></p>
<p><img src="data:image/png;base64, ` + tinyPNG + `"></p>
</body></html>`
	diaryPath := filepath.Join(diaryDayDir, "测试日记标题.html")
	if err := os.WriteFile(diaryPath, []byte(diaryHTML), 0o644); err != nil {
		t.Fatal(err)
	}
	attDir := diaryPath + ".附件"
	if err := os.MkdirAll(attDir, 0o755); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(attDir, "总结录音.m4a"), []byte("fake-audio"), 0o644)
	os.WriteFile(filepath.Join(attDir, "资料.txt"), []byte("hello"), 0o644)

	// 构造文档
	docDir := filepath.Join(exportRoot, "文档", "个人健康记录", "健康记录")
	os.MkdirAll(docDir, 0o755)
	docHTML := `<!DOCTYPE html><html><body>
<p><span>2015-06-19 肚子疼</span></p>
<p><br></p>
<p><span>去医院看了看。</span></p>
</body></html>`
	os.WriteFile(filepath.Join(docDir, "2015-06-19 肚子疼.html"), []byte(docHTML), 0o644)

	// 1. 预览 dry_run
	rrDry := doJSON(t, mux, http.MethodPost, "/api/diary/import/ediary", map[string]any{
		"source_dir":     exportRoot,
		"include_docs":   true,
		"add_source_tag": true,
		"dry_run":        true,
	})
	if rrDry.Code != 200 {
		t.Fatalf("dry run status=%d body=%s", rrDry.Code, rrDry.Body.String())
	}
	var dryRes EDiaryImportResult
	json.Unmarshal(rrDry.Body.Bytes(), &dryRes)
	if dryRes.Imported != 2 || dryRes.ImportedDiaries != 1 || dryRes.ImportedDocs != 1 || dryRes.ImagesSaved != 1 || dryRes.AudioSaved != 1 || dryRes.FilesSaved != 1 {
		t.Fatalf("unexpected dry run result: %+v", dryRes)
	}

	// 2. 正式导入
	rrImp := doJSON(t, mux, http.MethodPost, "/api/diary/import/ediary", map[string]any{
		"source_dir":     exportRoot,
		"include_docs":   true,
		"add_source_tag": true,
		"dry_run":        false,
	})
	if rrImp.Code != 200 {
		t.Fatalf("import status=%d body=%s", rrImp.Code, rrImp.Body.String())
	}
	var impRes EDiaryImportResult
	json.Unmarshal(rrImp.Body.Bytes(), &impRes)
	if impRes.Imported != 2 || len(impRes.Errors) != 0 {
		t.Fatalf("unexpected import result: %+v", impRes)
	}

	// 验证列表内容
	rrList := doJSON(t, mux, http.MethodGet, "/api/diary/entries", nil)
	var entries []Entry
	json.Unmarshal(rrList.Body.Bytes(), &entries)
	if len(entries) != 2 {
		t.Fatalf("expected 2 entries, got %d", len(entries))
	}
	// 最新日期 2026-12-04 排在前面
	d1 := entries[0]
	if d1.DiaryDate != "2026-12-04" || d1.Title != "测试日记标题" || d1.Location != "上海市" || !strings.Contains(d1.Weather, "多云") {
		t.Fatalf("unexpected diary entry: %+v", d1)
	}
	if strings.HasPrefix(d1.Content, "测试日记标题") {
		t.Fatalf("expected duplicate title stripped from content, got %q", d1.Content)
	}
	if len(d1.Images) != 1 || len(d1.Attachments) != 2 {
		t.Fatalf("expected 1 image and 2 attachments, got imgs=%v atts=%v", d1.Images, d1.Attachments)
	}
	if _, err := os.Stat(filepath.Join(storageRoot, filepath.FromSlash(d1.Images[0]))); err != nil {
		t.Fatalf("decoded base64 image missing on disk: %v", err)
	}
	// 文档记录
	d2 := entries[1]
	if d2.DiaryDate != "2015-06-19" || d2.Title != "2015-06-19 肚子疼" {
		t.Fatalf("unexpected doc entry: %+v", d2)
	}
	tagStr := strings.Join(d2.Tags, ",")
	if !strings.Contains(tagStr, "eDiary") || !strings.Contains(tagStr, "文档") || !strings.Contains(tagStr, "个人健康记录") || !strings.Contains(tagStr, "健康记录") {
		t.Fatalf("unexpected doc tags: %v", d2.Tags)
	}

	// 3. 再次导入应全部去重跳过
	rrImp2 := doJSON(t, mux, http.MethodPost, "/api/diary/import/ediary", map[string]any{
		"source_dir":     exportRoot,
		"include_docs":   true,
		"add_source_tag": true,
		"dry_run":        false,
	})
	var impRes2 EDiaryImportResult
	json.Unmarshal(rrImp2.Body.Bytes(), &impRes2)
	if impRes2.Imported != 0 || impRes2.Skipped != 2 {
		t.Fatalf("expected dedup skip 2, got %+v", impRes2)
	}
}

func TestRichTextContentHTML(t *testing.T) {
	mux, _ := setupTestServer(t)

	// 1. 创建带富文本 HTML 的日记（含危险脚本，验证服务端清洗与纯文本字数统计）
	rr := doJSON(t, mux, http.MethodPost, "/api/diary/entries", map[string]any{
		"diary_date":   "2026-12-26",
		"title":        "富文本测试",
		"content":      "粗体与红色大字",
		"content_html": `<div><b>粗体</b>与<span style="color:#dc2626;font-size:22px" onclick="alert(1)">红色大字</span><script>evil()</script></div>`,
		"mood":         "happy",
	})
	if rr.Code != http.StatusCreated {
		t.Fatalf("create rich status = %d, body = %s", rr.Code, rr.Body.String())
	}
	var created Entry
	if err := json.Unmarshal(rr.Body.Bytes(), &created); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if strings.Contains(created.ContentHTML, "<script") || strings.Contains(created.ContentHTML, "onclick") {
		t.Fatalf("expected dangerous html sanitized, got %q", created.ContentHTML)
	}
	if !strings.Contains(created.ContentHTML, "<b>粗体</b>") || !strings.Contains(created.ContentHTML, "color:#dc2626") {
		t.Fatalf("expected formatting preserved, got %q", created.ContentHTML)
	}
	// 字数统计只统计 title + plain content（5 + 7 = 12），不包含 HTML 标签
	if created.WordCount != 12 {
		t.Fatalf("expected word_count=12, got %d", created.WordCount)
	}

	// 2. 仅传 content_html 时应自动提取纯文本 content
	rr2 := doJSON(t, mux, http.MethodPost, "/api/diary/entries", map[string]any{
		"diary_date":   "2026-12-26",
		"content_html": `<div><i>斜体内容</i></div>`,
	})
	if rr2.Code != http.StatusCreated {
		t.Fatalf("create html-only status = %d, body = %s", rr2.Code, rr2.Body.String())
	}
	var created2 Entry
	json.Unmarshal(rr2.Body.Bytes(), &created2)
	if created2.Content != "斜体内容" || created2.WordCount != 4 {
		t.Fatalf("expected fallback plain text '斜体内容' (wc=4), got content=%q wc=%d", created2.Content, created2.WordCount)
	}

	// 3. PUT 更新富文本格式
	rrPut := doJSON(t, mux, http.MethodPut, "/api/diary/entries/"+stringInt(created.ID), map[string]any{
		"diary_date":   "2026-12-26",
		"title":        "富文本测试",
		"content":      "更新后的斜体",
		"content_html": `<div><i>更新后的斜体</i></div>`,
	})
	if rrPut.Code != 200 {
		t.Fatalf("put rich status = %d, body = %s", rrPut.Code, rrPut.Body.String())
	}
	var updated Entry
	json.Unmarshal(rrPut.Body.Bytes(), &updated)
	if !strings.Contains(updated.ContentHTML, "<i>更新后的斜体</i>") || updated.Content != "更新后的斜体" {
		t.Fatalf("unexpected updated entry: %+v", updated)
	}
}

func stringInt(n int64) string {
	b, _ := json.Marshal(n)
	return string(b)
}
