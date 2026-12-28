package diet

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"image"
	_ "image/gif"
	"image/jpeg"
	"image/png"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"homeserver/internal/emr"
	"homeserver/internal/util"
)

const MAX_BACKUPS = 5

// Register 注册所有 /api/diet/* 路由。
func Register(mux *http.ServeMux, db *sql.DB, storageDir string) {
	InitSchema(db)
	emr.InitSchema(db)

	// ---- 快照 ----
	mux.HandleFunc("/api/diet/snapshot", snapshotUpload(db, storageDir))
	mux.HandleFunc("/api/diet/snapshot/latest", snapshotDownloadLatest(db, storageDir))
	mux.HandleFunc("/api/diet/snapshots", snapshotList(db))
	mux.HandleFunc("/api/diet/snapshot/", snapshotOne(db, storageDir))

	// ---- Records CRUD ----
	mux.HandleFunc("/api/diet/records", recordsList(db, storageDir))
	mux.HandleFunc("/api/diet/records/", recordOne(db, storageDir))

	// ---- Tags ----
	mux.HandleFunc("/api/diet/tags", tagsList(db))
	mux.HandleFunc("/api/diet/tags/", tagOne(db))

	// ---- Tag Categories ----
	mux.HandleFunc("/api/diet/categories", categoriesList(db))
	mux.HandleFunc("/api/diet/categories/", categoryOne(db))

	// ---- Shops ----
	mux.HandleFunc("/api/diet/shops", shopsList(db))
	mux.HandleFunc("/api/diet/shops/", shopOne(db))

	// ---- Recipes ----
	mux.HandleFunc("/api/diet/recipes", recipesList(db))
	mux.HandleFunc("/api/diet/recipes/", recipeOne(db))
	mux.HandleFunc("/api/diet/photos", photosList(db, storageDir))
	mux.HandleFunc("/api/diet/photos/rotate", photoRotateHandler(storageDir))

	// ---- Ingredients ----
	mux.HandleFunc("/api/diet/ingredients", ingredientsList(db))
	mux.HandleFunc("/api/diet/ingredients/", ingredientOne(db))

	// ---- Purchase Records ----
	mux.HandleFunc("/api/diet/purchases", purchasesList(db))
	mux.HandleFunc("/api/diet/purchases/", purchaseOne(db))

	// ---- Media Upload（网页端食材/采购图片上传） ----
	mux.HandleFunc("/api/diet/media/upload", mediaUploadHandler(db, storageDir))

	// ---- Shopping List（购物清单） ----
	registerShoppingRoutes(mux, db)
}

// ===================== 快照 =====================

func snapshotUpload(db *sql.DB, storageDir string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", 405)
			return
		}
		r.ParseMultipartForm(10 << 20)
		file, header, err := r.FormFile("file")
		if err != nil {
			http.Error(w, "missing 'file': "+err.Error(), 400)
			return
		}
		defer file.Close()

		fileName := sanitizeName(header.Filename)
		if !strings.HasSuffix(strings.ToLower(fileName), ".zip") {
			http.Error(w, "only .zip", 400)
			return
		}
		// 给每次上传加唯一后缀，避免 cleanupOld 把所有同名记录的物理文件都删掉
		ext := filepath.Ext(fileName)
		base := strings.TrimSuffix(fileName, ext)
		fileName = fmt.Sprintf("%s_%d%s", base, time.Now().UnixNano(), ext)
		tmpPath := filepath.Join(storageDir, fileName+".part")
		dst, err := os.Create(tmpPath)
		if err != nil {
			http.Error(w, "create: "+err.Error(), 500)
			return
		}
		n, err := io.Copy(dst, file)
		dst.Close()
		if err != nil {
			os.Remove(tmpPath)
			http.Error(w, "save: "+err.Error(), 500)
			return
		}
		finalPath := filepath.Join(storageDir, fileName)
		if err := os.Rename(tmpPath, finalPath); err != nil {
			os.Remove(tmpPath)
			http.Error(w, "rename: "+err.Error(), 500)
			return
		}

		now := time.Now().Unix()
		res, err := db.Exec(
			"INSERT INTO snapshots(project, file_name, size_bytes, created_at) VALUES(?,?,?,?)",
			"diet", fileName, n, now,
		)
		if err != nil {
			http.Error(w, "db: "+err.Error(), 500)
			return
		}
		id, _ := res.LastInsertId()
		cleanupOld(db, storageDir, "diet", MAX_BACKUPS)

		// 自动导入 data.json 到 SQLite，让网页端能读到最新数据
		go func() {
			if err := ImportSnapshotZip(db, finalPath, storageDir); err != nil {
				log.Printf("[diet] auto import snapshot failed: %v", err)
			} else {
				log.Printf("[diet] auto imported: %s", fileName)
			}
		}()

		util.WriteJSON(w, 200, map[string]any{
			"id": id, "fileName": fileName, "sizeBytes": n, "createdAt": now,
		})
	}
}

func snapshotDownloadLatest(db *sql.DB, storageDir string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", 405)
			return
		}
		row := db.QueryRow(
			"SELECT file_name FROM snapshots WHERE project='diet' ORDER BY created_at DESC LIMIT 1",
		)
		var name string
		if err := row.Scan(&name); err != nil {
			http.Error(w, "no snapshots", 404)
			return
		}
		// 以最新快照为底，合并服务器当前数据（含网页端新增/修改），让手机能恢复完整数据
		merged, err := ExportMergedSnapshot(db, storageDir)
		if err != nil {
			log.Printf("[diet] export merged snapshot failed: %v, fallback to raw snapshot", err)
			sendFile(w, r, filepath.Join(storageDir, name), name)
			return
		}
		defer os.Remove(merged)
		sendFile(w, r, merged, "diet_backup_server.zip")
	}
}

