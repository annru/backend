package tennis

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
)

// InitSchema 幂等创建核心 3 表（tennis_records / courts / partners）。
// snapshots / videos 已在 tennis.go initTables 里建了。
func InitSchema(db *sql.DB) {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS tennis_records (
			id INTEGER PRIMARY KEY,
			timestamp INTEGER NOT NULL,
			duration_minutes INTEGER NOT NULL DEFAULT 0,
			court_id INTEGER NOT NULL DEFAULT 0,
			partner TEXT NOT NULL DEFAULT '',
			type TEXT NOT NULL DEFAULT '',
			appoint_type TEXT NOT NULL DEFAULT '约球',
			fee REAL NOT NULL DEFAULT 0,
			notes TEXT NOT NULL DEFAULT '',
			tags TEXT NOT NULL DEFAULT '',
			match_mode TEXT NOT NULL DEFAULT '',
			score TEXT NOT NULL DEFAULT '',
			is_cancelled INTEGER NOT NULL DEFAULT 0,
			court_name_custom TEXT NOT NULL DEFAULT '',
			image_paths TEXT NOT NULL DEFAULT '',
			opponent_name TEXT NOT NULL DEFAULT '',
			transportation_mode TEXT NOT NULL DEFAULT '小电驴',
			transportation_fee REAL NOT NULL DEFAULT 0,
			match_participant_count INTEGER NOT NULL DEFAULT 0,
			match_result TEXT NOT NULL DEFAULT '',
			discount_percentage INTEGER NOT NULL DEFAULT 100,
			used_stringing_record_id INTEGER NOT NULL DEFAULT 0,
			training_intensity TEXT NOT NULL DEFAULT '',
			travel_minutes INTEGER NOT NULL DEFAULT 0
		);
		CREATE INDEX IF NOT EXISTS idx_tennis_records_ts ON tennis_records(timestamp DESC);`,

		`CREATE TABLE IF NOT EXISTS courts (
			id INTEGER PRIMARY KEY,
			name TEXT NOT NULL,
			location TEXT NOT NULL DEFAULT '',
			type TEXT NOT NULL DEFAULT '',
			notes TEXT NOT NULL DEFAULT '',
			rating INTEGER NOT NULL DEFAULT 0,
			image_paths TEXT NOT NULL DEFAULT '',
			facilities TEXT NOT NULL DEFAULT '',
			other_tags TEXT NOT NULL DEFAULT '',
			distance TEXT NOT NULL DEFAULT ''
		);`,

		`CREATE TABLE IF NOT EXISTS partners (
			id INTEGER PRIMARY KEY,
			name TEXT NOT NULL,
			gender TEXT NOT NULL DEFAULT '',
			partner_type TEXT NOT NULL DEFAULT '约球',
			note TEXT NOT NULL DEFAULT ''
		);`,

		`CREATE TABLE IF NOT EXISTS match_watching_records (
			id INTEGER PRIMARY KEY,
			timestamp INTEGER NOT NULL,
			title TEXT NOT NULL DEFAULT '',
			location TEXT NOT NULL DEFAULT '',
			price REAL NOT NULL DEFAULT 0,
			description TEXT NOT NULL DEFAULT '',
			image_paths TEXT NOT NULL DEFAULT '',
			cover_image_path TEXT NOT NULL DEFAULT '',
			notes TEXT NOT NULL DEFAULT ''
		);`,

		`CREATE TABLE IF NOT EXISTS ai_reports (
			id INTEGER PRIMARY KEY,
			timestamp INTEGER NOT NULL,
			content TEXT NOT NULL DEFAULT '',
			summary TEXT NOT NULL DEFAULT ''
		);`,

		`CREATE TABLE IF NOT EXISTS tags (
			id INTEGER PRIMARY KEY,
			name TEXT NOT NULL UNIQUE,
			color TEXT NOT NULL DEFAULT '#FF9800'
		);`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			log.Printf("[tennis] InitSchema: %v", err)
		}
	}

	// === 迁移：确保旧表有新增列 ===
	migrations := []struct {
		table, col, def string
	}{
		{"tennis_records", "tags", "TEXT NOT NULL DEFAULT ''"},
		{"tennis_records", "match_mode", "TEXT NOT NULL DEFAULT ''"},
		{"tennis_records", "score", "TEXT NOT NULL DEFAULT ''"},
		{"tennis_records", "is_cancelled", "INTEGER NOT NULL DEFAULT 0"},
		{"tennis_records", "court_name_custom", "TEXT NOT NULL DEFAULT ''"},
		{"tennis_records", "opponent_name", "TEXT NOT NULL DEFAULT ''"},
		{"tennis_records", "transportation_mode", "TEXT NOT NULL DEFAULT '小电驴'"},
		{"tennis_records", "transportation_fee", "REAL NOT NULL DEFAULT 0"},
		{"tennis_records", "match_participant_count", "INTEGER NOT NULL DEFAULT 0"},
		{"tennis_records", "match_result", "TEXT NOT NULL DEFAULT ''"},
		{"tennis_records", "discount_percentage", "INTEGER NOT NULL DEFAULT 100"},
		{"tennis_records", "used_stringing_record_id", "INTEGER NOT NULL DEFAULT 0"},
		{"tennis_records", "training_intensity", "TEXT NOT NULL DEFAULT ''"},
		{"tennis_records", "travel_minutes", "INTEGER NOT NULL DEFAULT 0"},
	}
	for _, m := range migrations {
		if !columnExists(db, m.table, m.col) {
			sql := fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s %s", m.table, m.col, m.def)
			if _, err := db.Exec(sql); err != nil {
				log.Printf("[tennis] migrate %s.%s: %v", m.table, m.col, err)
			} else {
				log.Printf("[tennis] migrated: added %s.%s", m.table, m.col)
			}
		}
	}
}

func columnExists(db *sql.DB, table, col string) bool {
	rows, err := db.Query(fmt.Sprintf("PRAGMA table_info(%s)", table))
	if err != nil {
		return false
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull, pk int
		var dflt any
		rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk)
		if name == col {
			return true
		}
	}
	return false
}

// ImportSnapshotZip 解析快照 zip，解压媒体文件并写入 DB。
// ImportStats 导入快照后的统计信息
type ImportStats struct {
	RecordsNew    int `json:"recordsNew"`
	RecordsUpdate int `json:"recordsUpdate"`
	CourtsTotal   int `json:"courtsTotal"`
	PartnersTotal int `json:"partnersTotal"`
}

func ImportSnapshotZip(db *sql.DB, zipPath string, mediaRoot string) (ImportStats, error) {
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return ImportStats{}, fmt.Errorf("open zip: %w", err)
	}
	defer zr.Close()

	mediaDir := filepath.Join(mediaRoot, "media")
	os.MkdirAll(mediaDir, 0o755)

	var dataJSON []byte
	for _, f := range zr.File {
		name := filepath.ToSlash(f.Name)
		if strings.HasSuffix(name, "/") || strings.Contains(name, "..") {
			continue
		}
		if name == "data.json" {
			rc, _ := f.Open()
			dataJSON, _ = io.ReadAll(rc)
			rc.Close()
			continue
		}
		// TennisLog 的图片 zip 目录叫 images/（不是 diet 的 media/）
		if strings.HasPrefix(name, "images/") {
			dst := filepath.Join(mediaDir, filepath.Base(name))
			extractZipFile(f, dst)
		}
	}

	if dataJSON == nil {
		return ImportStats{}, fmt.Errorf("data.json not found in zip")
	}

	var doc map[string]any
	if err := json.Unmarshal(dataJSON, &doc); err != nil {
		return ImportStats{}, fmt.Errorf("parse data.json: %w", err)
	}

	tx, err := db.Begin()
	if err != nil {
		return ImportStats{}, err
	}
	defer tx.Rollback()

	// 导入前先查现存 records id 集合，用来区分新增 vs 更新
	existingIDs := map[int64]bool{}
	if rows, err := tx.Query(`SELECT id FROM tennis_records`); err == nil {
		for rows.Next() {
			var id int64
			if rows.Scan(&id) == nil {
				existingIDs[id] = true
			}
		}
		rows.Close()
	}

	stats := ImportStats{}

	// 1. tennis_records — INSERT OR REPLACE，同时统计新增/更新
	if arr, ok := doc["records"].([]any); ok {
		// 收集 zip 里所有 id
		zipIDs := map[int64]bool{}
		for _, item := range arr {
			if o, ok := item.(map[string]any); ok {
				id := int64d(o["id"])
				if id > 0 {
					zipIDs[id] = true
				}
			}
		}
		for id := range zipIDs {
			if existingIDs[id] {
				stats.RecordsUpdate++
			} else {
				stats.RecordsNew++
			}
		}

		stmt, _ := tx.Prepare(`INSERT OR REPLACE INTO tennis_records
			(id,timestamp,duration_minutes,court_id,partner,type,appoint_type,fee,notes,tags,
			 match_mode,score,is_cancelled,court_name_custom,image_paths,opponent_name,
			 transportation_mode,transportation_fee,match_participant_count,match_result,
			 discount_percentage,used_stringing_record_id,training_intensity,travel_minutes)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
		defer stmt.Close()
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			_, err := stmt.Exec(
				int64d(o["id"]), int64d(o["timestamp"]),
				int64d(o["durationMinutes"]), int64d(o["courtId"]),
				strd(o["partner"]), strd(o["type"]), strd(o["appointType"], "约球"),
				f64d(o["fee"]), strd(o["notes"]), strd(o["tags"]),
				strd(o["matchMode"]), strd(o["score"]),
				int64d(o["isCancelled"]), strd(o["courtNameCustom"]),
				rewriteTenantPaths(joinAnyPaths(o["imagePaths"])),
				strd(o["opponentName"]),
				strd(o["transportationMode"], "小电驴"), f64d(o["transportationFee"]),
				int64d(o["matchParticipantCount"]), strd(o["matchResult"]),
				int64d(o["discountPercentage"], 100),
				int64d(o["usedStringingRecordId"]), strd(o["trainingIntensity"]),
				int64d(o["travelMinutes"]),
			)
			if err != nil {
				log.Printf("[tennis] import record err: %v", err)
			}
		}
	}

	// 2. courts
	if arr, ok := doc["courts"].([]any); ok {
		stats.CourtsTotal = len(arr)
		stmt, _ := tx.Prepare(`INSERT OR REPLACE INTO courts
			(id,name,location,type,notes,rating,image_paths,facilities,other_tags,distance)
			VALUES(?,?,?,?,?,?,?,?,?,?)`)
		defer stmt.Close()
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			stmt.Exec(
				int64d(o["id"]), strd(o["name"]), strd(o["location"]),
				strd(o["type"]), strd(o["notes"]), int64d(o["rating"]),
				rewriteTenantPaths(joinAnyPaths(o["imagePaths"])),
				strd(o["facilities"]), strd(o["otherTags"]), strd(o["distance"]),
			)
		}
	}

	// 3. partners
	if arr, ok := doc["partners"].([]any); ok {
		stats.PartnersTotal = len(arr)
		stmt, _ := tx.Prepare(`INSERT OR REPLACE INTO partners
			(id,name,gender,partner_type,note)
			VALUES(?,?,?,?,?)`)
		defer stmt.Close()
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			stmt.Exec(
				int64d(o["id"]), strd(o["name"]), strd(o["gender"]),
				strd(o["partnerType"], "约球"), strd(o["note"]),
			)
		}
	}

	// 4. match_watching_records
	if arr, ok := doc["matchWatchingRecords"].([]any); ok {
		stmt, _ := tx.Prepare(`INSERT OR REPLACE INTO match_watching_records
			(id,timestamp,title,location,price,description,image_paths,cover_image_path,notes)
			VALUES(?,?,?,?,?,?,?,?,?)`)
		defer stmt.Close()
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			stmt.Exec(
				int64d(o["id"]), int64d(o["timestamp"]),
				strd(o["title"]), strd(o["location"]),
				f64d(o["price"]), strd(o["description"]),
				rewriteTenantPaths(joinAnyPaths(o["imagePaths"])),
				rewriteTenantPaths(joinAnyPaths(o["coverImagePath"])),
				strd(o["notes"]),
			)
		}
	}

	// 5. ai_reports
	if arr, ok := doc["aiReports"].([]any); ok {
		stmt, _ := tx.Prepare(`INSERT OR REPLACE INTO ai_reports
			(id,timestamp,content,summary)
			VALUES(?,?,?,?)`)
		defer stmt.Close()
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			stmt.Exec(
				int64d(o["id"]), int64d(o["timestamp"]),
				strd(o["content"]), strd(o["summary"]),
			)
		}
	}

	// 6. tags — 手机端独立标签表
	if arr, ok := doc["tags"].([]any); ok {
		stmt, _ := tx.Prepare(`INSERT OR REPLACE INTO tags (id,name,color) VALUES(?,?,?)`)
		defer stmt.Close()
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			stmt.Exec(
				int64d(o["id"]),
				strd(o["name"]),
				strd(o["colorHex"], "#FF9800"),
			)
		}
	}

	if err := tx.Commit(); err != nil {
		return ImportStats{}, err
	}
	return stats, nil
}

