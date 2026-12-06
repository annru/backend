package emr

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
)

// Register 注册 EMR 相关 API；storageRoot 用于存放网页端上传的病历照片。
func Register(mux *http.ServeMux, db *sql.DB, storageRoot string, aiConfig AIConfig) {
	InitSchema(db)
	imageDir := filepath.Join(storageRoot, "healthydietlog", "emr_media")
	os.MkdirAll(imageDir, 0o755)
	log.Println("  📋 EMR 健康档案模块已注册")

	mux.HandleFunc("/api/emr/patients", patientsList(db))
	mux.HandleFunc("/api/emr/patients/", patientRoutes(db))
	mux.HandleFunc("/api/emr/records", recordsList(db))
	mux.HandleFunc("/api/emr/records/", recordRoutes(db, imageDir))
	mux.HandleFunc("/api/emr/images", imagesList(db, imageDir))
	mux.HandleFunc("/api/emr/images/", imageRoutes(db, imageDir))
	mux.HandleFunc("/api/emr/tags", tagsList(db))
	mux.HandleFunc("/api/emr/tags/", tagsRoutes(db))
	mux.HandleFunc("/api/emr/stats", stats(db))
	mux.HandleFunc("/api/emr/ai/analyze", analyzeAI(db, imageDir, aiConfig))
	mux.HandleFunc("/api/emr/ai/reports", aiReports(db))
	mux.HandleFunc("/api/emr/ai/reports/", aiReportRoutes(db))
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	enc.Encode(v)
}