func snapshotList(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", 405)
			return
		}
		rows, err := db.Query(
			"SELECT id, file_name, size_bytes, created_at FROM snapshots WHERE project='diet' ORDER BY created_at DESC",
		)
		if err != nil {
			http.Error(w, "db error", 500)
			return
		}
		defer rows.Close()
		list := []map[string]any{}
		for rows.Next() {
			var id, size, createdAt int64
			var fn string
			if err := rows.Scan(&id, &fn, &size, &createdAt); err != nil {
				continue
			}
			list = append(list, map[string]any{
				"id": id, "fileName": fn, "sizeBytes": size, "createdAt": createdAt,
			})
		}
		util.WriteJSON(w, 200, list)
	}
}

func snapshotOne(db *sql.DB, storageDir string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		idStr := strings.TrimPrefix(r.URL.Path, "/api/diet/snapshot/")
		idStr = strings.TrimSuffix(idStr, "/")
		id, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil {
			http.Error(w, "invalid id", 400)
			return
		}
		var name string
		if err := db.QueryRow(
			"SELECT file_name FROM snapshots WHERE id=? AND project='diet'", id,
		).Scan(&name); err != nil {
			http.Error(w, "not found", 404)
			return
		}
		switch r.Method {
		case http.MethodGet:
			sendFile(w, r, filepath.Join(storageDir, name), name)
		case http.MethodDelete:
			db.Exec("DELETE FROM snapshots WHERE id=?", id)
			os.Remove(filepath.Join(storageDir, name))
			util.WriteJSON(w, 200, map[string]string{"status": "deleted"})
		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

// ===================== Records CRUD =====================

func recordsList(db *sql.DB, _ string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", 405)
			return
		}
		q := `SELECT id,timestamp,title,meal_type,meal_scene,shop_id,shop_name,tags,
			image_uris,video_uris,description,notes,recipe_id,dishes
			FROM diet_records ORDER BY timestamp DESC LIMIT 500`
		rows, err := db.Query(q)
		if err != nil {
			http.Error(w, "db error: "+err.Error(), 500)
			return
		}
		defer rows.Close()
		list := []map[string]any{}
		for rows.Next() {
			var (
				id, ts                                                                    int64
				title, mealType, mealScene, shopName, tags, img, vid, desc, notes, dishes string
				shopID, recipeID                                                          sql.NullInt64
			)
			if err := rows.Scan(&id, &ts, &title, &mealType, &mealScene, &shopID, &shopName,
				&tags, &img, &vid, &desc, &notes, &recipeID, &dishes); err != nil {
				continue
			}
			rec := map[string]any{
				"id": id, "timestamp": ts, "title": title, "mealType": mealType,
				"mealScene": mealScene, "shopName": shopName, "tags": tags,
				"imageUris": img, "videoUris": vid, "description": desc, "notes": notes,
				"dishes": dishes,
			}
			if shopID.Valid {
				rec["shopId"] = shopID.Int64
			}
			if recipeID.Valid {
				rec["recipeId"] = recipeID.Int64
			}
			list = append(list, rec)
		}
		util.WriteJSON(w, 200, list)
	}
}

func recordOne(db *sql.DB, _ string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		idStr := strings.TrimPrefix(r.URL.Path, "/api/diet/records/")
		idStr = strings.TrimSuffix(idStr, "/")
		id, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil {
			http.Error(w, "invalid id", 400)
			return
		}
		switch r.Method {
		case http.MethodGet:
			getRecord(w, db, id)
		case http.MethodPut, http.MethodPost:
			upsertRecord(w, r, db, id)
		case http.MethodDelete:
			deleteRecord(w, db, id)
		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

func getRecord(w http.ResponseWriter, db *sql.DB, id int64) {
	q := `SELECT id,timestamp,title,meal_type,meal_scene,shop_id,shop_name,tags,
		image_uris,video_uris,description,notes,recipe_id,dishes
		FROM diet_records WHERE id=?`
	var (
		ts                                                                        int64
		title, mealType, mealScene, shopName, tags, img, vid, desc, notes, dishes string
		shopID, recipeID                                                          sql.NullInt64
	)
	err := db.QueryRow(q, id).Scan(&id, &ts, &title, &mealType, &mealScene, &shopID, &shopName,
		&tags, &img, &vid, &desc, &notes, &recipeID, &dishes)
	if err == sql.ErrNoRows {
		http.Error(w, "not found", 404)
		return
	}
	if err != nil {
		http.Error(w, "db error", 500)
		return
	}
	rec := map[string]any{
		"id": id, "timestamp": ts, "title": title, "mealType": mealType,
		"mealScene": mealScene, "shopName": shopName, "tags": tags,
		"imageUris": img, "videoUris": vid, "description": desc, "notes": notes,
		"dishes": dishes,
	}
	if shopID.Valid {
		rec["shopId"] = shopID.Int64
	}
	if recipeID.Valid {
		rec["recipeId"] = recipeID.Int64
	}
	util.WriteJSON(w, 200, rec)
}

func upsertRecord(w http.ResponseWriter, r *http.Request, db *sql.DB, id int64) {
	var body map[string]any
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		http.Error(w, "bad json", 400)
		return
	}
	q := `INSERT OR REPLACE INTO diet_records
		(id,timestamp,title,meal_type,meal_scene,shop_id,shop_name,tags,image_uris,video_uris,description,notes,recipe_id,dishes)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`

	var shopID, recipeID any = nil, nil
	if v, ok := body["shopId"]; ok && v != nil {
		shopID = v
	}
	if v, ok := body["recipeId"]; ok && v != nil {
		recipeID = v
	}

	_, err := db.Exec(q,
		idVal(body["id"], id), numVal(body["timestamp"], time.Now().Unix()*1000),
		strVal(body["title"]), strVal(body["mealType"], "午餐"), strVal(body["mealScene"]),
		shopID, strVal(body["shopName"]), strVal(body["tags"]),
		strVal(body["imageUris"]), strVal(body["videoUris"]),
		strVal(body["description"]), strVal(body["notes"]),
		recipeID, strVal(body["dishes"]),
	)
	if err != nil {
		http.Error(w, "db: "+err.Error(), 500)
		return
	}
	util.WriteJSON(w, 200, map[string]string{"status": "ok"})
}

func deleteRecord(w http.ResponseWriter, db *sql.DB, id int64) {
	db.Exec("DELETE FROM diet_records WHERE id=?", id)
	util.WriteJSON(w, 200, map[string]string{"status": "deleted"})
}

// ===================== Tags =====================

func tagsList(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		rows, err := db.Query("SELECT id,name,color_hex,category_id FROM diet_tags ORDER BY category_id, id DESC")
		if err != nil {
			http.Error(w, "db error", 500)
			return
		}
		defer rows.Close()
		list := []map[string]any{}
		for rows.Next() {
			var id, cat int64
			var name, color string
			if rows.Scan(&id, &name, &color, &cat) == nil {
				list = append(list, map[string]any{
					"id": id, "name": name, "colorHex": color, "categoryId": cat,
				})
			}
		}
		util.WriteJSON(w, 200, list)
	}
}

