package trip

import (
	"archive/zip"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// InitSchema 创建 trip 相关表
func InitSchema(db *sql.DB) error {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS tickets (
			id INTEGER PRIMARY KEY,
			type TEXT NOT NULL,
			travel_date TEXT NOT NULL,
			check_out_date TEXT,
			departure_time TEXT NOT NULL DEFAULT '',
			arrival_time TEXT NOT NULL DEFAULT '',
			number TEXT NOT NULL DEFAULT '',
			from_name TEXT NOT NULL DEFAULT '',
			to_name TEXT NOT NULL DEFAULT '',
			seat_class TEXT NOT NULL DEFAULT '',
			seat_number TEXT NOT NULL DEFAULT '',
			passenger_name TEXT NOT NULL DEFAULT '',
			price REAL NOT NULL DEFAULT 0,
			distance_km REAL NOT NULL DEFAULT 0,
			terminal TEXT,
			note TEXT,
			photos TEXT NOT NULL DEFAULT '[]',
			is_archived INTEGER NOT NULL DEFAULT 0,
			refund_fee_percent INTEGER,
			rebook_fee_percent INTEGER,
			is_points_exchange INTEGER NOT NULL DEFAULT 0,
			created_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE TABLE IF NOT EXISTS trip_snapshots (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			created_at INTEGER NOT NULL,
			ticket_count INTEGER NOT NULL,
			file_name TEXT NOT NULL
		)`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			return fmt.Errorf("trip schema: %w", err)
		}
	}
	return nil
}

// ImportStats 快照导入合并统计
type ImportStats struct {
	Total    int `json:"total"`    // 快照里多少条
	Inserted int `json:"inserted"` // 新增多少条（服务器原本没有这些 id）
	Replaced int `json:"replaced"` // 覆盖多少条（服务器已有相同 id）
}

// ImportSnapshotZip 从 myTrip 手机端导出的 zip 导入数据
// zip 内含 backup.json（BackupPayload v3）和 photos/ 目录
func ImportSnapshotZip(db *sql.DB, zipPath string, mediaRoot string) (ImportStats, error) {
	var stats ImportStats
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return stats, fmt.Errorf("open zip: %w", err)
	}
	defer zr.Close()

	mediaDir := filepath.Join(mediaRoot, "trip", "photos")
	os.MkdirAll(mediaDir, 0o755)

	var dataJSON []byte
	for _, f := range zr.File {
		name := filepath.ToSlash(f.Name)
		if strings.HasSuffix(name, "/") || strings.Contains(name, "..") {
			continue
		}
		// myTrip 的备份 JSON 可能叫 backup.json 或 data.json
		if name == "backup.json" || name == "data.json" {
			rc, _ := f.Open()
			dataJSON, _ = io.ReadAll(rc)
			rc.Close()
			continue
		}
		// 图片在 photos/ 目录
		if strings.HasPrefix(name, "photos/") {
			dst := filepath.Join(mediaDir, filepath.Base(name))
			extractZipFile(f, dst)
		}
	}

	if dataJSON == nil {
		return stats, fmt.Errorf("backup.json not found in zip")
	}

	var doc map[string]any
	if err := json.Unmarshal(dataJSON, &doc); err != nil {
		return stats, fmt.Errorf("parse backup.json: %w", err)
	}

	tx, err := db.Begin()
	if err != nil {
		return stats, err
	}
	defer tx.Rollback()

	// 导入前先查出现有所有 ticket id，用于统计新增 vs 覆盖
	existingIDs := make(map[int64]bool)
	if rows, err := tx.Query("SELECT id FROM tickets"); err == nil {
		for rows.Next() {
			var id int64
			rows.Scan(&id)
			existingIDs[id] = true
		}
		rows.Close()
	}

	// tickets — INSERT OR REPLACE 实现"新记录插入、同ID覆盖"的合并策略
	if arr, ok := doc["tickets"].([]any); ok {
		stmt, _ := tx.Prepare(`INSERT OR REPLACE INTO tickets
			(id,type,travel_date,check_out_date,departure_time,arrival_time,
			 number,from_name,to_name,seat_class,seat_number,passenger_name,
			 price,distance_km,terminal,note,photos,is_archived,
			 refund_fee_percent,rebook_fee_percent,is_points_exchange,created_at)
			VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
		defer stmt.Close()

		for _, item := range arr {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			id := int64(digFloat(m, "id"))
			stats.Total++
			if existingIDs[id] {
				stats.Replaced++
			} else {
				stats.Inserted++
			}
			stmt.Exec(
				id,
				digStr(m, "type"),
				digStr(m, "travelDate"),
				digStrOrNull(m, "checkOutDate"),
				digStr(m, "departureTime"),
				digStr(m, "arrivalTime"),
				digStr(m, "number"),
				digStr(m, "fromName"),
				digStr(m, "toName"),
				digStr(m, "seatClass"),
				digStr(m, "seatNumber"),
				digStr(m, "passengerName"),
				digFloat(m, "price"),
				digFloat(m, "distanceKm"),
				digStrOrNull(m, "terminal"),
				digStrOrNull(m, "note"),
				photosToJSON(m["photos"]),
				boolToInt(m["isArchived"]),
				intToSQL(m["refundFeePercent"]),
				intToSQL(m["rebookFeePercent"]),
				boolToInt(m["isPointsExchange"]),
				int64(digFloat(m, "createdAt")),
			)
		}
	}

	// 记录快照
	exportedAt := int64(digFloat(doc, "exportedAt"))
	if exportedAt == 0 {
		exportedAt = currentMillis()
	}
	tx.Exec("INSERT INTO trip_snapshots(created_at,ticket_count,file_name) VALUES(?,?,?)",
		exportedAt, stats.Total, filepath.Base(zipPath))

	if err := tx.Commit(); err != nil {
		return stats, err
	}
	return stats, nil
}

func extractZipFile(zf *zip.File, dst string) {
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return
	}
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

// 辅助函数
func digStr(m map[string]any, key string) string {
	if v, ok := m[key]; ok {
		if s, ok := v.(string); ok {
			return s
		}
	}
	return ""
}

func digStrOrNull(m map[string]any, key string) interface{} {
	if v, ok := m[key]; ok && v != nil {
		if s, ok := v.(string); ok && s != "" {
			return s
		}
	}
	return nil
}

func digFloat(m map[string]any, key string) float64 {
	if v, ok := m[key]; ok && v != nil {
		switch n := v.(type) {
		case float64:
			return n
		case int:
			return float64(n)
		case int64:
			return float64(n)
		}
	}
	return 0
}

func boolToInt(v any) int {
	if b, ok := v.(bool); ok && b {
		return 1
	}
	return 0
}

func intToSQL(v any) interface{} {
	if v == nil {
		return nil
	}
	switch n := v.(type) {
	case float64:
		return int(n)
	case int:
		return n
	case int64:
		return int(n)
	}
	return nil
}

func photosToJSON(v any) string {
	if v == nil {
		return "[]"
	}
	switch p := v.(type) {
	case string:
		return p
	case []any:
		b, err := json.Marshal(p)
		if err == nil {
			return string(b)
		}
	}
	return "[]"
}

func currentMillis() int64 {
	return int64(os.Getpid()) // 占位，main 里用 time.Now
}