func rewriteTenantPaths(raw string) string {
	// 兼容换行 / 逗号 / JSON 数组三种分隔（与读取侧 splitPaths 保持一致）
	parts := splitPaths(raw)
	if len(parts) == 0 {
		return ""
	}
	var out []string
	for _, line := range parts {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "tennislog/") {
			out = append(out, line)
			continue
		}
		name := filepath.Base(line)
		if name == "" || name == "." {
			continue
		}
		out = append(out, filepath.ToSlash(filepath.Join("tennislog", "media", name)))
	}
	return strings.Join(out, "\n")
}

func extractZipFile(zf *zip.File, dst string) {
	if zf.FileInfo().IsDir() {
		return
	}
	os.MkdirAll(filepath.Dir(dst), 0o755)
	rc, err := zf.Open()
	if err != nil {
		return
	}
	defer rc.Close()
	out, err := os.Create(dst)
	if err != nil {
		return
	}
	defer out.Close()
	io.Copy(out, rc)
}

// ---- helpers ----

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

func f64d(v any, defs ...float64) float64 {
	def := 0.0
	if len(defs) > 0 {
		def = defs[0]
	}
	if x, ok := v.(float64); ok {
		return x
	}
	return def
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

// joinAnyPaths 把 data.json 里的图片字段（可能是字符串或 JSON 数组）拼成换行分隔字符串。
// 手机端有时把 imagePaths 存成数组，strd 只认 string 会直接丢空，这里兼容数组。
func joinAnyPaths(v any) string {
	if v == nil {
		return ""
	}
	switch x := v.(type) {
	case string:
		return x
	case []any:
		var parts []string
		for _, item := range x {
			if s, ok := item.(string); ok {
				s = strings.TrimSpace(s)
				if s != "" {
					parts = append(parts, s)
				}
			}
		}
		return strings.Join(parts, "\n")
	}
	return ""
}