func tagOne(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		idStr := strings.TrimPrefix(r.URL.Path, "/api/diet/tags/")
		idStr = strings.TrimSuffix(idStr, "/")
		id, _ := strconv.ParseInt(idStr, 10, 64)
		switch r.Method {
		case http.MethodPut, http.MethodPost:
			var body map[string]any
			json.NewDecoder(r.Body).Decode(&body)
			q := `INSERT OR REPLACE INTO diet_tags (id,name,color_hex,category_id) VALUES(?,?,?,?)`
			_, err := db.Exec(q,
				idVal(body["id"], id), strVal(body["name"]),
				strVal(body["colorHex"], "#FF9800"), numVal(body["categoryId"], 0),
			)
			if err != nil {
				http.Error(w, "db: "+err.Error(), 500)
				return
			}
			util.WriteJSON(w, 200, map[string]string{"status": "ok"})
		case http.MethodDelete:
			db.Exec("DELETE FROM diet_tags WHERE id=?", id)
			util.WriteJSON(w, 200, map[string]string{"status": "deleted"})
		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

// ===================== Tag Categories =====================

func categoriesList(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		rows, err := db.Query("SELECT id,name,sort_order FROM tag_categories ORDER BY sort_order, id")
		if err != nil {
			http.Error(w, "db error", 500)
			return
		}
		defer rows.Close()
		list := []map[string]any{}
		for rows.Next() {
			var id, sort int64
			var name string
			if rows.Scan(&id, &name, &sort) == nil {
				list = append(list, map[string]any{"id": id, "name": name, "sortOrder": sort})
			}
		}
		util.WriteJSON(w, 200, list)
	}
}

func categoryOne(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		idStr := strings.TrimPrefix(r.URL.Path, "/api/diet/categories/")
		idStr = strings.TrimSuffix(idStr, "/")
		id, _ := strconv.ParseInt(idStr, 10, 64)
		switch r.Method {
		case http.MethodPut, http.MethodPost:
			var body map[string]any
			json.NewDecoder(r.Body).Decode(&body)
			q := `INSERT OR REPLACE INTO tag_categories (id,name,sort_order) VALUES(?,?,?)`
			_, err := db.Exec(q, idVal(body["id"], id), strVal(body["name"]), numVal(body["sortOrder"], 0))
			if err != nil {
				http.Error(w, "db: "+err.Error(), 500)
				return
			}
			util.WriteJSON(w, 200, map[string]string{"status": "ok"})
		case http.MethodDelete:
			db.Exec("DELETE FROM tag_categories WHERE id=?", id)
			db.Exec("UPDATE diet_tags SET category_id=0 WHERE category_id=?", id)
			util.WriteJSON(w, 200, map[string]string{"status": "deleted"})
		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

// ===================== Shops =====================

func shopsList(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		rows, err := db.Query(`SELECT id,name,branch,address,note,image_uris,visit_count,last_visit_at,created_at
			FROM shops ORDER BY visit_count DESC, id DESC`)
		if err != nil {
			http.Error(w, "db error", 500)
			return
		}
		defer rows.Close()
		list := []map[string]any{}
		for rows.Next() {
			var id, visit, lastVisit, created int64
			var name, branch, addr, note, imgUris string
			if rows.Scan(&id, &name, &branch, &addr, &note, &imgUris, &visit, &lastVisit, &created) == nil {
				list = append(list, map[string]any{
					"id": id, "name": name, "branch": branch, "address": addr,
					"note": note, "imageUris": imgUris,
					"visitCount": visit, "lastVisitAt": lastVisit, "createdAt": created,
				})
			}
		}
		util.WriteJSON(w, 200, list)
	}
}

func shopOne(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		idStr := strings.TrimPrefix(r.URL.Path, "/api/diet/shops/")
		idStr = strings.TrimSuffix(idStr, "/")
		id, _ := strconv.ParseInt(idStr, 10, 64)
		switch r.Method {
		case http.MethodPut, http.MethodPost:
			var body map[string]any
			json.NewDecoder(r.Body).Decode(&body)
			newID := idVal(body["id"], id)
			newName := strVal(body["name"])
			// 取出旧 name，用于判断是否需要同步 diet_records.shop_name
			var oldName string
			db.QueryRow("SELECT name FROM shops WHERE id=?", newID).Scan(&oldName)

			q := `INSERT OR REPLACE INTO shops
				(id,name,branch,address,note,image_uris,visit_count,last_visit_at,created_at)
				VALUES(?,?,?,?,?,?,?,?,?)`
			_, err := db.Exec(q,
				newID,
				newName,
				strVal(body["branch"]),
				strVal(body["address"]),
				strVal(body["note"]),
				strVal(body["imageUris"]),
				numVal(body["visitCount"], 0),
				numVal(body["lastVisitAt"], 0),
				numVal(body["createdAt"], time.Now().Unix()),
			)
			if err != nil {
				http.Error(w, "db: "+err.Error(), 500)
				return
			}
			// 如果商家名改了，把所有关联的 diet_records.shop_name 同步更新
			if oldName != "" && oldName != newName {
				db.Exec("UPDATE diet_records SET shop_name=? WHERE shop_id=? OR shop_name=?",
					newName, newID, oldName)
			}
			util.WriteJSON(w, 200, map[string]string{"status": "ok"})
		case http.MethodDelete:
			db.Exec("DELETE FROM shops WHERE id=?", id)
			util.WriteJSON(w, 200, map[string]string{"status": "deleted"})
		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

// ===================== Recipes =====================

func recipesList(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		rows, err := db.Query("SELECT id,name FROM diet_recipes ORDER BY id DESC")
		if err != nil {
			http.Error(w, "db error", 500)
			return
		}
		defer rows.Close()
		list := []map[string]any{}
		for rows.Next() {
			var id int64
			var name string
			if rows.Scan(&id, &name) == nil {
				list = append(list, map[string]any{"id": id, "name": name})
			}
		}
		util.WriteJSON(w, 200, list)
	}
}

func recipeOne(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		idStr := strings.TrimPrefix(r.URL.Path, "/api/diet/recipes/")
		idStr = strings.TrimSuffix(idStr, "/")
		id, _ := strconv.ParseInt(idStr, 10, 64)
		switch r.Method {
		case http.MethodGet:
			q := `SELECT id,name,description,image_uris,video_uris,steps,notes,created_at,updated_at FROM diet_recipes WHERE id=?`
			var (
				name, desc, img, vid, steps, notes string
				created, updated                   int64
			)
			err := db.QueryRow(q, id).Scan(&id, &name, &desc, &img, &vid, &steps, &notes, &created, &updated)
			if err == sql.ErrNoRows {
				http.Error(w, "not found", 404)
				return
			}
			util.WriteJSON(w, 200, map[string]any{
				"id": id, "name": name, "description": desc, "imageUris": img, "videoUris": vid,
				"steps": steps, "notes": notes, "createdAt": created, "updatedAt": updated,
			})
		case http.MethodPut, http.MethodPost:
			var body map[string]any
			json.NewDecoder(r.Body).Decode(&body)
			q := `INSERT OR REPLACE INTO diet_recipes
				(id,name,description,image_uris,video_uris,steps,notes,created_at,updated_at)
				VALUES(?,?,?,?,?,?,?,?,?)`
			_, err := db.Exec(q,
				idVal(body["id"], id), strVal(body["name"]), strVal(body["description"]),
				strVal(body["imageUris"]), strVal(body["videoUris"]),
				strVal(body["steps"]), strVal(body["notes"]),
				numVal(body["createdAt"], time.Now().Unix()), numVal(body["updatedAt"], time.Now().Unix()),
			)
			if err != nil {
				http.Error(w, "db: "+err.Error(), 500)
				return
			}
			util.WriteJSON(w, 200, map[string]string{"status": "ok"})
		case http.MethodDelete:
			db.Exec("DELETE FROM diet_recipes WHERE id=?", id)
			util.WriteJSON(w, 200, map[string]string{"status": "deleted"})
		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

// ===================== 辅助 =====================

func cleanupOld(db *sql.DB, storageDir, project string, keep int) {
	rows, err := db.Query(
		"SELECT id, file_name FROM snapshots WHERE project=? ORDER BY created_at DESC", project,
	)
	if err != nil {
		return
	}
	type rec struct {
		id       int64
		fileName string
	}
	var all []rec
	for rows.Next() {
		var r rec
		rows.Scan(&r.id, &r.fileName)
		all = append(all, r)
	}
	rows.Close()
	if len(all) <= keep {
		return
	}
	for _, r := range all[keep:] {
		db.Exec("DELETE FROM snapshots WHERE id=?", r.id)
		os.Remove(filepath.Join(storageDir, r.fileName))
	}
	log.Printf("[diet] cleanup removed %d old snapshots", len(all)-keep)
}

func sendFile(w http.ResponseWriter, r *http.Request, absPath, fileName string) {
	if _, err := os.Stat(absPath); err != nil {
		http.Error(w, "file missing", 404)
		return
	}
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, fileName))
	http.ServeFile(w, r, absPath)
}

func sanitizeName(name string) string {
	name = filepath.Base(name)
	name = strings.ReplaceAll(name, "..", "")
	name = strings.TrimSpace(name)
	if name == "" {
		name = fmt.Sprintf("backup_%d.zip", time.Now().Unix())
	}
	return name
}

// ---- JSON body helpers ----

func idVal(v any, def int64) int64 {
	if v == nil {
		return def
	}
	switch x := v.(type) {
	case float64:
		return int64(x)
	case int64:
		return x
	default:
		return def
	}
}

func numVal(v any, def int64) int64 {
	return idVal(v, def)
}

func floatVal(v any, def float64) float64 {
	if v == nil {
		return def
	}
	switch x := v.(type) {
	case float64:
		return x
	case int64:
		return float64(x)
	case int:
		return float64(x)
	case string:
		if f, err := strconv.ParseFloat(strings.TrimSpace(x), 64); err == nil {
			return f
		}
		return def
	default:
		return def
	}
}

func strVal(v any, defs ...string) string {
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

// ===================== 照片墙 =====================

type dietPhotoItem struct {
	Path      string `json:"path"`
	URL       string `json:"url"`
	SourceID  int64  `json:"source_id"`
	Timestamp int64  `json:"timestamp"`
	Caption   string `json:"caption"`
	MealType  string `json:"meal_type"`
	MTime     int64  `json:"mtime"`
}

func photosList(db *sql.DB, storageDir string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", 405)
			return
		}
		var all []dietPhotoItem

		rows, err := db.Query(`SELECT id,timestamp,title,meal_type,shop_name,image_uris FROM diet_records WHERE image_uris<>'' AND image_uris IS NOT NULL ORDER BY timestamp DESC`)
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		defer rows.Close()
		for rows.Next() {
			var id, ts int64
			var title, mealType, shopName, imageUris string
			if err := rows.Scan(&id, &ts, &title, &mealType, &shopName, &imageUris); err != nil {
				continue
			}
			caption := title
			if caption == "" {
				caption = shopName
			}
			for _, p := range splitPhotoPaths(imageUris) {
				if p == "" {
					continue
				}
				// 校验磁盘文件真实存在，避免旧 content:// URI 或缺失文件导致美食照片墙出现白板/裂图
				rel := strings.TrimPrefix(filepath.ToSlash(p), "healthydietlog/")
				diskPath := filepath.Join(storageDir, filepath.FromSlash(rel))
				fi, err := os.Stat(diskPath)
				if err != nil || fi.IsDir() || fi.Size() == 0 {
					continue
				}
				all = append(all, dietPhotoItem{
					Path:      p,
					URL:       "/api/diet/media/" + p,
					SourceID:  id,
					Timestamp: ts,
					Caption:   caption,
					MealType:  mealType,
					MTime:     fi.ModTime().UnixMilli(),
				})
			}
		}

		if all == nil {
			all = []dietPhotoItem{}
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		json.NewEncoder(w).Encode(all)
	}
}

func splitPhotoPaths(raw string) []string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	var parts []string
	for _, seg := range strings.Split(raw, "\n") {
		for _, s := range strings.Split(seg, ",") {
			s = strings.TrimSpace(s)
			s = strings.Trim(s, "\"[]")
			if s != "" {
				parts = append(parts, s)
			}
		}
	}
	return parts
}

// photoRotateHandler POST /api/diet/photos/rotate — 原地旋转磁盘上的美食原图（90/180/270/-90°）并原子写回。
// 写回后文件 ModTime/Size 变化，/api/media/stored/?w= 缩略图缓存会自动重新生成。
func photoRotateHandler(storageDir string) http.HandlerFunc {
	cleanRoot := filepath.Clean(storageDir)
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", 405)
			return
		}
		var req struct {
			Path    string `json:"path"`
			Degrees int    `json:"degrees"`
		}
		if err := util.DecodeJSON(r, &req); err != nil {
			util.WriteJSON(w, 400, map[string]any{"error": "invalid json: " + err.Error()})
			return
		}
		p := strings.TrimLeft(filepath.ToSlash(strings.TrimSpace(req.Path)), "/")
		if !strings.HasPrefix(p, "healthydietlog/") || strings.Contains(p, "..") {
			util.WriteJSON(w, 400, map[string]any{"error": "invalid photo path"})
			return
		}
		rel := strings.TrimPrefix(p, "healthydietlog/")
		abs := filepath.Clean(filepath.Join(cleanRoot, filepath.FromSlash(rel)))
		if !strings.HasPrefix(abs, cleanRoot+string(os.PathSeparator)) {
			util.WriteJSON(w, 403, map[string]any{"error": "forbidden path"})
			return
		}

		deg := ((req.Degrees % 360) + 360) % 360
		if deg == 0 {
			deg = 90
		}
		if deg != 90 && deg != 180 && deg != 270 {
			util.WriteJSON(w, 400, map[string]any{"error": "degrees must be 90, 180, 270 or -90"})
			return
		}

		raw, err := os.ReadFile(abs)
		if err != nil {
			if os.IsNotExist(err) {
				util.WriteJSON(w, 404, map[string]any{"error": "文件不存在"})
				return
			}
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}

		srcImg, format, err := image.Decode(bytes.NewReader(raw))
		if err != nil {
			util.WriteJSON(w, 400, map[string]any{"error": "无法解码图片: " + err.Error()})
			return
		}

		rotImg := rotateImagePixels(srcImg, deg)
		tmpPath := abs + ".rot.tmp"
		f, err := os.Create(tmpPath)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		var encErr error
		if strings.EqualFold(filepath.Ext(abs), ".png") || format == "png" {
			encErr = png.Encode(f, rotImg)
		} else {
			encErr = jpeg.Encode(f, rotImg, &jpeg.Options{Quality: 92})
		}
		closeErr := f.Close()
		if encErr != nil || closeErr != nil {
			_ = os.Remove(tmpPath)
			if encErr != nil {
				util.WriteJSON(w, 500, map[string]any{"error": encErr.Error()})
			} else {
				util.WriteJSON(w, 500, map[string]any{"error": closeErr.Error()})
			}
			return
		}
		if err := os.Rename(tmpPath, abs); err != nil {
			_ = os.Remove(tmpPath)
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		now := time.Now()
		_ = os.Chtimes(abs, now, now)

		b := rotImg.Bounds()
		util.WriteJSON(w, 200, map[string]any{
			"ok":     true,
			"v":      now.UnixMilli(),
			"width":  b.Dx(),
			"height": b.Dy(),
		})
	}
}

func rotateImagePixels(src image.Image, deg int) *image.RGBA {
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	switch deg {
	case 90: // 顺时针 90°
		dst := image.NewRGBA(image.Rect(0, 0, h, w))
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				dst.Set(h-1-y, x, src.At(b.Min.X+x, b.Min.Y+y))
			}
		}
		return dst
	case 180:
		dst := image.NewRGBA(image.Rect(0, 0, w, h))
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				dst.Set(w-1-x, h-1-y, src.At(b.Min.X+x, b.Min.Y+y))
			}
		}
		return dst
	case 270: // 逆时针 90°
		dst := image.NewRGBA(image.Rect(0, 0, h, w))
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				dst.Set(y, w-1-x, src.At(b.Min.X+x, b.Min.Y+y))
			}
		}
		return dst
	default:
		dst := image.NewRGBA(image.Rect(0, 0, w, h))
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				dst.Set(x, y, src.At(b.Min.X+x, b.Min.Y+y))
			}
		}
		return dst
	}
}