func patientsList(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			var body struct {
				Name         string `json:"name"`
				Relationship string `json:"relationship"`
				IsHidden     int    `json:"is_hidden"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				writeJSON(w, 400, map[string]string{"error": "bad json"})
				return
			}
			body.Name = strings.TrimSpace(body.Name)
			if body.Name == "" {
				writeJSON(w, 400, map[string]string{"error": "name required"})
				return
			}
			if body.Relationship == "" {
				body.Relationship = "Self"
			}
			res, err := db.Exec(`INSERT INTO patients(name, relationship, is_hidden) VALUES(?,?,?)`,
				body.Name, body.Relationship, body.IsHidden)
			if err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			id, _ := res.LastInsertId()
			writeJSON(w, 201, map[string]any{"id": id})
			return
		}
		if r.Method != http.MethodGet {
			writeJSON(w, 405, map[string]string{"error": "method not allowed"})
			return
		}
		rows, err := db.Query(`SELECT id, name, relationship, is_hidden,
			(SELECT COUNT(*) FROM medical_records WHERE patient_id = p.id) as record_count,
			(SELECT COALESCE(MAX(date),0) FROM medical_records WHERE patient_id = p.id) as last_date
			FROM patients p ORDER BY is_hidden ASC, id ASC`)
		if err != nil {
			writeJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		defer rows.Close()
		type P struct {
			ID           int64  `json:"id"`
			Name         string `json:"name"`
			Relationship string `json:"relationship"`
			IsHidden     int    `json:"is_hidden"`
			RecordCount  int    `json:"record_count"`
			LastDate     int64  `json:"last_date"`
		}
		var list []P
		for rows.Next() {
			var p P
			if err := rows.Scan(&p.ID, &p.Name, &p.Relationship, &p.IsHidden, &p.RecordCount, &p.LastDate); err != nil {
				continue
			}
			list = append(list, p)
		}
		if list == nil {
			list = []P{}
		}
		writeJSON(w, 200, list)
	}
}

func patientRoutes(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/api/emr/patients/")
		parts := strings.Split(strings.Trim(path, "/"), "/")
		if parts[0] == "" {
			writeJSON(w, 400, map[string]string{"error": "missing patient id"})
			return
		}
		id, err := strconv.ParseInt(parts[0], 10, 64)
		if err != nil {
			writeJSON(w, 400, map[string]string{"error": "bad id"})
			return
		}
		if len(parts) >= 2 && parts[1] == "records" {
			handleRecordsByPatient(db, w, r, id)
			return
		}
		// 单个 patient
		row := db.QueryRow(`SELECT id, name, relationship, is_hidden FROM patients WHERE id = ?`, id)
		var p map[string]any
		var pid int64
		var name, rel string
		var hidden int
		if err := row.Scan(&pid, &name, &rel, &hidden); err != nil {
			writeJSON(w, 404, map[string]string{"error": "not found"})
			return
		}
		p = map[string]any{"id": pid, "name": name, "relationship": rel, "is_hidden": hidden}
		writeJSON(w, 200, p)
	}
}

func handleRecordsByPatient(db *sql.DB, w http.ResponseWriter, r *http.Request, patientID int64) {
	rows, err := db.Query(`SELECT id, patient_id, date, title, hospital_name, department,
		total_cost, insurance_paid, self_paid, symptoms, diagnosis, notes, tags
		FROM medical_records WHERE patient_id = ? ORDER BY date DESC`, patientID)
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	defer rows.Close()
	list := scanRecords(rows)
	writeJSON(w, 200, list)
}

type recordPayload struct {
	PatientID     int64   `json:"patient_id"`
	Date          int64   `json:"date"`
	Title         string  `json:"title"`
	HospitalName  string  `json:"hospital_name"`
	Department    string  `json:"department"`
	TotalCost     float64 `json:"total_cost"`
	InsurancePaid float64 `json:"insurance_paid"`
	SelfPaid      float64 `json:"self_paid"`
	Symptoms      string  `json:"symptoms"`
	Diagnosis     string  `json:"diagnosis"`
	Notes         string  `json:"notes"`
	Tags          string  `json:"tags"`
}

func recordsList(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			var body recordPayload
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				writeJSON(w, 400, map[string]string{"error": "bad json"})
				return
			}
			if body.PatientID <= 0 {
				writeJSON(w, 400, map[string]string{"error": "patient_id required"})
				return
			}
			var exists int
			if err := db.QueryRow(`SELECT COUNT(*) FROM patients WHERE id = ?`, body.PatientID).Scan(&exists); err != nil || exists == 0 {
				writeJSON(w, 400, map[string]string{"error": "patient not found"})
				return
			}
			if body.Date <= 0 {
				body.Date = time.Now().UnixMilli()
			}
			res, err := db.Exec(`INSERT INTO medical_records
				(patient_id, date, title, hospital_name, department, total_cost, insurance_paid, self_paid, symptoms, diagnosis, notes, tags)
				VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
				body.PatientID, body.Date, body.Title, body.HospitalName, body.Department,
				body.TotalCost, body.InsurancePaid, body.SelfPaid,
				body.Symptoms, body.Diagnosis, body.Notes, body.Tags)
			if err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			id, _ := res.LastInsertId()
			writeJSON(w, 201, map[string]any{"id": id})
			return
		}
		if r.Method != http.MethodGet {
			writeJSON(w, 405, map[string]string{"error": "method not allowed"})
			return
		}
		q := r.URL.Query()
		patientIDStr := q.Get("patient_id")
		query := `SELECT id, patient_id, date, title, hospital_name, department,
			total_cost, insurance_paid, self_paid, symptoms, diagnosis, notes, tags
			FROM medical_records`
		var args []any
		if patientIDStr != "" {
			id, err := strconv.ParseInt(patientIDStr, 10, 64)
			if err == nil {
				query += ` WHERE patient_id = ?`
				args = append(args, id)
			}
		}
		query += ` ORDER BY date DESC LIMIT 500`
		rows, err := db.Query(query, args...)
		if err != nil {
			writeJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		defer rows.Close()
		list := scanRecords(rows)

		// 附加 patient name
		patientCache := map[int64]string{}
		for _, rec := range list {
			pid := rec["patient_id"].(int64)
			if _, ok := patientCache[pid]; !ok {
				var name string
				db.QueryRow(`SELECT name FROM patients WHERE id = ?`, pid).Scan(&name)
				patientCache[pid] = name
			}
			rec["patient_name"] = patientCache[pid]
		}
		writeJSON(w, 200, list)
	}
}

