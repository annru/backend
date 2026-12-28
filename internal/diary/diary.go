// Package diary 提供网页端「我的日记」功能模块：
// 独立数据库 diary.db，图片保存在 storage/diary/media/，与手机端无同步冲突。
package diary

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"homeserver/internal/util"
)

const (
	mediaRelDir      = "diary/media"
	attachmentRelDir = "diary/attachments"
)

var allowedImageExts = map[string]bool{
	".jpg": true, ".jpeg": true, ".png": true, ".gif": true,
	".webp": true, ".bmp": true, ".heic": true, ".avif": true,
}

var allowedAudioExts = map[string]bool{
	".m4a": true, ".mp3": true, ".wav": true, ".ogg": true,
	".aac": true, ".flac": true, ".webm": true, ".opus": true,
}

var allowedAttachmentExts = map[string]bool{
	".m4a": true, ".mp3": true, ".wav": true, ".ogg": true,
	".aac": true, ".flac": true, ".webm": true, ".opus": true,
	".pdf": true, ".doc": true, ".docx": true, ".xls": true, ".xlsx": true,
	".ppt": true, ".pptx": true, ".txt": true, ".md": true, ".csv": true,
	".rtf": true, ".zip": true, ".rar": true, ".7z": true,
}

// Attachment 表示日记附加的录音或文件附件。
type Attachment struct {
	Path string `json:"path"`
	Name string `json:"name"`
	Size int64  `json:"size"`
	Kind string `json:"kind"` // "audio" | "file"
}

// Entry 表示一条日记记录。
type Entry struct {
	ID          int64        `json:"id"`
	DiaryDate   string       `json:"diary_date"` // YYYY-MM-DD
	Title       string       `json:"title"`
	Content     string       `json:"content"`
	ContentHTML string       `json:"content_html"`
	Mood        string       `json:"mood"`
	Weather     string       `json:"weather"`
	Location    string       `json:"location"`
	Tags        []string     `json:"tags"`
	Images      []string     `json:"images"`
	Attachments []Attachment `json:"attachments"`
	IsFavorite  bool         `json:"is_favorite"`
	IsPinned    bool         `json:"is_pinned"`
	WordCount   int          `json:"word_count"`
	CreatedAt   int64        `json:"created_at"` // Unix ms
	UpdatedAt   int64        `json:"updated_at"` // Unix ms
}

// Tag 表示日记标签。
type Tag struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	Color     string `json:"color"`
	Icon      string `json:"icon"`
	SortOrder int    `json:"sort_order"`
	Count     int    `json:"count"`
	CreatedAt int64  `json:"created_at"`
}

// Register 注册所有 /api/diary/* 路由。
func Register(mux *http.ServeMux, db *sql.DB, storageRoot string) {
	InitSchema(db)
	mediaDir := filepath.Join(storageRoot, filepath.FromSlash(mediaRelDir))
	if err := os.MkdirAll(mediaDir, 0o755); err != nil {
		log.Printf("[diary] 创建日记媒体目录失败: %v", err)
	}
	attachDir := filepath.Join(storageRoot, filepath.FromSlash(attachmentRelDir))
	if err := os.MkdirAll(attachDir, 0o755); err != nil {
		log.Printf("[diary] 创建日记附件目录失败: %v", err)
	}
	log.Println("  📔 我的日记模块已注册")

	mux.HandleFunc("/api/diary/entries", entriesHandler(db))
	mux.HandleFunc("/api/diary/entries/", entryOneHandler(db, storageRoot))
	registerIdeaRoutes(mux, db)
	mux.HandleFunc("/api/diary/tags", tagsHandler(db))
	mux.HandleFunc("/api/diary/tags/", tagOneHandler(db))
	mux.HandleFunc("/api/diary/media/upload", mediaUploadHandler(storageRoot))
	mux.HandleFunc("/api/diary/attachments/upload", attachmentUploadHandler(storageRoot))
	mux.HandleFunc("/api/diary/stats", statsHandler(db))
	mux.HandleFunc("/api/diary/export", exportHandler(db))
	mux.HandleFunc("/api/diary/import/ediary", importEDiaryHandler(db, storageRoot))
}

