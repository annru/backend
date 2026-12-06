// Package topic 提供网页端专用的「专题管理」功能：
// 专题内以「引用本地文件路径」的方式管理照片/视频，不复制源文件，
// 与手机端无任何同步/恢复逻辑。
package topic

import (
	"database/sql"
	"encoding/json"
	"log"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	mediaURLPrefix = "/api/media/topic/"
)

var imageExts = map[string]bool{
	".jpg": true, ".jpeg": true, ".png": true, ".gif": true,
	".webp": true, ".bmp": true, ".heic": true, ".tif": true, ".tiff": true,
}

var videoExts = map[string]bool{
	".mp4": true, ".mov": true, ".m4v": true, ".webm": true, ".mkv": true,
	".avi": true, ".wmv": true, ".flv": true, ".ts": true, ".3gp": true,
}

// Register 注册专题管理接口。图片/视频仅记录路径，不复制文件。
func Register(mux *http.ServeMux, db *sql.DB, storageRoot string) {
	InitSchema(db)
	log.Println("  📁 专题管理模块已注册（引用本地文件模式）")

	mux.HandleFunc("/api/topics", topicsList(db))
	mux.HandleFunc("/api/topics/", topicRoutes(db))
	mux.HandleFunc("/api/topic-items/", topicItemRoutes(db))
	mux.HandleFunc(mediaURLPrefix, topicMedia(db))
	mux.HandleFunc("/api/fspick/list", fsList())
	mux.HandleFunc("/api/fspick/file", fsFile())
	mux.HandleFunc("/api/fspick/thumb", fsThumb())
}

// InitSchema 幂等创建表结构，并为旧库补充新增字段。
func InitSchema(db *sql.DB) {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS topics (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL,
			description TEXT NOT NULL DEFAULT '',
			created_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE TABLE IF NOT EXISTS topic_items (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			topic_id INTEGER NOT NULL,
			file_path TEXT NOT NULL DEFAULT '',
			kind TEXT NOT NULL DEFAULT 'image',
			title TEXT NOT NULL DEFAULT '',
			note TEXT NOT NULL DEFAULT '',
			taken_at INTEGER NOT NULL DEFAULT 0,
			date_source TEXT NOT NULL DEFAULT '',
			sort_order INTEGER NOT NULL DEFAULT 0,
			created_at INTEGER NOT NULL DEFAULT 0
		)`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			panic("topic init: " + err.Error())
		}
	}
	// 旧库补字段
	ensureColumn(db, "topic_items", "taken_at", "INTEGER NOT NULL DEFAULT 0")
	ensureColumn(db, "topic_items", "date_source", "TEXT NOT NULL DEFAULT ''")
}

func ensureColumn(db *sql.DB, table, col, ddl string) {
	rows, err := db.Query(`PRAGMA table_info(` + table + `)`)
	if err != nil {
		return
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull, pk int
		var dflt any
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			continue
		}
		if name == col {
			return
		}
	}
	db.Exec(`ALTER TABLE ` + table + ` ADD COLUMN ` + col + ` ` + ddl)
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	enc.Encode(v)
}

func kindOf(path string) string {
	ext := strings.ToLower(filepath.Ext(path))
	if imageExts[ext] {
		return "image"
	}
	if videoExts[ext] {
		return "video"
	}
	return ""
}

// topicsList 处理 /api/topics：GET 列表，POST 新建专题。
func topicsList(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			rows, err := db.Query(`SELECT t.id, t.name, t.description, t.created_at,
				(SELECT COUNT(*) FROM topic_items WHERE topic_id = t.id) AS cnt,
				COALESCE((SELECT id FROM topic_items WHERE topic_id = t.id AND kind = 'image' ORDER BY sort_order ASC, id ASC LIMIT 1), 0) AS cover_id
				FROM topics t ORDER BY t.created_at DESC, t.id DESC`)
			if err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			defer rows.Close()
			type T struct {
				ID          int64  `json:"id"`
				Name        string `json:"name"`
				Description string `json:"description"`
				CreatedAt   int64  `json:"created_at"`
				ItemCount   int    `json:"item_count"`
				CoverURL    string `json:"cover_url"`
			}
			list := []T{}
			for rows.Next() {
				var t T
				var coverID int64
				if err := rows.Scan(&t.ID, &t.Name, &t.Description, &t.CreatedAt, &t.ItemCount, &coverID); err != nil {
					continue
				}
				if coverID > 0 {
					t.CoverURL = mediaURLPrefix + strconv.FormatInt(coverID, 10)
				}
				list = append(list, t)
			}
			writeJSON(w, 200, list)

		case http.MethodPost:
			var body struct {
				Name        string `json:"name"`
				Description string `json:"description"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				writeJSON(w, 400, map[string]string{"error": "bad json"})
				return
			}
			name := strings.TrimSpace(body.Name)
			if name == "" {
				writeJSON(w, 400, map[string]string{"error": "专题名称不能为空"})
				return
			}
			res, err := db.Exec(`INSERT INTO topics(name, description, created_at) VALUES(?,?,?)`,
				name, strings.TrimSpace(body.Description), time.Now().Unix())
			if err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			id, _ := res.LastInsertId()
			writeJSON(w, 201, map[string]any{"id": id, "name": name, "description": body.Description, "item_count": 0, "cover_url": ""})

		default:
			writeJSON(w, 405, map[string]string{"error": "method not allowed"})
		}
	}
}