func recordRoutes(db *sql.DB, imageDir string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/api/emr/records/")
		parts := strings.Split(strings.Trim(path, "/"), "/")
		id, err := strconv.ParseInt(parts[0], 10, 64)
		if err != nil {
			writeJSON(w, 400, map[string]string{"error": "bad id"})
			return
		}
		if len(parts) >= 2 && parts[1] == "images" {
			recordImages(db, imageDir, id)(w, r)
			return
		}
		if r.Method == http.MethodPut {
			updateRecord(db, id, w, r)
			return
		}
		if r.Method == http.MethodDelete {
			deleteRecord(db, imageDir, id, w)
			return
		}
		if r.Method != http.MethodGet {
			writeJSON(w, 405, map[string]string{"error": "method not allowed"})
			return
		}
		row := db.QueryRow(`SELECT id, patient_id, date, title, hospital_name, department,
			total_cost, insurance_paid, self_paid, symptoms, diagnosis, notes, tags
			FROM medical_records WHERE id = ?`, id)
		rec := scanRecord(row)
		if rec == nil {
			writeJSON(w, 404, map[string]string{"error": "not found"})
			return
		}
		// patient name
		var pname string
		db.QueryRow(`SELECT name FROM patients WHERE id = ?`, rec["patient_id"]).Scan(&pname)
		rec["patient_name"] = pname
		writeJSON(w, 200, rec)
	}
}

// updateRecord 处理 PUT /api/emr/records/{id}，更新就诊记录字段。
func updateRecord(db *sql.DB, id int64, w http.ResponseWriter, r *http.Request) {
	var body recordPayload
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeJSON(w, 400, map[string]string{"error": "bad json"})
		return
	}
	if body.PatientID <= 0 {
		writeJSON(w, 400, map[string]string{"error": "patient_id required"})
		return
	}
	var exists int
	if err := db.QueryRow(`SELECT COUNT(*) FROM patients WHERE id = ?`, body.PatientID).Scan(&exists); err != nil || exists == 0 {
		writeJSON(w, 400, map[string]string{"error": "patient not found"})
		return
	}
	if body.Date <= 0 {
		writeJSON(w, 400, map[string]string{"error": "date required"})
		return
	}
	res, err := db.Exec(`UPDATE medical_records SET
		patient_id = ?, date = ?, title = ?, hospital_name = ?, department = ?,
		total_cost = ?, insurance_paid = ?, self_paid = ?,
		symptoms = ?, diagnosis = ?, notes = ?, tags = ?
		WHERE id = ?`,
		body.PatientID, body.Date, body.Title, body.HospitalName, body.Department,
		body.TotalCost, body.InsurancePaid, body.SelfPaid,
		body.Symptoms, body.Diagnosis, body.Notes, body.Tags, id)
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		writeJSON(w, 404, map[string]string{"error": "not found"})
		return
	}
	writeJSON(w, 200, map[string]any{"id": id})
}

