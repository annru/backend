package bus

import (
	"database/sql"
	"fmt"
	"log"
	"math"
	"net/http"
	"strings"
	"time"

	"homeserver/internal/util"
)

type RouteConfig struct {
	ID             int64  `json:"id"`
	Line           string `json:"line"`
	Direction      string `json:"direction"`
	Station        string `json:"station"`
	WatchStart     string `json:"watch_start"`      // e.g. "07:30"
	WatchEnd       string `json:"watch_end"`        // e.g. "09:30"
	WorkdaysOnly   bool   `json:"workdays_only"`
	WarnPrepareMin int    `json:"warn_prepare_min"` // default 10
	WarnLeaveMin   int    `json:"warn_leave_min"`   // default 5
	IntervalMin    int    `json:"interval_min"`     // fallback interval when no live report
	FirstBus       string `json:"first_bus"`        // e.g. "06:00"
	LastBus        string `json:"last_bus"`         // e.g. "22:30"
	UpdatedAt      int64  `json:"updated_at"`
}

type StatusView struct {
	Config        RouteConfig   `json:"config"`
	Next1Min      *int          `json:"next1_min"`
	Next2Min      *int          `json:"next2_min"`
	Next1Stops    *int          `json:"next1_stops"`
	Next2Stops    *int          `json:"next2_stops"`
	Next1Dist     string        `json:"next1_dist"`
	Next2Dist     string        `json:"next2_dist"`
	Next1Arrival  string        `json:"next1_arrival"`
	Next2Arrival  string        `json:"next2_arrival"`
	LiveBuses     []LiveBusItem `json:"live_buses,omitempty"`
	ResolvedStart string        `json:"resolved_start,omitempty"`
	ResolvedEnd   string        `json:"resolved_end,omitempty"`
	LiveError     string        `json:"live_error,omitempty"`
	Source        string        `json:"source"` // "live" | "phone" | "manual" | "schedule" | "none"
	IsLive        bool          `json:"is_live"`
	IsStale       bool          `json:"is_stale"`
	InWatchWindow bool          `json:"in_watch_window"`
	RawText       string        `json:"raw_text"`
	ReportedAt    int64         `json:"reported_at"`
	AlertLevel    string        `json:"alert_level"` // "none" | "prepare" | "leave"
	ServerTime    int64         `json:"server_time"`
}

