package emr

import (
	"database/sql"
	"log"
)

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
			title TEXT NOT NULL DEFAULT '',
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
			name TEXT NOT NULL UNIQUE,
			color TEXT NOT NULL DEFAULT '#2196F3'
		)`,
		`CREATE TABLE IF NOT EXISTS medical_images (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			patient_id INTEGER,
			record_id INTEGER,
			file_name TEXT NOT NULL,
			sort_order INTEGER NOT NULL DEFAULT 0,
			timestamp INTEGER NOT NULL DEFAULT 0,
			type TEXT NOT NULL DEFAULT 'Report',
			masked INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE TABLE IF NOT EXISTS emr_ai_reports (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			patient_id INTEGER NOT NULL,
			record_ids TEXT NOT NULL,
			title TEXT NOT NULL DEFAULT '',
			content TEXT NOT NULL,
			model TEXT NOT NULL DEFAULT '',
			created_at INTEGER NOT NULL
		)`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			panic("emr init: " + err.Error())
		}
	}

	// 迁移：tags 表旧版没有 color 列
	if !columnExists(db, "tags", "color") {
		if _, err := db.Exec(`ALTER TABLE tags ADD COLUMN color TEXT NOT NULL DEFAULT '#2196F3'`); err != nil {
			log.Printf("[emr] migrate tags.color: %v", err)
		} else {
			log.Println("[emr] migrated: added tags.color column")
		}
	}

	// 迁移：tags 表增加 category 分类（空字符串表示未分类）
	if !columnExists(db, "tags", "category") {
		if _, err := db.Exec(`ALTER TABLE tags ADD COLUMN category TEXT NOT NULL DEFAULT ''`); err != nil {
			log.Printf("[emr] migrate tags.category: %v", err)
		} else {
			log.Println("[emr] migrated: added tags.category column")
		}
	}

	// 迁移：medical_images 旧版缺 patient_id/timestamp/type，且 record_id 是 NOT NULL
	if !columnExists(db, "medical_images", "patient_id") {
		db.Exec(`ALTER TABLE medical_images ADD COLUMN patient_id INTEGER`)
		log.Println("[emr] migrated: added medical_images.patient_id")
	}
	if !columnExists(db, "medical_images", "timestamp") {
		db.Exec(`ALTER TABLE medical_images ADD COLUMN timestamp INTEGER NOT NULL DEFAULT 0`)
		log.Println("[emr] migrated: added medical_images.timestamp")
	}
	if !columnExists(db, "medical_images", "type") {
		db.Exec(`ALTER TABLE medical_images ADD COLUMN type TEXT NOT NULL DEFAULT 'Report'`)
		log.Println("[emr] migrated: added medical_images.type")
	}
	// SQLite ALTER TABLE 不支持 DROP NOT NULL，用重建方式处理 record_id nullable
	fixMedicalImagesRecordNullable(db)

	// 迁移：medical_images 增加 masked 标记（0 未处理，1 已打码或确认无敏感信息）
	if !columnExists(db, "medical_images", "masked") {
		if _, err := db.Exec(`ALTER TABLE medical_images ADD COLUMN masked INTEGER NOT NULL DEFAULT 0`); err != nil {
			log.Printf("[emr] migrate medical_images.masked: %v", err)
		} else {
			log.Println("[emr] migrated: added medical_images.masked")
		}
	}

	// 迁移：medical_records 旧版没有 title 列
	if !columnExists(db, "medical_records", "title") {
		if _, err := db.Exec(`ALTER TABLE medical_records ADD COLUMN title TEXT NOT NULL DEFAULT ''`); err != nil {
			log.Printf("[emr] migrate medical_records.title: %v", err)
		} else {
			log.Println("[emr] migrated: added medical_records.title column")
		}
	}
}

// fixMedicalImagesRecordNullable 如果旧表的 record_id 是 NOT NULL，重建为可空
func fixMedicalImagesRecordNullable(db *sql.DB) {
	rows, err := db.Query(`PRAGMA table_info(medical_images)`)
	if err != nil {
		return
	}
	defer rows.Close()
	var recordIDNotNull bool
	for rows.Next() {
		var cid, notnull, pk int
		var name, ctype string
		var def sql.NullString
		if rows.Scan(&cid, &name, &ctype, &notnull, &def, &pk) == nil && name == "record_id" {
			recordIDNotNull = notnull == 1
			break
		}
	}
	if !recordIDNotNull {
		return
	}
	// 重建表
	log.Println("[emr] migrating: rebuilding medical_images for nullable record_id")
	tx, err := db.Begin()
	if err != nil {
		return
	}
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS medical_images_new (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			patient_id INTEGER,
			record_id INTEGER,
			file_name TEXT NOT NULL,
			sort_order INTEGER NOT NULL DEFAULT 0,
			timestamp INTEGER NOT NULL DEFAULT 0,
			type TEXT NOT NULL DEFAULT 'Report'
		)`,
		`INSERT INTO medical_images_new (id,patient_id,record_id,file_name,sort_order,timestamp,type)
		 SELECT id,patient_id,record_id,file_name,sort_order,timestamp,type FROM medical_images`,
		`DROP TABLE medical_images`,
		`ALTER TABLE medical_images_new RENAME TO medical_images`,
	}
	for _, s := range stmts {
		if _, err := tx.Exec(s); err != nil {
			tx.Rollback()
			log.Printf("[emr] rebuild medical_images failed: %v", err)
			return
		}
	}
	if err := tx.Commit(); err == nil {
		log.Println("[emr] migrated: medical_images.record_id now nullable")
	}
}

func columnExists(db *sql.DB, table, column string) bool {
	rows, err := db.Query(`PRAGMA table_info(` + table + `)`)
	if err != nil {
		return false
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull, pk int
		var def sql.NullString
		if rows.Scan(&cid, &name, &ctype, &notnull, &def, &pk) == nil && name == column {
			return true
		}
	}
	return false
}