// deleteRecord 处理 DELETE /api/emr/records/{id}，删除就诊记录及其图片（含文件）。
func deleteRecord(db *sql.DB, imageDir string, id int64, w http.ResponseWriter) {
	var exists int
	if err := db.QueryRow(`SELECT COUNT(*) FROM medical_records WHERE id = ?`, id).Scan(&exists); err != nil || exists == 0 {
		writeJSON(w, 404, map[string]string{"error": "not found"})
		return
	}
	rows, err := db.Query(`SELECT file_name FROM medical_images WHERE record_id = ?`, id)
	var files []string
	if err == nil {
		for rows.Next() {
			var fn string
			if rows.Scan(&fn) == nil {
				files = append(files, fn)
			}
		}
		rows.Close()
	}
	if _, err := db.Exec(`DELETE FROM medical_images WHERE record_id = ?`, id); err != nil {
		writeJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	if _, err := db.Exec(`DELETE FROM medical_records WHERE id = ?`, id); err != nil {
		writeJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	for _, fn := range files {
		os.Remove(filepath.Join(imageDir, filepath.Base(filepath.FromSlash(fn))))
	}
	writeJSON(w, 200, map[string]string{"status": "ok"})
}

// imagesList 处理 GET /api/emr/images?patient_id=X&record_id=Y
// record_id 为空时返回 patient 的通用档案图（家属资料档案）
func imagesList(db *sql.DB, imageDir string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			writeJSON(w, 405, map[string]string{"error": "method not allowed"})
			return
		}
		q := r.URL.Query()
		patientIDStr := q.Get("patient_id")
		recordIDStr := q.Get("record_id")
		patientID, _ := strconv.ParseInt(patientIDStr, 10, 64)

		var query string
		var args []any
		if q.Get("all") == "1" {
			// 全部照片（含各就诊记录的照片），用于历史照片批量打码
			query = `SELECT id, file_name, patient_id, record_id, timestamp, type, masked FROM medical_images
				WHERE patient_id = ? ORDER BY record_id ASC, sort_order ASC, id ASC`
			args = []any{patientID}
		} else if recordIDStr == "" {
			// record_id IS NULL —— 家属通用档案图
			query = `SELECT id, file_name, patient_id, record_id, timestamp, type, masked FROM medical_images
				WHERE patient_id = ? AND record_id IS NULL ORDER BY timestamp DESC, id DESC`
			args = []any{patientID}
		} else {
			recordID, _ := strconv.ParseInt(recordIDStr, 10, 64)
			query = `SELECT id, file_name, patient_id, record_id, timestamp, type, masked FROM medical_images
				WHERE patient_id = ? AND record_id = ? ORDER BY timestamp DESC, id DESC`
			args = []any{patientID, recordID}
		}

		rows, err := db.Query(query, args...)
		if err != nil {
			writeJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		defer rows.Close()

		type Img struct {
			ID        int64  `json:"id"`
			FileName  string `json:"file_name"`
			PatientID int64  `json:"patient_id"`
			RecordID  *int64 `json:"record_id"`
			Timestamp int64  `json:"timestamp"`
			Type      string `json:"type"`
			Masked    int    `json:"masked"`
			URL       string `json:"url"`
		}
		list := []Img{}
		for rows.Next() {
			var img Img
			var recID sql.NullInt64
			if err := rows.Scan(&img.ID, &img.FileName, &img.PatientID, &recID, &img.Timestamp, &img.Type, &img.Masked); err != nil {
				continue
			}
			if recID.Valid {
				v := recID.Int64
				img.RecordID = &v
			}
			img.URL = emrImageURLWithVersion(imageDir, img.FileName)
			list = append(list, img)
		}
		writeJSON(w, 200, list)
	}
}

// recordImages 处理 /api/emr/records/{id}/images 的图片列表与上传。
func recordImages(db *sql.DB, imageDir string, recordID int64) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			rows, err := db.Query(`SELECT id, file_name, sort_order, masked FROM medical_images
				WHERE record_id = ? ORDER BY sort_order ASC, id ASC`, recordID)
			if err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			defer rows.Close()
			type Img struct {
				ID        int64  `json:"id"`
				FileName  string `json:"file_name"`
				SortOrder int64  `json:"sort_order"`
				Masked    int    `json:"masked"`
				URL       string `json:"url"`
			}
			list := []Img{}
			for rows.Next() {
				var img Img
				if err := rows.Scan(&img.ID, &img.FileName, &img.SortOrder, &img.Masked); err != nil {
					continue
				}
				img.URL = emrImageURLWithVersion(imageDir, img.FileName)
				list = append(list, img)
			}
			writeJSON(w, 200, list)

		case http.MethodPost:
			var exists int
			var patientID int64
			if err := db.QueryRow(`SELECT COUNT(*), patient_id FROM medical_records WHERE id = ?`, recordID).Scan(&exists, &patientID); err != nil || exists == 0 {
				writeJSON(w, 404, map[string]string{"error": "record not found"})
				return
			}
			if err := r.ParseMultipartForm(20 << 20); err != nil {
				writeJSON(w, 400, map[string]string{"error": "bad multipart form"})
				return
			}
			files := r.MultipartForm.File["file"]
			if len(files) == 0 {
				writeJSON(w, 400, map[string]string{"error": "missing 'file'"})
				return
			}
			if err := os.MkdirAll(imageDir, 0o755); err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			var maxSort int64 = -1
			db.QueryRow(`SELECT COALESCE(MAX(sort_order), -1) FROM medical_images WHERE record_id = ?`, recordID).Scan(&maxSort)

			out := []map[string]any{}
			for i, fh := range files {
				ext := strings.ToLower(filepath.Ext(fh.Filename))
				if !mediaExts[ext] {
					writeJSON(w, 400, map[string]string{"error": "unsupported media type: " + ext})
					return
				}
				name := fmt.Sprintf("emr_%d_%d%s", recordID, time.Now().UnixNano(), ext)
				dstPath := filepath.Join(imageDir, name)
				src, err := fh.Open()
				if err != nil {
					writeJSON(w, 500, map[string]string{"error": err.Error()})
					return
				}
				dst, err := os.Create(dstPath)
				if err != nil {
					src.Close()
					writeJSON(w, 500, map[string]string{"error": err.Error()})
					return
				}
				_, copyErr := io.Copy(dst, src)
				dst.Close()
				src.Close()
				if copyErr != nil {
					os.Remove(dstPath)
					writeJSON(w, 500, map[string]string{"error": copyErr.Error()})
					return
				}

				rel := filepath.ToSlash(filepath.Join("healthydietlog", "emr_media", name))
				nowTS := time.Now().Unix()
				res, err := db.Exec(`INSERT INTO medical_images(patient_id, record_id, file_name, sort_order, timestamp, type) VALUES(?,?,?,?,?,?)`,
					patientID, recordID, rel, maxSort+int64(i)+1, nowTS, "Report")
				if err != nil {
					writeJSON(w, 500, map[string]string{"error": err.Error()})
					return
				}
				id, _ := res.LastInsertId()
				out = append(out, map[string]any{"id": id, "file_name": rel, "url": emrImageURLWithVersion(imageDir, rel)})
			}
			writeJSON(w, 201, out)

		default:
			writeJSON(w, 405, map[string]string{"error": "method not allowed"})
		}
	}
}

