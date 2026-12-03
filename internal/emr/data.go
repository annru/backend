package emr

import "database/sql"

// InitSchema 幂等创建 EMR 核心表（patients / medical_records / tags / medical_images）
func InitSchema(db *sql.DB) {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS patients (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL,
			relationship TEXT NOT NULL DEFAULT 'Self',
			is_hidden INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE TABLE IF NOT EXISTS medical_records (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			patient_id INTEGER NOT NULL,
			date INTEGER NOT NULL,
			hospital_name TEXT NOT NULL DEFAULT '',
			department TEXT NOT NULL DEFAULT '',
			total_cost REAL NOT NULL DEFAULT 0,
			insurance_paid REAL NOT NULL DEFAULT 0,
			self_paid REAL NOT NULL DEFAULT 0,
			symptoms TEXT NOT NULL DEFAULT '',
			diagnosis TEXT NOT NULL DEFAULT '',
			notes TEXT NOT NULL DEFAULT '',
			tags TEXT NOT NULL DEFAULT '',
			FOREIGN KEY (patient_id) REFERENCES patients(id)
		)`,
		`CREATE TABLE IF NOT EXISTS tags (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL UNIQUE
		)`,
		`CREATE TABLE IF NOT EXISTS medical_images (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			record_id INTEGER NOT NULL,
			file_name TEXT NOT NULL,
			sort_order INTEGER NOT NULL DEFAULT 0,
			FOREIGN KEY (record_id) REFERENCES medical_records(id)
		)`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			panic("emr init: " + err.Error())
		}
	}
}
