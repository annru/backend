package autorunner

import (
	"database/sql"
	"fmt"
	"io"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"homeserver/internal/util"
)

type Device struct {
	DeviceID   string `json:"device_id"`
	DeviceName string `json:"device_name"`
	LastSeenAt int64  `json:"last_seen_at"`
}

type LogEntry struct {
	ID         int64  `json:"id"`
	LogKey     string `json:"log_key"`
	DeviceID   string `json:"device_id"`
	DeviceName string `json:"device_name"`
	TaskID     int64  `json:"task_id"`
	TaskName   string `json:"task_name"`
	Level      string `json:"level"`
	Message    string `json:"message"`
	CreatedAt  int64  `json:"created_at"`
}

type RemoteCommand struct {
	ID             int64  `json:"id"`
	FromDeviceID   string `json:"from_device_id"`
	FromDeviceName string `json:"from_device_name"`
	ToDeviceID     string `json:"to_device_id"`
	TargetPackage  string `json:"target_package"`
	TargetAppName  string `json:"target_app_name"`
	TargetURI      string `json:"target_uri"`
	ClickKeyword   string `json:"click_keyword"`
	SuccessKeyword string `json:"success_keyword"`
	Status         string `json:"status"` // pending | dispatched | done | failed
	ResultMsg      string `json:"result_msg"`
	CreatedAt      int64  `json:"created_at"`
	UpdatedAt      int64  `json:"updated_at"`
}