// topicRoutes 处理 /api/topics/{id} 及 /api/topics/{id}/items。
func topicRoutes(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/api/topics/")
		parts := strings.Split(strings.Trim(path, "/"), "/")
		id, err := strconv.ParseInt(parts[0], 10, 64)
		if err != nil {
			writeJSON(w, 400, map[string]string{"error": "bad id"})
			return
		}
		if len(parts) >= 2 && parts[1] == "items" {
			topicItems(db, id)(w, r)
			return
		}

		switch r.Method {
		case http.MethodGet:
			var name, desc string
			var createdAt int64
			if err := db.QueryRow(`SELECT name, description, created_at FROM topics WHERE id = ?`, id).Scan(&name, &desc, &createdAt); err != nil {
				writeJSON(w, 404, map[string]string{"error": "not found"})
				return
			}
			writeJSON(w, 200, map[string]any{"id": id, "name": name, "description": desc, "created_at": createdAt})

		case http.MethodPut:
			var body struct {
				Name        string `json:"name"`
				Description string `json:"description"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				writeJSON(w, 400, map[string]string{"error": "bad json"})
				return
			}
			name := strings.TrimSpace(body.Name)
			if name == "" {
				writeJSON(w, 400, map[string]string{"error": "专题名称不能为空"})
				return
			}
			if _, err := db.Exec(`UPDATE topics SET name = ?, description = ? WHERE id = ?`,
				name, strings.TrimSpace(body.Description), id); err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			writeJSON(w, 200, map[string]string{"status": "ok"})

		case http.MethodDelete:
			if _, err := db.Exec(`DELETE FROM topic_items WHERE topic_id = ?`, id); err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			if _, err := db.Exec(`DELETE FROM topics WHERE id = ?`, id); err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			writeJSON(w, 200, map[string]string{"status": "ok"})

		default:
			writeJSON(w, 405, map[string]string{"error": "method not allowed"})
		}
	}
}

// topicItems 处理 /api/topics/{id}/items：GET 列表，POST 添加本地文件引用。
func topicItems(db *sql.DB, topicID int64) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var exists int
		if err := db.QueryRow(`SELECT COUNT(*) FROM topics WHERE id = ?`, topicID).Scan(&exists); err != nil || exists == 0 {
			writeJSON(w, 404, map[string]string{"error": "topic not found"})
			return
		}

		switch r.Method {
		case http.MethodGet:
			list, err := listItems(db, topicID)
			if err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			writeJSON(w, 200, list)

		case http.MethodPost:
			var body struct {
				Paths []string `json:"paths"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				writeJSON(w, 400, map[string]string{"error": "bad json"})
				return
			}
			var maxSort int64 = -1
			db.QueryRow(`SELECT COALESCE(MAX(sort_order), -1) FROM topic_items WHERE topic_id = ?`, topicID).Scan(&maxSort)

			added := []map[string]any{}
			for i, p := range body.Paths {
				p = strings.TrimSpace(p)
				if p == "" {
					continue
				}
				kind := kindOf(p)
				if kind == "" {
					writeJSON(w, 400, map[string]string{"error": "不支持的文件类型: " + filepath.Base(p)})
					return
				}
				info, err := os.Stat(p)
				if err != nil || info.IsDir() {
					writeJSON(w, 400, map[string]string{"error": "文件不存在: " + p})
					return
				}
				var dup int
				db.QueryRow(`SELECT COUNT(*) FROM topic_items WHERE topic_id = ? AND file_path = ?`, topicID, p).Scan(&dup)
				if dup > 0 {
					continue
				}
				takenAt, dateSource := mediaTakenAt(p, kind)
				res, err := db.Exec(`INSERT INTO topic_items(topic_id, file_path, kind, title, note, taken_at, date_source, sort_order, created_at)
					VALUES(?,?,?,?,?,?,?,?,?)`, topicID, p, kind, "", "", takenAt, dateSource, maxSort+int64(i)+1, time.Now().Unix())
				if err != nil {
					writeJSON(w, 500, map[string]string{"error": err.Error()})
					return
				}
				id, _ := res.LastInsertId()
				added = append(added, map[string]any{"id": id, "url": mediaURLPrefix + strconv.FormatInt(id, 10), "kind": kind, "taken_at": takenAt})
			}
			writeJSON(w, 201, added)

		default:
			writeJSON(w, 405, map[string]string{"error": "method not allowed"})
		}
	}
}