var mediaExts = map[string]bool{
	// 图片
	".jpg": true, ".jpeg": true, ".png": true, ".gif": true,
	".webp": true, ".bmp": true, ".heic": true,
	// 音频
	".mp3": true, ".wav": true, ".m4a": true, ".aac": true,
	".ogg": true, ".flac": true, ".amr": true,
	// 视频
	".mp4": true, ".mov": true, ".webm": true, ".avi": true,
	".mkv": true, ".m4v": true, ".3gp": true,
}

// emrImageURL 把 medical_images.file_name 转成浏览器可访问的地址。
func emrImageURL(fileName string) string {
	fileName = strings.TrimSpace(fileName)
	if fileName == "" {
		return ""
	}
	fileName = filepath.ToSlash(fileName)
	if strings.HasPrefix(fileName, "healthydietlog/") {
		return "/api/media/stored/" + fileName
	}
	// 手机端备份里存的可能是设备绝对路径，实际文件已解压到 healthydietlog/emr_media/
	return "/api/media/stored/healthydietlog/emr_media/" + filepath.Base(fileName)
}

// emrImageURLWithVersion 在图片地址后追加文件修改时间，避免浏览器缓存旧的打码前图片。
func emrImageURLWithVersion(imageDir, fileName string) string {
	u := emrImageURL(fileName)
	if u == "" {
		return ""
	}
	base := filepath.Base(filepath.FromSlash(strings.TrimSpace(fileName)))
	if st, err := os.Stat(filepath.Join(imageDir, base)); err == nil {
		u += "?v=" + strconv.FormatInt(st.ModTime().UnixNano(), 10)
	}
	return u
}

