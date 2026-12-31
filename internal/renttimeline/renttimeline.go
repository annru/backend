// Package renttimeline 提供「其他 -> 租房时间线」模块：
// 从木木记账（mumu_records）中按住房标签自动聚合各居住小区的起止时间与房租、水电燃气等费用，
// 并支持手动编辑修正、新增/隐藏节点及随时重新拉取最新数据。
package renttimeline

import (
	"database/sql"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"homeserver/internal/util"
)

type RentNode struct {
	ID             int64   `json:"id"`
	Tag            string  `json:"tag"`
	Name           string  `json:"name"`
	StartDate      string  `json:"start_date"`
	EndDate        string  `json:"end_date"`
	IsCurrent      bool    `json:"is_current"`
	RentAmount     float64 `json:"rent_amount"`
	ElecAmount     float64 `json:"elec_amount"`
	WaterAmount    float64 `json:"water_amount"`
	GasAmount      float64 `json:"gas_amount"`
	NetAmount      float64 `json:"net_amount"`
	OtherAmount    float64 `json:"other_amount"`
	RecordCount    int     `json:"record_count"`
	Note           string  `json:"note"`
	ManualOverride bool    `json:"manual_override"`
	UpdatedAt      int64   `json:"updated_at"`
}

type MumuBillItem struct {
	RID        int64   `json:"rid"`
	DateStr    string  `json:"date_str"`
	SubCatName string  `json:"sub_cat_name"`
	Amount     float64 `json:"amount"`
	Remark     string  `json:"remark"`
}