func Register(mux *http.ServeMux, db *sql.DB, vpsProxyBase string) {
	initSchema(db)
	vpsProxyBase = strings.TrimRight(strings.TrimSpace(vpsProxyBase), "/")
	if vpsProxyBase != "" {
		log.Printf("  ⏱️  定时助手云端同步模块已注册（自动代理至 %s）", vpsProxyBase)
		proxyHandler := func(w http.ResponseWriter, r *http.Request) {
			target := vpsProxyBase + r.URL.RequestURI()
			req, err := http.NewRequestWithContext(r.Context(), r.Method, target, r.Body)
			if err != nil {
				util.WriteJSON(w, 502, map[string]any{"error": err.Error()})
				return
			}
			if ct := r.Header.Get("Content-Type"); ct != "" {
				req.Header.Set("Content-Type", ct)
			}
			client := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{Proxy: nil}}
			resp, err := client.Do(req)
			if err != nil {
				util.WriteJSON(w, 502, map[string]any{"error": "连接 VPS 失败: " + err.Error()})
				return
			}
			defer resp.Body.Close()
			for k, vals := range resp.Header {
				for _, v := range vals {
					w.Header().Add(k, v)
				}
			}
			w.WriteHeader(resp.StatusCode)
			io.Copy(w, resp.Body)
		}
		mux.HandleFunc("/api/autorunner/devices", proxyHandler)
		mux.HandleFunc("/api/autorunner/logs/push", proxyHandler)
		mux.HandleFunc("/api/autorunner/logs", proxyHandler)
		mux.HandleFunc("/api/autorunner/commands/poll", proxyHandler)
		mux.HandleFunc("/api/autorunner/commands", proxyHandler)
		mux.HandleFunc("/api/autorunner/commands/", proxyHandler)
		return
	}
	log.Println("  ⏱️  定时助手云端同步模块已注册")

	mux.HandleFunc("/api/autorunner/devices", func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			devices, err := listDevices(db)
			if err != nil {
				util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
				return
			}
			util.WriteJSON(w, 200, map[string]any{"devices": devices})
		case http.MethodPost:
			var body struct {
				DeviceID   string `json:"device_id"`
				DeviceName string `json:"device_name"`
			}
			if err := util.DecodeJSON(r, &body); err != nil || strings.TrimSpace(body.DeviceID) == "" {
				util.WriteJSON(w, 400, map[string]any{"error": "device_id required"})
				return
			}
			upsertDevice(db, strings.TrimSpace(body.DeviceID), strings.TrimSpace(body.DeviceName))
			util.WriteJSON(w, 200, map[string]any{"ok": true})
		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	})

	mux.HandleFunc("/api/autorunner/logs/push", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var body struct {
			DeviceID   string `json:"device_id"`
			DeviceName string `json:"device_name"`
			Logs       []struct {
				ClientLogID int64  `json:"client_log_id"`
				TaskID      int64  `json:"task_id"`
				TaskName    string `json:"task_name"`
				Level       string `json:"level"`
				Message     string `json:"message"`
				CreatedAt   int64  `json:"created_at"`
			} `json:"logs"`
		}
		if err := util.DecodeJSON(r, &body); err != nil {
			util.WriteJSON(w, 400, map[string]any{"error": "invalid json"})
			return
		}
		devID := strings.TrimSpace(body.DeviceID)
		devName := strings.TrimSpace(body.DeviceName)
		if devID == "" {
			util.WriteJSON(w, 400, map[string]any{"error": "device_id required"})
			return
		}
		if devName == "" {
			devName = devID
		}
		upsertDevice(db, devID, devName)

		inserted := 0
		for _, l := range body.Logs {
			ts := l.CreatedAt
			if ts <= 0 {
				ts = time.Now().UnixMilli()
			}
			key := fmt.Sprintf("%s_%d_%d", devID, l.ClientLogID, ts)
			res, err := db.Exec(`
				INSERT OR IGNORE INTO ar_logs (log_key, device_id, device_name, task_id, task_name, level, message, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			`, key, devID, devName, l.TaskID, l.TaskName, l.Level, l.Message, ts)
			if err == nil {
				if n, _ := res.RowsAffected(); n > 0 {
					inserted++
				}
			}
		}
		util.WriteJSON(w, 200, map[string]any{"ok": true, "inserted": inserted})
	})

	mux.HandleFunc("/api/autorunner/logs", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		q := strings.TrimSpace(r.URL.Query().Get("q"))
		devID := strings.TrimSpace(r.URL.Query().Get("device_id"))
		limit := 200
		if l, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && l > 0 && l <= 1000 {
			limit = l
		}

		var where []string
		var args []any
		if devID != "" {
			where = append(where, "device_id = ?")
			args = append(args, devID)
		}
		if q != "" {
			like := "%" + q + "%"
			where = append(where, "(task_name LIKE ? OR message LIKE ? OR device_name LIKE ?)")
			args = append(args, like, like, like)
		}
		sqlStr := `SELECT id, log_key, device_id, device_name, task_id, task_name, level, message, created_at FROM ar_logs`
		if len(where) > 0 {
			sqlStr += " WHERE " + strings.Join(where, " AND ")
		}
		sqlStr += " ORDER BY created_at DESC, id DESC LIMIT ?"
		args = append(args, limit)

		rows, err := db.Query(sqlStr, args...)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		defer rows.Close()
		logs := []LogEntry{}
		for rows.Next() {
			var le LogEntry
			if rows.Scan(&le.ID, &le.LogKey, &le.DeviceID, &le.DeviceName, &le.TaskID, &le.TaskName, &le.Level, &le.Message, &le.CreatedAt) == nil {
				logs = append(logs, le)
			}
		}
		devices, _ := listDevices(db)
		util.WriteJSON(w, 200, map[string]any{
			"devices": devices,
			"logs":    logs,
		})
	})

	mux.HandleFunc("/api/autorunner/commands/poll", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		devID := strings.TrimSpace(r.URL.Query().Get("device_id"))
		devName := strings.TrimSpace(r.URL.Query().Get("device_name"))
		if devID == "" {
			util.WriteJSON(w, 400, map[string]any{"error": "device_id required"})
			return
		}
		upsertDevice(db, devID, devName)

		rows, err := db.Query(`
			SELECT id, from_device_id, from_device_name, to_device_id, target_package, target_app_name, target_uri, click_keyword, success_keyword, status, result_msg, created_at, updated_at
			FROM ar_commands
			WHERE to_device_id = ? AND status = 'pending'
			ORDER BY id ASC LIMIT 10
		`, devID)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		defer rows.Close()
		cmds := []RemoteCommand{}
		for rows.Next() {
			var c RemoteCommand
			if rows.Scan(&c.ID, &c.FromDeviceID, &c.FromDeviceName, &c.ToDeviceID, &c.TargetPackage, &c.TargetAppName, &c.TargetURI, &c.ClickKeyword, &c.SuccessKeyword, &c.Status, &c.ResultMsg, &c.CreatedAt, &c.UpdatedAt) == nil {
				cmds = append(cmds, c)
			}
		}
		now := time.Now().UnixMilli()
		for _, c := range cmds {
			_, _ = db.Exec(`UPDATE ar_commands SET status = 'dispatched', updated_at = ? WHERE id = ? AND status = 'pending'`, now, c.ID)
		}
		util.WriteJSON(w, 200, map[string]any{"commands": cmds})
	})

	mux.HandleFunc("/api/autorunner/commands", func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			rows, err := db.Query(`
				SELECT id, from_device_id, from_device_name, to_device_id, target_package, target_app_name, target_uri, click_keyword, success_keyword, status, result_msg, created_at, updated_at
				FROM ar_commands ORDER BY id DESC LIMIT 50
			`)
			if err != nil {
				util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
				return
			}
			defer rows.Close()
			cmds := []RemoteCommand{}
			for rows.Next() {
				var c RemoteCommand
				if rows.Scan(&c.ID, &c.FromDeviceID, &c.FromDeviceName, &c.ToDeviceID, &c.TargetPackage, &c.TargetAppName, &c.TargetURI, &c.ClickKeyword, &c.SuccessKeyword, &c.Status, &c.ResultMsg, &c.CreatedAt, &c.UpdatedAt) == nil {
					cmds = append(cmds, c)
				}
			}
			util.WriteJSON(w, 200, map[string]any{"commands": cmds})

		case http.MethodPost:
			var body struct {
				FromDeviceID   string `json:"from_device_id"`
				FromDeviceName string `json:"from_device_name"`
				ToDeviceID     string `json:"to_device_id"`
				TargetPackage  string `json:"target_package"`
				TargetAppName  string `json:"target_app_name"`
				TargetURI      string `json:"target_uri"`
				ClickKeyword   string `json:"click_keyword"`
				SuccessKeyword string `json:"success_keyword"`
			}
			if err := util.DecodeJSON(r, &body); err != nil {
				util.WriteJSON(w, 400, map[string]any{"error": "invalid json"})
				return
			}
			if strings.TrimSpace(body.ToDeviceID) == "" || (strings.TrimSpace(body.TargetPackage) == "" && strings.TrimSpace(body.TargetURI) == "") {
				util.WriteJSON(w, 400, map[string]any{"error": "请指定目标设备和目标 App 包名或页面 URI"})
				return
			}
			now := time.Now().UnixMilli()
			fromName := strings.TrimSpace(body.FromDeviceName)
			if fromName == "" {
				fromName = "网页端"
			}
			appName := strings.TrimSpace(body.TargetAppName)
			if appName == "" {
				appName = strings.TrimSpace(body.TargetPackage)
			}
			res, err := db.Exec(`
				INSERT INTO ar_commands (from_device_id, from_device_name, to_device_id, target_package, target_app_name, target_uri, click_keyword, success_keyword, status, result_msg, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', ?, ?)
			`, strings.TrimSpace(body.FromDeviceID), fromName, strings.TrimSpace(body.ToDeviceID),
				strings.TrimSpace(body.TargetPackage), appName, strings.TrimSpace(body.TargetURI),
				strings.TrimSpace(body.ClickKeyword), strings.TrimSpace(body.SuccessKeyword), now, now)
			if err != nil {
				util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
				return
			}
			id, _ := res.LastInsertId()
			util.WriteJSON(w, 200, map[string]any{"ok": true, "id": id})

		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	})

	mux.HandleFunc("/api/autorunner/commands/", func(w http.ResponseWriter, r *http.Request) {
		rest := strings.TrimPrefix(r.URL.Path, "/api/autorunner/commands/")
		parts := strings.Split(strings.Trim(rest, "/"), "/")
		if len(parts) != 2 || parts[1] != "ack" || r.Method != http.MethodPost {
			http.Error(w, "not found", http.StatusNotFound)
			return
		}
		id, err := strconv.ParseInt(parts[0], 10, 64)
		if err != nil || id <= 0 {
			util.WriteJSON(w, 400, map[string]any{"error": "invalid command id"})
			return
		}
		var body struct {
			Status    string `json:"status"`
			ResultMsg string `json:"result_msg"`
		}
		if err := util.DecodeJSON(r, &body); err != nil {
			util.WriteJSON(w, 400, map[string]any{"error": "invalid json"})
			return
		}
		st := strings.TrimSpace(body.Status)
		if st == "" {
			st = "done"
		}
		_, _ = db.Exec(`UPDATE ar_commands SET status = ?, result_msg = ?, updated_at = ? WHERE id = ?`, st, strings.TrimSpace(body.ResultMsg), time.Now().UnixMilli(), id)
		util.WriteJSON(w, 200, map[string]any{"ok": true})
	})
}

