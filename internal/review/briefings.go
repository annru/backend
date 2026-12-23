package review

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"

	"homeserver/internal/util"
)

// PeriodicBriefing 表示自动或手动生成的周报/月报简报。
type PeriodicBriefing struct {
	ID          int64          `json:"id"`
	Kind        string         `json:"kind"`         // weekly | monthly | custom
	PeriodKey   string         `json:"period_key"`   // 如 2026-W52 / 2026-12
	Title       string         `json:"title"`
	StartDate   string         `json:"start_date"`   // YYYY-MM-DD
	EndDate     string         `json:"end_date"`     // YYYY-MM-DD
	Summary     string         `json:"summary"`      // 一句话摘要
	ContentMD   string         `json:"content_md"`   // 正文 Markdown
	Metrics     map[string]any `json:"metrics"`      // 可选结构化指标（用于卡片徽标展示）
	Source      string         `json:"source"`       // antigravity | manual
	CreatedAt   int64          `json:"created_at"`
	UpdatedAt   int64          `json:"updated_at"`
}

func registerBriefingsRoutes(mux *http.ServeMux, reviewDB *sql.DB) {
	mux.HandleFunc("/api/review/briefings", briefingsCollectionHandler(reviewDB))
	mux.HandleFunc("/api/review/briefings/", briefingsItemHandler(reviewDB))
}

func briefingsCollectionHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			kind := strings.TrimSpace(r.URL.Query().Get("kind"))
			query := `
				SELECT id, kind, period_key, title, start_date, end_date,
				       summary, content_md, metrics_json, source, created_at, updated_at
				FROM periodic_briefings`
			var args []any
			if kind != "" && kind != "all" {
				query += ` WHERE kind = ?`
				args = append(args, kind)
			}
			query += ` ORDER BY end_date DESC, updated_at DESC, id DESC LIMIT 200`

			rows, err := db.Query(query, args...)
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			defer rows.Close()

			items := make([]PeriodicBriefing, 0)
			for rows.Next() {
				var it PeriodicBriefing
				var metricsRaw string
				if err := rows.Scan(
					&it.ID, &it.Kind, &it.PeriodKey, &it.Title, &it.StartDate, &it.EndDate,
					&it.Summary, &it.ContentMD, &metricsRaw, &it.Source, &it.CreatedAt, &it.UpdatedAt,
				); err == nil {
					it.Metrics = map[string]any{}
					if strings.TrimSpace(metricsRaw) != "" {
						_ = json.Unmarshal([]byte(metricsRaw), &it.Metrics)
					}
					items = append(items, it)
				}
			}
			util.WriteJSON(w, 200, map[string]any{"briefings": items})

		case http.MethodPost:
			var req struct {
				Kind      string         `json:"kind"`
				PeriodKey string         `json:"period_key"`
				Title     string         `json:"title"`
				StartDate string         `json:"start_date"`
				EndDate   string         `json:"end_date"`
				Summary   string         `json:"summary"`
				ContentMD string         `json:"content_md"`
				Metrics   map[string]any `json:"metrics"`
				Source    string         `json:"source"`
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				util.WriteJSON(w, 400, map[string]string{"error": "invalid json: " + err.Error()})
				return
			}
			req.Kind = strings.ToLower(strings.TrimSpace(req.Kind))
			if req.Kind != "weekly" && req.Kind != "monthly" && req.Kind != "custom" {
				req.Kind = "weekly"
			}
			req.Title = strings.TrimSpace(req.Title)
			req.ContentMD = strings.TrimSpace(req.ContentMD)
			if req.Title == "" || req.ContentMD == "" {
				util.WriteJSON(w, 400, map[string]string{"error": "title and content_md are required"})
				return
			}
			now := time.Now()
			if strings.TrimSpace(req.EndDate) == "" {
				req.EndDate = now.Format("2006-01-02")
			}
			if strings.TrimSpace(req.StartDate) == "" {
				if req.Kind == "monthly" {
					req.StartDate = req.EndDate[:7] + "-01"
				} else {
					req.StartDate = now.AddDate(0, 0, -6).Format("2006-01-02")
				}
			}
			req.PeriodKey = strings.TrimSpace(req.PeriodKey)
			if req.PeriodKey == "" {
				if req.Kind == "monthly" && len(req.EndDate) >= 7 {
					req.PeriodKey = req.EndDate[:7]
				} else {
					y, wk := now.ISOWeek()
					req.PeriodKey = strconv.Itoa(y) + "-W" + twoDigits(wk)
				}
			}
			if strings.TrimSpace(req.Source) == "" {
				req.Source = "antigravity"
			}
			if req.Metrics == nil {
				req.Metrics = map[string]any{}
			}
			metricsBytes, _ := json.Marshal(req.Metrics)
			nowMs := now.UnixMilli()

			// 按 period_key 幂等 upsert，重复跑同一周/月自动更新覆盖而不产生重复脏数据
			_, err := db.Exec(`
				INSERT INTO periodic_briefings (
					kind, period_key, title, start_date, end_date,
					summary, content_md, metrics_json, source, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(period_key) DO UPDATE SET
					kind = excluded.kind,
					title = excluded.title,
					start_date = excluded.start_date,
					end_date = excluded.end_date,
					summary = excluded.summary,
					content_md = excluded.content_md,
					metrics_json = excluded.metrics_json,
					source = excluded.source,
					updated_at = excluded.updated_at
			`, req.Kind, req.PeriodKey, req.Title, req.StartDate, req.EndDate,
				strings.TrimSpace(req.Summary), req.ContentMD, string(metricsBytes),
				req.Source, nowMs, nowMs)
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}

			var saved PeriodicBriefing
			var savedMetrics string
			err = db.QueryRow(`
				SELECT id, kind, period_key, title, start_date, end_date,
				       summary, content_md, metrics_json, source, created_at, updated_at
				FROM periodic_briefings WHERE period_key = ?
			`, req.PeriodKey).Scan(
				&saved.ID, &saved.Kind, &saved.PeriodKey, &saved.Title, &saved.StartDate, &saved.EndDate,
				&saved.Summary, &saved.ContentMD, &savedMetrics, &saved.Source, &saved.CreatedAt, &saved.UpdatedAt,
			)
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			saved.Metrics = map[string]any{}
			_ = json.Unmarshal([]byte(savedMetrics), &saved.Metrics)
			util.WriteJSON(w, 200, map[string]any{"briefing": saved})

		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	}
}

func briefingsItemHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		idStr := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/review/briefings/"), "/")
		id, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil || id <= 0 {
			util.WriteJSON(w, 400, map[string]string{"error": "invalid briefing id"})
			return
		}
		switch r.Method {
		case http.MethodGet:
			var it PeriodicBriefing
			var metricsRaw string
			err := db.QueryRow(`
				SELECT id, kind, period_key, title, start_date, end_date,
				       summary, content_md, metrics_json, source, created_at, updated_at
				FROM periodic_briefings WHERE id = ?
			`, id).Scan(
				&it.ID, &it.Kind, &it.PeriodKey, &it.Title, &it.StartDate, &it.EndDate,
				&it.Summary, &it.ContentMD, &metricsRaw, &it.Source, &it.CreatedAt, &it.UpdatedAt,
			)
			if err == sql.ErrNoRows {
				util.WriteJSON(w, 404, map[string]string{"error": "briefing not found"})
				return
			}
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			it.Metrics = map[string]any{}
			_ = json.Unmarshal([]byte(metricsRaw), &it.Metrics)
			util.WriteJSON(w, 200, map[string]any{"briefing": it})

		case http.MethodDelete:
			if _, err := db.Exec(`DELETE FROM periodic_briefings WHERE id = ?`, id); err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			util.WriteJSON(w, 200, map[string]any{"ok": true})

		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	}
}

func twoDigits(n int) string {
	if n < 10 {
		return "0" + strconv.Itoa(n)
	}
	return strconv.Itoa(n)
}