// InitSchema 幂等初始化日记数据库表结构与默认标签。
func InitSchema(db *sql.DB) {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS diaries (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			diary_date TEXT NOT NULL,
			title TEXT NOT NULL DEFAULT '',
			content TEXT NOT NULL DEFAULT '',
			content_html TEXT NOT NULL DEFAULT '',
			mood TEXT NOT NULL DEFAULT '',
			weather TEXT NOT NULL DEFAULT '',
			location TEXT NOT NULL DEFAULT '',
			tags TEXT NOT NULL DEFAULT '[]',
			images TEXT NOT NULL DEFAULT '[]',
			attachments TEXT NOT NULL DEFAULT '[]',
			is_favorite INTEGER NOT NULL DEFAULT 0,
			is_pinned INTEGER NOT NULL DEFAULT 0,
			word_count INTEGER NOT NULL DEFAULT 0,
			source_key TEXT NOT NULL DEFAULT '',
			created_at INTEGER NOT NULL DEFAULT 0,
			updated_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE INDEX IF NOT EXISTS idx_diaries_date ON diaries(diary_date DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_diaries_pinned_date ON diaries(is_pinned DESC, diary_date DESC, created_at DESC)`,
		`CREATE TABLE IF NOT EXISTS diary_tags (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL UNIQUE,
			color TEXT NOT NULL DEFAULT '#10b981',
			icon TEXT NOT NULL DEFAULT '🏷️',
			sort_order INTEGER NOT NULL DEFAULT 0,
			created_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE TABLE IF NOT EXISTS diary_meta (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL DEFAULT ''
		)`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			panic("diary init: " + err.Error())
		}
	}

	ensureDiaryColumns(db)
	initIdeasSchema(db)
	seedDefaultTags(db)
}

func ensureDiaryColumns(db *sql.DB) {
	existing := map[string]bool{}
	rows, err := db.Query(`PRAGMA table_info(diaries)`)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var cid int
			var name, colType string
			var notNull int
			var dflt sql.NullString
			var pk int
			if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err == nil {
				existing[name] = true
			}
		}
	}
	if !existing["attachments"] {
		_, _ = db.Exec(`ALTER TABLE diaries ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]'`)
	}
	if !existing["source_key"] {
		_, _ = db.Exec(`ALTER TABLE diaries ADD COLUMN source_key TEXT NOT NULL DEFAULT ''`)
	}
	if !existing["content_html"] {
		_, _ = db.Exec(`ALTER TABLE diaries ADD COLUMN content_html TEXT NOT NULL DEFAULT ''`)
	}
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_diaries_source_key ON diaries(source_key)`)
}

func seedDefaultTags(db *sql.DB) {
	var seeded string
	err := db.QueryRow(`SELECT value FROM diary_meta WHERE key = 'seeded_tags'`).Scan(&seeded)
	if err == nil && seeded == "1" {
		return
	}
	defaults := []struct {
		name  string
		icon  string
		color string
	}{
		{"生活", "🌿", "#10b981"},
		{"思考", "💡", "#f59e0b"},
		{"工作", "💼", "#3b82f6"},
		{"运动", "🏃", "#ef4444"},
		{"读书", "📚", "#8b5cf6"},
		{"旅行", "✈️", "#06b6d4"},
	}
	now := time.Now().UnixMilli()
	for i, d := range defaults {
		db.Exec(
			`INSERT OR IGNORE INTO diary_tags(name, icon, color, sort_order, created_at) VALUES(?,?,?,?,?)`,
			d.name, d.icon, d.color, i+1, now,
		)
	}
	db.Exec(`INSERT OR REPLACE INTO diary_meta(key, value) VALUES('seeded_tags', '1')`)
}

var (
	reDiaryUnsafeBlocks = []*regexp.Regexp{
		regexp.MustCompile(`(?is)<\s*script[^>]*>.*?<\s*/\s*script\s*>`),
		regexp.MustCompile(`(?is)<\s*style[^>]*>.*?<\s*/\s*style\s*>`),
		regexp.MustCompile(`(?is)<\s*iframe[^>]*>.*?<\s*/\s*iframe\s*>`),
		regexp.MustCompile(`(?is)<\s*object[^>]*>.*?<\s*/\s*object\s*>`),
		regexp.MustCompile(`(?is)<\s*embed[^>]*>.*?<\s*/\s*embed\s*>`),
		regexp.MustCompile(`(?is)<\s*noscript[^>]*>.*?<\s*/\s*noscript\s*>`),
	}
	reDiaryUnsafeTags = regexp.MustCompile(`(?is)<\s*/?\s*(script|style|iframe|object|embed|noscript|link|meta)[^>]*>`)
	reDiaryEventAttr  = regexp.MustCompile(`(?i)\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)`)
	reDiaryJSURL      = regexp.MustCompile(`(?i)(href|src)\s*=\s*["']?\s*(?:javascript|vbscript|data)\s*:[^"'\s>]*["']?`)
	reDiaryBRTag      = regexp.MustCompile(`(?i)<\s*br\s*/?\s*>`)
	reDiaryBlockEnd   = regexp.MustCompile(`(?i)</\s*(div|p|li|blockquote|h[1-6]|tr)\s*>`)
	reDiaryStripTag   = regexp.MustCompile(`<[^>]+>`)
)

// sanitizeDiaryHTML 服务端兜底清理危险标签和脚本属性（前端还会做白名单 DOM 清洗）。
func sanitizeDiaryHTML(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	for _, re := range reDiaryUnsafeBlocks {
		s = re.ReplaceAllString(s, "")
	}
	s = reDiaryUnsafeTags.ReplaceAllString(s, "")
	s = reDiaryEventAttr.ReplaceAllString(s, "")
	s = reDiaryJSURL.ReplaceAllString(s, "")
	return strings.TrimSpace(s)
}

// plainTextFromHTML 当仅提交 content_html 时提取纯文本用于字数统计、搜索与摘要。
func plainTextFromHTML(raw string) string {
	s := reDiaryBRTag.ReplaceAllString(raw, "\n")
	s = reDiaryBlockEnd.ReplaceAllString(s, "\n")
	s = reDiaryStripTag.ReplaceAllString(s, "")
	s = html.UnescapeString(s)
	s = strings.ReplaceAll(s, "\u00a0", " ")
	s = strings.ReplaceAll(s, "\u200b", "")
	return strings.TrimRight(s, " \t\r\n")
}

// countWords 计算有效字数（忽略空白字符）。
func countWords(s string) int {
	n := 0
	for _, r := range s {
		if !unicode.IsSpace(r) {
			n++
		}
	}
	return n
}

func parseJSONStringSlice(raw string) []string {
	var out []string
	if strings.TrimSpace(raw) == "" {
		return []string{}
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil || out == nil {
		return []string{}
	}
	return out
}

func cleanStringSlice(in []string) []string {
	seen := make(map[string]bool, len(in))
	out := make([]string, 0, len(in))
	for _, item := range in {
		s := strings.TrimSpace(item)
		if s == "" || seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	return out
}

func ensureTagsExist(db *sql.DB, tags []string) {
	now := time.Now().UnixMilli()
	for _, name := range tags {
		if name == "" {
			continue
		}
		db.Exec(
			`INSERT OR IGNORE INTO diary_tags(name, color, icon, sort_order, created_at) VALUES(?, '#10b981', '🏷️', 0, ?)`,
			name, now,
		)
	}
}

func parseAttachmentsJSON(raw string) []Attachment {
	var out []Attachment
	if strings.TrimSpace(raw) == "" {
		return []Attachment{}
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil || out == nil {
		return []Attachment{}
	}
	return out
}

func cleanAttachments(in []Attachment) []Attachment {
	seen := make(map[string]bool, len(in))
	out := make([]Attachment, 0, len(in))
	for _, item := range in {
		p := filepath.ToSlash(strings.TrimPrefix(strings.TrimSpace(item.Path), "/"))
		if p == "" || seen[p] {
			continue
		}
		seen[p] = true
		name := strings.TrimSpace(item.Name)
		if name == "" {
			name = filepath.Base(p)
		}
		kind := strings.TrimSpace(item.Kind)
		if kind != "audio" && kind != "file" {
			if allowedAudioExts[strings.ToLower(filepath.Ext(name))] || allowedAudioExts[strings.ToLower(filepath.Ext(p))] {
				kind = "audio"
			} else {
				kind = "file"
			}
		}
		out = append(out, Attachment{
			Path: p,
			Name: name,
			Size: item.Size,
			Kind: kind,
		})
	}
	return out
}

func scanEntry(scanner interface {
	Scan(dest ...any) error
}) (Entry, error) {
	var e Entry
	var tagsRaw, imagesRaw, attachRaw string
	var fav, pinned int
	err := scanner.Scan(
		&e.ID, &e.DiaryDate, &e.Title, &e.Content, &e.ContentHTML,
		&e.Mood, &e.Weather, &e.Location,
		&tagsRaw, &imagesRaw, &attachRaw, &fav, &pinned,
		&e.WordCount, &e.CreatedAt, &e.UpdatedAt,
	)
	if err != nil {
		return e, err
	}
	e.Tags = parseJSONStringSlice(tagsRaw)
	e.Images = parseJSONStringSlice(imagesRaw)
	e.Attachments = parseAttachmentsJSON(attachRaw)
	e.IsFavorite = fav != 0
	e.IsPinned = pinned != 0
	return e, nil
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

// ===================== 日记 CRUD =====================

func entriesHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			listEntries(w, r, db)
		case http.MethodPost:
			createEntry(w, r, db)
		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

func listEntries(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	mood := strings.TrimSpace(r.URL.Query().Get("mood"))
	tag := strings.TrimSpace(r.URL.Query().Get("tag"))
	month := strings.TrimSpace(r.URL.Query().Get("month"))
	date := strings.TrimSpace(r.URL.Query().Get("date"))
	favOnly := r.URL.Query().Get("favorite") == "1"

	where := []string{"1=1"}
	args := []any{}

	if mood != "" {
		where = append(where, "mood = ?")
		args = append(args, mood)
	}
	if date != "" {
		where = append(where, "diary_date = ?")
		args = append(args, date)
	} else if month != "" {
		where = append(where, "diary_date LIKE ?")
		args = append(args, month+"%")
	}
	if favOnly {
		where = append(where, "is_favorite = 1")
	}
	if q != "" {
		like := "%" + q + "%"
		where = append(where, "(title LIKE ? OR content LIKE ? OR location LIKE ? OR tags LIKE ?)")
		args = append(args, like, like, like, like)
	}

	query := `SELECT id, diary_date, title, content, content_html, mood, weather, location, tags, images, attachments,
	                 is_favorite, is_pinned, word_count, created_at, updated_at
	          FROM diaries
	          WHERE ` + strings.Join(where, " AND ") + `
	          ORDER BY is_pinned DESC, diary_date DESC, created_at DESC`

	rows, err := db.Query(query, args...)
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	defer rows.Close()

	list := make([]Entry, 0)
	for rows.Next() {
		e, err := scanEntry(rows)
		if err != nil {
			continue
		}
		if tag != "" {
			matched := false
			for _, t := range e.Tags {
				if t == tag {
					matched = true
					break
				}
			}
			if !matched {
				continue
			}
		}
		list = append(list, e)
	}

	// 可选分页
	offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if offset > 0 {
		if offset >= len(list) {
			list = []Entry{}
		} else {
			list = list[offset:]
		}
	}
	if limit > 0 && limit < len(list) {
		list = list[:limit]
	}

	util.WriteJSON(w, 200, list)
}

type entryPayload struct {
	DiaryDate   string       `json:"diary_date"`
	Title       string       `json:"title"`
	Content     string       `json:"content"`
	ContentHTML string       `json:"content_html"`
	Mood        string       `json:"mood"`
	Weather     string       `json:"weather"`
	Location    string       `json:"location"`
	Tags        []string     `json:"tags"`
	Images      []string     `json:"images"`
	Attachments []Attachment `json:"attachments"`
	IsFavorite  bool         `json:"is_favorite"`
	IsPinned    bool         `json:"is_pinned"`
}

func createEntry(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	var p entryPayload
	if err := util.DecodeJSON(r, &p); err != nil {
		util.WriteJSON(w, 400, map[string]string{"error": "invalid json: " + err.Error()})
		return
	}
	p.DiaryDate = strings.TrimSpace(p.DiaryDate)
	if p.DiaryDate == "" {
		p.DiaryDate = time.Now().Format("2006-01-02")
	}
	p.Title = strings.TrimSpace(p.Title)
	p.ContentHTML = sanitizeDiaryHTML(p.ContentHTML)
	p.Content = strings.TrimRight(p.Content, " \t\r\n")
	if p.Content == "" && p.ContentHTML != "" {
		p.Content = plainTextFromHTML(p.ContentHTML)
	}
	p.Mood = strings.TrimSpace(p.Mood)
	p.Weather = strings.TrimSpace(p.Weather)
	p.Location = strings.TrimSpace(p.Location)
	p.Tags = cleanStringSlice(p.Tags)
	p.Images = cleanStringSlice(p.Images)
	p.Attachments = cleanAttachments(p.Attachments)

	if p.Title == "" && p.Content == "" && p.ContentHTML == "" && len(p.Images) == 0 && len(p.Attachments) == 0 {
		util.WriteJSON(w, 400, map[string]string{"error": "标题、正文、图片或附件至少填写一项"})
		return
	}

	tagsJSON, _ := json.Marshal(p.Tags)
	imagesJSON, _ := json.Marshal(p.Images)
	attachJSON, _ := json.Marshal(p.Attachments)
	wc := countWords(p.Title) + countWords(p.Content)
	now := time.Now().UnixMilli()

	res, err := db.Exec(
		`INSERT INTO diaries(diary_date, title, content, content_html, mood, weather, location, tags, images, attachments,
		                     is_favorite, is_pinned, word_count, created_at, updated_at)
		 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		p.DiaryDate, p.Title, p.Content, p.ContentHTML, p.Mood, p.Weather, p.Location,
		string(tagsJSON), string(imagesJSON), string(attachJSON),
		boolToInt(p.IsFavorite), boolToInt(p.IsPinned), wc, now, now,
	)
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	id, _ := res.LastInsertId()
	ensureTagsExist(db, p.Tags)

	entry, err := getEntryByID(db, id)
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	util.WriteJSON(w, 201, entry)
}

