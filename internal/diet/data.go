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
			stmt.Exec(int64d(o["id"]), int64d(o["recordId"]), emrImageFileName(o), int64d(o["sortOrder"]))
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

// emrImageFileName 手机端备份里图片字段是 localPath（绝对路径），服务器统一只存文件名。
func emrImageFileName(o map[string]any) string {
	if n := strd(o["fileName"]); n != "" {
		return filepath.Base(n)
	}
	if p := strd(o["localPath"]); p != "" {
		return filepath.Base(p)
	}
	return ""
}

// ===================== 快照导出（服务器 → 手机恢复） =====================

const (
	androidMediaPrefix = "/data/user/0/com.annru.healthydietlog/files/media/"
	androidEmrPrefix   = "/data/user/0/com.annru.healthydietlog/files/medical_images/"
)

// ExportMergedSnapshot 以最新上传的快照为底，把服务器当前 DB 中的 diet / emr 数据
// 合并进去，生成可供手机端恢复的新 zip。
// 食材(ingredients)、采购(purchases)等服务器不保存的模块保留快照原样，避免丢失。
// 返回生成的临时 zip 路径，调用方用完后自行删除。
func ExportMergedSnapshot(db *sql.DB, storageDir string) (string, error) {
	doc := map[string]any{}
	var srcZip *zip.ReadCloser
	mediaSeen := map[string]bool{}

	var latest string
	if err := db.QueryRow(`SELECT file_name FROM snapshots WHERE project='diet' ORDER BY created_at DESC LIMIT 1`).Scan(&latest); err == nil && latest != "" {
		if zr, err := zip.OpenReader(filepath.Join(storageDir, latest)); err == nil {
			srcZip = zr
			defer srcZip.Close()
			for _, f := range zr.File {
				name := filepath.ToSlash(f.Name)
				switch {
				case name == "data.json":
					if rc, err := f.Open(); err == nil {
						b, _ := io.ReadAll(rc)
						rc.Close()
						json.Unmarshal(b, &doc)
					}
				case strings.HasPrefix(name, "media/"), strings.HasPrefix(name, "emr_media/"):
					mediaSeen[name] = true
				}
			}
		}
	}

	mediaPrefix := detectAndroidPrefix(doc, "records", "imageUris", androidMediaPrefix)
	emrPrefix := detectAndroidPrefix(doc, "emrImages", "localPath", androidEmrPrefix)

	if err := mergeDietData(db, doc, mediaPrefix); err != nil {
		return "", err
	}
	if err := mergeEmrData(db, doc, emrPrefix); err != nil {
		return "", err
	}

	tmp := filepath.Join(storageDir, fmt.Sprintf("server_restore_%d.zip", time.Now().UnixNano()))
	out, err := os.Create(tmp)
	if err != nil {
		return "", err
	}
	zw := zip.NewWriter(out)

	if w, err := zw.Create("data.json"); err == nil {
		b, _ := json.MarshalIndent(doc, "", "  ")
		w.Write(b)
	}

	// 媒体文件用 Store 写入，避免对图片重复压缩
	copyMedia := func(name string, open func() (io.ReadCloser, error)) error {
		h := &zip.FileHeader{Name: name, Method: zip.Store}
		w, err := zw.CreateHeader(h)
		if err != nil {
			return err
		}
		rc, err := open()
		if err != nil {
			return err
		}
		defer rc.Close()
		_, err = io.Copy(w, rc)
		return err
	}
	if srcZip != nil {
		for _, f := range srcZip.File {
			name := filepath.ToSlash(f.Name)
			if name == "data.json" || strings.HasSuffix(name, "/") {
				continue
			}
			if strings.HasPrefix(name, "media/") || strings.HasPrefix(name, "emr_media/") {
				if err := copyMedia(name, f.Open); err != nil {
					log.Printf("[diet] export copy media %s: %v", name, err)
				}
			}
		}
	}
	// 补充服务器上新增（网页端上传）的媒体文件
	for _, sub := range []string{"media", "emr_media"} {
		dir := filepath.Join(storageDir, sub)
		entries, _ := os.ReadDir(dir)
		for _, e := range entries {
			if e.IsDir() {
				continue
			}
			name := sub + "/" + e.Name()
			if mediaSeen[name] {
				continue
			}
			fp := filepath.Join(dir, e.Name())
			if err := copyMedia(name, func() (io.ReadCloser, error) { return os.Open(fp) }); err != nil {
				log.Printf("[diet] export add media %s: %v", name, err)
			}
		}
	}

	if err := zw.Close(); err != nil {
		out.Close()
		os.Remove(tmp)
		return "", err
	}
	if err := out.Close(); err != nil {
		os.Remove(tmp)
		return "", err
	}
	return tmp, nil
}