func initSchema(db *sql.DB) {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS ar_devices (
			device_id TEXT PRIMARY KEY,
			device_name TEXT NOT NULL DEFAULT '',
			last_seen_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE TABLE IF NOT EXISTS ar_logs (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			log_key TEXT NOT NULL UNIQUE,
			device_id TEXT NOT NULL,
			device_name TEXT NOT NULL DEFAULT '',
			task_id INTEGER NOT NULL DEFAULT 0,
			task_name TEXT NOT NULL DEFAULT '',
			level TEXT NOT NULL DEFAULT 'INFO',
			message TEXT NOT NULL DEFAULT '',
			created_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE INDEX IF NOT EXISTS idx_ar_logs_time ON ar_logs(created_at DESC, id DESC)`,
		`CREATE TABLE IF NOT EXISTS ar_commands (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			from_device_id TEXT NOT NULL DEFAULT '',
			from_device_name TEXT NOT NULL DEFAULT '',
			to_device_id TEXT NOT NULL,
			target_package TEXT NOT NULL DEFAULT '',
			target_app_name TEXT NOT NULL DEFAULT '',
			target_uri TEXT NOT NULL DEFAULT '',
			click_keyword TEXT NOT NULL DEFAULT '',
			success_keyword TEXT NOT NULL DEFAULT '',
			status TEXT NOT NULL DEFAULT 'pending',
			result_msg TEXT NOT NULL DEFAULT '',
			created_at INTEGER NOT NULL DEFAULT 0,
			updated_at INTEGER NOT NULL DEFAULT 0
		)`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			panic(fmt.Errorf("autorunner init schema: %w", err))
		}
	}
}

func upsertDevice(db *sql.DB, id, name string) {
	if id == "" {
		return
	}
	if name == "" {
		name = id
	}
	now := time.Now().UnixMilli()
	_, _ = db.Exec(`
		INSERT INTO ar_devices (device_id, device_name, last_seen_at) VALUES (?, ?, ?)
		ON CONFLICT(device_id) DO UPDATE SET
			device_name = CASE WHEN excluded.device_name != '' THEN excluded.device_name ELSE ar_devices.device_name END,
			last_seen_at = excluded.last_seen_at
	`, id, name, now)
}

func listDevices(db *sql.DB) ([]Device, error) {
	rows, err := db.Query(`SELECT device_id, device_name, last_seen_at FROM ar_devices ORDER BY last_seen_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Device{}
	for rows.Next() {
		var d Device
		if rows.Scan(&d.DeviceID, &d.DeviceName, &d.LastSeenAt) == nil {
			out = append(out, d)
		}
	}
	return out, nil
}
