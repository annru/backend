// Package library 提供网页端「📚 阅读与影音」大模块（含「阅读」与「影音」两个子模块）：
// 独立数据库 library.db，封面图保存在 storage/library/covers/，不与手机端产生同步冲突；
// 支持常规 CRUD、评分/标签/年度统计、JSON 备份导入导出、豆瓣 CSV/JSON 文件导入以及豆瓣公开 RSS 同步。
package library

import (
	"database/sql"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"homeserver/internal/util"
)

const coverRelDir = "library/covers"

var allowedImageExts = map[string]bool{
	".jpg": true, ".jpeg": true, ".png": true, ".gif": true,
	".webp": true, ".bmp": true, ".avif": true,
}

// Item 表示一条阅读或影音记录。
type Item struct {
	ID            int64    `json:"id"`
	Kind          string   `json:"kind"`           // "reading" | "watching"
	Subtype       string   `json:"subtype"`        // 书籍/电子书/网文... 或 电影/剧集/纪录片/动漫/综艺...
	Title         string   `json:"title"`          // 书名 / 片名
	OriginalTitle string   `json:"original_title"` // 原名 / 外文名
	Creator       string   `json:"creator"`        // 作者 / 导演
	Year          string   `json:"year"`           // 出版/上映年份
	Region        string   `json:"region"`         // 国家地区 / 出版社
	Status        string   `json:"status"`         // "done" | "doing" | "wish" | "dropped"
	Rating        float64  `json:"rating"`         // 0 ~ 5 星（支持半星）
	Progress      string   `json:"progress"`       // 进度（如 第3集 / 60%）
	Date          string   `json:"date"`           // 标记/观看/阅读日期 YYYY-MM-DD
	Tags          []string `json:"tags"`           // 标签
	Comment       string   `json:"comment"`        // 短评 / 感悟
	Notes         string   `json:"notes"`          // 详细笔记 / 书摘
	Cover         string   `json:"cover"`          // 封面路径或外部 URL
	Source        string   `json:"source"`         // "manual" | "douban"
	DoubanID      string   `json:"douban_id"`      // 豆瓣条目 ID（去重依据）
	DoubanURL     string   `json:"douban_url"`     // 豆瓣链接
	IsFavorite    bool     `json:"is_favorite"`    // 收藏/精选标记
	CreatedAt     int64    `json:"created_at"`     // Unix ms
	UpdatedAt     int64    `json:"updated_at"`     // Unix ms
}

// Stats 汇总某一子模块（reading / watching）的统计指标。
type Stats struct {
	Total         int            `json:"total"`
	Done          int            `json:"done"`
	Doing         int            `json:"doing"`
	Wish          int            `json:"wish"`
	Dropped       int            `json:"dropped"`
	RatedCount    int            `json:"rated_count"`
	AvgRating     float64        `json:"avg_rating"`
	FavoriteCount int            `json:"favorite_count"`
	ThisYearDone  int            `json:"this_year_done"`
	Years         []string       `json:"years"`
	Tags          []CountBucket  `json:"tags"`
	Subtypes      []CountBucket  `json:"subtypes"`
}

// CountBucket 用于标签/子分类频次统计。
type CountBucket struct {
	Name  string `json:"name"`
	Count int    `json:"count"`
}

// ExportPayload 本系统标准 JSON 备份格式。
type ExportPayload struct {
	Schema     string `json:"schema"`
	Version    int    `json:"version"`
	ExportedAt string `json:"exported_at"`
	Kind       string `json:"kind"`
	Count      int    `json:"count"`
	Items      []Item `json:"items"`
}

