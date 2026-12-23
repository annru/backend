package review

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

// AnnualReview 表示某一年度已落库保存的复盘文档（包含冻结快照、自动报告、AI报告与手写复盘）。
type AnnualReview struct {
	Year           string       `json:"year"`
	Version        int          `json:"version"`
	Status         string       `json:"status"` // "in_progress" | "finalized"
	Snapshot       YearSnapshot `json:"snapshot"`
	AutoReport     string       `json:"auto_report"`
	AIReport       string       `json:"ai_report"`
	UserSummary    string       `json:"user_summary"`
	UserHighlights string       `json:"user_highlights"`
	UserLessons    string       `json:"user_lessons"`
	UserNextGoals  string       `json:"user_next_goals"`
	UserScore      int          `json:"user_score"`
	UserKeywords   []string     `json:"user_keywords"`
	GeneratedAt    int64        `json:"generated_at"`
	UpdatedAt      int64        `json:"updated_at"`
}

// ReviewHistoryItem 记录历次「生成 / 更新复盘」的版本轨迹与数据增量摘要。
type ReviewHistoryItem struct {
	ID          int64  `json:"id"`
	Year        string `json:"year"`
	Version     int    `json:"version"`
	GeneratedAt int64  `json:"generated_at"`
	DiffSummary string `json:"diff_summary"`
	DataPoints  int    `json:"data_points"`
}

// YearOverview 用于年份切换栏展示每一年是否已有复盘、版本及更新时间。
type YearOverview struct {
	Year        string `json:"year"`
	HasReview   bool   `json:"has_review"`
	Version     int    `json:"version"`
	Status      string `json:"status,omitempty"`
	GeneratedAt int64  `json:"generated_at,omitempty"`
}

// Register 注册 /api/review/* 路由。
func Register(mux *http.ServeMux, reviewDB *sql.DB, src Sources, aiCfg AIConfig) {
	InitSchema(reviewDB)
	log.Println("  ✨ 年度复盘模块已注册")

	mux.HandleFunc("/api/review/years", yearsHandler(reviewDB, src))
	registerBriefingsRoutes(mux, reviewDB)
	mux.HandleFunc("/api/review/", reviewRouter(reviewDB, src, aiCfg))
}

