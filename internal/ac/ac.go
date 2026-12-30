package ac

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"homeserver/internal/util"
)

type ACConfig struct {
	Name  string `json:"name"`
	IP    string `json:"ip"`
	Token string `json:"token,omitempty"`
	Model string `json:"model"` // e.g. lumi.acpartner.mcn02
}

type ACState struct {
	Configured bool   `json:"configured"`
	Online     bool   `json:"online"`
	Error      string `json:"error,omitempty"`
	Power      bool   `json:"power"`
	Mode       int    `json:"mode"`  // 0:Cool 1:Heat 2:Auto 3:Vent 4:Dry (MIoT mcn02)
	Temp       int    `json:"temp"`  // 16..30
	Fan        int    `json:"fan"`   // 0:Auto 1:Low 2:Med 3:High
	PowerW     int    `json:"power_w"`
	UpdatedAt  int64  `json:"updated_at"`
}

type ACTimer struct {
	ID           int64  `json:"id"`
	Name         string `json:"name"`
	Action       string `json:"action"` // "on" | "off"
	Mode         *int   `json:"mode,omitempty"`
	Temp         *int   `json:"temp,omitempty"`
	Kind         string `json:"kind"` // "countdown" | "schedule"
	TriggerAt    int64  `json:"trigger_at"`
	Hour         int    `json:"hour"`
	Minute       int    `json:"minute"`
	WorkdaysOnly bool   `json:"workdays_only"`
	Enabled      bool   `json:"enabled"`
	LastRunDate  string `json:"last_run_date"`
}

func Register(mux *http.ServeMux, db *sql.DB) {
	initSchema(db)
	log.Println("  ❄️  空调伴侣局域网控制模块已注册")

	go startTimerLoop(db)

	mux.HandleFunc("/api/ac/status", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		cfg := loadConfig(db)
		st := fetchLiveState(cfg)
		timers := listTimers(db)
		masked := cfg
		if len(masked.Token) >= 8 {
			masked.Token = masked.Token[:4] + "****" + masked.Token[len(masked.Token)-4:]
		}
		util.WriteJSON(w, 200, map[string]any{
			"config": masked,
			"state":  st,
			"timers": timers,
		})
	})

	mux.HandleFunc("/api/ac/config", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost && r.Method != http.MethodPut {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var body ACConfig
		if err := util.DecodeJSON(r, &body); err != nil {
			util.WriteJSON(w, 400, map[string]any{"error": "无效的 JSON"})
			return
		}
		cur := loadConfig(db)
		if strings.TrimSpace(body.Name) == "" {
			body.Name = "客厅空调"
		}
		if strings.TrimSpace(body.Model) == "" {
			body.Model = "lumi.acpartner.mcn02"
		}
		tok := strings.TrimSpace(body.Token)
		if tok == "" || strings.Contains(tok, "****") {
			tok = cur.Token
		}
		if _, err := NewMiioClient(body.IP, tok); err != nil {
			util.WriteJSON(w, 400, map[string]any{"error": err.Error()})
			return
		}
		saveConfig(db, ACConfig{
			Name:  strings.TrimSpace(body.Name),
			IP:    strings.TrimSpace(body.IP),
			Token: tok,
			Model: strings.TrimSpace(body.Model),
		})
		st := fetchLiveState(loadConfig(db))
		util.WriteJSON(w, 200, map[string]any{"ok": true, "state": st})
	})

	mux.HandleFunc("/api/ac/control", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var body struct {
			Power *bool `json:"power"`
			Mode  *int  `json:"mode"`
			Temp  *int  `json:"temp"`
			Fan   *int  `json:"fan"`
		}
		if err := util.DecodeJSON(r, &body); err != nil {
			util.WriteJSON(w, 400, map[string]any{"error": "无效的 JSON"})
			return
		}
		cfg := loadConfig(db)
		if err := applyControl(cfg, body.Power, body.Mode, body.Temp, body.Fan); err != nil {
			util.WriteJSON(w, 502, map[string]any{"error": err.Error()})
			return
		}
		st := fetchLiveState(cfg)
		util.WriteJSON(w, 200, map[string]any{"ok": true, "state": st})
	})

	mux.HandleFunc("/api/ac/timers", func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			util.WriteJSON(w, 200, map[string]any{"timers": listTimers(db)})
		case http.MethodPost:
			var body struct {
				Name         string `json:"name"`
				Action       string `json:"action"` // on | off
				Kind         string `json:"kind"`   // countdown | schedule
				Minutes      int    `json:"minutes"`
				Hour         int    `json:"hour"`
				Minute       int    `json:"minute"`
				WorkdaysOnly bool   `json:"workdays_only"`
			}
			if err := util.DecodeJSON(r, &body); err != nil {
				util.WriteJSON(w, 400, map[string]any{"error": "无效的 JSON"})
				return
			}
			if body.Action != "on" {
				body.Action = "off"
			}
			var trigAt int64
			if body.Kind == "countdown" {
				if body.Minutes <= 0 {
					body.Minutes = 30
				}
				trigAt = time.Now().Add(time.Duration(body.Minutes) * time.Minute).UnixMilli()
				if body.Name == "" {
					body.Name = fmt.Sprintf("%d分钟后%s", body.Minutes, map[string]string{"on": "开启", "off": "关闭"}[body.Action])
				}
			} else {
				body.Kind = "schedule"
				if body.Name == "" {
					body.Name = fmt.Sprintf("%02d:%02d %s", body.Hour, body.Minute, map[string]string{"on": "开启", "off": "关闭"}[body.Action])
				}
			}
			wd := 0
			if body.WorkdaysOnly {
				wd = 1
			}
			res, err := db.Exec(`
				INSERT INTO ac_timers (name, action, kind, trigger_at, hour, minute, workdays_only, enabled, last_run_date)
				VALUES (?, ?, ?, ?, ?, ?, ?, 1, '')
			`, body.Name, body.Action, body.Kind, trigAt, body.Hour, body.Minute, wd)
			if err != nil {
				util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
				return
			}
			id, _ := res.LastInsertId()
			util.WriteJSON(w, 200, map[string]any{"id": id, "timers": listTimers(db)})
		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	})

	mux.HandleFunc("/api/ac/timers/", func(w http.ResponseWriter, r *http.Request) {
		idStr := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/ac/timers/"), "/")
		id, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil || id <= 0 {
			util.WriteJSON(w, 400, map[string]any{"error": "invalid timer id"})
			return
		}
		if r.Method != http.MethodDelete {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		_, _ = db.Exec(`DELETE FROM ac_timers WHERE id = ?`, id)
		util.WriteJSON(w, 200, map[string]any{"ok": true, "timers": listTimers(db)})
	})

	registerMiCloudRoutes(mux, db)
}