func getEntryByID(db *sql.DB, id int64) (Entry, error) {
	row := db.QueryRow(
		`SELECT id, diary_date, title, content, content_html, mood, weather, location, tags, images, attachments,
		        is_favorite, is_pinned, word_count, created_at, updated_at
		 FROM diaries WHERE id = ?`, id,
	)
	return scanEntry(row)
}

func entryOneHandler(db *sql.DB, storageRoot string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		idStr := strings.TrimPrefix(r.URL.Path, "/api/diary/entries/")
		idStr = strings.TrimSuffix(idStr, "/")
		id, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil || id <= 0 {
			util.WriteJSON(w, 400, map[string]string{"error": "invalid entry id"})
			return
		}

		switch r.Method {
		case http.MethodGet:
			e, err := getEntryByID(db, id)
			if err == sql.ErrNoRows {
				util.WriteJSON(w, 404, map[string]string{"error": "not found"})
				return
			}
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			util.WriteJSON(w, 200, e)

		case http.MethodPut:
			oldEntry, err := getEntryByID(db, id)
			if err == sql.ErrNoRows {
				util.WriteJSON(w, 404, map[string]string{"error": "not found"})
				return
			}
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}

			var p entryPayload
			if err := util.DecodeJSON(r, &p); err != nil {
				util.WriteJSON(w, 400, map[string]string{"error": "invalid json: " + err.Error()})
				return
			}
			p.DiaryDate = strings.TrimSpace(p.DiaryDate)
			if p.DiaryDate == "" {
				p.DiaryDate = oldEntry.DiaryDate
			}
			p.Title = strings.TrimSpace(p.Title)
			p.ContentHTML = sanitizeDiaryHTML(p.ContentHTML)
			p.Content = strings.TrimRight(p.Content, " \t\r\n")
			if p.Content == "" && p.ContentHTML != "" {
				p.Content = plainTextFromHTML(p.ContentHTML)
			}
			p.Mood = strings.TrimSpace(p.Mood)
			p.Weather = strings.TrimSpace(p.Weather)
			p.Location = strings.TrimSpace(p.Location)
			p.Tags = cleanStringSlice(p.Tags)
			p.Images = cleanStringSlice(p.Images)
			p.Attachments = cleanAttachments(p.Attachments)

			if p.Title == "" && p.Content == "" && p.ContentHTML == "" && len(p.Images) == 0 && len(p.Attachments) == 0 {
				util.WriteJSON(w, 400, map[string]string{"error": "标题、正文、图片或附件至少填写一项"})
				return
			}

			tagsJSON, _ := json.Marshal(p.Tags)
			imagesJSON, _ := json.Marshal(p.Images)
			attachJSON, _ := json.Marshal(p.Attachments)
			wc := countWords(p.Title) + countWords(p.Content)
			now := time.Now().UnixMilli()

			_, err = db.Exec(
				`UPDATE diaries
				 SET diary_date=?, title=?, content=?, content_html=?, mood=?, weather=?, location=?,
				     tags=?, images=?, attachments=?, is_favorite=?, is_pinned=?, word_count=?, updated_at=?
				 WHERE id=?`,
				p.DiaryDate, p.Title, p.Content, p.ContentHTML, p.Mood, p.Weather, p.Location,
				string(tagsJSON), string(imagesJSON), string(attachJSON),
				boolToInt(p.IsFavorite), boolToInt(p.IsPinned), wc, now, id,
			)
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			ensureTagsExist(db, p.Tags)

			// 清理不再引用的旧图片与旧附件
			cleanupRemovedImages(db, storageRoot, oldEntry.Images, p.Images)
			cleanupRemovedAttachments(db, storageRoot, oldEntry.Attachments, p.Attachments)

			updated, _ := getEntryByID(db, id)
			util.WriteJSON(w, 200, updated)

		case http.MethodPatch:
			existing, err := getEntryByID(db, id)
			if err == sql.ErrNoRows {
				util.WriteJSON(w, 404, map[string]string{"error": "not found"})
				return
			}
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			var patch struct {
				IsFavorite *bool `json:"is_favorite"`
				IsPinned   *bool `json:"is_pinned"`
			}
			if err := util.DecodeJSON(r, &patch); err != nil {
				util.WriteJSON(w, 400, map[string]string{"error": "invalid json: " + err.Error()})
				return
			}
			fav := existing.IsFavorite
			pinned := existing.IsPinned
			if patch.IsFavorite != nil {
				fav = *patch.IsFavorite
			}
			if patch.IsPinned != nil {
				pinned = *patch.IsPinned
			}
			now := time.Now().UnixMilli()
			if _, err := db.Exec(
				`UPDATE diaries SET is_favorite=?, is_pinned=?, updated_at=? WHERE id=?`,
				boolToInt(fav), boolToInt(pinned), now, id,
			); err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			updated, _ := getEntryByID(db, id)
			util.WriteJSON(w, 200, updated)

		case http.MethodDelete:
			oldEntry, err := getEntryByID(db, id)
			if err == sql.ErrNoRows {
				util.WriteJSON(w, 404, map[string]string{"error": "not found"})
				return
			}
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			if _, err := db.Exec(`DELETE FROM diaries WHERE id = ?`, id); err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			cleanupRemovedImages(db, storageRoot, oldEntry.Images, nil)
			cleanupRemovedAttachments(db, storageRoot, oldEntry.Attachments, nil)
			util.WriteJSON(w, 200, map[string]any{"ok": true, "id": id})

		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

// cleanupRemovedImages 安全删除只属于 diary/media 且不再被任何日记引用的图片文件。
func cleanupRemovedImages(db *sql.DB, storageRoot string, oldImgs, newImgs []string) {
	if len(oldImgs) == 0 {
		return
	}
	keep := make(map[string]bool, len(newImgs))
	for _, p := range newImgs {
		keep[p] = true
	}
	baseDir := filepath.Clean(filepath.Join(storageRoot, filepath.FromSlash(mediaRelDir)))

	for _, p := range oldImgs {
		if keep[p] {
			continue
		}
		norm := filepath.ToSlash(strings.TrimPrefix(strings.TrimSpace(p), "/"))
		if !strings.HasPrefix(norm, mediaRelDir+"/") {
			continue
		}
		// 检查是否还有其它日记引用该图片
		var cnt int
		_ = db.QueryRow(`SELECT COUNT(*) FROM diaries WHERE images LIKE ?`, "%"+norm+"%").Scan(&cnt)
		if cnt > 0 {
			continue
		}
		abs := filepath.Clean(filepath.Join(storageRoot, filepath.FromSlash(norm)))
		rel, err := filepath.Rel(baseDir, abs)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			continue
		}
		if err := os.Remove(abs); err != nil && !os.IsNotExist(err) {
			log.Printf("[diary] 清理图片失败 %s: %v", abs, err)
		}
	}
}