// ===================== Ingredients =====================

func ingredientsList(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				http.Error(w, "invalid json: "+err.Error(), 400)
				return
			}
			name := strings.TrimSpace(strVal(body["name"]))
			if name == "" {
				http.Error(w, "name required", 400)
				return
			}
			stockQty := floatVal(body["stockQty"], -1)
			reminderDays := numVal(body["reminderDays"], 0)
			if reminderDays < 0 {
				reminderDays = 0
			}
			lastUpdated := numVal(body["lastUpdatedAt"], 0)
			if lastUpdated <= 0 {
				lastUpdated = time.Now().UnixMilli()
			}
			storageType := normalizeStorageType(strVal(body["storageType"]))
			expiresAt := numVal(body["expiresAt"], 0)
			if expiresAt < 0 {
				expiresAt = 0
			}

			id := idVal(body["id"], 0)
			var res sql.Result
			var err error
			if id > 0 {
				res, err = db.Exec(
					`INSERT OR REPLACE INTO ingredients (id,name,category,default_unit,note,image_uris,stock_qty,reminder_days,last_updated_at,storage_type,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
					id, name, strVal(body["category"], "其他"), strVal(body["defaultUnit"], "g"), strVal(body["note"]), strVal(body["imageUris"]),
					stockQty, reminderDays, lastUpdated, storageType, expiresAt,
				)
			} else {
				res, err = db.Exec(
					`INSERT INTO ingredients (name,category,default_unit,note,image_uris,stock_qty,reminder_days,last_updated_at,storage_type,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
					name, strVal(body["category"], "其他"), strVal(body["defaultUnit"], "g"), strVal(body["note"]), strVal(body["imageUris"]),
					stockQty, reminderDays, lastUpdated, storageType, expiresAt,
				)
			}
			if err != nil {
				http.Error(w, "db: "+err.Error(), 500)
				return
			}
			newID := id
			if newID <= 0 && res != nil {
				newID, _ = res.LastInsertId()
			}
			util.WriteJSON(w, 201, map[string]any{"status": "ok", "id": newID})
			return
		}
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", 405)
			return
		}
		rows, err := db.Query("SELECT id,name,category,default_unit,note,image_uris,stock_qty,reminder_days,last_updated_at,storage_type,expires_at FROM ingredients ORDER BY category, name")
		if err != nil {
			http.Error(w, "db error", 500)
			return
		}
		defer rows.Close()
		list := []map[string]any{}
		for rows.Next() {
			var id, reminderDays, lastUpdated, expiresAt int64
			var stockQty float64
			var name, category, unit, note, imageUris, storageType string
			if rows.Scan(&id, &name, &category, &unit, &note, &imageUris, &stockQty, &reminderDays, &lastUpdated, &storageType, &expiresAt) == nil {
				list = append(list, map[string]any{
					"id":            id,
					"name":          name,
					"category":      category,
					"defaultUnit":   unit,
					"note":          note,
					"imageUris":     imageUris,
					"stockQty":      stockQty,
					"reminderDays":  reminderDays,
					"lastUpdatedAt": lastUpdated,
					"storageType":   storageType,
					"expiresAt":     expiresAt,
				})
			}
		}
		util.WriteJSON(w, 200, list)
	}
}