func Register(mux *http.ServeMux, db *sql.DB) {
	initSchema(db)
	seedDefaultConfig(db)
	fetcher := newLiveFetcher(db)
	fetcher.startBackgroundLoop()
	log.Println("  🚌 公交实时提醒模块已注册（已启用自动拉取上海实时公交）")

	mux.HandleFunc("/api/bus/status", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		forceRefresh := r.URL.Query().Get("refresh") == "1" || r.URL.Query().Get("refresh") == "true"
		if cfg, err := loadConfig(db); err == nil {
			if forceRefresh || isInWatchWindow(cfg, time.Now()) {
				_, _ = fetcher.fetchLive(cfg, forceRefresh)
			}
		}
		st, err := buildStatus(db, time.Now())
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		attachLiveSnapshot(&st, fetcher)
		util.WriteJSON(w, 200, st)
	})

	mux.HandleFunc("/api/bus/config", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPut && r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var body RouteConfig
		if err := util.DecodeJSON(r, &body); err != nil {
			util.WriteJSON(w, 400, map[string]any{"error": "无效的 JSON"})
			return
		}
		if strings.TrimSpace(body.Line) == "" {
			body.Line = "上海 706路"
		}
		if strings.TrimSpace(body.Direction) == "" {
			body.Direction = "九亭地铁站"
		}
		if strings.TrimSpace(body.Station) == "" {
			body.Station = "九杜路涞坊路（北）"
		}
		if body.WatchStart == "" {
			body.WatchStart = "07:00"
		}
		if body.WatchEnd == "" {
			body.WatchEnd = "09:00"
		}
		if body.WarnPrepareMin <= 0 {
			body.WarnPrepareMin = 10
		}
		if body.WarnLeaveMin <= 0 {
			body.WarnLeaveMin = 5
		}
		if body.IntervalMin <= 0 {
			body.IntervalMin = 15
		}
		if body.FirstBus == "" {
			body.FirstBus = "06:00"
		}
		if body.LastBus == "" {
			body.LastBus = "22:30"
		}
		wd := 0
		if body.WorkdaysOnly {
			wd = 1
		}
		now := time.Now().UnixMilli()
		_, err := db.Exec(`
			UPDATE bus_routes SET
				line = ?, direction = ?, station = ?,
				watch_start = ?, watch_end = ?, workdays_only = ?,
				warn_prepare_min = ?, warn_leave_min = ?,
				interval_min = ?, first_bus = ?, last_bus = ?, updated_at = ?
			WHERE id = 1
		`, strings.TrimSpace(body.Line), strings.TrimSpace(body.Direction), strings.TrimSpace(body.Station),
			body.WatchStart, body.WatchEnd, wd,
			body.WarnPrepareMin, body.WarnLeaveMin,
			body.IntervalMin, body.FirstBus, body.LastBus, now)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		fetcher.invalidateCache()
		if updatedCfg, err := loadConfig(db); err == nil {
			_, _ = fetcher.fetchLive(updatedCfg, true)
		}
		st, _ := buildStatus(db, time.Now())
		attachLiveSnapshot(&st, fetcher)
		util.WriteJSON(w, 200, st)
	})

	mux.HandleFunc("/api/bus/report", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var body struct {
			Line       string `json:"line"`
			Direction  string `json:"direction"`
			Station    string `json:"station"`
			Next1Min   *int   `json:"next1_min"`
			Next2Min   *int   `json:"next2_min"`
			Next1Stops *int   `json:"next1_stops"`
			Next2Stops *int   `json:"next2_stops"`
			Next1Dist  string `json:"next1_dist"`
			Next2Dist  string `json:"next2_dist"`
			Source     string `json:"source"`
			RawText    string `json:"raw_text"`
		}
		if err := util.DecodeJSON(r, &body); err != nil {
			util.WriteJSON(w, 400, map[string]any{"error": "无效的 JSON"})
			return
		}
		if body.Next1Min == nil && body.Next2Min == nil && strings.TrimSpace(body.RawText) == "" {
			util.WriteJSON(w, 400, map[string]any{"error": "请提供 next1_min 或 raw_text"})
			return
		}
		src := strings.TrimSpace(body.Source)
		if src == "" {
			src = "phone"
		}
		now := time.Now().UnixMilli()
		_, err := db.Exec(`
			INSERT INTO bus_reports (route_id, next1_min, next2_min, next1_stops, next2_stops, next1_dist, next2_dist, source, raw_text, reported_at)
			VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`, body.Next1Min, body.Next2Min, body.Next1Stops, body.Next2Stops, strings.TrimSpace(body.Next1Dist), strings.TrimSpace(body.Next2Dist), src, strings.TrimSpace(body.RawText), now)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		// Keep only recent 200 reports
		_, _ = db.Exec(`DELETE FROM bus_reports WHERE id NOT IN (SELECT id FROM bus_reports ORDER BY id DESC LIMIT 200)`)

		st, _ := buildStatus(db, time.Now())
		util.WriteJSON(w, 200, st)
	})
}

