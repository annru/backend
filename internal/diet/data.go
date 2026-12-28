package diet

import (
	"archive/zip"
	"database/sql"
	"encoding/json"
	"fmt"
	"hash/crc32"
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
			place TEXT NOT NULL DEFAULT '',
			note TEXT NOT NULL DEFAULT ''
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
	initShoppingSchema(db)
	// 增量迁移：purchase_records.note 列（2026-12-04 新增）
	db.Exec("ALTER TABLE purchase_records ADD COLUMN note TEXT NOT NULL DEFAULT ''")
	// 增量迁移：ingredients.image_uris + purchase_records.image_uris（2026-12-04 图片功能）
	db.Exec("ALTER TABLE ingredients ADD COLUMN image_uris TEXT NOT NULL DEFAULT ''")
	db.Exec("ALTER TABLE purchase_records ADD COLUMN image_uris TEXT NOT NULL DEFAULT ''")
	// 增量迁移：shops 加 branch / address / image_uris（2026-12-04 商家扩展）
	db.Exec("ALTER TABLE shops ADD COLUMN branch TEXT NOT NULL DEFAULT ''")
	db.Exec("ALTER TABLE shops ADD COLUMN address TEXT NOT NULL DEFAULT ''")
	db.Exec("ALTER TABLE shops ADD COLUMN image_uris TEXT NOT NULL DEFAULT ''")
	// 增量迁移：ingredients 加库存数量/提醒周期/上次更新时间/冰箱冷藏冷冻标记/保质期（2026-12-20）
	db.Exec("ALTER TABLE ingredients ADD COLUMN stock_qty REAL NOT NULL DEFAULT -1")
	db.Exec("ALTER TABLE ingredients ADD COLUMN reminder_days INTEGER NOT NULL DEFAULT 0")
	db.Exec("ALTER TABLE ingredients ADD COLUMN last_updated_at INTEGER NOT NULL DEFAULT 0")
	db.Exec("ALTER TABLE ingredients ADD COLUMN storage_type TEXT NOT NULL DEFAULT ''")
	db.Exec("ALTER TABLE ingredients ADD COLUMN expires_at INTEGER NOT NULL DEFAULT 0")
	// 历史迁移：旧 shops.note 非空的内容其实是分店名 → 移到 branch，note 清空
	db.Exec("UPDATE shops SET branch = note, note = '' WHERE note != '' AND branch = ''")
	// 级联修正：shops.name 作为 diet_records.shop_name 的权威源
	db.Exec(`UPDATE diet_records SET shop_name = (SELECT name FROM shops WHERE shops.id = diet_records.shop_id)
		WHERE shop_id IS NOT NULL AND shop_id != 0 AND (SELECT name FROM shops WHERE shops.id = diet_records.shop_id) IS NOT NULL`)
	// 兜底：shop_id=0 的旧记录，用 LIKE 模糊匹配 shops.name（简称 ↔ 完整名）
	db.Exec(`UPDATE diet_records SET shop_name = (SELECT name FROM shops
		WHERE shops.name LIKE '%' || diet_records.shop_name || '%'
		   OR diet_records.shop_name LIKE '%' || shops.name || '%'
		LIMIT 1)
		WHERE (shop_id IS NULL OR shop_id = 0) AND shop_name != ''`)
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

		// media/ 下的 Diet 图片/视频；同名非空文件保留服务器版本，避免手机旧快照覆盖网页端已旋转摆正的照片。
		if strings.HasPrefix(name, "media/") {
			dst := filepath.Join(mediaDir, filepath.Base(name))
			if fi, err := os.Stat(dst); err == nil && !fi.IsDir() && fi.Size() > 0 {
				continue
			}
			if err := extractZipFile(f, dst); err != nil {
				log.Printf("[diet] extract media fail %s: %v", name, err)
			}
			continue
		}

		// emr_media/ 下的 EMR 图片；同名非空文件保留服务器版本，避免旧快照覆盖已打码照片。
		if strings.HasPrefix(name, "emr_media/") {
			dst := filepath.Join(emrDir, filepath.Base(name))
			if fi, err := os.Stat(dst); err == nil && !fi.IsDir() && fi.Size() > 0 {
				continue
			}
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

	if arr, ok := doc["shops"].([]any); ok {
		stmt, _ := tx.Prepare(`INSERT OR REPLACE INTO shops
			(id,name,branch,address,note,image_uris,visit_count,last_visit_at,created_at)
			VALUES(?,?,?,?,?,?,?,?,?)`)
		defer stmt.Close()
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			stmt.Exec(int64d(o["id"]), strd(o["name"]), strd(o["branch"]), strd(o["address"]),
				strd(o["note"]), strd(o["imageUris"]),
				int64d(o["visitCount"]), int64d(o["lastVisitAt"]), int64d(o["createdAt"]))
		}
	}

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

	// ---- Ingredients ----
	if arr, ok := doc["ingredients"].([]any); ok {
		stmt, _ := tx.Prepare(`INSERT INTO ingredients (id,name,category,default_unit,note,image_uris) VALUES(?,?,?,?,?,?)
			ON CONFLICT(id) DO UPDATE SET
				name=excluded.name,
				category=excluded.category,
				default_unit=excluded.default_unit,
				note=excluded.note,
				image_uris=excluded.image_uris`)
		defer stmt.Close()
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			stmt.Exec(
				int64d(o["id"]), strd(o["name"]),
				strd(o["category"], "其他"), strd(o["defaultUnit"], "g"),
				strd(o["note"]), strd(o["imageUris"]),
			)
		}
	}

	// ---- Purchase Records ----
	if arr, ok := doc["purchases"].([]any); ok {
		stmt, _ := tx.Prepare(`INSERT OR REPLACE INTO purchase_records
			(id,ingredient_id,ingredient_name,quantity,unit,price_per_unit,total_price,purchase_date,expires_date,place,note,image_uris)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
		defer stmt.Close()
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			var expires any = nil
			if v, ok := o["expiresDate"]; ok && v != nil {
				ev := int64d(v)
				if ev != 0 {
					expires = ev
				}
			}
			stmt.Exec(
				int64d(o["id"]), int64d(o["ingredientId"]), strd(o["ingredientName"]),
				float64d(o["quantity"]), strd(o["unit"], "份"),
				float64d(o["pricePerUnit"]), float64d(o["totalPrice"]),
				int64d(o["purchaseDate"]), expires,
				strd(o["place"]), strd(o["note"]), strd(o["imageUris"]),
			)
		}
	}

	// ---- EMR 模块 ----
	// patients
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
	if arr, ok := doc["emrTags"].([]any); ok {
		// 手机端快照不含标签分类：已存在的标签只更新名称与颜色，避免把网页端设置的分类清空
		stmt, _ := tx.Prepare(`INSERT INTO tags (id,name,color) VALUES(?,?,?)
			ON CONFLICT(id) DO UPDATE SET name=excluded.name, color=excluded.color`)
		defer stmt.Close()
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			stmt.Exec(int64d(o["id"]), strd(o["name"]), strd(o["color"], "#2196F3"))
		}
	}

	// medical_records
	if arr, ok := doc["emrRecords"].([]any); ok {
		stmt, _ := tx.Prepare(`INSERT OR REPLACE INTO medical_records
			(id,patient_id,date,title,hospital_name,department,total_cost,insurance_paid,self_paid,symptoms,diagnosis,notes,tags)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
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
				strd(o["title"]),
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

	// medical_images：旧手机快照可能没有网页端补充的关联和打码标记，冲突时保留这些本地状态。
	if arr, ok := doc["emrImages"].([]any); ok {
		stmt, _ := tx.Prepare(`INSERT INTO medical_images
			(id,patient_id,record_id,file_name,sort_order,timestamp,type)
			VALUES(?,?,?,?,?,?,?)
			ON CONFLICT(id) DO UPDATE SET
			patient_id=COALESCE(excluded.patient_id,medical_images.patient_id),
			record_id=COALESCE(excluded.record_id,medical_images.record_id),
			file_name=excluded.file_name,
			sort_order=excluded.sort_order,
			timestamp=excluded.timestamp,
			type=excluded.type`)
		defer stmt.Close()
		for _, item := range arr {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			var patientID, recordID sql.NullInt64
			if v, ok := o["patientId"].(float64); ok && v != 0 {
				patientID = sql.NullInt64{Int64: int64(v), Valid: true}
			}
			if v, ok := o["recordId"].(float64); ok && v != 0 {
				recordID = sql.NullInt64{Int64: int64(v), Valid: true}
			}
			fileName := emrImageFileName(o)
			ts := int64d(o["timestamp"])
			if ts == 0 {
				ts = int64(time.Now().Unix())
			}
			typ, _ := o["type"].(string)
			if typ == "" {
				typ = "Report"
			}
			stmt.Exec(int64d(o["id"]), patientID, recordID, fileName, int64d(o["sortOrder"]), ts, typ)
		}
	}

	// ===== 级联修正：shops 导入顺序可能后于 diet_records，
	// 用最新 shops.name 统一覆盖 diet_records.shop_name，避免双向同步时旧名反向覆盖新名 =====
	tx.Exec(`UPDATE diet_records SET shop_name = (SELECT name FROM shops WHERE shops.id = diet_records.shop_id)
		WHERE shop_id IS NOT NULL AND shop_id != 0 AND (SELECT name FROM shops WHERE shops.id = diet_records.shop_id) IS NOT NULL`)
	// 兜底：shop_id=0 的旧记录，用 LIKE 模糊匹配
	tx.Exec(`UPDATE diet_records SET shop_name = (SELECT name FROM shops
		WHERE shops.name LIKE '%' || diet_records.shop_name || '%'
		   OR diet_records.shop_name LIKE '%' || shops.name || '%'
		LIMIT 1)
		WHERE (shop_id IS NULL OR shop_id = 0) AND shop_name != ''`)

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
	var lines []string
	if strings.HasPrefix(raw, "[") {
		var arr []string
		if err := json.Unmarshal([]byte(raw), &arr); err == nil {
			lines = arr
		}
	}
	if lines == nil {
		lines = strings.Split(raw, "\n")
	}
	var out []string
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" || line == "[]" || line == "{}" || line == "null" {
			continue
		}
		// Android 相册临时 content:// URI 不会打包进快照，跳过避免生成无效路径
		if strings.HasPrefix(strings.ToLower(line), "content://") {
			continue
		}
		// 已经是服务器相对路径（以项目名开头），直接保留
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
		if x {
			return 1
		}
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

	var latest string
	if err := db.QueryRow(`SELECT file_name FROM snapshots WHERE project='diet' ORDER BY created_at DESC LIMIT 1`).Scan(&latest); err == nil && latest != "" {
		if zr, err := zip.OpenReader(filepath.Join(storageDir, latest)); err == nil {
			srcZip = zr
			defer srcZip.Close()
			for _, f := range zr.File {
				name := filepath.ToSlash(f.Name)
				if name == "data.json" {
					if rc, err := f.Open(); err == nil {
						b, _ := io.ReadAll(rc)
						rc.Close()
						json.Unmarshal(b, &doc)
					}
					break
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

	// 媒体文件以 Store 原样写入（不重复压缩），但必须预先写好 CRC 与大小。
	// 若用 CreateHeader+Store，Go 会写 data descriptor、头部大小为 0，
	// Android 的 ZipInputStream 无法正确处理这种 STORED 条目，解压结果为 0 字节。
	copyRaw := func(name string, crc uint32, size uint64, open func() (io.ReadCloser, error)) error {
		h := &zip.FileHeader{
			Name:               name,
			Method:             zip.Store,
			CRC32:              crc,
			CompressedSize64:   size,
			UncompressedSize64: size,
		}
		w, err := zw.CreateRaw(h)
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
	// 优先写入服务器磁盘上的最新版本（含网页端已旋转摆正的美食照、已打码的 EMR 照以及网页端新增图片）
	writtenMedia := map[string]bool{}
	for _, sub := range []string{"media", "emr_media"} {
		dir := filepath.Join(storageDir, sub)
		entries, _ := os.ReadDir(dir)
		for _, e := range entries {
			if e.IsDir() {
				continue
			}
			fp := filepath.Join(dir, e.Name())
			info, err := e.Info()
			if err != nil || info.Size() == 0 {
				continue
			}
			// 先算一次 CRC，再原样写入
			f, err := os.Open(fp)
			if err != nil {
				continue
			}
			hasher := crc32.NewIEEE()
			_, copyErr := io.Copy(hasher, f)
			f.Close()
			if copyErr != nil {
				continue
			}
			name := sub + "/" + e.Name()
			if err := copyRaw(name, hasher.Sum32(), uint64(info.Size()), func() (io.ReadCloser, error) { return os.Open(fp) }); err != nil {
				log.Printf("[diet] export add media %s: %v", name, err)
				continue
			}
			writtenMedia[name] = true
		}
	}
	// 兜底：若原快照 zip 中存在服务器磁盘尚未解压出来的媒体文件，再补拷进去
	if srcZip != nil {
		for _, f := range srcZip.File {
			name := filepath.ToSlash(f.Name)
			if name == "data.json" || strings.HasSuffix(name, "/") {
				continue
			}
			if strings.HasPrefix(name, "media/") || strings.HasPrefix(name, "emr_media/") {
				if writtenMedia[name] {
					continue
				}
				if err := copyRaw(name, f.CRC32, f.UncompressedSize64, f.Open); err != nil {
					log.Printf("[diet] export copy media %s: %v", name, err)
				}
				writtenMedia[name] = true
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

	rows, err = db.Query(`SELECT id,name,branch,address,note,image_uris,visit_count,last_visit_at,created_at FROM shops`)
	if err != nil {
		return err
	}
	shops := []any{}
	for rows.Next() {
		var id, visitCount, lastVisitAt, createdAt int64
		var name, branch, addr, note, imgUris string
		if err := rows.Scan(&id, &name, &branch, &addr, &note, &imgUris, &visitCount, &lastVisitAt, &createdAt); err != nil {
			continue
		}
		shops = append(shops, map[string]any{
			"id": id, "name": name, "branch": branch, "address": addr,
			"note": note, "imageUris": imgUris,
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
			"steps":     steps, "notes": notes, "createdAt": createdAt, "updatedAt": updatedAt,
		})
	}
	rows.Close()
	doc["recipes"] = recipes

	// ---- Ingredients ----
	rows, err = db.Query(`SELECT id,name,category,default_unit,note,image_uris FROM ingredients`)
	if err != nil {
		return err
	}
	ings := []any{}
	for rows.Next() {
		var id int64
		var name, category, unit, note, imageUris string
		if err := rows.Scan(&id, &name, &category, &unit, &note, &imageUris); err != nil {
			continue
		}
		ings = append(ings, map[string]any{
			"id":          id,
			"name":        name,
			"category":    category,
			"defaultUnit": unit,
			"note":        note,
			"imageUris":   imageUris,
		})
	}
	rows.Close()
	doc["ingredients"] = ings

	// ---- Purchase Records ----
	rows, err = db.Query(`SELECT id,ingredient_id,ingredient_name,quantity,unit,price_per_unit,total_price,purchase_date,expires_date,place,note,image_uris FROM purchase_records`)
	if err != nil {
		return err
	}
	purchases := []any{}
	for rows.Next() {
		var id, ingID, pDate int64
		var ingName, unit, place, note, imageUris string
		var qty, ppu, tp float64
		var eDate sql.NullInt64
		if err := rows.Scan(&id, &ingID, &ingName, &qty, &unit, &ppu, &tp, &pDate, &eDate, &place, &note, &imageUris); err != nil {
			continue
		}
		p := map[string]any{
			"id":             id,
			"ingredientId":   ingID,
			"ingredientName": ingName,
			"quantity":       qty,
			"unit":           unit,
			"pricePerUnit":   ppu,
			"totalPrice":     tp,
			"purchaseDate":   pDate,
			"place":          place,
			"note":           note,
			"imageUris":      imageUris,
		}
		if eDate.Valid {
			p["expiresDate"] = eDate.Int64
		}
		purchases = append(purchases, p)
	}
	rows.Close()
	doc["purchases"] = purchases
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

	rows, err = db.Query(`SELECT id,name,color,category FROM tags`)
	if err != nil {
		return err
	}
	tags := []any{}
	for rows.Next() {
		var id int64
		var name, color, category string
		if err := rows.Scan(&id, &name, &color, &category); err != nil {
			continue
		}
		if color == "" {
			color = "#2196F3"
		}
		tags = append(tags, map[string]any{"id": id, "name": name, "color": color, "category": category})
	}
	rows.Close()
	doc["emrTags"] = tags

	rows, err = db.Query(`SELECT id,patient_id,date,title,hospital_name,department,total_cost,insurance_paid,self_paid,symptoms,diagnosis,notes,tags FROM medical_records`)
	if err != nil {
		return err
	}
	records := []any{}
	for rows.Next() {
		var id, patientID, date int64
		var title, hospital, dept, symptoms, diagnosis, notes, tagsStr string
		var total, insurance, selfPaid float64
		if err := rows.Scan(&id, &patientID, &date, &title, &hospital, &dept, &total, &insurance, &selfPaid, &symptoms, &diagnosis, &notes, &tagsStr); err != nil {
			continue
		}
		records = append(records, map[string]any{
			"id": id, "patientId": patientID, "date": date, "title": title,
			"hospitalName": hospital, "department": dept,
			"totalCost": total, "insurancePaid": insurance, "selfPaid": selfPaid,
			"symptoms": symptoms, "diagnosis": diagnosis, "notes": notes, "tags": tagsStr,
		})
	}
	rows.Close()
	doc["emrRecords"] = records

	rows, err = db.Query(`SELECT id,patient_id,record_id,file_name,timestamp,type FROM medical_images`)
	if err != nil {
		return err
	}
	images := []any{}
	for rows.Next() {
		var id int64
		var patientID, recordID sql.NullInt64
		var fileName, typ string
		var ts int64
		if err := rows.Scan(&id, &patientID, &recordID, &fileName, &ts, &typ); err != nil {
			continue
		}
		if strings.TrimSpace(fileName) == "" {
			continue
		}
		if typ == "" {
			typ = "Report"
		}
		imgObj := map[string]any{
			"id": id, "localPath": emrPrefix + filepath.Base(fileName),
			"timestamp": ts, "type": typ,
		}
		if patientID.Valid {
			imgObj["patientId"] = patientID.Int64
		}
		if recordID.Valid {
			imgObj["recordId"] = recordID.Int64
		}
		images = append(images, imgObj)
	}
	rows.Close()
	doc["emrImages"] = images
	return nil
}