// cleanupRemovedAttachments 安全删除只属于 diary/attachments 且不再被任何日记引用的附件。
func cleanupRemovedAttachments(db *sql.DB, storageRoot string, oldAtts, newAtts []Attachment) {
	if len(oldAtts) == 0 {
		return
	}
	keep := make(map[string]bool, len(newAtts))
	for _, a := range newAtts {
		keep[a.Path] = true
	}
	baseDir := filepath.Clean(filepath.Join(storageRoot, filepath.FromSlash(attachmentRelDir)))

	for _, a := range oldAtts {
		if keep[a.Path] {
			continue
		}
		norm := filepath.ToSlash(strings.TrimPrefix(strings.TrimSpace(a.Path), "/"))
		if !strings.HasPrefix(norm, attachmentRelDir+"/") {
			continue
		}
		var cnt int
		_ = db.QueryRow(`SELECT COUNT(*) FROM diaries WHERE attachments LIKE ?`, "%"+norm+"%").Scan(&cnt)
		if cnt > 0 {
			continue
		}
		abs := filepath.Clean(filepath.Join(storageRoot, filepath.FromSlash(norm)))
		rel, err := filepath.Rel(baseDir, abs)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			continue
		}
		if err := os.Remove(abs); err != nil && !os.IsNotExist(err) {
			log.Printf("[diary] 清理附件失败 %s: %v", abs, err)
		}
	}
}