// detectAndroidPrefix 从原快照里已有的路径推断手机端媒体目录前缀，推断不出则用默认值。
func detectAndroidPrefix(doc map[string]any, key string, field string, fallback string) string {
	arr, ok := doc[key].([]any)
	if !ok {
		return fallback
	}
	for _, item := range arr {
		o, ok := item.(map[string]any)
		if !ok {
			continue
		}
		for _, line := range strings.Split(strd(o[field]), "\n") {
			line = strings.TrimSpace(line)
			if line == "" {
				continue
			}
			dir := filepath.ToSlash(filepath.Dir(line))
			if dir != "" && dir != "." && dir != "/" {
				return strings.TrimSuffix(dir, "/") + "/"
			}
		}
	}
	return fallback
}

// toAndroidPaths 把服务器存储的 healthydietlog/media/xxx 路径列表转回手机端绝对路径列表。
func toAndroidPaths(raw string, prefix string) string {
	var out []string
	for _, line := range strings.Split(raw, "\n") {
		line = strings.Trim(strings.TrimSpace(line), `[]" `)
		if line == "" {
			continue
		}
		out = append(out, prefix+filepath.Base(line))
	}
	return strings.Join(out, "\n")
}

func mergeDietData(db *sql.DB, doc map[string]any, mediaPrefix string) error {
	// 原快照中引用系统相册的 content:// 图片不在 zip 内，恢复时必须保留原 URI
	origMedia := map[int64][2]string{}
	if arr, ok := doc["records"].([]any); ok {
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			origMedia[int64d(o["id"])] = [2]string{strd(o["imageUris"]), strd(o["videoUris"])}
		}
	}

	rows, err := db.Query(`SELECT id,timestamp,title,meal_type,meal_scene,shop_id,shop_name,tags,image_uris,video_uris,description,notes,recipe_id,dishes FROM diet_records`)
	if err != nil {
		return err
	}
	records := []any{}
	for rows.Next() {
		var id, ts int64
		var title, mealType, mealScene, shopName, tags, imageUris, videoUris, desc, notes, dishes string
		var shopID, recipeID sql.NullInt64
		if err := rows.Scan(&id, &ts, &title, &mealType, &mealScene, &shopID, &shopName, &tags, &imageUris, &videoUris, &desc, &notes, &recipeID, &dishes); err != nil {
			continue
		}
		img := toAndroidPaths(imageUris, mediaPrefix)
		vid := toAndroidPaths(videoUris, mediaPrefix)
		if orig, ok := origMedia[id]; ok {
			// 原备份里的 URI 可能带 JSON 转义反斜杠（content:\/\/...），先归一化
			origImg := strings.ReplaceAll(orig[0], `\/`, `/`)
			origVid := strings.ReplaceAll(orig[1], `\/`, `/`)
			if strings.Contains(origImg, "content://") {
				img = origImg
			}
			if strings.Contains(origVid, "content://") {
				vid = origVid
			}
		}
		m := map[string]any{
			"id": id, "timestamp": ts, "title": title, "mealType": mealType, "mealScene": mealScene,
			"shopName": shopName, "tags": tags,
			"imageUris":   img,
			"videoUris":   vid,
			"description": desc, "notes": notes, "dishes": dishes,
		}
		if shopID.Valid {
			m["shopId"] = shopID.Int64
		}
		if recipeID.Valid {
			m["recipeId"] = recipeID.Int64
		}
		records = append(records, m)
	}
	rows.Close()
	doc["records"] = records

	rows, err = db.Query(`SELECT id,name,color_hex,category_id FROM diet_tags`)
	if err != nil {
		return err
	}
	tags := []any{}
	for rows.Next() {
		var id, categoryID int64
		var name, color string
		if err := rows.Scan(&id, &name, &color, &categoryID); err != nil {
			continue
		}
		tags = append(tags, map[string]any{"id": id, "name": name, "colorHex": color, "categoryId": categoryID})
	}
	rows.Close()
	doc["tags"] = tags

	rows, err = db.Query(`SELECT id,name,sort_order FROM tag_categories`)
	if err != nil {
		return err
	}
	cats := []any{}
	for rows.Next() {
		var id, sortOrder int64
		var name string
		if err := rows.Scan(&id, &name, &sortOrder); err != nil {
			continue
		}
		cats = append(cats, map[string]any{"id": id, "name": name, "sortOrder": sortOrder})
	}
	rows.Close()
	doc["categories"] = cats

	rows, err = db.Query(`SELECT id,name,note,visit_count,last_visit_at,created_at FROM shops`)
	if err != nil {
		return err
	}
	shops := []any{}
	for rows.Next() {
		var id, visitCount, lastVisitAt, createdAt int64
		var name, note string
		if err := rows.Scan(&id, &name, &note, &visitCount, &lastVisitAt, &createdAt); err != nil {
			continue
		}
		shops = append(shops, map[string]any{
			"id": id, "name": name, "note": note,
			"visitCount": visitCount, "lastVisitAt": lastVisitAt, "createdAt": createdAt,
		})
	}
	rows.Close()
	doc["shops"] = shops

	rows, err = db.Query(`SELECT id,name,description,image_uris,video_uris,steps,notes,created_at,updated_at FROM diet_recipes`)
	if err != nil {
		return err
	}
	recipes := []any{}
	for rows.Next() {
		var id, createdAt, updatedAt int64
		var name, desc, imageUris, videoUris, steps, notes string
		if err := rows.Scan(&id, &name, &desc, &imageUris, &videoUris, &steps, &notes, &createdAt, &updatedAt); err != nil {
			continue
		}
		recipes = append(recipes, map[string]any{
			"id": id, "name": name, "description": desc,
			"imageUris": toAndroidPaths(imageUris, mediaPrefix),
			"videoUris": toAndroidPaths(videoUris, mediaPrefix),
			"steps": steps, "notes": notes, "createdAt": createdAt, "updatedAt": updatedAt,
		})
	}
	rows.Close()
	doc["recipes"] = recipes
	return nil
}