func initSchema(db *sql.DB) {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS ac_meta (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL DEFAULT ''
		)`,
		`CREATE TABLE IF NOT EXISTS ac_timers (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL,
			action TEXT NOT NULL DEFAULT 'off',
			kind TEXT NOT NULL DEFAULT 'countdown',
			trigger_at INTEGER NOT NULL DEFAULT 0,
			hour INTEGER NOT NULL DEFAULT 0,
			minute INTEGER NOT NULL DEFAULT 0,
			workdays_only INTEGER NOT NULL DEFAULT 0,
			enabled INTEGER NOT NULL DEFAULT 1,
			last_run_date TEXT NOT NULL DEFAULT ''
		)`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			panic(fmt.Errorf("ac init schema: %w", err))
		}
	}
}

func loadConfig(db *sql.DB) ACConfig {
	cfg := ACConfig{Name: "客厅空调", Model: "lumi.acpartner.mcn02"}
	var raw string
	if db.QueryRow(`SELECT value FROM ac_meta WHERE key = 'config'`).Scan(&raw) == nil && raw != "" {
		_ = json.Unmarshal([]byte(raw), &cfg)
	}
	return cfg
}

func saveConfig(db *sql.DB, cfg ACConfig) {
	b, _ := json.Marshal(cfg)
	_, _ = db.Exec(`INSERT INTO ac_meta (key, value) VALUES ('config', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, string(b))
}

func listTimers(db *sql.DB) []ACTimer {
	rows, err := db.Query(`SELECT id, name, action, kind, trigger_at, hour, minute, workdays_only, enabled, last_run_date FROM ac_timers ORDER BY id DESC`)
	if err != nil {
		return []ACTimer{}
	}
	defer rows.Close()
	out := []ACTimer{}
	for rows.Next() {
		var t ACTimer
		var wd, en int
		if rows.Scan(&t.ID, &t.Name, &t.Action, &t.Kind, &t.TriggerAt, &t.Hour, &t.Minute, &wd, &en, &t.LastRunDate) == nil {
			t.WorkdaysOnly = wd != 0
			t.Enabled = en != 0
			out = append(out, t)
		}
	}
	return out
}