// ===================== 媒体上传 =====================

var fileNameSanitizer = strings.NewReplacer(
	`\`, "_", `/`, "_", `:`, "_", `*`, "_", `?`, "_",
	`"`, "_", `<`, "_", `>`, "_", `|`, "_", " ", "_",
)

func mediaUploadHandler(storageRoot string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", 405)
			return
		}
		if err := r.ParseMultipartForm(32 << 20); err != nil {
			util.WriteJSON(w, 400, map[string]string{"error": "parse multipart: " + err.Error()})
			return
		}
		dir := filepath.Join(storageRoot, filepath.FromSlash(mediaRelDir))
		if err := os.MkdirAll(dir, 0o755); err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}

		headers := r.MultipartForm.File["file"]
		if len(headers) == 0 {
			headers = r.MultipartForm.File["files"]
		}
		if len(headers) == 0 {
			util.WriteJSON(w, 400, map[string]string{"error": "missing uploaded file"})
			return
		}

		type uploaded struct {
			Path string `json:"path"`
			Name string `json:"name"`
			Size int64  `json:"size"`
		}
		results := make([]uploaded, 0, len(headers))

		for idx, fh := range headers {
			ext := strings.ToLower(filepath.Ext(fh.Filename))
			if ext == "" {
				ext = ".jpg"
			}
			if !allowedImageExts[ext] {
				util.WriteJSON(w, 400, map[string]string{"error": "不支持的图片格式: " + ext})
				return
			}
			base := strings.TrimSuffix(fileNameSanitizer.Replace(filepath.Base(fh.Filename)), filepath.Ext(fh.Filename))
			if base == "" {
				base = "img"
			}
			if len([]rune(base)) > 32 {
				base = string([]rune(base)[:32])
			}
			name := fmt.Sprintf("%s_%d_%d%s", base, time.Now().UnixNano(), idx, ext)
			dstPath := filepath.Join(dir, name)

			src, err := fh.Open()
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			dst, err := os.Create(dstPath)
			if err != nil {
				src.Close()
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			n, copyErr := io.Copy(dst, src)
			src.Close()
			closeErr := dst.Close()
			if copyErr != nil || closeErr != nil {
				os.Remove(dstPath)
				util.WriteJSON(w, 500, map[string]string{"error": "save file failed"})
				return
			}

			results = append(results, uploaded{
				Path: filepath.ToSlash(filepath.Join(mediaRelDir, name)),
				Name: fh.Filename,
				Size: n,
			})
		}

		util.WriteJSON(w, 200, results)
	}
}

