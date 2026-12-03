package diet

import (
	"archive/zip"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// InitSchema 幂等创建所有 Diet 数据表。
func InitSchema(db *sql.DB) {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS diet_records (
			id INTEGER PRIMARY KEY,
			timestamp INTEGER NOT NULL,
			title TEXT NOT NULL DEFAULT '',
			meal_type TEXT NOT NULL DEFAULT '午餐',
			meal_scene TEXT NOT NULL DEFAULT '',
			shop_id INTEGER,
			shop_name TEXT NOT NULL DEFAULT '',
			tags TEXT NOT NULL DEFAULT '',
			image_uris TEXT NOT NULL DEFAULT '',
			video_uris TEXT NOT NULL DEFAULT '',
			description TEXT NOT NULL DEFAULT '',
			notes TEXT NOT NULL DEFAULT '',
			recipe_id INTEGER,
			dishes TEXT NOT NULL DEFAULT ''
		);
		CREATE INDEX IF NOT EXISTS idx_records_timestamp ON diet_records(timestamp DESC);`,

		`CREATE TABLE IF NOT EXISTS diet_tags (
			id INTEGER PRIMARY KEY,
			name TEXT NOT NULL,
			color_hex TEXT NOT NULL DEFAULT '#FF9800',
			category_id INTEGER NOT NULL DEFAULT 0
		);`,

		`CREATE TABLE IF NOT EXISTS shops (
			id INTEGER PRIMARY KEY,
			name TEXT NOT NULL,
			note TEXT NOT NULL DEFAULT '',
			visit_count INTEGER NOT NULL DEFAULT 0,
			last_visit_at INTEGER NOT NULL DEFAULT 0,
			created_at INTEGER NOT NULL DEFAULT 0
		);`,

		`CREATE TABLE IF NOT EXISTS diet_recipes (
			id INTEGER PRIMARY KEY,
			name TEXT NOT NULL,
			description TEXT NOT NULL DEFAULT '',
			image_uris TEXT NOT NULL DEFAULT '',
			video_uris TEXT NOT NULL DEFAULT '',
			steps TEXT NOT NULL DEFAULT '',
			notes TEXT NOT NULL DEFAULT '',
			created_at INTEGER NOT NULL DEFAULT 0,
			updated_at INTEGER NOT NULL DEFAULT 0
		);`,

		`CREATE TABLE IF NOT EXISTS tag_categories (
			id INTEGER PRIMARY KEY,
			name TEXT NOT NULL,
			sort_order INTEGER NOT NULL DEFAULT 0
		);`,

		`CREATE TABLE IF NOT EXISTS ingredients (
			id INTEGER PRIMARY KEY,
			name TEXT NOT NULL,
			category TEXT NOT NULL DEFAULT '其他',
			default_unit TEXT NOT NULL DEFAULT 'g',
			note TEXT NOT NULL DEFAULT ''
		);`,

		`CREATE TABLE IF NOT EXISTS purchase_records (
			id INTEGER PRIMARY KEY,
			ingredient_id INTEGER NOT NULL DEFAULT 0,
			ingredient_name TEXT NOT NULL DEFAULT '',
			quantity REAL NOT NULL DEFAULT 0,
			unit TEXT NOT NULL DEFAULT '份',
			price_per_unit REAL NOT NULL DEFAULT 0,
			total_price REAL NOT NULL DEFAULT 0,
			purchase_date INTEGER NOT NULL DEFAULT 0,
			expires_date INTEGER,
			place TEXT NOT NULL DEFAULT ''
		);`,

		`CREATE TABLE IF NOT EXISTS snapshots (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			project TEXT NOT NULL,
			file_name TEXT NOT NULL,
			size_bytes INTEGER NOT NULL DEFAULT 0,
			created_at INTEGER NOT NULL DEFAULT 0
		);
		CREATE INDEX IF NOT EXISTS idx_snapshots_project ON snapshots(project, created_at DESC);`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			log.Printf("[diet] init schema error: %v", err)
		}
	}
}

// ImportSnapshotZip 解析快照 zip，解压媒体文件到 mediaRoot，并把 data.json 的数据写入 SQLite。
// mediaRoot 应为项目级目录，例如 storage/healthydietlog/ —— zip 里的 media/* 会解压到 mediaRoot/media/，
// emr_media/* 会解压到 mediaRoot/emr_media/。
// DB 里 image_uris / video_uris 被重写为相对于 storage root 的路径（例如 healthydietlog/media/xxx.jpg），
// 前端渲染时拼 /api/media/stored/ 前缀即可。
func ImportSnapshotZip(db *sql.DB, zipPath string, mediaRoot string) error {
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return fmt.Errorf("open zip: %w", err)
	}
	defer zr.Close()

	// 1. 准备媒体目录
	mediaDir := filepath.Join(mediaRoot, "media")
	emrDir := filepath.Join(mediaRoot, "emr_media")
	os.MkdirAll(mediaDir, 0o755)
	os.MkdirAll(emrDir, 0o755)

	// 2. 解压媒体文件 + 找 data.json
	var dataJSON []byte
	for _, f := range zr.File {
		name := filepath.ToSlash(f.Name)

		// 跳过目录项
		if strings.HasSuffix(name, "/") {
			continue
		}
		// 路径穿越防护
		if strings.Contains(name, "..") {
			continue
		}

		if name == "data.json" {
			rc, err := f.Open()
			if err != nil {
				return fmt.Errorf("read data.json: %w", err)
			}
			dataJSON, err = io.ReadAll(rc)
			rc.Close()
			if err != nil {
				return err
			}
			continue
		}

		// media/ 下的 Diet 图片/视频
		if strings.HasPrefix(name, "media/") {
			dst := filepath.Join(mediaDir, filepath.Base(name))
			if err := extractZipFile(f, dst); err != nil {
				log.Printf("[diet] extract media fail %s: %v", name, err)
			}
			continue
		}

		// emr_media/ 下的 EMR 图片
		if strings.HasPrefix(name, "emr_media/") {
			dst := filepath.Join(emrDir, filepath.Base(name))
			if err := extractZipFile(f, dst); err != nil {
				log.Printf("[diet] extract emr_media fail %s: %v", name, err)
			}
			continue
		}
	}

	if dataJSON == nil {
		return fmt.Errorf("data.json not found in zip")
	}

	var doc map[string]any
	if err := json.Unmarshal(dataJSON, &doc); err != nil {
		return fmt.Errorf("parse data.json: %w", err)
	}

	// 3. 写 DB
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	tx.Exec("DELETE FROM diet_records")
	if arr, ok := doc["records"].([]any); ok {
		stmt, _ := tx.Prepare(`INSERT OR REPLACE INTO diet_records
			(id,timestamp,title,meal_type,meal_scene,shop_id,shop_name,tags,image_uris,video_uris,description,notes,recipe_id,dishes)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
		defer stmt.Close()
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			var shopID *int64
			if v, ok := o["shopId"].(float64); ok {
				shopID = int64Ptr(int64(v))
			}
			var recipeID *int64
			if v, ok := o["recipeId"].(float64); ok {
				recipeID = int64Ptr(int64(v))
			}
			_, err := stmt.Exec(
				int64d(o["id"]), int64d(o["timestamp"]),
				strd(o["title"]), strd(o["mealType"], "午餐"), strd(o["mealScene"]),
				shopID, strd(o["shopName"]),
				strd(o["tags"]),
				rewritePaths(strd(o["imageUris"])),
				rewritePaths(strd(o["videoUris"])),
				strd(o["description"]), strd(o["notes"]),
				recipeID, strd(o["dishes"]),
			)
			if err != nil {
				log.Printf("[diet] import record err: %v", err)
			}
		}
	}

	tx.Exec("DELETE FROM diet_tags")
	if arr, ok := doc["tags"].([]any); ok {
		stmt, _ := tx.Prepare(`INSERT OR REPLACE INTO diet_tags (id,name,color_hex,category_id) VALUES(?,?,?,?)`)
		defer stmt.Close()
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			stmt.Exec(int64d(o["id"]), strd(o["name"]), strd(o["colorHex"], "#FF9800"), int64d(o["categoryId"]))
		}
	}

	tx.Exec("DELETE FROM shops")
	if arr, ok := doc["shops"].([]any); ok {
		stmt, _ := tx.Prepare(`INSERT OR REPLACE INTO shops (id,name,note,visit_count,last_visit_at,created_at) VALUES(?,?,?,?,?,?)`)
		defer stmt.Close()
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			stmt.Exec(int64d(o["id"]), strd(o["name"]), strd(o["note"]),
				int64d(o["visitCount"]), int64d(o["lastVisitAt"]), int64d(o["createdAt"]))
		}
	}

	tx.Exec("DELETE FROM diet_recipes")
	if arr, ok := doc["recipes"].([]any); ok {
		stmt, _ := tx.Prepare(`INSERT OR REPLACE INTO diet_recipes
			(id,name,description,image_uris,video_uris,steps,notes,created_at,updated_at)
			VALUES(?,?,?,?,?,?,?,?,?)`)
		defer stmt.Close()
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			stmt.Exec(int64d(o["id"]), strd(o["name"]), strd(o["description"]),
				rewritePaths(strd(o["imageUris"])),
				rewritePaths(strd(o["videoUris"])),
				strd(o["steps"]), strd(o["notes"]),
				int64d(o["createdAt"]), int64d(o["updatedAt"]))
		}
	}

	tx.Exec("DELETE FROM tag_categories")
	if arr, ok := doc["categories"].([]any); ok {
		stmt, _ := tx.Prepare(`INSERT OR REPLACE INTO tag_categories (id,name,sort_order) VALUES(?,?,?)`)
		defer stmt.Close()
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			stmt.Exec(int64d(o["id"]), strd(o["name"]), int64d(o["sortOrder"]))
		}
	}

	// ---- EMR 模块 ----
	// patients
	tx.Exec("DELETE FROM patients")
	if arr, ok := doc["emrPatients"].([]any); ok {
		stmt, _ := tx.Prepare(`INSERT OR REPLACE INTO patients (id,name,relationship,is_hidden) VALUES(?,?,?,?)`)
		defer stmt.Close()
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			isHidden := 0
			if v, ok := o["isHidden"].(bool); ok && v {
				isHidden = 1
			}
			stmt.Exec(int64d(o["id"]), strd(o["name"]), strd(o["relationship"], "Self"), isHidden)
		}
	}

	// tags（EMR 独立于 diet_tags，用 emrTags 字段）
	tx.Exec("DELETE FROM tags")
	if arr, ok := doc["emrTags"].([]any); ok {
		stmt, _ := tx.Prepare(`INSERT OR REPLACE INTO tags (id,name) VALUES(?,?)`)
		defer stmt.Close()
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			stmt.Exec(int64d(o["id"]), strd(o["name"]))
		}
	}

	// medical_records
	tx.Exec("DELETE FROM medical_records")
	if arr, ok := doc["emrRecords"].([]any); ok {
		stmt, _ := tx.Prepare(`INSERT OR REPLACE INTO medical_records
			(id,patient_id,date,hospital_name,department,total_cost,insurance_paid,self_paid,symptoms,diagnosis,notes,tags)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
		defer stmt.Close()
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			stmt.Exec(
				int64d(o["id"]),
				int64d(o["patientId"]),
				int64d(o["date"]),
				strd(o["hospitalName"]),
				strd(o["department"]),
				float64d(o["totalCost"]),
				float64d(o["insurancePaid"]),
				float64d(o["selfPaid"]),
				strd(o["symptoms"]),
				strd(o["diagnosis"]),
				strd(o["notes"]),
				strd(o["tags"]),
			)
		}
	}

	// medical_images
	tx.Exec("DELETE FROM medical_images")
	if arr, ok := doc["emrImages"].([]any); ok {
		stmt, _ := tx.Prepare(`INSERT OR REPLACE INTO medical_images (id,record_id,file_name,sort_order) VALUES(?,?,?,?)`)
		defer stmt.Close()
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			stmt.Exec(int64d(o["id"]), int64d(o["recordId"]), strd(o["fileName"]), int64d(o["sortOrder"]))
		}
	}

	return tx.Commit()
}

// extractZipFile 解压单个 zip 文件到 dst（覆盖写）。
func extractZipFile(zf *zip.File, dst string) error {
	if zf.FileInfo().IsDir() {
		return nil
	}
	os.MkdirAll(filepath.Dir(dst), 0o755)
	rc, err := zf.Open()
	if err != nil {
		return err
	}
	defer rc.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer out.Close()
	_, err = io.Copy(out, rc)
	return err
}

// rewritePaths 把原始路径字符串重写成 "项目目录/子目录/文件名" 格式，多个用 \n 分隔。
// 原始路径可能是：
//   - 手机绝对路径  /data/data/.../media/media_123.jpg
//   - zip 内部相对路径  media/media_123.jpg
//   - JSON 空数组字符串 "[]"  —— 直接跳过
//   - 已经是重写后的格式 healthydietlog/media/media_123.jpg  —— 直接跳过不重复加前缀
func rewritePaths(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" || raw == "[]" || raw == "{}" || raw == "null" {
		return ""
	}
	lines := strings.Split(raw, "\n")
	var out []string
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" || line == "[]" || line == "{}" || line == "null" {
			continue
		}
		// 已经是服务器相对路径（以项目名开头），直接跳过
		if strings.HasPrefix(line, "healthydietlog/") {
			out = append(out, line)
			continue
		}
		// 取文件名
		name := filepath.Base(line)
		if name == "" || name == "." || name == string(os.PathSeparator) {
			continue
		}
		// 判断原始属于哪个子目录
		lower := strings.ToLower(filepath.ToSlash(line))
		var subDir string
		switch {
		case strings.Contains(lower, "emr_media"):
			subDir = "emr_media"
		case strings.Contains(lower, "/media/") || strings.HasPrefix(lower, "media/"):
			subDir = "media"
		default:
			subDir = "media"
		}
		out = append(out, filepath.ToSlash(filepath.Join("healthydietlog", subDir, name)))
	}
	return strings.Join(out, "\n")
}

// ---- 辅助 ----

func int64d(v any, defs ...int64) int64 {
	def := int64(0)
	if len(defs) > 0 {
		def = defs[0]
	}
	switch x := v.(type) {
	case float64:
		return int64(x)
	case int64:
		return x
	case json.Number:
		n, _ := x.Int64()
		return n
	case bool:
		if x { return 1 }
		return 0
	default:
		return def
	}
}

func strd(v any, defs ...string) string {
	def := ""
	if len(defs) > 0 {
		def = defs[0]
	}
	if v == nil {
		return def
	}
	if s, ok := v.(string); ok {
		return s
	}
	return def
}

func float64d(v any, defs ...float64) float64 {
	def := 0.0
	if len(defs) > 0 {
		def = defs[0]
	}
	if v == nil {
		return def
	}
	if f, ok := v.(float64); ok {
		return f
	}
	return def
}

func int64Ptr(v int64) *int64 {
	return &v
}

var _ = time.Now
