// Package topic 提供网页端专用的「专题管理」功能：
// 添加照片/视频时把源文件复制到专题库目录，之后不再依赖原始文件，
// 与手机端无任何同步/恢复逻辑。
package topic

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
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
	// 专题媒体副本目录（相对 storageRoot）
	managedSubdir = "healthydietlog/topic_media"
)

var imageExts = map[string]bool{
	".jpg": true, ".jpeg": true, ".png": true, ".gif": true,
	".webp": true, ".bmp": true, ".heic": true, ".tif": true, ".tiff": true,
}

var videoExts = map[string]bool{
	".mp4": true, ".mov": true, ".m4v": true, ".webm": true, ".mkv": true,
	".avi": true, ".wmv": true, ".flv": true, ".ts": true, ".3gp": true,
}

var audioExts = map[string]bool{
	".mp3": true, ".m4a": true, ".aac": true, ".wav": true, ".flac": true,
	".ogg": true, ".oga": true, ".opus": true, ".wma": true, ".amr": true,
}

// Register 注册专题管理接口。图片/视频在选择后复制到专题库目录。
func Register(mux *http.ServeMux, db *sql.DB, storageRoot string) {
	InitSchema(db)
	if err := os.MkdirAll(managedDir(storageRoot), 0o755); err != nil {
		log.Printf("[topic] 创建专题库目录失败: %v", err)
	}
	initThumbDiskCache(storageRoot)
	// 历史数据：把仍指向源文件的记录复制一份到专题库
	migrateToManaged(db, storageRoot)
	log.Println("  📁 专题管理模块已注册（源文件副本模式）")

	mux.HandleFunc("/api/topics", topicsList(db))
	mux.HandleFunc("/api/topics/", topicRoutes(db, storageRoot))
	mux.HandleFunc("/api/topic-items/", topicItemRoutes(db, storageRoot))
	mux.HandleFunc(mediaURLPrefix, topicMedia(db, storageRoot))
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
	// 源文件原始路径，用于去重和迁移判断
	ensureColumn(db, "topic_items", "source_path", "TEXT NOT NULL DEFAULT ''")
	// 收藏标记，用于专题列表快速筛选
	ensureColumn(db, "topics", "favorite", "INTEGER NOT NULL DEFAULT 0")
	// 拍摄设备（EXIF Make/Model），列表页补算后落库，避免重复解析
	ensureColumn(db, "topic_items", "device", "TEXT NOT NULL DEFAULT ''")
	// 音频技术参数 JSON（采样率、位深、码率、时长），首次读取补算后落库
	ensureColumn(db, "topic_items", "audio_meta", "TEXT NOT NULL DEFAULT ''")
}

var configuredFfprobePath string

