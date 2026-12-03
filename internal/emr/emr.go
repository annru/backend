package emr

import (
	"database/sql"
	"encoding/json"
	"log"
	"net/http"
	"strconv"
	"strings"
)

func Register(mux *http.ServeMux, db *sql.DB) {
	InitSchema(db)
	log.Println("  📋 EMR 健康档案模块已注册")

	mux.HandleFunc("/api/emr/patients", patientsList(db))
	mux.HandleFunc("/api/emr/patients/", patientRoutes(db))
	mux.HandleFunc("/api/emr/records", recordsList(db))
	mux.HandleFunc("/api/emr/records/", recordRoutes(db))
	mux.HandleFunc("/api/emr/stats", stats(db))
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
			ID          int64  `json:"id"`
			Name        string `json:"name"`
			Relationship string `json:"relationship"`
			IsHidden    int    `json:"is_hidden"`
			RecordCount int    `json:"record_count"`
			LastDate    int64  `json:"last_date"`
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
	rows, err := db.Query(`SELECT id, patient_id, date, hospital_name, department,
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

func recordsList(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		patientIDStr := q.Get("patient_id")
		query := `SELECT id, patient_id, date, hospital_name, department,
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

func recordRoutes(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/api/emr/records/")
		id, err := strconv.ParseInt(strings.Trim(path, "/"), 10, 64)
		if err != nil {
			writeJSON(w, 400, map[string]string{"error": "bad id"})
			return
		}
		row := db.QueryRow(`SELECT id, patient_id, date, hospital_name, department,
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

func stats(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var patientCount, recordCount int
		var totalCost float64
		db.QueryRow(`SELECT COUNT(*) FROM patients`).Scan(&patientCount)
		db.QueryRow(`SELECT COUNT(*) FROM medical_records`).Scan(&recordCount)
		db.QueryRow(`SELECT COALESCE(SUM(total_cost),0) FROM medical_records`).Scan(&totalCost)
		writeJSON(w, 200, map[string]any{
			"patients": patientCount,
			"records":  recordCount,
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
	var hospital, dept, symptoms, diagnosis, notes, tags string
	var total, insurance, selfPaid float64
	if err := s.Scan(&id, &patientID, &date, &hospital, &dept, &total, &insurance, &selfPaid, &symptoms, &diagnosis, &notes, &tags); err != nil {
		return nil
	}
	return map[string]any{
		"id":             id,
		"patient_id":     patientID,
		"date":           date,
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