func mergeEmrData(db *sql.DB, doc map[string]any, emrPrefix string) error {
	rows, err := db.Query(`SELECT id,name,relationship,is_hidden FROM patients`)
	if err != nil {
		return err
	}
	patients := []any{}
	for rows.Next() {
		var id, hidden int64
		var name, rel string
		if err := rows.Scan(&id, &name, &rel, &hidden); err != nil {
			continue
		}
		patients = append(patients, map[string]any{"id": id, "name": name, "relationship": rel, "isHidden": hidden != 0})
	}
	rows.Close()
	doc["emrPatients"] = patients

	rows, err = db.Query(`SELECT id,name FROM tags`)
	if err != nil {
		return err
	}
	tags := []any{}
	for rows.Next() {
		var id int64
		var name string
		if err := rows.Scan(&id, &name); err != nil {
			continue
		}
		tags = append(tags, map[string]any{"id": id, "name": name, "color": "#2196F3"})
	}
	rows.Close()
	doc["emrTags"] = tags

	rows, err = db.Query(`SELECT id,patient_id,date,hospital_name,department,total_cost,insurance_paid,self_paid,symptoms,diagnosis,notes,tags FROM medical_records`)
	if err != nil {
		return err
	}
	records := []any{}
	for rows.Next() {
		var id, patientID, date int64
		var hospital, dept, symptoms, diagnosis, notes, tagsStr string
		var total, insurance, selfPaid float64
		if err := rows.Scan(&id, &patientID, &date, &hospital, &dept, &total, &insurance, &selfPaid, &symptoms, &diagnosis, &notes, &tagsStr); err != nil {
			continue
		}
		records = append(records, map[string]any{
			"id": id, "patientId": patientID, "date": date,
			"hospitalName": hospital, "department": dept,
			"totalCost": total, "insurancePaid": insurance, "selfPaid": selfPaid,
			"symptoms": symptoms, "diagnosis": diagnosis, "notes": notes, "tags": tagsStr,
		})
	}
	rows.Close()
	doc["emrRecords"] = records

	rows, err = db.Query(`SELECT i.id, r.patient_id, i.record_id, i.file_name, r.date
		FROM medical_images i JOIN medical_records r ON r.id = i.record_id`)
	if err != nil {
		return err
	}
	images := []any{}
	for rows.Next() {
		var id, patientID, recordID, date int64
		var fileName string
		if err := rows.Scan(&id, &patientID, &recordID, &fileName, &date); err != nil {
			continue
		}
		if strings.TrimSpace(fileName) == "" {
			continue
		}
		images = append(images, map[string]any{
			"id": id, "patientId": patientID, "recordId": recordID,
			"localPath": emrPrefix + filepath.Base(fileName),
			"timestamp": date, "type": "Report",
		})
	}
	rows.Close()
	doc["emrImages"] = images
	return nil
}