func normalizeStorageType(s string) string {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "refrigerated", "fridge", "cold", "冷藏", "冰箱冷藏":
		return "refrigerated"
	case "frozen", "freeze", "冷冻", "冰箱冷冻":
		return "frozen"
	default:
		return ""
	}
}

func ingredientOne(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		rest := strings.TrimPrefix(r.URL.Path, "/api/diet/ingredients/")
		rest = strings.TrimSuffix(rest, "/")
		isQuickUpdate := false
		if strings.HasSuffix(rest, "/update") {
			isQuickUpdate = true
			rest = strings.TrimSuffix(rest, "/update")
		}
		id, _ := strconv.ParseInt(rest, 10, 64)
		if id <= 0 {
			http.Error(w, "invalid id", 400)
			return
		}

		// POST /api/diet/ingredients/{id}/update — 快捷更新库存（支持 delta=-1/+1、直接设数量、仅打卡更新日期、或切换冷藏/冷冻与提醒周期）
		if isQuickUpdate {
			if r.Method != http.MethodPost {
				http.Error(w, "method not allowed", 405)
				return
			}
			var curQty float64
			var curRem, curUpdated, curExpires int64
			var curName, curCat, curUnit, curNote, curImgs, curStorage string
			err := db.QueryRow(
				`SELECT name,category,default_unit,note,image_uris,stock_qty,reminder_days,last_updated_at,storage_type,expires_at FROM ingredients WHERE id=?`,
				id,
			).Scan(&curName, &curCat, &curUnit, &curNote, &curImgs, &curQty, &curRem, &curUpdated, &curStorage, &curExpires)
			if err == sql.ErrNoRows {
				http.Error(w, "not found", 404)
				return
			}
			if err != nil {
				http.Error(w, "db: "+err.Error(), 500)
				return
			}

			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			now := time.Now().UnixMilli()
			touchTime := true

			if v, ok := body["touchTime"]; ok {
				if b, ok2 := v.(bool); ok2 {
					touchTime = b
				}
			}
			if v, ok := body["delta"]; ok && v != nil {
				delta := floatVal(v, 0)
				if curQty < 0 {
					curQty = 0
				}
				curQty = curQty + delta
				if curQty < 0 {
					curQty = 0
				}
				touchTime = true
			}
			if v, ok := body["stockQty"]; ok {
				if v == nil {
					curQty = -1
				} else {
					curQty = floatVal(v, -1)
				}
			}
			if v, ok := body["reminderDays"]; ok && v != nil {
				curRem = numVal(v, 0)
				if curRem < 0 {
					curRem = 0
				}
			}
			if v, ok := body["storageType"]; ok {
				curStorage = normalizeStorageType(strVal(v))
			}
			if v, ok := body["expiresAt"]; ok {
				if v == nil {
					curExpires = 0
				} else {
					curExpires = numVal(v, 0)
					if curExpires < 0 {
						curExpires = 0
					}
				}
			}
			if v, ok := body["note"]; ok {
				curNote = strVal(v)
			}
			if touchTime {
				curUpdated = now
			}

			if _, err := db.Exec(
				`UPDATE ingredients SET stock_qty=?, reminder_days=?, last_updated_at=?, storage_type=?, expires_at=?, note=? WHERE id=?`,
				curQty, curRem, curUpdated, curStorage, curExpires, curNote, id,
			); err != nil {
				http.Error(w, "db: "+err.Error(), 500)
				return
			}
			util.WriteJSON(w, 200, map[string]any{
				"id":            id,
				"name":          curName,
				"category":      curCat,
				"defaultUnit":   curUnit,
				"note":          curNote,
				"imageUris":     curImgs,
				"stockQty":      curQty,
				"reminderDays":  curRem,
				"lastUpdatedAt": curUpdated,
				"storageType":   curStorage,
				"expiresAt":     curExpires,
			})
			return
		}

		switch r.Method {
		case http.MethodGet:
			var curQty float64
			var curRem, curUpdated, curExpires int64
			var curName, curCat, curUnit, curNote, curImgs, curStorage string
			err := db.QueryRow(
				`SELECT name,category,default_unit,note,image_uris,stock_qty,reminder_days,last_updated_at,storage_type,expires_at FROM ingredients WHERE id=?`,
				id,
			).Scan(&curName, &curCat, &curUnit, &curNote, &curImgs, &curQty, &curRem, &curUpdated, &curStorage, &curExpires)
			if err == sql.ErrNoRows {
				http.Error(w, "not found", 404)
				return
			}
			if err != nil {
				http.Error(w, "db: "+err.Error(), 500)
				return
			}
			util.WriteJSON(w, 200, map[string]any{
				"id":            id,
				"name":          curName,
				"category":      curCat,
				"defaultUnit":   curUnit,
				"note":          curNote,
				"imageUris":     curImgs,
				"stockQty":      curQty,
				"reminderDays":  curRem,
				"lastUpdatedAt": curUpdated,
				"storageType":   curStorage,
				"expiresAt":     curExpires,
			})
		case http.MethodPut, http.MethodPost:
			var body map[string]any
			json.NewDecoder(r.Body).Decode(&body)
			targetID := idVal(body["id"], id)

			// 读取已有库存元数据，避免局部编辑覆盖掉 lastUpdatedAt 等字段
			var oldQty float64 = -1
			var oldRem, oldUpdated, oldExpires int64
			var oldStorage string
			_ = db.QueryRow(`SELECT stock_qty,reminder_days,last_updated_at,storage_type,expires_at FROM ingredients WHERE id=?`, targetID).
				Scan(&oldQty, &oldRem, &oldUpdated, &oldStorage, &oldExpires)

			stockQty := oldQty
			if v, ok := body["stockQty"]; ok {
				if v == nil {
					stockQty = -1
				} else {
					stockQty = floatVal(v, -1)
				}
			}
			reminderDays := oldRem
			if v, ok := body["reminderDays"]; ok && v != nil {
				reminderDays = numVal(v, 0)
				if reminderDays < 0 {
					reminderDays = 0
				}
			}
			storageType := oldStorage
			if v, ok := body["storageType"]; ok {
				storageType = normalizeStorageType(strVal(v))
			}
			expiresAt := oldExpires
			if v, ok := body["expiresAt"]; ok {
				if v == nil {
					expiresAt = 0
				} else {
					expiresAt = numVal(v, 0)
					if expiresAt < 0 {
						expiresAt = 0
					}
				}
			}
			lastUpdated := oldUpdated
			if v, ok := body["lastUpdatedAt"]; ok && v != nil {
				lastUpdated = numVal(v, oldUpdated)
			}
			if lastUpdated <= 0 || stockQty != oldQty {
				lastUpdated = time.Now().UnixMilli()
			}

			q := `INSERT OR REPLACE INTO ingredients (id,name,category,default_unit,note,image_uris,stock_qty,reminder_days,last_updated_at,storage_type,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`
			_, err := db.Exec(q,
				targetID,
				strVal(body["name"]),
				strVal(body["category"], "其他"),
				strVal(body["defaultUnit"], "g"),
				strVal(body["note"]),
				strVal(body["imageUris"]),
				stockQty,
				reminderDays,
				lastUpdated,
				storageType,
				expiresAt,
			)
			if err != nil {
				http.Error(w, "db: "+err.Error(), 500)
				return
			}
			util.WriteJSON(w, 200, map[string]any{"status": "ok", "id": targetID})
		case http.MethodDelete:
			db.Exec("DELETE FROM ingredients WHERE id=?", id)
			db.Exec("UPDATE purchase_records SET ingredient_id=0 WHERE ingredient_id=?", id)
			util.WriteJSON(w, 200, map[string]string{"status": "deleted"})
		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

// ===================== Purchase Records =====================

func purchasesList(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				http.Error(w, "invalid json: "+err.Error(), 400)
				return
			}
			ingName := strings.TrimSpace(strVal(body["ingredientName"]))
			if ingName == "" {
				http.Error(w, "ingredientName required", 400)
				return
			}
			ingID := numVal(body["ingredientId"], 0)
			if ingID == 0 {
				_ = db.QueryRow("SELECT id FROM ingredients WHERE name=? LIMIT 1", ingName).Scan(&ingID)
			}
			var expires any = nil
			if v, ok := body["expiresDate"]; ok && v != nil {
				ev := numVal(v, 0)
				if ev != 0 {
					expires = ev
				}
			}
			id := idVal(body["id"], 0)
			var res sql.Result
			var err error
			if id > 0 {
				res, err = db.Exec(`INSERT OR REPLACE INTO purchase_records
					(id,ingredient_id,ingredient_name,quantity,unit,price_per_unit,total_price,purchase_date,expires_date,place,note,image_uris)
					VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
					id, ingID, ingName, floatVal(body["quantity"], 0), strVal(body["unit"], "份"),
					floatVal(body["pricePerUnit"], 0), floatVal(body["totalPrice"], 0),
					numVal(body["purchaseDate"], time.Now().UnixMilli()), expires,
					strVal(body["place"]), strVal(body["note"]), strVal(body["imageUris"]),
				)
			} else {
				res, err = db.Exec(`INSERT INTO purchase_records
					(ingredient_id,ingredient_name,quantity,unit,price_per_unit,total_price,purchase_date,expires_date,place,note,image_uris)
					VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
					ingID, ingName, floatVal(body["quantity"], 0), strVal(body["unit"], "份"),
					floatVal(body["pricePerUnit"], 0), floatVal(body["totalPrice"], 0),
					numVal(body["purchaseDate"], time.Now().UnixMilli()), expires,
					strVal(body["place"]), strVal(body["note"]), strVal(body["imageUris"]),
				)
			}
			if err != nil {
				http.Error(w, "db: "+err.Error(), 500)
				return
			}
			newID := id
			if newID <= 0 && res != nil {
				newID, _ = res.LastInsertId()
			}
			util.WriteJSON(w, 201, map[string]any{"status": "ok", "id": newID})
			return
		}
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", 405)
			return
		}
		rows, err := db.Query(`SELECT id,ingredient_id,ingredient_name,quantity,unit,
			price_per_unit,total_price,purchase_date,expires_date,place,note,image_uris
			FROM purchase_records ORDER BY purchase_date DESC, id DESC`)
		if err != nil {
			http.Error(w, "db error", 500)
			return
		}
		defer rows.Close()
		list := []map[string]any{}
		for rows.Next() {
			var id, ingID int64
			var ingName, unit, place, note, imageUris string
			var qty, ppu, tp float64
			var pDate int64
			var eDate sql.NullInt64
			if rows.Scan(&id, &ingID, &ingName, &qty, &unit, &ppu, &tp, &pDate, &eDate, &place, &note, &imageUris) == nil {
				item := map[string]any{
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
					item["expiresDate"] = eDate.Int64
				}
				list = append(list, item)
			}
		}
		util.WriteJSON(w, 200, list)
	}
}