func attachmentUploadHandler(storageRoot string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", 405)
			return
		}
		if err := r.ParseMultipartForm(128 << 20); err != nil {
			util.WriteJSON(w, 400, map[string]string{"error": "parse multipart: " + err.Error()})
			return
		}
		dir := filepath.Join(storageRoot, filepath.FromSlash(attachmentRelDir))
		if err := os.MkdirAll(dir, 0o755); err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}

		headers := r.MultipartForm.File["file"]
		if len(headers) == 0 {
			headers = r.MultipartForm.File["files"]
		}
		if len(headers) == 0 {
			util.WriteJSON(w, 400, map[string]string{"error": "missing uploaded file"})
			return
		}

		results := make([]Attachment, 0, len(headers))
		for idx, fh := range headers {
			origName := filepath.Base(fh.Filename)
			ext := strings.ToLower(filepath.Ext(origName))
			if !allowedAttachmentExts[ext] {
				util.WriteJSON(w, 400, map[string]string{"error": "不支持的附件格式: " + ext})
				return
			}
			base := strings.TrimSuffix(fileNameSanitizer.Replace(origName), filepath.Ext(origName))
			if base == "" {
				base = "file"
			}
			if len([]rune(base)) > 36 {
				base = string([]rune(base)[:36])
			}
			name := fmt.Sprintf("%s_%d_%d%s", base, time.Now().UnixNano(), idx, ext)
			dstPath := filepath.Join(dir, name)

			src, err := fh.Open()
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			dst, err := os.Create(dstPath)
			if err != nil {
				src.Close()
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			n, copyErr := io.Copy(dst, src)
			src.Close()
			closeErr := dst.Close()
			if copyErr != nil || closeErr != nil {
				os.Remove(dstPath)
				util.WriteJSON(w, 500, map[string]string{"error": "save attachment failed"})
				return
			}

			kind := "file"
			if allowedAudioExts[ext] {
				kind = "audio"
			}
			results = append(results, Attachment{
				Path: filepath.ToSlash(filepath.Join(attachmentRelDir, name)),
				Name: origName,
				Size: n,
				Kind: kind,
			})
		}

		util.WriteJSON(w, 200, results)
	}
}

// ===================== 标签 CRUD =====================

func countTagUsage(db *sql.DB) map[string]int {
	counts := map[string]int{}
	rows, err := db.Query(`SELECT tags FROM diaries`)
	if err != nil {
		return counts
	}
	defer rows.Close()
	for rows.Next() {
		var raw string
		if err := rows.Scan(&raw); err == nil {
			for _, t := range parseJSONStringSlice(raw) {
				counts[t]++
			}
		}
	}
	return counts
}

func tagsHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			usage := countTagUsage(db)
			rows, err := db.Query(`SELECT id, name, color, icon, sort_order, created_at FROM diary_tags ORDER BY sort_order ASC, id ASC`)
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			defer rows.Close()
			list := make([]Tag, 0)
			for rows.Next() {
				var t Tag
				if err := rows.Scan(&t.ID, &t.Name, &t.Color, &t.Icon, &t.SortOrder, &t.CreatedAt); err == nil {
					t.Count = usage[t.Name]
					list = append(list, t)
				}
			}
			util.WriteJSON(w, 200, list)

		case http.MethodPost:
			var p struct {
				Name  string `json:"name"`
				Color string `json:"color"`
				Icon  string `json:"icon"`
			}
			if err := util.DecodeJSON(r, &p); err != nil {
				util.WriteJSON(w, 400, map[string]string{"error": "invalid json"})
				return
			}
			p.Name = strings.TrimSpace(p.Name)
			if p.Name == "" {
				util.WriteJSON(w, 400, map[string]string{"error": "标签名称不能为空"})
				return
			}
			if strings.TrimSpace(p.Color) == "" {
				p.Color = "#10b981"
			}
			if strings.TrimSpace(p.Icon) == "" {
				p.Icon = "🏷️"
			}
			now := time.Now().UnixMilli()
			res, err := db.Exec(
				`INSERT INTO diary_tags(name, color, icon, sort_order, created_at) VALUES(?,?,?,0,?)`,
				p.Name, p.Color, p.Icon, now,
			)
			if err != nil {
				if strings.Contains(strings.ToLower(err.Error()), "unique") {
					util.WriteJSON(w, 409, map[string]string{"error": "标签已存在"})
					return
				}
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			id, _ := res.LastInsertId()
			util.WriteJSON(w, 201, Tag{
				ID:        id,
				Name:      p.Name,
				Color:     p.Color,
				Icon:      p.Icon,
				CreatedAt: now,
			})

		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

func tagOneHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		idStr := strings.TrimPrefix(r.URL.Path, "/api/diary/tags/")
		idStr = strings.TrimSuffix(idStr, "/")
		id, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil || id <= 0 {
			util.WriteJSON(w, 400, map[string]string{"error": "invalid tag id"})
			return
		}

		var old Tag
		err = db.QueryRow(`SELECT id, name, color, icon, sort_order, created_at FROM diary_tags WHERE id = ?`, id).
			Scan(&old.ID, &old.Name, &old.Color, &old.Icon, &old.SortOrder, &old.CreatedAt)
		if err == sql.ErrNoRows {
			util.WriteJSON(w, 404, map[string]string{"error": "tag not found"})
			return
		}
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}

		switch r.Method {
		case http.MethodPut:
			var p struct {
				Name  string `json:"name"`
				Color string `json:"color"`
				Icon  string `json:"icon"`
			}
			if err := util.DecodeJSON(r, &p); err != nil {
				util.WriteJSON(w, 400, map[string]string{"error": "invalid json"})
				return
			}
			p.Name = strings.TrimSpace(p.Name)
			if p.Name == "" {
				util.WriteJSON(w, 400, map[string]string{"error": "标签名称不能为空"})
				return
			}
			if strings.TrimSpace(p.Color) == "" {
				p.Color = old.Color
			}
			if strings.TrimSpace(p.Icon) == "" {
				p.Icon = old.Icon
			}
			_, err := db.Exec(`UPDATE diary_tags SET name=?, color=?, icon=? WHERE id=?`, p.Name, p.Color, p.Icon, id)
			if err != nil {
				if strings.Contains(strings.ToLower(err.Error()), "unique") {
					util.WriteJSON(w, 409, map[string]string{"error": "标签名称已存在"})
					return
				}
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			if p.Name != old.Name {
				renameTagInDiaries(db, old.Name, p.Name)
			}
			old.Name = p.Name
			old.Color = p.Color
			old.Icon = p.Icon
			util.WriteJSON(w, 200, old)

		case http.MethodDelete:
			if _, err := db.Exec(`DELETE FROM diary_tags WHERE id = ?`, id); err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			removeTagFromDiaries(db, old.Name)
			util.WriteJSON(w, 200, map[string]any{"ok": true, "id": id})

		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

func renameTagInDiaries(db *sql.DB, oldName, newName string) {
	rows, err := db.Query(`SELECT id, tags FROM diaries WHERE tags LIKE ?`, "%"+oldName+"%")
	if err != nil {
		return
	}
	type pair struct {
		id   int64
		tags []string
	}
	var updates []pair
	for rows.Next() {
		var id int64
		var raw string
		if err := rows.Scan(&id, &raw); err == nil {
			tags := parseJSONStringSlice(raw)
			changed := false
			for i, t := range tags {
				if t == oldName {
					tags[i] = newName
					changed = true
				}
			}
			if changed {
				updates = append(updates, pair{id: id, tags: cleanStringSlice(tags)})
			}
		}
	}
	rows.Close()
	for _, u := range updates {
		b, _ := json.Marshal(u.tags)
		db.Exec(`UPDATE diaries SET tags = ? WHERE id = ?`, string(b), u.id)
	}
}

func removeTagFromDiaries(db *sql.DB, name string) {
	rows, err := db.Query(`SELECT id, tags FROM diaries WHERE tags LIKE ?`, "%"+name+"%")
	if err != nil {
		return
	}
	type pair struct {
		id   int64
		tags []string
	}
	var updates []pair
	for rows.Next() {
		var id int64
		var raw string
		if err := rows.Scan(&id, &raw); err == nil {
			tags := parseJSONStringSlice(raw)
			filtered := make([]string, 0, len(tags))
			changed := false
			for _, t := range tags {
				if t == name {
					changed = true
					continue
				}
				filtered = append(filtered, t)
			}
			if changed {
				updates = append(updates, pair{id: id, tags: filtered})
			}
		}
	}
	rows.Close()
	for _, u := range updates {
		b, _ := json.Marshal(u.tags)
		db.Exec(`UPDATE diaries SET tags = ? WHERE id = ?`, string(b), u.id)
	}
}

// ===================== 统计与导出 =====================

func statsHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", 405)
			return
		}
		rows, err := db.Query(
			`SELECT id, diary_date, title, content, content_html, mood, weather, location, tags, images, attachments,
			        is_favorite, is_pinned, word_count, created_at, updated_at
			 FROM diaries ORDER BY diary_date DESC, created_at DESC`,
		)
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		defer rows.Close()

		now := time.Now()
		todayStr := now.Format("2006-01-02")
		thisMonth := now.Format("2006-01")
		todayMD := now.Format("-01-02")
		thisYear := now.Format("2006")

		totalEntries := 0
		totalWords := 0
		favCount := 0
		thisMonthCount := 0
		thisMonthWords := 0
		dateSet := map[string]bool{}
		moodCounts := map[string]int{}
		tagCounts := map[string]int{}
		monthEntries := map[string]int{}
		monthWords := map[string]int{}
		weekdayCounts := make([]int, 7) // 0=周一 .. 6=周日
		onThisDay := make([]Entry, 0)

		for rows.Next() {
			e, err := scanEntry(rows)
			if err != nil {
				continue
			}
			totalEntries++
			totalWords += e.WordCount
			if e.IsFavorite {
				favCount++
			}
			if len(e.DiaryDate) >= 10 {
				d10 := e.DiaryDate[:10]
				dateSet[d10] = true
				m7 := d10[:7]
				monthEntries[m7]++
				monthWords[m7] += e.WordCount
				if m7 == thisMonth {
					thisMonthCount++
					thisMonthWords += e.WordCount
				}
				if t, err := time.Parse("2006-01-02", d10); err == nil {
					wd := (int(t.Weekday()) + 6) % 7 // Mon=0 .. Sun=6
					weekdayCounts[wd]++
				}
				if strings.HasSuffix(d10, todayMD) && !strings.HasPrefix(d10, thisYear) {
					onThisDay = append(onThisDay, e)
				}
			}
			if e.Mood != "" {
				moodCounts[e.Mood]++
			}
			for _, t := range e.Tags {
				tagCounts[t]++
			}
		}

		// 计算连续写作天数（当前连续 & 最长连续）
		currentStreak, longestStreak := calcStreaks(dateSet, todayStr)

		// 近 12 个月趋势
		type monthPoint struct {
			Month string `json:"month"`
			Count int    `json:"count"`
			Words int    `json:"words"`
		}
		trend := make([]monthPoint, 0, 12)
		for i := 11; i >= 0; i-- {
			m := time.Date(now.Year(), now.Month()-time.Month(i), 1, 0, 0, 0, 0, now.Location()).Format("2006-01")
			trend = append(trend, monthPoint{
				Month: m,
				Count: monthEntries[m],
				Words: monthWords[m],
			})
		}

		type tagStat struct {
			Name  string `json:"name"`
			Count int    `json:"count"`
		}
		topTags := make([]tagStat, 0, len(tagCounts))
		for k, v := range tagCounts {
			topTags = append(topTags, tagStat{Name: k, Count: v})
		}
		sort.Slice(topTags, func(i, j int) bool {
			if topTags[i].Count != topTags[j].Count {
				return topTags[i].Count > topTags[j].Count
			}
			return topTags[i].Name < topTags[j].Name
		})

		util.WriteJSON(w, 200, map[string]any{
			"total_entries":    totalEntries,
			"total_words":      totalWords,
			"favorite_count":   favCount,
			"active_days":      len(dateSet),
			"current_streak":   currentStreak,
			"longest_streak":   longestStreak,
			"this_month_count": thisMonthCount,
			"this_month_words": thisMonthWords,
			"mood_counts":      moodCounts,
			"monthly_trend":    trend,
			"weekday_counts":   weekdayCounts,
			"top_tags":         topTags,
			"on_this_day":      onThisDay,
		})
	}
}

