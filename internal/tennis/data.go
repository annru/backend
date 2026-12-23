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
			note TEXT NOT NULL DEFAULT '',
			avatar TEXT NOT NULL DEFAULT '',
			created_date TEXT NOT NULL DEFAULT '',
			out_of_town INTEGER NOT NULL DEFAULT 0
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

		// 保留手机端独有表（穿线记录 stringingRecords、体能 physicalRecords、资产 assetItems/assetCategories、
		// 网球日记 diaries、耗材 ballPurchaseRecords、settings、hiddenPhotoPaths 等），
		// 确保 /api/tennis/export 实时导出时无损回传，不再丢失手机端数据。
		`CREATE TABLE IF NOT EXISTS mobile_passthrough (
			key TEXT PRIMARY KEY,
			payload TEXT NOT NULL,
			updated_at INTEGER NOT NULL DEFAULT 0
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
		{"partners", "avatar", "TEXT NOT NULL DEFAULT ''"},
		{"partners", "created_date", "TEXT NOT NULL DEFAULT ''"},
		{"partners", "out_of_town", "INTEGER NOT NULL DEFAULT 0"},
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
	extractedMedia := map[string]bool{}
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
		// partners 子目录直接解压到统一标准头像目录 tennis/partners/xxx.jpg，
		// 其余媒体解压到 media/ 下（保留子目录结构）。
		if strings.HasPrefix(name, "images/") {
			rel := strings.TrimPrefix(name, "images/")
			if rel != "" && rel != name {
				var dst string
				if strings.HasPrefix(rel, "partners/") {
					sub := strings.TrimPrefix(rel, "partners/")
					dst = filepath.Join(mediaRoot, filepath.FromSlash(partnerAvatarFS), filepath.FromSlash(sub))
				} else {
					dst = filepath.Join(mediaDir, filepath.FromSlash(rel))
				}
				extractZipFile(f, dst)
				if _, err := os.Stat(dst); err == nil {
					extractedMedia[rel] = true
				}
			}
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
				strd(o["transportationMode"]), f64d(o["transportationFee"]),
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
	// 快照可能只带 images/ 下的短路径，也可能完全不带 avatar；
	// resolvePartnerAvatar 会优先使用新文件，并保留仍可访问的服务器头像。
	if arr, ok := doc["partners"].([]any); ok {
		stats.PartnersTotal = len(arr)
		// 先把 DB 里已有的 partner avatar 查出来
		existingAvatars := map[int64]string{}
		if rows2, err := tx.Query(`SELECT id, avatar FROM partners`); err == nil {
			for rows2.Next() {
				var pid int64
				var av string
				if rows2.Scan(&pid, &av) == nil && av != "" {
					existingAvatars[pid] = av
				}
			}
			rows2.Close()
		}
		stmt, _ := tx.Prepare(`INSERT OR REPLACE INTO partners
			(id,name,gender,partner_type,note,avatar,created_date,out_of_town)
			VALUES(?,?,?,?,?,?,?,?)`)
		defer stmt.Close()
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			pid := int64d(o["id"])
			// 兼容 createdDate（camelCase）和 created_date（snake_case）
			cd := strd(o["createdDate"])
			if cd == "" {
				cd = strd(o["created_date"])
			}
			ot := int64d(o["outOfTown"])
			if ot == 0 {
				ot = int64d(o["out_of_town"])
			}
			avatar := resolvePartnerAvatar(mediaRoot, strd(o["avatar"]), existingAvatars[pid], extractedMedia)
			stmt.Exec(
				pid, strd(o["name"]), strd(o["gender"]),
				strd(o["partnerType"], "约球"), strd(o["note"]),
				avatar, cd, ot,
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

	// 7. mobile_passthrough — 无损保存手机端独有模块（穿线记录、体能、资产、日记、耗材、设置等）
	// 空数组不覆盖历史非空数据，避免手机端清空后误同步把服务器留存的穿线记录也抹掉。
	handledKeys := map[string]bool{
		"records":              true,
		"courts":               true,
		"partners":             true,
		"matchWatchingRecords": true,
		"aiReports":            true,
		"tags":                 true,
	}
	if ptStmt, perr := tx.Prepare(`INSERT OR REPLACE INTO mobile_passthrough (key, payload, updated_at) VALUES (?, ?, strftime('%s','now'))`); perr == nil {
		defer ptStmt.Close()
		for k, v := range doc {
			if handledKeys[k] || v == nil {
				continue
			}
			if arr, isArr := v.([]any); isArr && len(arr) == 0 {
				continue
			}
			if raw, merr := json.Marshal(v); merr == nil {
				ptStmt.Exec(k, string(raw))
			}
		}
	}

	if err := tx.Commit(); err != nil {
		return ImportStats{}, err
	}
	return stats, nil
}

// 头像统一存储目录：所有 partner 头像最终都存在 storage/tennislog/tennis/partners/
// DB 里 avatar 字段统一存 "tennislog/tennis/partners/{filename}" 这个格式
const (
	partnerAvatarDir = "tennislog/tennis/partners"
	partnerAvatarFS  = "tennis/partners" // 相对 mediaRoot 的文件系统路径
)

// buildPartnerAvatarPath 给定文件名（必须是 baseName，如 partner_8_1796870912232.jpg），
// 返回统一标准路径 "tennislog/tennis/partners/{baseName}"
func buildPartnerAvatarPath(baseName string) string {
	return filepath.ToSlash(filepath.Join(partnerAvatarDir, filepath.Base(baseName)))
}

// copyAvatarFile 把 src 复制到 dst（自动建目录）。
func copyAvatarFile(src, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		_ = os.Remove(dst)
		return err
	}
	return out.Close()
}

// ensurePartnerAvatarOnDisk 确保 baseName 对应的头像文件真实存在于标准目录
// mediaRoot/tennis/partners/{baseName}。
// 若标准目录缺失但旧目录（media/partners、media、partners）存在，则自动复制过去，
// 避免 DB 路径已改为 tennislog/tennis/partners/ 但前端访问 404 裂图。
func ensurePartnerAvatarOnDisk(mediaRoot, baseName string) bool {
	baseName = filepath.Base(strings.TrimSpace(baseName))
	if baseName == "" || baseName == "." || baseName == string(filepath.Separator) {
		return false
	}
	stdAbs := filepath.Join(mediaRoot, filepath.FromSlash(partnerAvatarFS), baseName)
	if _, err := os.Stat(stdAbs); err == nil {
		return true
	}
	legacyCandidates := []string{
		filepath.Join(mediaRoot, "media", "partners", baseName),
		filepath.Join(mediaRoot, "media", baseName),
		filepath.Join(mediaRoot, "partners", baseName),
	}
	for _, src := range legacyCandidates {
		if info, err := os.Stat(src); err == nil && !info.IsDir() {
			if err := copyAvatarFile(src, stdAbs); err == nil {
				log.Printf("[avatar-sync] copied %s → %s", src, stdAbs)
				return true
			} else {
				log.Printf("[avatar-sync] copy failed %s → %s: %v", src, stdAbs, err)
			}
		}
	}
	return false
}

// resolvePartnerAvatar 把手机快照中相对 images/ 的头像路径转换为统一标准路径，
// 并确保对应文件已落盘到 mediaRoot/tennis/partners/{baseName}。
func resolvePartnerAvatar(mediaRoot, incoming, existing string, extractedMedia map[string]bool) string {
	incoming = strings.TrimLeft(filepath.ToSlash(strings.TrimSpace(incoming)), "/")
	existing = strings.TrimLeft(filepath.ToSlash(strings.TrimSpace(existing)), "/")
	if strings.Contains(incoming, "..") {
		incoming = ""
	}
	if strings.Contains(existing, "..") {
		existing = ""
	}

	// 找文件名 base：优先级 incoming > existing
	var baseName string
	if b := filepath.Base(incoming); b != "" && b != "." && b != string(filepath.Separator) {
		baseName = b
	} else if b := filepath.Base(existing); b != "" && b != "." && b != string(filepath.Separator) {
		baseName = b
	}

	if baseName == "" {
		return ""
	}

	// 若文件在任意候选目录（标准目录或旧 media/partners、media、partners），确保同步到标准目录
	if ensurePartnerAvatarOnDisk(mediaRoot, baseName) {
		return buildPartnerAvatarPath(baseName)
	}

	// zip 里带了 images/partners/xxx.jpg 或 images/xxx.jpg
	for _, rel := range []string{
		filepath.ToSlash(filepath.Join("partners", baseName)),
		baseName,
	} {
		if extractedMedia[rel] {
			return buildPartnerAvatarPath(baseName)
		}
	}

	// 找不到文件但有文件名：还是返回标准路径（上传时会落到标准目录，文件可能稍后到位）
	if incoming != "" || existing != "" {
		return buildPartnerAvatarPath(baseName)
	}

	return ""
}

// fixPartnerAvatarPaths 启动时扫 DB：
// 1. 确保每个头像文件都真实存在于标准目录 mediaRoot/tennis/partners/{baseName}（从旧目录自动补齐）；
// 2. 把非标准格式的 partner.avatar 统一修正为 tennislog/tennis/partners/{baseName}。
func fixPartnerAvatarPaths(db *sql.DB, mediaRoot string) {
	rows, err := db.Query(`SELECT id, avatar FROM partners WHERE avatar != ''`)
	if err != nil {
		return
	}
	defer rows.Close()

	type todoItem struct {
		id     int64
		avatar string
		base   string
	}
	var items []todoItem
	for rows.Next() {
		var pid int64
		var avatar string
		if rows.Scan(&pid, &avatar) != nil {
			continue
		}
		base := filepath.Base(avatar)
		if base == "" || base == "." {
			continue
		}
		items = append(items, todoItem{id: pid, avatar: avatar, base: base})
	}
	rows.Close()

	var fixedPath, syncedFile int
	for _, it := range items {
		stdAbs := filepath.Join(mediaRoot, filepath.FromSlash(partnerAvatarFS), it.base)
		hadStd := false
		if _, err := os.Stat(stdAbs); err == nil {
			hadStd = true
		}
		found := ensurePartnerAvatarOnDisk(mediaRoot, it.base)
		if !hadStd && found {
			syncedFile++
		}

		stdPath := buildPartnerAvatarPath(it.base)
		if it.avatar == stdPath {
			continue
		}
		if _, err := db.Exec(`UPDATE partners SET avatar=? WHERE id=?`, stdPath, it.id); err == nil {
			fixedPath++
			if found {
				log.Printf("[avatar-fix] partner %d: %s → %s (disk match)", it.id, it.avatar, stdPath)
			} else {
				log.Printf("[avatar-fix] partner %d: %s → %s (no disk file)", it.id, it.avatar, stdPath)
			}
		}
	}
	if fixedPath > 0 || syncedFile > 0 {
		log.Printf("[avatar-fix] 修正 %d 条 DB 路径，补齐 %d 个头像文件到 %s", fixedPath, syncedFile, partnerAvatarFS)
	}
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

// ExportZipFromDB 从 DB 实时打包一个和手机端兼容的快照 zip 到目标临时文件。
// 返回 zip 绝对路径。媒体文件统一放到 zip 的 images/ 目录。
// 写入完成后调用方负责 os.Remove(zipPath)。
func ExportZipFromDB(db *sql.DB, mediaRoot string, zipPath string) error {
	var err error

	// 收集媒体文件：map[zip内images/xxx路径] = 磁盘绝对路径
	mediaFiles := map[string]string{}
	addMedia := func(dbPath string, zipSubDir string) string {
		// dbPath 形如 "tennislog/media/xxx.jpg"、"partners/xxx.jpg" 或 "xxx.jpg"
		if dbPath == "" {
			return ""
		}
		base := filepath.Base(dbPath)
		if base == "" {
			return ""
		}
		zipKey := filepath.ToSlash(filepath.Join("images", zipSubDir, base))
		if _, exists := mediaFiles[zipKey]; exists {
			return filepath.ToSlash(filepath.Join(zipSubDir, base))
		}

		// 尝试定位磁盘文件：优先按标准路径查找，缺失时自动回退旧目录，避免导出漏图
		var diskAbs string
		candidates := []string{}
		if strings.HasPrefix(dbPath, "tennislog/") {
			candidates = append(candidates, filepath.Join(mediaRoot, filepath.FromSlash(strings.TrimPrefix(dbPath, "tennislog/"))))
		}
		if zipSubDir == "partners" {
			candidates = append(candidates,
				filepath.Join(mediaRoot, filepath.FromSlash(partnerAvatarFS), base),
				filepath.Join(mediaRoot, "media", "partners", base),
				filepath.Join(mediaRoot, "partners", base),
			)
		}
		candidates = append(candidates,
			filepath.Join(mediaRoot, filepath.FromSlash(dbPath)),
			filepath.Join(mediaRoot, "media", filepath.FromSlash(dbPath)),
			filepath.Join(mediaRoot, "media", base),
		)
		for _, c := range candidates {
			if info, err := os.Stat(c); err == nil && !info.IsDir() {
				diskAbs = c
				break
			}
		}
		// 最后兜底：即使文件不存在也记录一个候选（export 时 Stat 会跳过）
		if diskAbs == "" {
			diskAbs = filepath.Join(mediaRoot, "media", base)
		}
		mediaFiles[zipKey] = diskAbs
		return filepath.ToSlash(filepath.Join(zipSubDir, base))
	}
	addMediaMulti := func(raw string, zipSubDir string) string {
		parts := strings.Split(raw, "\n")
		var out []string
		for _, p := range parts {
			p = strings.TrimSpace(p)
			if p == "" {
				continue
			}
			mapped := addMedia(p, zipSubDir)
			if mapped != "" {
				out = append(out, mapped)
			}
		}
		return strings.Join(out, ",")
	}

	// 1. tennis_records
	records := []map[string]any{}
	if rows, qerr := db.Query(`SELECT * FROM tennis_records`); qerr == nil {
		cols, _ := rows.Columns()
		for rows.Next() {
			vals := make([]any, len(cols))
			ptrs := make([]any, len(cols))
			for i := range vals {
				ptrs[i] = &vals[i]
			}
			if rows.Scan(ptrs...) != nil {
				continue
			}
			row := map[string]any{}
			for i, c := range cols {
				row[c] = vals[i]
			}
			row["image_paths"] = addMediaMulti(strval(row["image_paths"]), "")
			records = append(records, row)
		}
		rows.Close()
	}

	// 2. courts
	courts := []map[string]any{}
	if rows, qerr := db.Query(`SELECT * FROM courts`); qerr == nil {
		cols, _ := rows.Columns()
		for rows.Next() {
			vals := make([]any, len(cols))
			ptrs := make([]any, len(cols))
			for i := range vals {
				ptrs[i] = &vals[i]
			}
			if rows.Scan(ptrs...) != nil {
				continue
			}
			row := map[string]any{}
			for i, c := range cols {
				row[c] = vals[i]
			}
			row["image_paths"] = addMediaMulti(strval(row["image_paths"]), "")
			courts = append(courts, row)
		}
		rows.Close()
	}

	// 3. partners
	partners := []map[string]any{}
	if rows, qerr := db.Query(`SELECT * FROM partners`); qerr == nil {
		cols, _ := rows.Columns()
		for rows.Next() {
			vals := make([]any, len(cols))
			ptrs := make([]any, len(cols))
			for i := range vals {
				ptrs[i] = &vals[i]
			}
			if rows.Scan(ptrs...) != nil {
				continue
			}
			row := map[string]any{}
			for i, c := range cols {
				row[c] = vals[i]
			}
			row["avatar"] = addMedia(strval(row["avatar"]), "partners")
			partners = append(partners, row)
		}
		rows.Close()
	}

	// 4. tags
	tags := []map[string]any{}
	if rows, qerr := db.Query(`SELECT id, name, color FROM tags`); qerr == nil {
		for rows.Next() {
			var id int64
			var name, color string
			if rows.Scan(&id, &name, &color) == nil {
				tags = append(tags, map[string]any{"id": id, "name": name, "color": color})
			}
		}
		rows.Close()
	}

	// 5. match_watching_records
	matchWatching := []map[string]any{}
	if rows, qerr := db.Query(`SELECT * FROM match_watching_records`); qerr == nil {
		cols, _ := rows.Columns()
		for rows.Next() {
			vals := make([]any, len(cols))
			ptrs := make([]any, len(cols))
			for i := range vals {
				ptrs[i] = &vals[i]
			}
			if rows.Scan(ptrs...) != nil {
				continue
			}
			row := map[string]any{}
			for i, c := range cols {
				row[c] = vals[i]
			}
			row["image_paths"] = addMediaMulti(strval(row["image_paths"]), "")
			row["cover_image_path"] = addMedia(strval(row["cover_image_path"]), "")
			matchWatching = append(matchWatching, row)
		}
		rows.Close()
	}

	// 6. ai_reports
	aiReports := []map[string]any{}
	if rows, qerr := db.Query(`SELECT * FROM ai_reports`); qerr == nil {
		cols, _ := rows.Columns()
		for rows.Next() {
			vals := make([]any, len(cols))
			ptrs := make([]any, len(cols))
			for i := range vals {
				ptrs[i] = &vals[i]
			}
			if rows.Scan(ptrs...) != nil {
				continue
			}
			row := map[string]any{}
			for i, c := range cols {
				row[c] = vals[i]
			}
			aiReports = append(aiReports, row)
		}
		rows.Close()
	}

	// 序列化：snake_case → camelCase
	root := map[string]any{
		"records":              convertRecordsToJSON(records),
		"courts":               convertCourtsToJSON(courts),
		"partners":             convertPartnersToJSON(partners),
		"tags":                 convertTagsToJSON(tags),
		"matchWatchingRecords": convertMatchWatchingToJSON(matchWatching),
		"aiReports":            convertAIReportsToJSON(aiReports),
	}

	// 7. 合并手机端独有模块（穿线记录、体能、资产、日记、耗材、设置等），并一并打包其关联图片
	if rows, qerr := db.Query(`SELECT key, payload FROM mobile_passthrough`); qerr == nil {
		for rows.Next() {
			var k, payload string
			if rows.Scan(&k, &payload) != nil || k == "" {
				continue
			}
			if _, exists := root[k]; exists {
				continue
			}
			var val any
			if json.Unmarshal([]byte(payload), &val) != nil {
				continue
			}
			root[k] = val
			// 顺带把 stringingRecords / physicalRecords / ballPurchaseRecords 里的图片打包进 zip
			if arr, ok := val.([]any); ok {
				for _, item := range arr {
					if m, ok := item.(map[string]any); ok {
						if imgStr, ok := m["imagePaths"].(string); ok && imgStr != "" {
							for _, part := range strings.FieldsFunc(imgStr, func(r rune) bool { return r == '\n' || r == ',' }) {
								part = strings.TrimSpace(part)
								if part != "" {
									addMedia(part, "")
								}
							}
						}
					}
				}
			}
		}
		rows.Close()
	}

	dataBytes, err := json.MarshalIndent(root, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal data.json: %w", err)
	}

	// 写 zip
	f, err := os.Create(zipPath)
	if err != nil {
		return fmt.Errorf("create zip: %w", err)
	}
	defer f.Close()

	zw := zip.NewWriter(f)
	defer zw.Close()

	// data.json
	w, err := zw.Create("data.json")
	if err != nil {
		return err
	}
	if _, err = w.Write(dataBytes); err != nil {
		return err
	}

	// media files
	for zipKey, diskAbs := range mediaFiles {
		if _, err := os.Stat(diskAbs); err != nil {
			continue
		}
		w, err := zw.Create(zipKey)
		if err != nil {
			continue
		}
		fi, err := os.Open(diskAbs)
		if err != nil {
			continue
		}
		io.Copy(w, fi)
		fi.Close()
	}

	return nil
}

func strval(v any) string {
	if v == nil {
		return ""
	}
	switch x := v.(type) {
	case string:
		return x
	case []byte:
		return string(x)
	default:
		return fmt.Sprintf("%v", v)
	}
}

// ---------- snake_case → camelCase 转换 ----------

func convertRecordsToJSON(rows []map[string]any) []map[string]any {
	out := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		m := map[string]any{}
		m["id"] = toInt64(r["id"])
		m["timestamp"] = toInt64(r["timestamp"])
		m["durationMinutes"] = toInt64(r["duration_minutes"])
		m["courtId"] = toInt64(r["court_id"])
		m["partner"] = strval(r["partner"])
		m["type"] = strval(r["type"])
		m["appointType"] = defStr(r["appoint_type"], "约球")
		m["fee"] = toFloat64(r["fee"])
		m["notes"] = strval(r["notes"])
		m["tags"] = strval(r["tags"])
		m["matchMode"] = strval(r["match_mode"])
		m["score"] = strval(r["score"])
		m["isCancelled"] = toInt64(r["is_cancelled"]) == 1
		m["courtNameCustom"] = strval(r["court_name_custom"])
		m["imagePaths"] = strval(r["image_paths"])
		m["opponentName"] = strval(r["opponent_name"])
		m["transportationMode"] = strval(r["transportation_mode"])
		m["transportationFee"] = toFloat64(r["transportation_fee"])
		m["matchParticipantCount"] = toInt64(r["match_participant_count"])
		m["matchResult"] = strval(r["match_result"])
		m["discountPercentage"] = toInt64(r["discount_percentage"])
		m["usedStringingRecordId"] = toInt64(r["used_stringing_record_id"])
		m["trainingIntensity"] = strval(r["training_intensity"])
		m["travelMinutes"] = toInt64(r["travel_minutes"])
		out = append(out, m)
	}
	return out
}

func convertCourtsToJSON(rows []map[string]any) []map[string]any {
	out := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		m := map[string]any{}
		m["id"] = toInt64(r["id"])
		m["name"] = strval(r["name"])
		m["location"] = strval(r["location"])
		m["type"] = strval(r["type"])
		m["notes"] = strval(r["notes"])
		m["rating"] = toInt64(r["rating"])
		m["imagePaths"] = strval(r["image_paths"])
		m["facilities"] = strval(r["facilities"])
		m["otherTags"] = strval(r["other_tags"])
		m["distance"] = strval(r["distance"])
		out = append(out, m)
	}
	return out
}

func convertPartnersToJSON(rows []map[string]any) []map[string]any {
	out := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		m := map[string]any{}
		m["id"] = toInt64(r["id"])
		m["name"] = strval(r["name"])
		m["gender"] = strval(r["gender"])
		m["partnerType"] = defStr(r["partner_type"], "约球")
		m["note"] = strval(r["note"])
		m["avatar"] = strval(r["avatar"])
		m["createdDate"] = strval(r["created_date"])
		m["outOfTown"] = toInt64(r["out_of_town"])
		out = append(out, m)
	}
	return out
}

func convertTagsToJSON(rows []map[string]any) []map[string]any {
	out := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		m := map[string]any{}
		m["id"] = toInt64(r["id"])
		m["name"] = strval(r["name"])
		m["colorHex"] = strval(r["color"])
		out = append(out, m)
	}
	return out
}

func convertMatchWatchingToJSON(rows []map[string]any) []map[string]any {
	out := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		m := map[string]any{}
		m["id"] = toInt64(r["id"])
		m["timestamp"] = toInt64(r["timestamp"])
		m["title"] = strval(r["title"])
		m["location"] = strval(r["location"])
		m["price"] = toFloat64(r["price"])
		m["description"] = strval(r["description"])
		m["imagePaths"] = strval(r["image_paths"])
		m["coverImagePath"] = strval(r["cover_image_path"])
		m["notes"] = strval(r["notes"])
		out = append(out, m)
	}
	return out
}

func convertAIReportsToJSON(rows []map[string]any) []map[string]any {
	out := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		m := map[string]any{}
		m["id"] = toInt64(r["id"])
		m["timestamp"] = toInt64(r["timestamp"])
		m["content"] = strval(r["content"])
		m["summary"] = strval(r["summary"])
		out = append(out, m)
	}
	return out
}

func toInt64(v any) int64 {
	switch x := v.(type) {
	case nil:
		return 0
	case int64:
		return x
	case int:
		return int64(x)
	case float64:
		return int64(x)
	case []byte:
		var i int64
		fmt.Sscanf(string(x), "%d", &i)
		return i
	default:
		return 0
	}
}

func toFloat64(v any) float64 {
	switch x := v.(type) {
	case nil:
		return 0
	case float64:
		return x
	case float32:
		return float64(x)
	case int:
		return float64(x)
	case int64:
		return float64(x)
	default:
		return 0
	}
}

func defStr(v any, def string) string {
	s := strval(v)
	if s == "" {
		return def
	}
	return s
}