func purchaseOne(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		idStr := strings.TrimPrefix(r.URL.Path, "/api/diet/purchases/")
		idStr = strings.TrimSuffix(idStr, "/")
		id, _ := strconv.ParseInt(idStr, 10, 64)
		switch r.Method {
		case http.MethodPut, http.MethodPost:
			var body map[string]any
			json.NewDecoder(r.Body).Decode(&body)
			q := `INSERT OR REPLACE INTO purchase_records
				(id,ingredient_id,ingredient_name,quantity,unit,price_per_unit,total_price,purchase_date,expires_date,place,note,image_uris)
				VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`
			var expires any = nil
			if v, ok := body["expiresDate"]; ok && v != nil {
				expires = numVal(v, 0)
				if expires == int64(0) {
					expires = nil
				}
			}
			_, err := db.Exec(q,
				idVal(body["id"], id),
				numVal(body["ingredientId"], 0),
				strVal(body["ingredientName"]),
				floatVal(body["quantity"], 0),
				strVal(body["unit"], "份"),
				floatVal(body["pricePerUnit"], 0),
				floatVal(body["totalPrice"], 0),
				numVal(body["purchaseDate"], 0),
				expires,
				strVal(body["place"]),
				strVal(body["note"]),
				strVal(body["imageUris"]),
			)
			if err != nil {
				http.Error(w, "db: "+err.Error(), 500)
				return
			}
			util.WriteJSON(w, 200, map[string]string{"status": "ok"})
		case http.MethodDelete:
			db.Exec("DELETE FROM purchase_records WHERE id=?", id)
			util.WriteJSON(w, 200, map[string]string{"status": "deleted"})
		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

// ===================== 通用图片上传（网页端） =====================

var dietImageExts = map[string]bool{
	".jpg": true, ".jpeg": true, ".png": true, ".gif": true,
	".webp": true, ".bmp": true, ".heic": true,
}

// mediaUploadHandler 接收 multipart file 上传，存到 storage/media/，
// 返回重写后的相对路径（healthydietlog/media/xxx.jpg），供前端直接存入 image_uris 字段。
func mediaUploadHandler(db *sql.DB, storageDir string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", 405)
			return
		}
		if err := r.ParseMultipartForm(20 << 20); err != nil {
			http.Error(w, "bad multipart: "+err.Error(), 400)
			return
		}
		files := r.MultipartForm.File["file"]
		if len(files) == 0 {
			http.Error(w, "missing 'file'", 400)
			return
		}
		mediaDir := filepath.Join(storageDir, "media")
		if err := os.MkdirAll(mediaDir, 0o755); err != nil {
			http.Error(w, "mkdir: "+err.Error(), 500)
			return
		}

		out := []map[string]any{}
		for _, fh := range files {
			ext := strings.ToLower(filepath.Ext(fh.Filename))
			if !dietImageExts[ext] {
				continue
			}
			name := fmt.Sprintf("diet_%d_%d%s", time.Now().UnixNano(), int64(len(out)), ext)
			dstPath := filepath.Join(mediaDir, name)
			src, err := fh.Open()
			if err != nil {
				continue
			}
			dst, err := os.Create(dstPath)
			if err != nil {
				src.Close()
				continue
			}
			_, copyErr := io.Copy(dst, src)
			dst.Close()
			src.Close()
			if copyErr != nil {
				os.Remove(dstPath)
				continue
			}
			rel := filepath.ToSlash(filepath.Join("healthydietlog", "media", name))
			out = append(out, map[string]any{
				"path": rel,
				"url":  "/api/media/stored/" + rel,
			})
		}
		if len(out) == 0 {
			http.Error(w, "no valid image", 400)
			return
		}
		util.WriteJSON(w, 201, out)
	}
}