func calcStreaks(dateSet map[string]bool, todayStr string) (current int, longest int) {
	if len(dateSet) == 0 {
		return 0, 0
	}
	dates := make([]time.Time, 0, len(dateSet))
	for d := range dateSet {
		if t, err := time.Parse("2006-01-02", d); err == nil {
			dates = append(dates, t)
		}
	}
	sort.Slice(dates, func(i, j int) bool { return dates[i].Before(dates[j]) })

	run := 1
	longest = 1
	for i := 1; i < len(dates); i++ {
		diff := int(dates[i].Sub(dates[i-1]).Hours() / 24)
		if diff == 1 {
			run++
			if run > longest {
				longest = run
			}
		} else if diff > 1 {
			run = 1
		}
	}

	// 当前连续：从今天或昨天开始往前数
	today, err := time.Parse("2006-01-02", todayStr)
	if err != nil {
		return 0, longest
	}
	cursor := today
	if !dateSet[cursor.Format("2006-01-02")] {
		cursor = cursor.AddDate(0, 0, -1)
	}
	for dateSet[cursor.Format("2006-01-02")] {
		current++
		cursor = cursor.AddDate(0, 0, -1)
	}
	return current, longest
}

func exportHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", 405)
			return
		}
		format := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("format")))
		rows, err := db.Query(
			`SELECT id, diary_date, title, content, content_html, mood, weather, location, tags, images, attachments,
			        is_favorite, is_pinned, word_count, created_at, updated_at
			 FROM diaries ORDER BY diary_date DESC, created_at DESC`,
		)
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		defer rows.Close()

		entries := make([]Entry, 0)
		for rows.Next() {
			if e, err := scanEntry(rows); err == nil {
				entries = append(entries, e)
			}
		}

		stamp := time.Now().Format("20060102")
		if format == "md" || format == "markdown" {
			var sb strings.Builder
			sb.WriteString("# 我的日记导出\n\n")
			sb.WriteString(fmt.Sprintf("> 导出时间：%s · 共 %d 篇\n\n", time.Now().Format("2006-01-02 15:04"), len(entries)))
			for _, e := range entries {
				title := e.Title
				if title == "" {
					title = "无题"
				}
				sb.WriteString(fmt.Sprintf("## %s · %s\n\n", e.DiaryDate, title))
				meta := []string{}
				if e.Mood != "" {
					meta = append(meta, "心情："+e.Mood)
				}
				if e.Weather != "" {
					meta = append(meta, "天气："+e.Weather)
				}
				if e.Location != "" {
					meta = append(meta, "地点："+e.Location)
				}
				if len(e.Tags) > 0 {
					meta = append(meta, "标签："+strings.Join(e.Tags, " / "))
				}
				if len(meta) > 0 {
					sb.WriteString("*" + strings.Join(meta, " · ") + "*\n\n")
				}
				if e.Content != "" {
					sb.WriteString(e.Content + "\n\n")
				}
				if len(e.Attachments) > 0 {
					names := make([]string, 0, len(e.Attachments))
					for _, a := range e.Attachments {
						names = append(names, a.Name)
					}
					sb.WriteString("> 附件：" + strings.Join(names, "、") + "\n\n")
				}
				sb.WriteString("---\n\n")
			}
			w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
			w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="diary_%s.md"`, stamp))
			w.WriteHeader(200)
			w.Write([]byte(sb.String()))
			return
		}

		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="diary_%s.json"`, stamp))
		w.WriteHeader(200)
		enc := json.NewEncoder(w)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		enc.Encode(map[string]any{
			"exported_at": time.Now().Format(time.RFC3339),
			"count":       len(entries),
			"entries":     entries,
		})
	}
}