// Register 注册所有 /api/library/* 路由。
func Register(mux *http.ServeMux, db *sql.DB, storageRoot string) {
	InitSchema(db)
	coverDir := filepath.Join(storageRoot, filepath.FromSlash(coverRelDir))
	if err := os.MkdirAll(coverDir, 0o755); err != nil {
		log.Printf("[library] 创建封面目录失败: %v", err)
	}
	log.Println("  📚 阅读与影音模块已注册")

	mux.HandleFunc("/api/library/items", itemsHandler(db))
	mux.HandleFunc("/api/library/items/", itemOneHandler(db, storageRoot))
	mux.HandleFunc("/api/library/covers/upload", coverUploadHandler(storageRoot))
	mux.HandleFunc("/api/library/covers/fetch", coverFetchHandler(db, storageRoot))
	mux.HandleFunc("/api/library/export", exportHandler(db))
	mux.HandleFunc("/api/library/import", importHandler(db))
	mux.HandleFunc("/api/library/import/douban-rss", doubanRSSHandler(db))
	mux.HandleFunc("/api/library/template", templateHandler())
}

// InitSchema 幂等创建阅读与影音数据库表结构。
func InitSchema(db *sql.DB) {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS library_items (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			kind TEXT NOT NULL DEFAULT 'watching',
			subtype TEXT NOT NULL DEFAULT '',
			title TEXT NOT NULL,
			original_title TEXT NOT NULL DEFAULT '',
			creator TEXT NOT NULL DEFAULT '',
			year TEXT NOT NULL DEFAULT '',
			region TEXT NOT NULL DEFAULT '',
			status TEXT NOT NULL DEFAULT 'done',
			rating REAL NOT NULL DEFAULT 0,
			progress TEXT NOT NULL DEFAULT '',
			date TEXT NOT NULL DEFAULT '',
			tags TEXT NOT NULL DEFAULT '[]',
			comment TEXT NOT NULL DEFAULT '',
			notes TEXT NOT NULL DEFAULT '',
			cover TEXT NOT NULL DEFAULT '',
			source TEXT NOT NULL DEFAULT 'manual',
			douban_id TEXT NOT NULL DEFAULT '',
			douban_url TEXT NOT NULL DEFAULT '',
			is_favorite INTEGER NOT NULL DEFAULT 0,
			created_at INTEGER NOT NULL DEFAULT 0,
			updated_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE INDEX IF NOT EXISTS idx_library_kind_date ON library_items(kind, date DESC, id DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_library_douban ON library_items(kind, douban_id)`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			panic("library init: " + err.Error())
		}
	}
}

func normalizeKind(k string) string {
	switch strings.ToLower(strings.TrimSpace(k)) {
	case "reading", "book", "books", "阅读", "书", "书籍", "图书":
		return "reading"
	case "watching", "movie", "movies", "video", "film", "tv", "影音", "电影", "影视", "观影":
		return "watching"
	default:
		return ""
	}
}

func defaultSubtype(kind string) string {
	if kind == "reading" {
		return "书籍"
	}
	return "电影"
}

func normalizeStatus(s string) string {
	v := strings.ToLower(strings.TrimSpace(s))
	switch {
	case v == "" || v == "done" || v == "collect" || v == "watched" || v == "read" ||
		strings.Contains(v, "看过") || strings.Contains(v, "读过") || strings.Contains(v, "已看") || strings.Contains(v, "已读") || strings.Contains(v, "完成"):
		return "done"
	case v == "doing" || v == "do" || v == "watching" || v == "reading" ||
		strings.Contains(v, "在看") || strings.Contains(v, "在读"):
		return "doing"
	case v == "wish" || v == "want" ||
		strings.Contains(v, "想看") || strings.Contains(v, "想读"):
		return "wish"
	case v == "dropped" || v == "drop" || strings.Contains(v, "弃"):
		return "dropped"
	default:
		return "done"
	}
}

func normalizeRating(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) || v <= 0 {
		return 0
	}
	// 兼容 10 分制（> 5 且 <= 10 自动折算为 5 星制）
	if v > 5 && v <= 10 {
		v = v / 2.0
	}
	if v > 5 {
		v = 5
	}
	return math.Round(v*2) / 2
}

func normalizeTags(raw []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(raw))
	for _, t := range raw {
		t = strings.TrimSpace(strings.TrimPrefix(t, "#"))
		if t != "" && !seen[t] {
			seen[t] = true
			out = append(out, t)
		}
	}
	return out
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func scanItem(sc interface{ Scan(...any) error }) (Item, error) {
	var it Item
	var tagsRaw string
	var fav int
	err := sc.Scan(
		&it.ID, &it.Kind, &it.Subtype, &it.Title, &it.OriginalTitle,
		&it.Creator, &it.Year, &it.Region, &it.Status, &it.Rating,
		&it.Progress, &it.Date, &tagsRaw, &it.Comment, &it.Notes,
		&it.Cover, &it.Source, &it.DoubanID, &it.DoubanURL, &fav,
		&it.CreatedAt, &it.UpdatedAt,
	)
	if err != nil {
		return it, err
	}
	_ = json.Unmarshal([]byte(tagsRaw), &it.Tags)
	if it.Tags == nil {
		it.Tags = []string{}
	}
	it.IsFavorite = fav != 0
	return it, nil
}

const selectCols = `id, kind, subtype, title, original_title, creator, year, region, status, rating,
	progress, date, tags, comment, notes, cover, source, douban_id, douban_url, is_favorite, created_at, updated_at`

func loadAllItems(db *sql.DB, kind string) ([]Item, error) {
	var (
		rows *sql.Rows
		err  error
	)
	if kind != "" {
		rows, err = db.Query(`SELECT `+selectCols+` FROM library_items WHERE kind = ? ORDER BY CASE WHEN date = '' THEN 1 ELSE 0 END, date DESC, id DESC`, kind)
	} else {
		rows, err = db.Query(`SELECT `+selectCols+` FROM library_items ORDER BY CASE WHEN date = '' THEN 1 ELSE 0 END, date DESC, id DESC`)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := make([]Item, 0)
	for rows.Next() {
		it, err := scanItem(rows)
		if err == nil {
			list = append(list, it)
		}
	}
	return list, nil
}

func computeStats(items []Item) Stats {
	curYear := time.Now().In(time.Local).Format("2006")
	st := Stats{
		Total: len(items),
		Years: []string{},
		Tags:  []CountBucket{},
		Subtypes: []CountBucket{},
	}
	var ratingSum float64
	yearSet := map[string]bool{}
	tagCount := map[string]int{}
	subCount := map[string]int{}

	for _, it := range items {
		switch it.Status {
		case "done":
			st.Done++
			if strings.HasPrefix(it.Date, curYear) {
				st.ThisYearDone++
			}
		case "doing":
			st.Doing++
		case "wish":
			st.Wish++
		case "dropped":
			st.Dropped++
		}
		if it.Rating > 0 {
			st.RatedCount++
			ratingSum += it.Rating
		}
		if it.IsFavorite {
			st.FavoriteCount++
		}
		if len(it.Date) >= 4 {
			yearSet[it.Date[:4]] = true
		}
		if it.Subtype != "" {
			subCount[it.Subtype]++
		}
		for _, t := range it.Tags {
			tagCount[t]++
		}
	}
	if st.RatedCount > 0 {
		st.AvgRating = math.Round((ratingSum/float64(st.RatedCount))*10) / 10
	}
	for y := range yearSet {
		st.Years = append(st.Years, y)
	}
	sort.Sort(sort.Reverse(sort.StringSlice(st.Years)))

	for k, c := range tagCount {
		st.Tags = append(st.Tags, CountBucket{Name: k, Count: c})
	}
	sort.Slice(st.Tags, func(i, j int) bool {
		if st.Tags[i].Count != st.Tags[j].Count {
			return st.Tags[i].Count > st.Tags[j].Count
		}
		return st.Tags[i].Name < st.Tags[j].Name
	})

	for k, c := range subCount {
		st.Subtypes = append(st.Subtypes, CountBucket{Name: k, Count: c})
	}
	sort.Slice(st.Subtypes, func(i, j int) bool {
		if st.Subtypes[i].Count != st.Subtypes[j].Count {
			return st.Subtypes[i].Count > st.Subtypes[j].Count
		}
		return st.Subtypes[i].Name < st.Subtypes[j].Name
	})
	return st
}

func itemsHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			kind := normalizeKind(r.URL.Query().Get("kind"))
			all, err := loadAllItems(db, kind)
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			stats := computeStats(all)

			statusFilter := strings.TrimSpace(r.URL.Query().Get("status"))
			subtypeFilter := strings.TrimSpace(r.URL.Query().Get("subtype"))
			yearFilter := strings.TrimSpace(r.URL.Query().Get("year"))
			tagFilter := strings.TrimSpace(r.URL.Query().Get("tag"))
			q := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
			favOnly := r.URL.Query().Get("favorite") == "1"
			sortBy := strings.TrimSpace(r.URL.Query().Get("sort"))

			filtered := make([]Item, 0, len(all))
			for _, it := range all {
				if statusFilter != "" && statusFilter != "all" && it.Status != statusFilter {
					continue
				}
				if subtypeFilter != "" && subtypeFilter != "all" && it.Subtype != subtypeFilter {
					continue
				}
				if yearFilter != "" && yearFilter != "all" && !strings.HasPrefix(it.Date, yearFilter) {
					continue
				}
				if favOnly && !it.IsFavorite {
					continue
				}
				if tagFilter != "" {
					found := false
					for _, t := range it.Tags {
						if t == tagFilter {
							found = true
							break
						}
					}
					if !found {
						continue
					}
				}
				if q != "" {
					hay := strings.ToLower(strings.Join([]string{
						it.Title, it.OriginalTitle, it.Creator, it.Region, it.Comment, it.Notes, strings.Join(it.Tags, " "),
					}, " "))
					if !strings.Contains(hay, q) {
						continue
					}
				}
				filtered = append(filtered, it)
			}

			switch sortBy {
			case "rating":
				sort.SliceStable(filtered, func(i, j int) bool {
					if filtered[i].Rating != filtered[j].Rating {
						return filtered[i].Rating > filtered[j].Rating
					}
					return filtered[i].Date > filtered[j].Date
				})
			case "created":
				sort.SliceStable(filtered, func(i, j int) bool {
					return filtered[i].CreatedAt > filtered[j].CreatedAt
				})
			}

			util.WriteJSON(w, 200, map[string]any{
				"items": filtered,
				"stats": stats,
			})

		case http.MethodPost:
			var body Item
			if err := util.DecodeJSON(r, &body); err != nil {
				util.WriteJSON(w, 400, map[string]string{"error": "请求 JSON 无效: " + err.Error()})
				return
			}
			body.Kind = normalizeKind(body.Kind)
			if body.Kind == "" {
				body.Kind = "watching"
			}
			body.Title = strings.TrimSpace(body.Title)
			if body.Title == "" {
				util.WriteJSON(w, 400, map[string]string{"error": "名称不能为空"})
				return
			}
			if strings.TrimSpace(body.Subtype) == "" {
				body.Subtype = defaultSubtype(body.Kind)
			}
			body.Status = normalizeStatus(body.Status)
			body.Rating = normalizeRating(body.Rating)
			body.Date = normalizeDateStr(body.Date)
			body.Tags = normalizeTags(body.Tags)
			if body.Source == "" {
				body.Source = "manual"
			}
			if body.DoubanURL != "" && body.DoubanID == "" {
				body.DoubanID = extractDoubanID(body.DoubanURL)
			}
			now := time.Now().UnixMilli()
			tagsJSON, _ := json.Marshal(body.Tags)

			res, err := db.Exec(`
				INSERT INTO library_items (
					kind, subtype, title, original_title, creator, year, region, status, rating,
					progress, date, tags, comment, notes, cover, source, douban_id, douban_url,
					is_favorite, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`,
				body.Kind, strings.TrimSpace(body.Subtype), body.Title, strings.TrimSpace(body.OriginalTitle),
				strings.TrimSpace(body.Creator), strings.TrimSpace(body.Year), strings.TrimSpace(body.Region),
				body.Status, body.Rating, strings.TrimSpace(body.Progress), body.Date, string(tagsJSON),
				strings.TrimSpace(body.Comment), strings.TrimSpace(body.Notes), strings.TrimSpace(body.Cover),
				body.Source, strings.TrimSpace(body.DoubanID), strings.TrimSpace(body.DoubanURL),
				boolToInt(body.IsFavorite), now, now,
			)
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			id, _ := res.LastInsertId()
			created, _ := loadOneItem(db, id)
			util.WriteJSON(w, 200, map[string]any{"item": created})

		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	}
}

func loadOneItem(db *sql.DB, id int64) (*Item, error) {
	row := db.QueryRow(`SELECT `+selectCols+` FROM library_items WHERE id = ?`, id)
	it, err := scanItem(row)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &it, nil
}

func itemOneHandler(db *sql.DB, storageRoot string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		idStr := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/library/items/"), "/")
		id, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil || id <= 0 {
			util.WriteJSON(w, 400, map[string]string{"error": "无效的条目 ID"})
			return
		}
		existing, err := loadOneItem(db, id)
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		if existing == nil {
			util.WriteJSON(w, 404, map[string]string{"error": "记录不存在"})
			return
		}

		switch r.Method {
		case http.MethodGet:
			util.WriteJSON(w, 200, map[string]any{"item": existing})

		case http.MethodPut:
			var body Item
			if err := util.DecodeJSON(r, &body); err != nil {
				util.WriteJSON(w, 400, map[string]string{"error": "请求 JSON 无效: " + err.Error()})
				return
			}
			kind := normalizeKind(body.Kind)
			if kind == "" {
				kind = existing.Kind
			}
			title := strings.TrimSpace(body.Title)
			if title == "" {
				util.WriteJSON(w, 400, map[string]string{"error": "名称不能为空"})
				return
			}
			subtype := strings.TrimSpace(body.Subtype)
			if subtype == "" {
				subtype = defaultSubtype(kind)
			}
			status := normalizeStatus(body.Status)
			rating := normalizeRating(body.Rating)
			date := normalizeDateStr(body.Date)
			tags := normalizeTags(body.Tags)
			tagsJSON, _ := json.Marshal(tags)
			doubanURL := strings.TrimSpace(body.DoubanURL)
			doubanID := strings.TrimSpace(body.DoubanID)
			if doubanURL != "" && doubanID == "" {
				doubanID = extractDoubanID(doubanURL)
			}
			now := time.Now().UnixMilli()

			_, err := db.Exec(`
				UPDATE library_items SET
					kind = ?, subtype = ?, title = ?, original_title = ?, creator = ?, year = ?, region = ?,
					status = ?, rating = ?, progress = ?, date = ?, tags = ?, comment = ?, notes = ?,
					cover = ?, douban_id = ?, douban_url = ?, is_favorite = ?, updated_at = ?
				WHERE id = ?
			`,
				kind, subtype, title, strings.TrimSpace(body.OriginalTitle),
				strings.TrimSpace(body.Creator), strings.TrimSpace(body.Year), strings.TrimSpace(body.Region),
				status, rating, strings.TrimSpace(body.Progress), date, string(tagsJSON),
				strings.TrimSpace(body.Comment), strings.TrimSpace(body.Notes),
				strings.TrimSpace(body.Cover), doubanID, doubanURL, boolToInt(body.IsFavorite), now, id,
			)
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			updated, _ := loadOneItem(db, id)
			util.WriteJSON(w, 200, map[string]any{"item": updated})

		case http.MethodDelete:
			if _, err := db.Exec(`DELETE FROM library_items WHERE id = ?`, id); err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			// 若是本地上传的封面文件且不再被其他记录引用，则清理磁盘文件
			if strings.HasPrefix(existing.Cover, coverRelDir+"/") {
				var cnt int
				_ = db.QueryRow(`SELECT COUNT(*) FROM library_items WHERE cover = ?`, existing.Cover).Scan(&cnt)
				if cnt == 0 {
					_ = os.Remove(filepath.Join(storageRoot, filepath.FromSlash(existing.Cover)))
				}
			}
			util.WriteJSON(w, 200, map[string]any{"deleted": id})

		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	}
}

func coverUploadHandler(storageRoot string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 12<<20)
		if err := r.ParseMultipartForm(12 << 20); err != nil {
			util.WriteJSON(w, 400, map[string]string{"error": "上传内容过大或格式无效"})
			return
		}
		file, header, err := r.FormFile("file")
		if err != nil {
			util.WriteJSON(w, 400, map[string]string{"error": "缺少 file 字段"})
			return
		}
		defer file.Close()

		ext := strings.ToLower(filepath.Ext(header.Filename))
		if !allowedImageExts[ext] {
			util.WriteJSON(w, 400, map[string]string{"error": "不支持的图片格式：" + ext})
			return
		}
		fname := fmt.Sprintf("cover_%d%s", time.Now().UnixNano(), ext)
		relPath := coverRelDir + "/" + fname
		fullPath := filepath.Join(storageRoot, filepath.FromSlash(relPath))
		if err := os.MkdirAll(filepath.Dir(fullPath), 0o755); err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		dst, err := os.Create(fullPath)
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		defer dst.Close()
		if _, err := io.Copy(dst, file); err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		util.WriteJSON(w, 200, map[string]string{"path": relPath})
	}
}

func exportHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		kind := normalizeKind(r.URL.Query().Get("kind"))
		items, err := loadAllItems(db, kind)
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		label := kind
		if label == "" {
			label = "all"
		}
		stamp := time.Now().In(time.Local).Format("20060102_150405")
		payload := ExportPayload{
			Schema:     "homeserver-library",
			Version:    1,
			ExportedAt: time.Now().In(time.Local).Format(time.RFC3339),
			Kind:       label,
			Count:      len(items),
			Items:      items,
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="library_%s_%s.json"`, label, stamp))
		w.WriteHeader(200)
		enc := json.NewEncoder(w)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		_ = enc.Encode(payload)
	}
}

func templateHandler() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		kind := normalizeKind(r.URL.Query().Get("kind"))
		if kind == "" {
			kind = "watching"
		}
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="douban_%s_template.csv"`, kind))
		w.WriteHeader(200)
		_, _ = w.Write([]byte{0xEF, 0xBB, 0xBF}) // UTF-8 BOM for Excel
		cw := csv.NewWriter(w)
		if kind == "reading" {
			_ = cw.Write([]string{"标题", "作者", "类型", "状态", "我的评分", "标记日期", "标签", "短评", "豆瓣链接", "封面"})
			_ = cw.Write([]string{"三体", "刘慈欣", "纸质书", "读过", "5", "2026-06-15", "科幻 经典", "宏大的宇宙史诗", "https://book.douban.com/subject/2567698/", ""})
		} else {
			_ = cw.Write([]string{"标题", "导演", "年份", "类型", "状态", "我的评分", "标记日期", "标签", "短评", "豆瓣链接", "封面"})
			_ = cw.Write([]string{"星际穿越", "克里斯托弗·诺兰", "2014", "电影", "看过", "5", "2026-08-20", "科幻 亲情", "配乐和视觉都太震撼了", "https://movie.douban.com/subject/1889243/", ""})
		}
		cw.Flush()
	}
}
