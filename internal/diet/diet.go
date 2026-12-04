package diet

import (
	"database/sql"
	"encoding/json"
	"fmt"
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
				id, ts int64
				title, mealType, mealScene, shopName, tags, img, vid, desc, notes, dishes string
				shopID, recipeID sql.NullInt64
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
		ts int64
		title, mealType, mealScene, shopName, tags, img, vid, desc, notes, dishes string
		shopID, recipeID sql.NullInt64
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
		rows, err := db.Query("SELECT id,name,note,visit_count,last_visit_at,created_at FROM shops ORDER BY visit_count DESC, id DESC")
		if err != nil {
			http.Error(w, "db error", 500)
			return
		}
		defer rows.Close()
		list := []map[string]any{}
		for rows.Next() {
			var id, visit, lastVisit, created int64
			var name, note string
			if rows.Scan(&id, &name, &note, &visit, &lastVisit, &created) == nil {
				list = append(list, map[string]any{
					"id": id, "name": name, "note": note,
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
			q := `INSERT OR REPLACE INTO shops (id,name,note,visit_count,last_visit_at,created_at) VALUES(?,?,?,?,?,?)`
			_, err := db.Exec(q,
				idVal(body["id"], id), strVal(body["name"]), strVal(body["note"]),
				numVal(body["visitCount"], 0), numVal(body["lastVisitAt"], 0),
				numVal(body["createdAt"], time.Now().Unix()),
			)
			if err != nil {
				http.Error(w, "db: "+err.Error(), 500)
				return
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
				created, updated int64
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
				all = append(all, dietPhotoItem{
					Path:      p,
					URL:       "/api/diet/media/" + p,
					SourceID:  id,
					Timestamp: ts,
					Caption:   caption,
					MealType:  mealType,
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