// imageRoutes 处理 /api/emr/images/{id}/replace，用打码后的图片覆盖原文件。
func imageRoutes(db *sql.DB, imageDir string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/api/emr/images/")
		parts := strings.Split(strings.Trim(path, "/"), "/")
		id, err := strconv.ParseInt(parts[0], 10, 64)
		if err != nil {
			writeJSON(w, 400, map[string]string{"error": "bad id"})
			return
		}
		if len(parts) == 1 {
			if r.Method != http.MethodDelete {
				writeJSON(w, 405, map[string]string{"error": "method not allowed"})
				return
			}
			deleteImage(db, imageDir, id, w)
			return
		}
		if len(parts) >= 2 && parts[1] == "masked" {
			if r.Method != http.MethodPost {
				writeJSON(w, 405, map[string]string{"error": "method not allowed"})
				return
			}
			// 标记为已打码（含确认无敏感信息的情况），避免重复 OCR
			res, err := db.Exec(`UPDATE medical_images SET masked = 1 WHERE id = ?`, id)
			if err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			if n, _ := res.RowsAffected(); n == 0 {
				writeJSON(w, 404, map[string]string{"error": "image not found"})
				return
			}
			writeJSON(w, 200, map[string]any{"status": "ok", "id": id, "masked": 1})
			return
		}
		if len(parts) < 2 || parts[1] != "replace" {
			writeJSON(w, 404, map[string]string{"error": "not found"})
			return
		}
		if r.Method != http.MethodPost {
			writeJSON(w, 405, map[string]string{"error": "method not allowed"})
			return
		}
		var fileName string
		if err := db.QueryRow(`SELECT file_name FROM medical_images WHERE id = ?`, id).Scan(&fileName); err != nil {
			writeJSON(w, 404, map[string]string{"error": "image not found"})
			return
		}
		if err := r.ParseMultipartForm(20 << 20); err != nil {
			writeJSON(w, 400, map[string]string{"error": "bad multipart form"})
			return
		}
		src, _, err := r.FormFile("file")
		if err != nil {
			writeJSON(w, 400, map[string]string{"error": "missing 'file'"})
			return
		}
		defer src.Close()

		if err := os.MkdirAll(imageDir, 0o755); err != nil {
			writeJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		dstPath := filepath.Join(imageDir, filepath.Base(filepath.FromSlash(fileName)))
		tmpPath := dstPath + ".tmp"
		dst, err := os.Create(tmpPath)
		if err != nil {
			writeJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		_, copyErr := io.Copy(dst, src)
		dst.Close()
		if copyErr != nil {
			os.Remove(tmpPath)
			writeJSON(w, 500, map[string]string{"error": copyErr.Error()})
			return
		}
		if err := os.Rename(tmpPath, dstPath); err != nil {
			os.Remove(tmpPath)
			writeJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, 200, map[string]any{"status": "ok", "url": emrImageURLWithVersion(imageDir, fileName)})
	}
}

// deleteImage 处理 DELETE /api/emr/images/{id}，删除图片记录及对应文件。
func deleteImage(db *sql.DB, imageDir string, id int64, w http.ResponseWriter) {
	var fileName string
	if err := db.QueryRow(`SELECT file_name FROM medical_images WHERE id = ?`, id).Scan(&fileName); err != nil {
		writeJSON(w, 404, map[string]string{"error": "image not found"})
		return
	}
	if _, err := db.Exec(`DELETE FROM medical_images WHERE id = ?`, id); err != nil {
		writeJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	os.Remove(filepath.Join(imageDir, filepath.Base(filepath.FromSlash(fileName))))
	writeJSON(w, 200, map[string]string{"status": "ok"})
}

func tagsList(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			// 新建标签
			var body struct {
				Name     string `json:"name"`
				Color    string `json:"color"`
				Category string `json:"category"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				writeJSON(w, 400, map[string]string{"error": "bad json"})
				return
			}
			body.Name = strings.TrimSpace(body.Name)
			if body.Name == "" {
				writeJSON(w, 400, map[string]string{"error": "name required"})
				return
			}
			if body.Color == "" {
				body.Color = "#2196F3"
			}
			body.Category = strings.TrimSpace(body.Category)
			res, err := db.Exec(`INSERT INTO tags(name, color, category) VALUES(?,?,?)`, body.Name, body.Color, body.Category)
			if err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			id, _ := res.LastInsertId()
			writeJSON(w, 201, map[string]any{"id": id, "name": body.Name, "color": body.Color, "category": body.Category})
			return
		}
		if r.Method != http.MethodGet {
			writeJSON(w, 405, map[string]string{"error": "method not allowed"})
			return
		}
		rows, err := db.Query(`SELECT id, name, color, category FROM tags ORDER BY id ASC`)
		if err != nil {
			writeJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		defer rows.Close()
		type T struct {
			ID       int64  `json:"id"`
			Name     string `json:"name"`
			Color    string `json:"color"`
			Category string `json:"category"`
		}
		var list []T
		for rows.Next() {
			var t T
			if err := rows.Scan(&t.ID, &t.Name, &t.Color, &t.Category); err != nil {
				continue
			}
			list = append(list, t)
		}
		if list == nil {
			list = []T{}
		}
		writeJSON(w, 200, list)
	}
}

func tagsRoutes(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/api/emr/tags/")
		path = strings.TrimSuffix(path, "/")
		if path == "" {
			writeJSON(w, 400, map[string]string{"error": "missing id"})
			return
		}
		id, err := strconv.ParseInt(path, 10, 64)
		if err != nil {
			writeJSON(w, 400, map[string]string{"error": "bad id"})
			return
		}
		switch r.Method {
		case http.MethodPut, http.MethodPost:
			var body struct {
				Name     string `json:"name"`
				Color    string `json:"color"`
				Category string `json:"category"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				writeJSON(w, 400, map[string]string{"error": "bad json"})
				return
			}
			body.Name = strings.TrimSpace(body.Name)
			if body.Name == "" {
				writeJSON(w, 400, map[string]string{"error": "name required"})
				return
			}
			if body.Color == "" {
				body.Color = "#2196F3"
			}
			body.Category = strings.TrimSpace(body.Category)
			if _, err := db.Exec(`UPDATE tags SET name=?, color=?, category=? WHERE id=?`, body.Name, body.Color, body.Category, id); err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			writeJSON(w, 200, map[string]string{"status": "ok"})
		case http.MethodDelete:
			// 同步从 medical_records.tags 里去掉这个标签名
			var tagName string
			if err := db.QueryRow(`SELECT name FROM tags WHERE id=?`, id).Scan(&tagName); err != nil {
				writeJSON(w, 404, map[string]string{"error": "not found"})
				return
			}
			if _, err := db.Exec(`DELETE FROM tags WHERE id=?`, id); err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			writeJSON(w, 200, map[string]string{"status": "ok", "name": tagName})
		default:
			writeJSON(w, 405, map[string]string{"error": "method not allowed"})
		}
	}
}