func listItems(db *sql.DB, topicID int64) ([]map[string]any, error) {
	rows, err := db.Query(`SELECT id, file_path, kind, title, note, taken_at, date_source, sort_order, created_at
		FROM topic_items WHERE topic_id = ? ORDER BY sort_order ASC, id ASC`, topicID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []map[string]any{}
	for rows.Next() {
		var id, sortOrder, createdAt, takenAt int64
		var filePath, kind, title, note, dateSource string
		if err := rows.Scan(&id, &filePath, &kind, &title, &note, &takenAt, &dateSource, &sortOrder, &createdAt); err != nil {
			continue
		}
		info, statErr := os.Stat(filePath)
		var size int64
		if statErr == nil && !info.IsDir() {
			size = info.Size()
		}
		// 旧数据或新增后未取到时间的，补算一次并落库
		if takenAt == 0 && statErr == nil && !info.IsDir() {
			if t, src := mediaTakenAt(filePath, kind); t > 0 {
				db.Exec(`UPDATE topic_items SET taken_at = ?, date_source = ? WHERE id = ?`, t, src, id)
				takenAt, dateSource = t, src
			}
		}
		list = append(list, map[string]any{
			"id":          id,
			"file_path":   filePath,
			"file_name":   filepath.Base(filePath),
			"kind":        kind,
			"title":       title,
			"note":        note,
			"taken_at":    takenAt,
			"date_source": dateSource,
			"sort_order":  sortOrder,
			"created_at":  createdAt,
			"exists":      statErr == nil && !info.IsDir(),
			"size":        size,
			"url":         mediaURLPrefix + strconv.FormatInt(id, 10),
		})
	}
	return list, rows.Err()
}

// topicItemRoutes 处理 /api/topic-items/{id}：PUT 标题/备注，DELETE 移除引用。
func topicItemRoutes(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := strconv.ParseInt(strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/topic-items/"), "/"), 10, 64)
		if err != nil {
			writeJSON(w, 400, map[string]string{"error": "bad id"})
			return
		}
		switch r.Method {
		case http.MethodPut:
			var body struct {
				Title string `json:"title"`
				Note  string `json:"note"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				writeJSON(w, 400, map[string]string{"error": "bad json"})
				return
			}
			if _, err := db.Exec(`UPDATE topic_items SET title = ?, note = ? WHERE id = ?`,
				strings.TrimSpace(body.Title), strings.TrimSpace(body.Note), id); err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			writeJSON(w, 200, map[string]string{"status": "ok"})

		case http.MethodDelete:
			if _, err := db.Exec(`DELETE FROM topic_items WHERE id = ?`, id); err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			writeJSON(w, 200, map[string]string{"status": "ok"})

		default:
			writeJSON(w, 405, map[string]string{"error": "method not allowed"})
		}
	}
}

// topicMedia 按记录 ID 流式读取本地文件（支持 Range，可播放视频）。
func topicMedia(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			writeJSON(w, 405, map[string]string{"error": "method not allowed"})
			return
		}
		id, err := strconv.ParseInt(strings.Trim(strings.TrimPrefix(r.URL.Path, mediaURLPrefix), "/"), 10, 64)
		if err != nil {
			writeJSON(w, 400, map[string]string{"error": "bad id"})
			return
		}
		var filePath string
		if err := db.QueryRow(`SELECT file_path FROM topic_items WHERE id = ?`, id).Scan(&filePath); err != nil {
			writeJSON(w, 404, map[string]string{"error": "not found"})
			return
		}
		if r.URL.Query().Get("thumb") == "1" && serveThumb(w, filePath) {
			return
		}
		serveLocalFile(w, r, filePath)
	}
}

// serveLocalFile 以流式方式输出本地文件，支持 Range。
func serveLocalFile(w http.ResponseWriter, r *http.Request, filePath string) {
	f, err := os.Open(filePath)
	if err != nil {
		writeJSON(w, 404, map[string]string{"error": "file missing"})
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || info.IsDir() {
		writeJSON(w, 404, map[string]string{"error": "not a file"})
		return
	}
	ctype := mime.TypeByExtension(strings.ToLower(filepath.Ext(filePath)))
	if ctype == "" {
		ctype = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ctype)
	w.Header().Set("Cache-Control", "private, max-age=300")
	http.ServeContent(w, r, info.Name(), info.ModTime(), f)
}

// fsFile 预览本机文件（仅限照片/视频），支持 Range，供选择器显示缩略图/视频首帧。
func fsFile() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			writeJSON(w, 405, map[string]string{"error": "method not allowed"})
			return
		}
		p := strings.TrimSpace(r.URL.Query().Get("path"))
		if p == "" {
			writeJSON(w, 400, map[string]string{"error": "missing path"})
			return
		}
		p = filepath.Clean(p)
		if kindOf(p) == "" {
			writeJSON(w, 400, map[string]string{"error": "unsupported file type"})
			return
		}
		serveLocalFile(w, r, p)
	}
}

// fsThumb 输出选择器用的缩略图，失败时回退原图。
func fsThumb() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimSpace(r.URL.Query().Get("path"))
		if p == "" {
			writeJSON(w, 400, map[string]string{"error": "missing path"})
			return
		}
		p = filepath.Clean(p)
		if kindOf(p) != "image" {
			writeJSON(w, 400, map[string]string{"error": "not an image"})
			return
		}
		if serveThumb(w, p) {
			return
		}
		serveLocalFile(w, r, p)
	}
}

// fsList 浏览本机目录：GET /api/fspick/list?dir=xxx
func fsList() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		dir := strings.TrimSpace(r.URL.Query().Get("dir"))
		if dir == "" {
			// 未指定目录时列出盘符
			type entry struct {
				Name  string `json:"name"`
				Path  string `json:"path"`
				IsDir bool   `json:"is_dir"`
			}
			list := []entry{}
			for c := 'C'; c <= 'Z'; c++ {
				p := string(c) + ":\\"
				if st, err := os.Stat(p); err == nil && st.IsDir() {
					list = append(list, entry{Name: p, Path: p, IsDir: true})
				}
			}
			writeJSON(w, 200, map[string]any{"dir": "", "parent": "", "entries": list})
			return
		}
		dir = filepath.Clean(dir)
		st, err := os.Stat(dir)
		if err != nil || !st.IsDir() {
			writeJSON(w, 400, map[string]string{"error": "目录不存在: " + dir})
			return
		}
		ents, err := os.ReadDir(dir)
		if err != nil {
			writeJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}

		type entry struct {
			Name  string `json:"name"`
			Path  string `json:"path"`
			IsDir bool   `json:"is_dir"`
			Kind  string `json:"kind,omitempty"`
			Size  int64  `json:"size,omitempty"`
		}
		dirs := []entry{}
		files := []entry{}
		skip := map[string]bool{"$RECYCLE.BIN": true, "System Volume Information": true, "node_modules": true, ".git": true}
		for _, e := range ents {
			name := e.Name()
			if skip[name] || strings.HasPrefix(name, ".") {
				continue
			}
			full := filepath.Join(dir, name)
			if e.IsDir() {
				dirs = append(dirs, entry{Name: name, Path: full, IsDir: true})
				continue
			}
			if kind := kindOf(name); kind != "" {
				var size int64
				if fi, err := e.Info(); err == nil {
					size = fi.Size()
				}
				files = append(files, entry{Name: name, Path: full, Kind: kind, Size: size})
			}
		}
		sort.Slice(dirs, func(i, j int) bool { return strings.ToLower(dirs[i].Name) < strings.ToLower(dirs[j].Name) })
		sort.Slice(files, func(i, j int) bool { return strings.ToLower(files[i].Name) < strings.ToLower(files[j].Name) })

		parent := filepath.Dir(dir)
		if parent == dir {
			parent = ""
		}
		if len(dirs)+len(files) > 5000 {
			dirs, files = dirs[:2000], files[:2000]
		}
		writeJSON(w, 200, map[string]any{
			"dir":     dir,
			"parent":  parent,
			"entries": append(dirs, files...),
		})
	}
}