func initSchema(db *sql.DB) {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS bus_routes (
			id INTEGER PRIMARY KEY,
			line TEXT NOT NULL,
			direction TEXT NOT NULL,
			station TEXT NOT NULL,
			watch_start TEXT NOT NULL DEFAULT '07:30',
			watch_end TEXT NOT NULL DEFAULT '09:30',
			workdays_only INTEGER NOT NULL DEFAULT 1,
			warn_prepare_min INTEGER NOT NULL DEFAULT 10,
			warn_leave_min INTEGER NOT NULL DEFAULT 5,
			interval_min INTEGER NOT NULL DEFAULT 15,
			first_bus TEXT NOT NULL DEFAULT '06:00',
			last_bus TEXT NOT NULL DEFAULT '22:30',
			updated_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE TABLE IF NOT EXISTS bus_reports (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			route_id INTEGER NOT NULL DEFAULT 1,
			next1_min INTEGER,
			next2_min INTEGER,
			next1_stops INTEGER,
			next2_stops INTEGER,
			next1_dist TEXT NOT NULL DEFAULT '',
			next2_dist TEXT NOT NULL DEFAULT '',
			source TEXT NOT NULL DEFAULT 'phone',
			raw_text TEXT NOT NULL DEFAULT '',
			reported_at INTEGER NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS idx_bus_reports_time ON bus_reports(reported_at DESC)`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			panic(fmt.Errorf("bus init schema: %w", err))
		}
	}
	ensureBusColumns(db)
}

func ensureBusColumns(db *sql.DB) {
	existing := map[string]bool{}
	rows, err := db.Query(`PRAGMA table_info(bus_reports)`)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var cid int
			var name, colType string
			var notNull int
			var dflt sql.NullString
			var pk int
			if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err == nil {
				existing[name] = true
			}
		}
	}
	if !existing["next1_dist"] {
		_, _ = db.Exec(`ALTER TABLE bus_reports ADD COLUMN next1_dist TEXT NOT NULL DEFAULT ''`)
	}
	if !existing["next2_dist"] {
		_, _ = db.Exec(`ALTER TABLE bus_reports ADD COLUMN next2_dist TEXT NOT NULL DEFAULT ''`)
	}
}

func seedDefaultConfig(db *sql.DB) {
	var cnt int
	if err := db.QueryRow(`SELECT COUNT(*) FROM bus_routes WHERE id = 1`).Scan(&cnt); err == nil && cnt > 0 {
		_, _ = db.Exec(`UPDATE bus_routes SET watch_start = '07:00', watch_end = '09:00' WHERE id = 1 AND watch_start = '07:30' AND watch_end = '09:30'`)
		return
	}
	now := time.Now().UnixMilli()
	_, _ = db.Exec(`
		INSERT INTO bus_routes (id, line, direction, station, watch_start, watch_end, workdays_only, warn_prepare_min, warn_leave_min, interval_min, first_bus, last_bus, updated_at)
		VALUES (1, '上海 706路', '九亭地铁站', '九杜路涞坊路（北）', '07:00', '09:00', 1, 10, 5, 15, '06:00', '22:30', ?)
	`, now)
}

func loadConfig(db *sql.DB) (RouteConfig, error) {
	var c RouteConfig
	var wd int
	err := db.QueryRow(`
		SELECT id, line, direction, station, watch_start, watch_end, workdays_only, warn_prepare_min, warn_leave_min, interval_min, first_bus, last_bus, updated_at
		FROM bus_routes WHERE id = 1
	`).Scan(&c.ID, &c.Line, &c.Direction, &c.Station, &c.WatchStart, &c.WatchEnd, &wd, &c.WarnPrepareMin, &c.WarnLeaveMin, &c.IntervalMin, &c.FirstBus, &c.LastBus, &c.UpdatedAt)
	c.WorkdaysOnly = wd != 0
	return c, err
}

func isInWatchWindow(c RouteConfig, now time.Time) bool {
	if c.WorkdaysOnly {
		wd := now.Weekday()
		if wd == time.Saturday || wd == time.Sunday {
			return false
		}
	}
	hhmm := now.Format("15:04")
	if c.WatchStart != "" && c.WatchEnd != "" {
		return hhmm >= c.WatchStart && hhmm <= c.WatchEnd
	}
	return true
}

func buildStatus(db *sql.DB, now time.Time) (StatusView, error) {
	cfg, err := loadConfig(db)
	if err != nil {
		return StatusView{}, err
	}

	st := StatusView{
		Config:        cfg,
		Source:        "schedule",
		InWatchWindow: isInWatchWindow(cfg, now),
		ServerTime:    now.UnixMilli(),
		AlertLevel:    "none",
	}

	var n1, n2, s1, s2 sql.NullInt64
	var d1, d2, src, raw string
	var repAt int64
	err = db.QueryRow(`
		SELECT next1_min, next2_min, next1_stops, next2_stops, next1_dist, next2_dist, source, raw_text, reported_at
		FROM bus_reports WHERE route_id = 1 ORDER BY id DESC LIMIT 1
	`).Scan(&n1, &n2, &s1, &s2, &d1, &d2, &src, &raw, &repAt)

	usedLive := false
	if err == nil && repAt > 0 {
		elapsedMin := int(math.Floor(now.Sub(time.UnixMilli(repAt)).Minutes()))
		if elapsedMin < 0 {
			elapsedMin = 0
		}
		// Consider live/manual report valid for up to 45 minutes if not yet passed, or fallback to schedule
		if elapsedMin <= 45 {
			var rem1, rem2 *int
			if n1.Valid {
				v := int(n1.Int64) - elapsedMin
				if v >= 0 {
					rem1 = &v
				}
			}
			if n2.Valid {
				v := int(n2.Int64) - elapsedMin
				if v >= 0 {
					rem2 = &v
				}
			}
			// If next1 already passed, promote next2 to next1
			promoted := false
			if rem1 == nil && rem2 != nil {
				rem1 = rem2
				rem2 = nil
				promoted = true
			}
			if rem1 != nil {
				st.Next1Min = rem1
				st.Next2Min = rem2
				if promoted {
					if s2.Valid {
						v := int(s2.Int64)
						st.Next1Stops = &v
					}
					st.Next1Dist = d2
				} else {
					if s1.Valid {
						v := int(s1.Int64)
						st.Next1Stops = &v
					}
					if s2.Valid {
						v := int(s2.Int64)
						st.Next2Stops = &v
					}
					st.Next1Dist = d1
					st.Next2Dist = d2
				}
				st.Source = src
				st.IsLive = src == "phone" || src == "live"
				st.IsStale = elapsedMin >= 5
				st.RawText = raw
				st.ReportedAt = repAt
				usedLive = true
			}
		}
	}

	// Fallback to schedule-based estimate if no fresh report
	if !usedLive {
		est1, est2 := estimateFromSchedule(cfg, now)
		if est1 != nil {
			st.Next1Min = est1
			st.Next2Min = est2
			st.Source = "schedule"
		} else {
			st.Source = "none"
		}
	}

	if st.Next1Min != nil {
		st.Next1Arrival = now.Add(time.Duration(*st.Next1Min) * time.Minute).Format("15:04")
		if st.InWatchWindow {
			if *st.Next1Min <= cfg.WarnLeaveMin {
				st.AlertLevel = "leave"
			} else if *st.Next1Min <= cfg.WarnPrepareMin {
				st.AlertLevel = "prepare"
			}
		}
	}
	if st.Next2Min != nil {
		st.Next2Arrival = now.Add(time.Duration(*st.Next2Min) * time.Minute).Format("15:04")
	}

	return st, nil
}

func attachLiveSnapshot(st *StatusView, f *liveFetcher) {
	if st == nil || f == nil {
		return
	}
	buses, depDesc, tipDesc, endSn, startSn, lastErr, lastOK := f.snapshot()
	st.ResolvedEnd = endSn
	st.ResolvedStart = startSn
	if lastErr != "" && !st.IsLive {
		st.LiveError = lastErr
	}
	if len(buses) > 0 && time.Since(lastOK) < 5*time.Minute {
		st.LiveBuses = buses
		if st.RawText == "" {
			if tipDesc != "" {
				st.RawText = tipDesc
			} else if depDesc != "" {
				st.RawText = depDesc
			}
		}
	}
}

func estimateFromSchedule(cfg RouteConfig, now time.Time) (*int, *int) {
	firstM := parseHHMM(cfg.FirstBus, 6*60)
	lastM := parseHHMM(cfg.LastBus, 22*60+30)
	curM := now.Hour()*60 + now.Minute()
	if curM < firstM-30 || curM > lastM {
		return nil, nil
	}
	interval := cfg.IntervalMin
	if interval <= 0 {
		interval = 15
	}
	if curM < firstM {
		d1 := firstM - curM
		d2 := d1 + interval
		return &d1, &d2
	}
	sinceFirst := curM - firstM
	rem := interval - (sinceFirst % interval)
	if rem == interval {
		rem = 0
	}
	d1 := rem
	d2 := rem + interval
	return &d1, &d2
}

func parseHHMM(s string, def int) int {
	parts := strings.Split(strings.TrimSpace(s), ":")
	if len(parts) != 2 {
		return def
	}
	var h, m int
	if _, err := fmt.Sscanf(parts[0], "%d", &h); err != nil {
		return def
	}
	if _, err := fmt.Sscanf(parts[1], "%d", &m); err != nil {
		return def
	}
	if h < 0 || h > 23 || m < 0 || m > 59 {
		return def
	}
	return h*60 + m
}