// InitSchema 幂等初始化年度复盘数据库表结构。
func InitSchema(db *sql.DB) {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS annual_reviews (
			year TEXT PRIMARY KEY,
			version INTEGER NOT NULL DEFAULT 1,
			status TEXT NOT NULL DEFAULT 'in_progress',
			snapshot_json TEXT NOT NULL DEFAULT '{}',
			auto_report TEXT NOT NULL DEFAULT '',
			ai_report TEXT NOT NULL DEFAULT '',
			user_summary TEXT NOT NULL DEFAULT '',
			user_highlights TEXT NOT NULL DEFAULT '',
			user_lessons TEXT NOT NULL DEFAULT '',
			user_next_goals TEXT NOT NULL DEFAULT '',
			user_score INTEGER NOT NULL DEFAULT 0,
			user_keywords TEXT NOT NULL DEFAULT '[]',
			generated_at INTEGER NOT NULL DEFAULT 0,
			updated_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE TABLE IF NOT EXISTS annual_review_history (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			year TEXT NOT NULL,
			version INTEGER NOT NULL,
			generated_at INTEGER NOT NULL,
			snapshot_json TEXT NOT NULL DEFAULT '{}',
			diff_summary TEXT NOT NULL DEFAULT ''
		)`,
		`CREATE INDEX IF NOT EXISTS idx_review_history_year ON annual_review_history(year, version DESC)`,
		`CREATE TABLE IF NOT EXISTS periodic_briefings (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			kind TEXT NOT NULL DEFAULT 'weekly',
			period_key TEXT NOT NULL UNIQUE,
			title TEXT NOT NULL DEFAULT '',
			start_date TEXT NOT NULL DEFAULT '',
			end_date TEXT NOT NULL DEFAULT '',
			summary TEXT NOT NULL DEFAULT '',
			content_md TEXT NOT NULL DEFAULT '',
			metrics_json TEXT NOT NULL DEFAULT '{}',
			source TEXT NOT NULL DEFAULT 'antigravity',
			created_at INTEGER NOT NULL DEFAULT 0,
			updated_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE INDEX IF NOT EXISTS idx_briefings_end_date ON periodic_briefings(end_date DESC, updated_at DESC)`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			panic("review init: " + err.Error())
		}
	}
}

func loadReview(db *sql.DB, year string) (*AnnualReview, error) {
	row := db.QueryRow(`
		SELECT year, version, status, snapshot_json, auto_report, ai_report,
		       user_summary, user_highlights, user_lessons, user_next_goals,
		       user_score, user_keywords, generated_at, updated_at
		FROM annual_reviews
		WHERE year = ?
	`, year)

	var rev AnnualReview
	var snapRaw, kwRaw string
	err := row.Scan(
		&rev.Year,
		&rev.Version,
		&rev.Status,
		&snapRaw,
		&rev.AutoReport,
		&rev.AIReport,
		&rev.UserSummary,
		&rev.UserHighlights,
		&rev.UserLessons,
		&rev.UserNextGoals,
		&rev.UserScore,
		&kwRaw,
		&rev.GeneratedAt,
		&rev.UpdatedAt,
	)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	_ = json.Unmarshal([]byte(snapRaw), &rev.Snapshot)
	_ = json.Unmarshal([]byte(kwRaw), &rev.UserKeywords)
	if rev.UserKeywords == nil {
		rev.UserKeywords = []string{}
	}
	return &rev, nil
}

func loadHistory(db *sql.DB, year string) []ReviewHistoryItem {
	rows, err := db.Query(`
		SELECT id, year, version, generated_at, diff_summary, snapshot_json
		FROM annual_review_history
		WHERE year = ?
		ORDER BY version DESC
		LIMIT 30
	`, year)
	if err != nil {
		return []ReviewHistoryItem{}
	}
	defer rows.Close()

	list := make([]ReviewHistoryItem, 0)
	for rows.Next() {
		var item ReviewHistoryItem
		var snapRaw string
		if rows.Scan(&item.ID, &item.Year, &item.Version, &item.GeneratedAt, &item.DiffSummary, &snapRaw) == nil {
			var s YearSnapshot
			if json.Unmarshal([]byte(snapRaw), &s) == nil {
				item.DataPoints = s.TotalDataPoints
			}
			list = append(list, item)
		}
	}
	return list
}

func loadPrevYearSnap(src Sources, year string) *YearSnapshot {
	y, err := strconv.Atoi(year)
	if err != nil || y <= 2000 {
		return nil
	}
	prevSnap, err := AggregateYear(src, strconv.Itoa(y-1))
	if err != nil || prevSnap.TotalDataPoints == 0 {
		return nil
	}
	return &prevSnap
}

func yearsHandler(reviewDB *sql.DB, src Sources) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		years := DiscoverAvailableYears(reviewDB, src)
		savedMap := map[string]YearOverview{}
		if rows, err := reviewDB.Query(`SELECT year, version, status, generated_at FROM annual_reviews`); err == nil {
			for rows.Next() {
				var ov YearOverview
				if rows.Scan(&ov.Year, &ov.Version, &ov.Status, &ov.GeneratedAt) == nil {
					ov.HasReview = true
					savedMap[ov.Year] = ov
				}
			}
			rows.Close()
		}
		out := make([]YearOverview, 0, len(years))
		for _, y := range years {
			if ov, ok := savedMap[y]; ok {
				out = append(out, ov)
			} else {
				out = append(out, YearOverview{Year: y, HasReview: false})
			}
		}
		util.WriteJSON(w, 200, map[string]any{
			"years": out,
		})
	}
}

func reviewRouter(reviewDB *sql.DB, src Sources, aiCfg AIConfig) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		rel := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/review/"), "/")
		parts := strings.Split(rel, "/")
		if len(parts) == 0 || len(parts[0]) != 4 {
			util.WriteJSON(w, 400, map[string]string{"error": "无效年份，应为 4 位数字如 2026"})
			return
		}
		year := parts[0]
		if _, _, err := yearBounds(year); err != nil {
			util.WriteJSON(w, 400, map[string]string{"error": err.Error()})
			return
		}
		action := ""
		if len(parts) > 1 {
			action = parts[1]
		}

		switch action {
		case "":
			if r.Method != http.MethodGet {
				http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
				return
			}
			handleGetReview(w, reviewDB, src, aiCfg, year)
		case "generate":
			if r.Method != http.MethodPost {
				http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
				return
			}
			handleGenerateOrUpdate(w, reviewDB, src, year)
		case "notes":
			if r.Method != http.MethodPut && r.Method != http.MethodPost {
				http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
				return
			}
			handleSaveNotes(w, r, reviewDB, year)
		case "export":
			if r.Method != http.MethodGet {
				http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
				return
			}
			handleExportMarkdown(w, reviewDB, src, year)
		case "ai":
			if r.Method != http.MethodPost {
				http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
				return
			}
			handleAIReview(w, r, reviewDB, src, aiCfg, year)
		default:
			http.NotFound(w, r)
		}
	}
}

func handleGetReview(w http.ResponseWriter, reviewDB *sql.DB, src Sources, aiCfg AIConfig, year string) {
	liveSnap, err := AggregateYear(src, year)
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	prevSnap := loadPrevYearSnap(src, year)
	saved, err := loadReview(reviewDB, year)
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}

	pendingDiffs := []DiffItem{}
	hasUpdates := false
	if saved != nil {
		pendingDiffs = ComputeSnapshotDiff(saved.Snapshot, liveSnap)
		hasUpdates = len(pendingDiffs) > 0
	}

	util.WriteJSON(w, 200, map[string]any{
		"year":          year,
		"is_current":    year == time.Now().In(time.Local).Format("2006"),
		"has_review":    saved != nil,
		"review":        saved,
		"live_snapshot": liveSnap,
		"prev_snapshot": prevSnap,
		"has_updates":   hasUpdates,
		"pending_diffs": pendingDiffs,
		"history":       loadHistory(reviewDB, year),
		"ai_enabled":    aiCfg.Enabled(),
	})
}

func handleGenerateOrUpdate(w http.ResponseWriter, reviewDB *sql.DB, src Sources, year string) {
	liveSnap, err := AggregateYear(src, year)
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	prevSnap := loadPrevYearSnap(src, year)
	autoReport := BuildAutoReport(liveSnap, prevSnap)

	existing, err := loadReview(reviewDB, year)
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}

	now := time.Now().UnixMilli()
	snapBytes, _ := json.Marshal(liveSnap)
	version := 1
	diffSummary := "首次生成年度复盘"
	diffs := []DiffItem{}
	status := "in_progress"
	if year < time.Now().In(time.Local).Format("2006") {
		status = "finalized"
	}

	tx, err := reviewDB.Begin()
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	defer tx.Rollback()

	if existing == nil {
		kwBytes, _ := json.Marshal(liveSnap.Keywords)
		_, err = tx.Exec(`
			INSERT INTO annual_reviews (
				year, version, status, snapshot_json, auto_report, ai_report,
				user_summary, user_highlights, user_lessons, user_next_goals,
				user_score, user_keywords, generated_at, updated_at
			) VALUES (?, ?, ?, ?, ?, '', '', '', '', '', 0, ?, ?, ?)
		`, year, version, status, string(snapBytes), autoReport, string(kwBytes), now, now)
	} else {
		version = existing.Version + 1
		diffs = ComputeSnapshotDiff(existing.Snapshot, liveSnap)
		diffSummary = formatDiffSummary(diffs)
		// 仅更新快照、自动报告、版本号与时间；完整保留用户手写感悟、高光、反思、目标、评分和自定义关键词
		_, err = tx.Exec(`
			UPDATE annual_reviews
			SET version = ?, snapshot_json = ?, auto_report = ?, generated_at = ?, updated_at = ?
			WHERE year = ?
		`, version, string(snapBytes), autoReport, now, now, year)
	}
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}

	_, err = tx.Exec(`
		INSERT INTO annual_review_history (year, version, generated_at, snapshot_json, diff_summary)
		VALUES (?, ?, ?, ?, ?)
	`, year, version, now, string(snapBytes), diffSummary)
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}

	if err := tx.Commit(); err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}

	updated, _ := loadReview(reviewDB, year)
	util.WriteJSON(w, 200, map[string]any{
		"review":       updated,
		"diffs":        diffs,
		"diff_summary": diffSummary,
		"history":      loadHistory(reviewDB, year),
	})
}

func handleSaveNotes(w http.ResponseWriter, r *http.Request, reviewDB *sql.DB, year string) {
	var body struct {
		Status         string   `json:"status"`
		UserSummary    string   `json:"user_summary"`
		UserHighlights string   `json:"user_highlights"`
		UserLessons    string   `json:"user_lessons"`
		UserNextGoals  string   `json:"user_next_goals"`
		UserScore      int      `json:"user_score"`
		UserKeywords   []string `json:"user_keywords"`
	}
	if err := util.DecodeJSON(r, &body); err != nil {
		util.WriteJSON(w, 400, map[string]string{"error": "请求 JSON 无效: " + err.Error()})
		return
	}
	existing, err := loadReview(reviewDB, year)
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	if existing == nil {
		util.WriteJSON(w, 400, map[string]string{"error": "请先生成该年度复盘后再保存个人笔记"})
		return
	}
	status := strings.TrimSpace(body.Status)
	if status != "in_progress" && status != "finalized" {
		status = existing.Status
	}
	score := body.UserScore
	if score < 0 {
		score = 0
	}
	if score > 10 {
		score = 10
	}
	cleanKw := make([]string, 0, len(body.UserKeywords))
	seen := map[string]bool{}
	for _, k := range body.UserKeywords {
		k = strings.TrimSpace(k)
		if k != "" && !seen[k] {
			seen[k] = true
			cleanKw = append(cleanKw, k)
		}
	}
	kwBytes, _ := json.Marshal(cleanKw)
	now := time.Now().UnixMilli()

	_, err = reviewDB.Exec(`
		UPDATE annual_reviews
		SET status = ?, user_summary = ?, user_highlights = ?, user_lessons = ?,
		    user_next_goals = ?, user_score = ?, user_keywords = ?, updated_at = ?
		WHERE year = ?
	`,
		status,
		strings.TrimSpace(body.UserSummary),
		strings.TrimSpace(body.UserHighlights),
		strings.TrimSpace(body.UserLessons),
		strings.TrimSpace(body.UserNextGoals),
		score,
		string(kwBytes),
		now,
		year,
	)
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	updated, _ := loadReview(reviewDB, year)
	util.WriteJSON(w, 200, map[string]any{"review": updated})
}

func handleAIReview(w http.ResponseWriter, r *http.Request, reviewDB *sql.DB, src Sources, aiCfg AIConfig, year string) {
	if !aiCfg.Enabled() {
		util.WriteJSON(w, 503, map[string]string{"error": "尚未在 config.json 中配置 AI 模型（openai_model / openai_base_url）"})
		return
	}
	saved, err := loadReview(reviewDB, year)
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	var snap YearSnapshot
	var notes string
	if saved != nil {
		snap = saved.Snapshot
		notes = strings.TrimSpace(strings.Join([]string{
			saved.UserSummary, saved.UserHighlights, saved.UserLessons, saved.UserNextGoals,
		}, "\n"))
	} else {
		snap, err = AggregateYear(src, year)
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
	}
	prevSnap := loadPrevYearSnap(src, year)
	aiText, err := GenerateAIReport(r.Context(), aiCfg, snap, prevSnap, notes)
	if err != nil {
		util.WriteJSON(w, 502, map[string]string{"error": "AI 生成失败: " + err.Error()})
		return
	}
	if saved != nil {
		_, _ = reviewDB.Exec(`UPDATE annual_reviews SET ai_report = ?, updated_at = ? WHERE year = ?`, aiText, time.Now().UnixMilli(), year)
	}
	util.WriteJSON(w, 200, map[string]any{"ai_report": aiText})
}

func handleExportMarkdown(w http.ResponseWriter, reviewDB *sql.DB, src Sources, year string) {
	saved, err := loadReview(reviewDB, year)
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}

	var sb strings.Builder
	verTag := "draft"
	if saved != nil {
		verTag = fmt.Sprintf("v%d", saved.Version)
		sb.WriteString(saved.AutoReport)
		sb.WriteString("\n---\n\n")
		sb.WriteString("## 我的个人复盘笔记\n\n")
		if saved.UserScore > 0 {
			sb.WriteString(fmt.Sprintf("- **年度自评分**：%d / 10\n", saved.UserScore))
		}
		if len(saved.UserKeywords) > 0 {
			sb.WriteString("- **我的年度关键词**：" + strings.Join(saved.UserKeywords, " / ") + "\n")
		}
		if saved.UserSummary != "" {
			sb.WriteString("\n### 年度一句话 / 核心感悟\n\n" + saved.UserSummary + "\n")
		}
		if saved.UserHighlights != "" {
			sb.WriteString("\n### 今年最骄傲的高光时刻\n\n" + saved.UserHighlights + "\n")
		}
		if saved.UserLessons != "" {
			sb.WriteString("\n### 遗憾、反思与改进\n\n" + saved.UserLessons + "\n")
		}
		if saved.UserNextGoals != "" {
			sb.WriteString("\n### 下一年的目标与计划\n\n" + saved.UserNextGoals + "\n")
		}
		if saved.AIReport != "" {
			sb.WriteString("\n---\n\n## AI 深度复盘评述\n\n" + saved.AIReport + "\n")
		}
	} else {
		liveSnap, err := AggregateYear(src, year)
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		sb.WriteString(BuildAutoReport(liveSnap, loadPrevYearSnap(src, year)))
	}

	w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s_annual_review_%s.md"`, year, verTag))
	w.WriteHeader(200)
	_, _ = w.Write([]byte(sb.String()))
}