// SetFfprobePath 配置 ffprobe 路径，用于解析专题音频的采样率、位深、码率与时长。
func SetFfprobePath(p string) {
	configuredFfprobePath = strings.TrimSpace(p)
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

// managedDir 专题库副本目录的绝对路径。
func managedDir(storageRoot string) string {
	return filepath.Join(storageRoot, filepath.FromSlash(managedSubdir))
}

// resolveStoredPath 把数据库中的相对路径还原为绝对路径；绝对路径原样返回（兼容旧数据）。
func resolveStoredPath(storageRoot, p string) string {
	if p == "" {
		return ""
	}
	if filepath.IsAbs(p) {
		return p
	}
	return filepath.Join(storageRoot, filepath.FromSlash(p))
}

// isManagedPath 判断路径是否位于专题库目录内。
func isManagedPath(storageRoot, resolved string) bool {
	base := filepath.Clean(managedDir(storageRoot))
	target := filepath.Clean(resolved)
	rel, err := filepath.Rel(base, target)
	if err != nil {
		return false
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

var fileNameReplacer = strings.NewReplacer(
	`\`, "_", `/`, "_", `:`, "_", `*`, "_", `?`, "_",
	`"`, "_", `<`, "_", `>`, "_", `|`, "_",
)

// copyToManaged 把源文件复制进专题库，返回相对 storageRoot 的路径。
func copyToManaged(src, storageRoot string) (string, error) {
	dir := managedDir(storageRoot)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	base := fileNameReplacer.Replace(filepath.Base(src))
	ext := filepath.Ext(base)
	stem := strings.TrimSuffix(base, ext)
	if stem == "" {
		stem = "media"
	}
	name := fmt.Sprintf("%s_%d%s", stem, time.Now().UnixNano(), ext)
	dst := filepath.Join(dir, name)

	in, err := os.Open(src)
	if err != nil {
		return "", err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return "", err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		os.Remove(dst)
		return "", err
	}
	if err := out.Close(); err != nil {
		os.Remove(dst)
		return "", err
	}
	return filepath.ToSlash(filepath.Join(managedSubdir, name)), nil
}

// removeManaged 删除专题库内的副本；不在专题库内的路径不处理，避免误删源文件。
func removeManaged(storageRoot, p string) {
	resolved := resolveStoredPath(storageRoot, p)
	if resolved == "" || !isManagedPath(storageRoot, resolved) {
		return
	}
	if err := os.Remove(resolved); err != nil && !os.IsNotExist(err) {
		log.Printf("[topic] 删除专题副本失败 %s: %v", resolved, err)
	}
}

// migrateToManaged 把旧记录中仍指向源文件的条目复制到专题库，并改写为相对路径。
func migrateToManaged(db *sql.DB, storageRoot string) {
	rows, err := db.Query(`SELECT id, file_path FROM topic_items WHERE source_path = ''`)
	if err != nil {
		return
	}
	type legacy struct {
		id int64
		p  string
	}
	var list []legacy
	for rows.Next() {
		var it legacy
		if err := rows.Scan(&it.id, &it.p); err == nil {
			list = append(list, it)
		}
	}
	rows.Close()
	if len(list) == 0 {
		return
	}
	copied, skipped := 0, 0
	for _, it := range list {
		if strings.TrimSpace(it.p) == "" {
			continue
		}
		resolved := resolveStoredPath(storageRoot, it.p)
		if isManagedPath(storageRoot, resolved) {
			// 已经是副本，只补记原始路径
			db.Exec(`UPDATE topic_items SET source_path = ? WHERE id = ?`, it.p, it.id)
			continue
		}
		st, statErr := os.Stat(resolved)
		if statErr != nil || st.IsDir() {
			skipped++
			log.Printf("[topic] 历史文件不存在，保留原记录: %s", resolved)
			continue
		}
		rel, copyErr := copyToManaged(resolved, storageRoot)
		if copyErr != nil {
			skipped++
			log.Printf("[topic] 复制历史文件失败 %s: %v", resolved, copyErr)
			continue
		}
		if _, err := db.Exec(`UPDATE topic_items SET file_path = ?, source_path = ? WHERE id = ?`, rel, resolved, it.id); err != nil {
			removeManaged(storageRoot, rel)
			skipped++
			continue
		}
		copied++
	}
	log.Printf("[topic] 历史文件迁移完成：复制 %d 个，跳过 %d 个", copied, skipped)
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
	if audioExts[ext] {
		return "audio"
	}
	return ""
}

// topicsList 处理 /api/topics：GET 列表，POST 新建专题。
func topicsList(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			rows, err := db.Query(`SELECT t.id, t.name, t.description, t.created_at, t.favorite,
				(SELECT COUNT(*) FROM topic_items WHERE topic_id = t.id) AS cnt,
				COALESCE((SELECT id FROM topic_items WHERE topic_id = t.id AND kind = 'image' ORDER BY sort_order ASC, id ASC LIMIT 1), 0) AS cover_img_id,
				COALESCE((SELECT id FROM topic_items WHERE topic_id = t.id ORDER BY sort_order ASC, id ASC LIMIT 1), 0) AS cover_any_id,
				COALESCE((SELECT kind FROM topic_items WHERE topic_id = t.id ORDER BY sort_order ASC, id ASC LIMIT 1), '') AS cover_any_kind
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
				Favorite    bool   `json:"favorite"`
				ItemCount   int    `json:"item_count"`
				CoverURL    string `json:"cover_url"`
				CoverKind   string `json:"cover_kind"`
			}
			list := []T{}
			for rows.Next() {
				var t T
				var fav int
				var coverImgID, coverAnyID int64
				var coverAnyKind string
				if err := rows.Scan(&t.ID, &t.Name, &t.Description, &t.CreatedAt, &fav, &t.ItemCount, &coverImgID, &coverAnyID, &coverAnyKind); err != nil {
					continue
				}
				t.Favorite = fav != 0
				// 优先用第一张图片做封面；没有图片时退回第一个视频/音频，由前端展示
				if coverImgID > 0 {
					t.CoverURL = mediaURLPrefix + strconv.FormatInt(coverImgID, 10)
					t.CoverKind = "image"
				} else if coverAnyID > 0 {
					t.CoverURL = mediaURLPrefix + strconv.FormatInt(coverAnyID, 10)
					t.CoverKind = coverAnyKind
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
func topicRoutes(db *sql.DB, storageRoot string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/api/topics/")
		parts := strings.Split(strings.Trim(path, "/"), "/")
		id, err := strconv.ParseInt(parts[0], 10, 64)
		if err != nil {
			writeJSON(w, 400, map[string]string{"error": "bad id"})
			return
		}
		if len(parts) >= 2 && parts[1] == "items" {
			topicItems(db, storageRoot, id)(w, r)
			return
		}

		switch r.Method {
		case http.MethodGet:
			var name, desc string
			var createdAt int64
			var fav int
			if err := db.QueryRow(`SELECT name, description, created_at, favorite FROM topics WHERE id = ?`, id).Scan(&name, &desc, &createdAt, &fav); err != nil {
				writeJSON(w, 404, map[string]string{"error": "not found"})
				return
			}
			writeJSON(w, 200, map[string]any{"id": id, "name": name, "description": desc, "created_at": createdAt, "favorite": fav != 0})

		case http.MethodPut:
			var body struct {
				Name        string `json:"name"`
				Description string `json:"description"`
				Favorite    *bool  `json:"favorite"`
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
			if body.Favorite != nil {
				fav := 0
				if *body.Favorite {
					fav = 1
				}
				if _, err := db.Exec(`UPDATE topics SET name = ?, description = ?, favorite = ? WHERE id = ?`,
					name, strings.TrimSpace(body.Description), fav, id); err != nil {
					writeJSON(w, 500, map[string]string{"error": err.Error()})
					return
				}
			} else if _, err := db.Exec(`UPDATE topics SET name = ?, description = ? WHERE id = ?`,
				name, strings.TrimSpace(body.Description), id); err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			writeJSON(w, 200, map[string]string{"status": "ok"})

		case http.MethodDelete:
			// 先取出副本路径，删除记录后再清理专题库文件
			var paths []string
			if rows, err := db.Query(`SELECT file_path FROM topic_items WHERE topic_id = ?`, id); err == nil {
				for rows.Next() {
					var p string
					if rows.Scan(&p) == nil {
						paths = append(paths, p)
					}
				}
				rows.Close()
			}
			if _, err := db.Exec(`DELETE FROM topic_items WHERE topic_id = ?`, id); err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			for _, p := range paths {
				removeManaged(storageRoot, p)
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

// topicItems 处理 /api/topics/{id}/items：GET 列表，POST 添加本地文件（复制到专题库）。
func topicItems(db *sql.DB, storageRoot string, topicID int64) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var exists int
		if err := db.QueryRow(`SELECT COUNT(*) FROM topics WHERE id = ?`, topicID).Scan(&exists); err != nil || exists == 0 {
			writeJSON(w, 404, map[string]string{"error": "topic not found"})
			return
		}

		switch r.Method {
		case http.MethodGet:
			list, err := listItems(db, storageRoot, topicID)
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
				db.QueryRow(`SELECT COUNT(*) FROM topic_items WHERE topic_id = ? AND (source_path = ? OR file_path = ?)`, topicID, p, p).Scan(&dup)
				if dup > 0 {
					continue
				}
				takenAt, dateSource := mediaTakenAt(p, kind)
				// 复制源文件到专题库，之后不再依赖原始路径
				rel, err := copyToManaged(p, storageRoot)
				if err != nil {
					writeJSON(w, 500, map[string]string{"error": "复制文件失败: " + filepath.Base(p) + "（" + err.Error() + "）"})
					return
				}
				res, err := db.Exec(`INSERT INTO topic_items(topic_id, file_path, source_path, kind, title, note, taken_at, date_source, sort_order, created_at)
					VALUES(?,?,?,?,?,?,?,?,?,?)`, topicID, rel, p, kind, "", "", takenAt, dateSource, maxSort+int64(i)+1, time.Now().Unix())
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

func listItems(db *sql.DB, storageRoot string, topicID int64) ([]map[string]any, error) {
	rows, err := db.Query(`SELECT id, file_path, kind, title, note, taken_at, date_source, sort_order, created_at, device, audio_meta
		FROM topic_items WHERE topic_id = ? ORDER BY sort_order ASC, id ASC`, topicID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []map[string]any{}
	// 需要补算落库的字段先收集，rows 关闭后再统一 UPDATE，
	// 避免读事务中写库导致 SQLITE_BUSY
	type itemDateFix struct {
		id         int64
		takenAt    int64
		dateSource string
	}
	var dateFixes []itemDateFix
	type itemDeviceFix struct {
		id     int64
		device string
	}
	var deviceFixes []itemDeviceFix
	type itemAudioFix struct {
		id       int64
		metaJSON string
	}
	var audioFixes []itemAudioFix
	for rows.Next() {
		var id, sortOrder, createdAt, takenAt int64
		var filePath, kind, title, note, dateSource, device, audioMetaRaw string
		if err := rows.Scan(&id, &filePath, &kind, &title, &note, &takenAt, &dateSource, &sortOrder, &createdAt, &device, &audioMetaRaw); err != nil {
			continue
		}
		resolved := resolveStoredPath(storageRoot, filePath)
		info, statErr := os.Stat(resolved)
		var size int64
		if statErr == nil && !info.IsDir() {
			size = info.Size()
		}
		// 旧数据或新增后未取到时间的，补算一次并落库
		if takenAt == 0 && statErr == nil && !info.IsDir() {
			if t, src := mediaTakenAt(resolved, kind); t > 0 {
				takenAt, dateSource = t, src
				dateFixes = append(dateFixes, itemDateFix{id: id, takenAt: t, dateSource: src})
			}
		}
		if kind == "image" && statErr == nil && !info.IsDir() && device == "" {
			if _, _, dev := exifMeta(resolved); dev != "" {
				device = dev
				deviceFixes = append(deviceFixes, itemDeviceFix{id: id, device: dev})
			}
		}
		var audioMeta *AudioMeta
		if kind == "audio" {
			if strings.TrimSpace(audioMetaRaw) != "" {
				var m AudioMeta
				if json.Unmarshal([]byte(audioMetaRaw), &m) == nil {
					audioMeta = &m
				}
			} else if statErr == nil && !info.IsDir() {
				if m := probeAudioMeta(configuredFfprobePath, resolved); m != nil {
					audioMeta = m
					if b, err := json.Marshal(m); err == nil {
						audioFixes = append(audioFixes, itemAudioFix{id: id, metaJSON: string(b)})
					}
				}
			}
		}
		itemObj := map[string]any{
			"id":          id,
			"file_path":   filePath,
			"file_name":   filepath.Base(filePath),
			"kind":        kind,
			"title":       title,
			"note":        note,
			"taken_at":    takenAt,
			"date_source": dateSource,
			"device":      device,
			"sort_order":  sortOrder,
			"created_at":  createdAt,
			"exists":      statErr == nil && !info.IsDir(),
			"size":        size,
			"url":         mediaURLPrefix + strconv.FormatInt(id, 10),
		}
		if audioMeta != nil {
			itemObj["audio_meta"] = audioMeta
		}
		list = append(list, itemObj)
	}
	rows.Close()
	for _, f := range dateFixes {
		db.Exec(`UPDATE topic_items SET taken_at = ?, date_source = ? WHERE id = ?`, f.takenAt, f.dateSource, f.id)
	}
	for _, f := range deviceFixes {
		db.Exec(`UPDATE topic_items SET device = ? WHERE id = ?`, f.device, f.id)
	}
	for _, f := range audioFixes {
		db.Exec(`UPDATE topic_items SET audio_meta = ? WHERE id = ?`, f.metaJSON, f.id)
	}
	return list, rows.Err()
}

// topicItemRoutes 处理 /api/topic-items/{id}：PUT 标题/备注，DELETE 移除条目并清理副本。
func topicItemRoutes(db *sql.DB, storageRoot string) http.HandlerFunc {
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
			var filePath string
			db.QueryRow(`SELECT file_path FROM topic_items WHERE id = ?`, id).Scan(&filePath)
			if _, err := db.Exec(`DELETE FROM topic_items WHERE id = ?`, id); err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			removeManaged(storageRoot, filePath)
			writeJSON(w, 200, map[string]string{"status": "ok"})

		default:
			writeJSON(w, 405, map[string]string{"error": "method not allowed"})
		}
	}
}

// topicMedia 按记录 ID 流式读取专题库副本（支持 Range，可播放视频）。
func topicMedia(db *sql.DB, storageRoot string) http.HandlerFunc {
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
		var filePath, kind string
		if err := db.QueryRow(`SELECT file_path, kind FROM topic_items WHERE id = ?`, id).Scan(&filePath, &kind); err != nil {
			writeJSON(w, 404, map[string]string{"error": "not found"})
			return
		}
		resolved := resolveStoredPath(storageRoot, filePath)
		// 音频内嵌专辑封面
		if r.URL.Query().Get("art") == "1" {
			if kind == "audio" && serveAudioArt(w, resolved) {
				return
			}
			writeJSON(w, 404, map[string]string{"error": "no embedded art"})
			return
		}
		if r.URL.Query().Get("thumb") == "1" && serveThumb(w, resolved) {
			return
		}
		serveLocalFile(w, r, resolved)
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