func stats(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var patientCount, recordCount int
		var totalCost float64
		db.QueryRow(`SELECT COUNT(*) FROM patients`).Scan(&patientCount)
		db.QueryRow(`SELECT COUNT(*) FROM medical_records`).Scan(&recordCount)
		db.QueryRow(`SELECT COALESCE(SUM(total_cost),0) FROM medical_records`).Scan(&totalCost)
		writeJSON(w, 200, map[string]any{
			"patients":   patientCount,
			"records":    recordCount,
			"total_cost": totalCost,
		})
	}
}

// --- helpers ---

func scanRecords(rows *sql.Rows) []map[string]any {
	var list []map[string]any
	for rows.Next() {
		rec := scanRecord(rows)
		if rec != nil {
			list = append(list, rec)
		}
	}
	if list == nil {
		list = []map[string]any{}
	}
	return list
}

type scannable interface {
	Scan(dest ...any) error
}

func scanRecord(s scannable) map[string]any {
	var id, patientID int64
	var date int64
	var title, hospital, dept, symptoms, diagnosis, notes, tags string
	var total, insurance, selfPaid float64
	if err := s.Scan(&id, &patientID, &date, &title, &hospital, &dept, &total, &insurance, &selfPaid, &symptoms, &diagnosis, &notes, &tags); err != nil {
		return nil
	}
	return map[string]any{
		"id":             id,
		"patient_id":     patientID,
		"date":           date,
		"title":          title,
		"hospital_name":  hospital,
		"department":     dept,
		"total_cost":     total,
		"insurance_paid": insurance,
		"self_paid":      selfPaid,
		"symptoms":       symptoms,
		"diagnosis":      diagnosis,
		"notes":          notes,
		"tags":           tags,
	}
}