func fetchLiveState(cfg ACConfig) ACState {
	st := ACState{
		Temp:      26,
		UpdatedAt: time.Now().UnixMilli(),
	}
	if strings.TrimSpace(cfg.IP) == "" || strings.TrimSpace(cfg.Token) == "" {
		st.Configured = false
		return st
	}
	st.Configured = true
	client, err := NewMiioClient(cfg.IP, cfg.Token)
	if err != nil {
		st.Error = err.Error()
		return st
	}

	// MIoT spec for lumi.acpartner.mcn02:
	// siid=2: piid=1(on), piid=2(mode), piid=4(target-temperature)
	// siid=3: piid=2(fan-level), siid=5: piid=1(electric-power)
	props := []map[string]any{
		{"did": "ac", "siid": 2, "piid": 1},
		{"did": "ac", "siid": 2, "piid": 2},
		{"did": "ac", "siid": 2, "piid": 4},
		{"did": "ac", "siid": 3, "piid": 2},
		{"did": "ac", "siid": 5, "piid": 1},
	}
	raw, err := client.Call("get_properties", props)
	if err != nil {
		st.Error = err.Error()
		return st
	}

	var res []struct {
		SIID  int `json:"siid"`
		PIID  int `json:"piid"`
		Code  int `json:"code"`
		Value any `json:"value"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		st.Error = "解析设备状态失败"
		return st
	}
	st.Online = true
	for _, r := range res {
		if r.Code != 0 {
			continue
		}
		switch {
		case r.SIID == 2 && r.PIID == 1:
			if b, ok := r.Value.(bool); ok {
				st.Power = b
			}
		case r.SIID == 2 && r.PIID == 2:
			if f, ok := r.Value.(float64); ok {
				st.Mode = int(f)
			}
		case r.SIID == 2 && r.PIID == 4:
			if f, ok := r.Value.(float64); ok {
				st.Temp = int(f)
			}
		case r.SIID == 3 && r.PIID == 2:
			if f, ok := r.Value.(float64); ok {
				st.Fan = int(f)
			}
		case r.SIID == 5 && r.PIID == 1:
			if f, ok := r.Value.(float64); ok {
				st.PowerW = int(f)
			}
		}
	}
	return st
}

func applyControl(cfg ACConfig, power *bool, mode *int, temp *int, fan *int) error {
	if strings.TrimSpace(cfg.IP) == "" || strings.TrimSpace(cfg.Token) == "" {
		return fmt.Errorf("请先配置空调伴侣的局域网 IP 和 Token")
	}
	client, err := NewMiioClient(cfg.IP, cfg.Token)
	if err != nil {
		return err
	}
	var props []map[string]any
	if power != nil {
		props = append(props, map[string]any{"did": "ac", "siid": 2, "piid": 1, "value": *power})
	}
	if mode != nil {
		props = append(props, map[string]any{"did": "ac", "siid": 2, "piid": 2, "value": *mode})
	}
	if temp != nil {
		t := *temp
		if t < 16 {
			t = 16
		}
		if t > 30 {
			t = 30
		}
		props = append(props, map[string]any{"did": "ac", "siid": 2, "piid": 4, "value": t})
	}
	if fan != nil {
		props = append(props, map[string]any{"did": "ac", "siid": 3, "piid": 2, "value": *fan})
	}
	if len(props) == 0 {
		return nil
	}
	_, err = client.Call("set_properties", props)
	return err
}

func startTimerLoop(db *sql.DB) {
	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()
	for range ticker.C {
		now := time.Now()
		nowMs := now.UnixMilli()
		today := now.Format("2006-01-02")
		wd := now.Weekday()
		isWorkday := wd != time.Saturday && wd != time.Sunday

		for _, t := range listTimers(db) {
			if !t.Enabled {
				continue
			}
			due := false
			if t.Kind == "countdown" && t.TriggerAt > 0 && nowMs >= t.TriggerAt {
				due = true
			} else if t.Kind == "schedule" && t.LastRunDate != today {
				if (!t.WorkdaysOnly || isWorkday) && now.Hour() == t.Hour && now.Minute() == t.Minute {
					due = true
				}
			}
			if !due {
				continue
			}
			cfg := loadConfig(db)
			pwr := t.Action == "on"
			if err := applyControl(cfg, &pwr, nil, nil, nil); err != nil {
				log.Printf("[ac] 定时任务「%s」执行失败: %v", t.Name, err)
			} else {
				log.Printf("[ac] 定时任务「%s」执行成功", t.Name)
			}
			if t.Kind == "countdown" {
				_, _ = db.Exec(`DELETE FROM ac_timers WHERE id = ?`, t.ID)
			} else {
				_, _ = db.Exec(`UPDATE ac_timers SET last_run_date = ? WHERE id = ?`, today, t.ID)
			}
		}
	}
}