func InitSchema(db *sql.DB) {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS rent_timeline_meta (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL DEFAULT ''
		)`,
		`CREATE TABLE IF NOT EXISTS rent_timeline_nodes (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			tag TEXT NOT NULL UNIQUE,
			name TEXT NOT NULL DEFAULT '',
			start_date TEXT NOT NULL DEFAULT '',
			end_date TEXT NOT NULL DEFAULT '',
			is_current INTEGER NOT NULL DEFAULT 0,
			rent_amount REAL NOT NULL DEFAULT 0,
			elec_amount REAL NOT NULL DEFAULT 0,
			water_amount REAL NOT NULL DEFAULT 0,
			gas_amount REAL NOT NULL DEFAULT 0,
			net_amount REAL NOT NULL DEFAULT 0,
			other_amount REAL NOT NULL DEFAULT 0,
			record_count INTEGER NOT NULL DEFAULT 0,
			note TEXT NOT NULL DEFAULT '',
			manual_override INTEGER NOT NULL DEFAULT 0,
			hidden INTEGER NOT NULL DEFAULT 0,
			updated_at INTEGER NOT NULL DEFAULT 0
		)`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			panic("renttimeline init: " + err.Error())
		}
	}
}

func Register(mux *http.ServeMux, db *sql.DB, mumuDB *sql.DB) {
	InitSchema(db)
	log.Println("  🏘️  租房时间线模块已注册")

	mux.HandleFunc("/api/rent-timeline", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var cnt int
		_ = db.QueryRow(`SELECT COUNT(*) FROM rent_timeline_nodes`).Scan(&cnt)
		if cnt == 0 && mumuDB != nil {
			_, _, _ = syncFromMumu(db, mumuDB, false)
		}
		nodes := listNodes(db)
		lastSync := getMeta(db, "last_sync_at")
		util.WriteJSON(w, 200, map[string]any{
			"nodes":        nodes,
			"last_sync_at": lastSync,
		})
	})

	mux.HandleFunc("/api/rent-timeline/sync", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var body struct {
			Force bool `json:"force"`
		}
		_ = util.DecodeJSON(r, &body)
		if mumuDB == nil {
			util.WriteJSON(w, 400, map[string]any{"error": "木木记账数据库未挂载"})
			return
		}
		updated, skippedManual, err := syncFromMumu(db, mumuDB, body.Force)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		util.WriteJSON(w, 200, map[string]any{
			"ok":             true,
			"updated":        updated,
			"skipped_manual": skippedManual,
			"last_sync_at":   getMeta(db, "last_sync_at"),
			"nodes":          listNodes(db),
		})
	})

	mux.HandleFunc("/api/rent-timeline/records", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		tag := strings.TrimSpace(r.URL.Query().Get("tag"))
		if tag == "" || mumuDB == nil {
			util.WriteJSON(w, 200, map[string]any{"records": []MumuBillItem{}})
			return
		}
		rows, err := mumuDB.Query(`
			SELECT rid, date_str, sub_cat_name, net_amount, remark
			FROM mumu_records
			WHERE income = 2 AND cat_name = '住房' AND tags = ?
			ORDER BY bill_time DESC
		`, tag)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		defer rows.Close()
		var out []MumuBillItem
		for rows.Next() {
			var it MumuBillItem
			if err := rows.Scan(&it.RID, &it.DateStr, &it.SubCatName, &it.Amount, &it.Remark); err == nil {
				out = append(out, it)
			}
		}
		if out == nil {
			out = []MumuBillItem{}
		}
		util.WriteJSON(w, 200, map[string]any{"records": out})
	})

	mux.HandleFunc("/api/rent-timeline/nodes", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var body RentNode
		if err := util.DecodeJSON(r, &body); err != nil {
			util.WriteJSON(w, 400, map[string]any{"error": "无效的 JSON"})
			return
		}
		name := strings.TrimSpace(body.Name)
		if name == "" {
			util.WriteJSON(w, 400, map[string]any{"error": "小区/名称不能为空"})
			return
		}
		tag := strings.TrimSpace(body.Tag)
		if tag == "" {
			tag = fmt.Sprintf("manual_%d", time.Now().UnixNano())
		}
		now := time.Now().Unix()
		isCur := 0
		if body.IsCurrent {
			isCur = 1
		}
		res, err := db.Exec(`
			INSERT INTO rent_timeline_nodes
				(tag, name, start_date, end_date, is_current, rent_amount, elec_amount, water_amount, gas_amount, net_amount, other_amount, record_count, note, manual_override, hidden, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 1, 0, ?)
		`, tag, name, strings.TrimSpace(body.StartDate), strings.TrimSpace(body.EndDate), isCur,
			body.RentAmount, body.ElecAmount, body.WaterAmount, body.GasAmount, body.NetAmount, body.OtherAmount,
			strings.TrimSpace(body.Note), now)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		id, _ := res.LastInsertId()
		util.WriteJSON(w, 200, map[string]any{"id": id, "nodes": listNodes(db)})
	})

	mux.HandleFunc("/api/rent-timeline/nodes/", func(w http.ResponseWriter, r *http.Request) {
		idStr := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/rent-timeline/nodes/"), "/")
		id, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil || id <= 0 {
			util.WriteJSON(w, 400, map[string]any{"error": "invalid node id"})
			return
		}
		switch r.Method {
		case http.MethodPut:
			var body struct {
				Action      string  `json:"action"` // "" or "resync"
				Name        string  `json:"name"`
				StartDate   string  `json:"start_date"`
				EndDate     string  `json:"end_date"`
				IsCurrent   bool    `json:"is_current"`
				RentAmount  float64 `json:"rent_amount"`
				ElecAmount  float64 `json:"elec_amount"`
				WaterAmount float64 `json:"water_amount"`
				GasAmount   float64 `json:"gas_amount"`
				NetAmount   float64 `json:"net_amount"`
				OtherAmount float64 `json:"other_amount"`
				Note        string  `json:"note"`
			}
			if err := util.DecodeJSON(r, &body); err != nil {
				util.WriteJSON(w, 400, map[string]any{"error": "无效的 JSON"})
				return
			}
			if body.Action == "resync" {
				var tag string
				if err := db.QueryRow(`SELECT tag FROM rent_timeline_nodes WHERE id = ?`, id).Scan(&tag); err != nil {
					util.WriteJSON(w, 404, map[string]any{"error": "节点不存在"})
					return
				}
				if mumuDB != nil && !strings.HasPrefix(tag, "manual_") {
					_ = resyncSingleTag(db, mumuDB, id, tag)
				}
				util.WriteJSON(w, 200, map[string]any{"ok": true, "nodes": listNodes(db)})
				return
			}
			name := strings.TrimSpace(body.Name)
			if name == "" {
				util.WriteJSON(w, 400, map[string]any{"error": "小区/名称不能为空"})
				return
			}
			isCur := 0
			if body.IsCurrent {
				isCur = 1
			}
			_, err := db.Exec(`
				UPDATE rent_timeline_nodes
				SET name = ?, start_date = ?, end_date = ?, is_current = ?,
				    rent_amount = ?, elec_amount = ?, water_amount = ?, gas_amount = ?, net_amount = ?, other_amount = ?,
				    note = ?, manual_override = 1, updated_at = ?
				WHERE id = ?
			`, name, strings.TrimSpace(body.StartDate), strings.TrimSpace(body.EndDate), isCur,
				body.RentAmount, body.ElecAmount, body.WaterAmount, body.GasAmount, body.NetAmount, body.OtherAmount,
				strings.TrimSpace(body.Note), time.Now().Unix(), id)
			if err != nil {
				util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
				return
			}
			util.WriteJSON(w, 200, map[string]any{"ok": true, "nodes": listNodes(db)})
		case http.MethodDelete:
			var tag string
			_ = db.QueryRow(`SELECT tag FROM rent_timeline_nodes WHERE id = ?`, id).Scan(&tag)
			if strings.HasPrefix(tag, "manual_") {
				_, _ = db.Exec(`DELETE FROM rent_timeline_nodes WHERE id = ?`, id)
			} else {
				_, _ = db.Exec(`UPDATE rent_timeline_nodes SET hidden = 1, updated_at = ? WHERE id = ?`, time.Now().Unix(), id)
			}
			util.WriteJSON(w, 200, map[string]any{"ok": true, "nodes": listNodes(db)})
		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	})
}

func queryMumuHousingStats(mumuDB *sql.DB, onlyTag string) ([]RentNode, error) {
	q := `
		SELECT tags, COUNT(*), MIN(date_str), MAX(date_str),
		       SUM(CASE WHEN sub_cat_name='房租' THEN net_amount ELSE 0 END) AS rent_amt,
		       SUM(CASE WHEN sub_cat_name='电费' THEN net_amount ELSE 0 END) AS elec_amt,
		       SUM(CASE WHEN sub_cat_name='水费' THEN net_amount ELSE 0 END) AS water_amt,
		       SUM(CASE WHEN sub_cat_name='燃气费' THEN net_amount ELSE 0 END) AS gas_amt,
		       SUM(CASE WHEN sub_cat_name='宽带' THEN net_amount ELSE 0 END) AS net_amt,
		       SUM(CASE WHEN sub_cat_name NOT IN ('房租','电费','水费','燃气费','宽带') THEN net_amount ELSE 0 END) AS other_amt
		FROM mumu_records
		WHERE income = 2 AND cat_name = '住房' AND tags != ''
	`
	var args []any
	if onlyTag != "" {
		q += ` AND tags = ?`
		args = append(args, onlyTag)
	}
	q += `
		GROUP BY tags
		HAVING rent_amt > 0
		ORDER BY MIN(date_str) ASC
	`
	rows, err := mumuDB.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []RentNode
	for rows.Next() {
		var n RentNode
		if err := rows.Scan(&n.Tag, &n.RecordCount, &n.StartDate, &n.EndDate,
			&n.RentAmount, &n.ElecAmount, &n.WaterAmount, &n.GasAmount, &n.NetAmount, &n.OtherAmount); err == nil {
			n.Name = n.Tag
			out = append(out, n)
		}
	}
	return out, nil
}

func syncFromMumu(db *sql.DB, mumuDB *sql.DB, force bool) (int, int, error) {
	agg, err := queryMumuHousingStats(mumuDB, "")
	if err != nil {
		return 0, 0, err
	}
	now := time.Now().Unix()
	cutoff := time.Now().AddDate(0, 0, -60).Format("2006-01-02")
	updated := 0
	skippedManual := 0

	for idx, item := range agg {
		isLast := idx == len(agg)-1
		isCur := 0
		if isLast && item.EndDate >= cutoff {
			isCur = 1
		}

		var existID int64
		var manual int
		err := db.QueryRow(`SELECT id, manual_override FROM rent_timeline_nodes WHERE tag = ?`, item.Tag).Scan(&existID, &manual)
		if err == sql.ErrNoRows {
			_, err = db.Exec(`
				INSERT INTO rent_timeline_nodes
					(tag, name, start_date, end_date, is_current, rent_amount, elec_amount, water_amount, gas_amount, net_amount, other_amount, record_count, note, manual_override, hidden, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0, 0, ?)
			`, item.Tag, item.Name, item.StartDate, item.EndDate, isCur,
				round2(item.RentAmount), round2(item.ElecAmount), round2(item.WaterAmount), round2(item.GasAmount), round2(item.NetAmount), round2(item.OtherAmount),
				item.RecordCount, now)
			if err != nil {
				return updated, skippedManual, err
			}
			updated++
		} else if err == nil {
			if manual == 1 && !force {
				_, _ = db.Exec(`UPDATE rent_timeline_nodes SET record_count = ?, updated_at = ? WHERE id = ?`, item.RecordCount, now, existID)
				skippedManual++
				continue
			}
			_, err = db.Exec(`
				UPDATE rent_timeline_nodes
				SET name = ?, start_date = ?, end_date = ?, is_current = ?,
				    rent_amount = ?, elec_amount = ?, water_amount = ?, gas_amount = ?, net_amount = ?, other_amount = ?,
				    record_count = ?, manual_override = 0, hidden = 0, updated_at = ?
				WHERE id = ?
			`, item.Name, item.StartDate, item.EndDate, isCur,
				round2(item.RentAmount), round2(item.ElecAmount), round2(item.WaterAmount), round2(item.GasAmount), round2(item.NetAmount), round2(item.OtherAmount),
				item.RecordCount, now, existID)
			if err != nil {
				return updated, skippedManual, err
			}
			updated++
		}
	}
	setMeta(db, "last_sync_at", time.Now().Format("2006-01-02 15:04:05"))
	return updated, skippedManual, nil
}

func resyncSingleTag(db *sql.DB, mumuDB *sql.DB, id int64, tag string) error {
	agg, err := queryMumuHousingStats(mumuDB, tag)
	if err != nil || len(agg) == 0 {
		return err
	}
	item := agg[0]
	cutoff := time.Now().AddDate(0, 0, -60).Format("2006-01-02")
	isCur := 0
	if item.EndDate >= cutoff {
		isCur = 1
	}
	_, err = db.Exec(`
		UPDATE rent_timeline_nodes
		SET name = ?, start_date = ?, end_date = ?, is_current = ?,
		    rent_amount = ?, elec_amount = ?, water_amount = ?, gas_amount = ?, net_amount = ?, other_amount = ?,
		    record_count = ?, manual_override = 0, updated_at = ?
		WHERE id = ?
	`, item.Name, item.StartDate, item.EndDate, isCur,
		round2(item.RentAmount), round2(item.ElecAmount), round2(item.WaterAmount), round2(item.GasAmount), round2(item.NetAmount), round2(item.OtherAmount),
		item.RecordCount, time.Now().Unix(), id)
	return err
}

func listNodes(db *sql.DB) []RentNode {
	rows, err := db.Query(`
		SELECT id, tag, name, start_date, end_date, is_current,
		       rent_amount, elec_amount, water_amount, gas_amount, net_amount, other_amount,
		       record_count, note, manual_override, updated_at
		FROM rent_timeline_nodes
		WHERE hidden = 0
		ORDER BY start_date ASC, id ASC
	`)
	if err != nil {
		return []RentNode{}
	}
	defer rows.Close()
	var out []RentNode
	for rows.Next() {
		var n RentNode
		var isCur, manual int
		if err := rows.Scan(&n.ID, &n.Tag, &n.Name, &n.StartDate, &n.EndDate, &isCur,
			&n.RentAmount, &n.ElecAmount, &n.WaterAmount, &n.GasAmount, &n.NetAmount, &n.OtherAmount,
			&n.RecordCount, &n.Note, &manual, &n.UpdatedAt); err == nil {
			n.IsCurrent = isCur == 1
			n.ManualOverride = manual == 1
			out = append(out, n)
		}
	}
	if out == nil {
		out = []RentNode{}
	}
	return out
}

func round2(v float64) float64 {
	return float64(int64(v*100+0.5)) / 100
}

func getMeta(db *sql.DB, key string) string {
	var val string
	_ = db.QueryRow(`SELECT value FROM rent_timeline_meta WHERE key = ?`, key).Scan(&val)
	return val
}

func setMeta(db *sql.DB, key, val string) {
	_, _ = db.Exec(`INSERT INTO rent_timeline_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, key, val)
}
