// Package todo 提供网页端「✅ 计划与待办」大模块（含待办清单、待办日历、完成统计）：
// 独立数据库 todo.db，支持分类、子任务、优先级、截止日期、提醒时间、#标签、
// JSON 备份导入导出以及原生解析「Todo清单」App 导出的 .xls / CSV 文件。
package todo

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"homeserver/internal/util"
)

var reHashTag = regexp.MustCompile(`#([^\s#,，、;；]+)`)

// Subtask 表示待办事项下的单条子任务。
type Subtask struct {
	Title string `json:"title"`
	Done  bool   `json:"done"`
}

// Task 表示一条计划/待办事项。
type Task struct {
	ID           int64     `json:"id"`
	ExternalID   string    `json:"external_id"`  // 外部导入唯一 ID（如 Todo清单 taskId）
	Category     string    `json:"category"`     // 分类（网球/生活/学习/书影音/工作/出行/人生清单等）
	Title        string    `json:"title"`        // 事件内容
	Description  string    `json:"description"`  // 详细描述
	Subtasks     []Subtask `json:"subtasks"`     // 子任务列表
	DueDate      string    `json:"due_date"`     // YYYY-MM-DD，空字符串表示无固定日期/长期清单
	ReminderTime string    `json:"reminder_time"` // HH:MM，空字符串表示无提醒
	Priority     int       `json:"priority"`     // 1=低 2=中 3=高 4=紧急
	Tags         []string  `json:"tags"`         // 标签列表
	IsDone       bool      `json:"is_done"`      // 是否完成
	CompletedAt  int64     `json:"completed_at"` // 完成时间戳 Unix ms
	Source       string    `json:"source"`       // "manual" | "todolist_xls" | "csv" | "json"
	CreatedAt    int64     `json:"created_at"`   // Unix ms
	UpdatedAt    int64     `json:"updated_at"`   // Unix ms
}

// CountBucket 分类/标签统计项。
type CountBucket struct {
	Name  string `json:"name"`
	Total int    `json:"total"`
	Done  int    `json:"done"`
	Open  int    `json:"open"`
}

// MonthBucket 月度完成统计项。
type MonthBucket struct {
	Month string `json:"month"` // YYYY-MM
	Total int    `json:"total"`
	Done  int    `json:"done"`
	Open  int    `json:"open"`
}

// Stats 待办模块汇总统计。
type Stats struct {
	Total          int           `json:"total"`
	Done           int           `json:"done"`
	Open           int           `json:"open"`
	NoDate         int           `json:"no_date"`
	Overdue        int           `json:"overdue"`
	TodayOpen      int           `json:"today_open"`
	CompletionRate float64       `json:"completion_rate"`
	Categories     []CountBucket `json:"categories"`
	Tags           []CountBucket `json:"tags"`
	Months         []MonthBucket `json:"months"`
}

// ExportPayload 标准 JSON 备份格式。
type ExportPayload struct {
	Schema     string `json:"schema"`
	Version    int    `json:"version"`
	ExportedAt string `json:"exported_at"`
	Count      int    `json:"count"`
	Tasks      []Task `json:"tasks"`
}

// Register 注册 /api/todo/* 路由（不联动网球库，适用于单元测试或独立运行）。
func Register(mux *http.ServeMux, db *sql.DB) {
	RegisterWithTennis(mux, db, nil)
}

// RegisterWithTennis 注册 /api/todo/* 路由，并自动将 tennislog.db 中的未来网球约球计划同步到待办清单。
func RegisterWithTennis(mux *http.ServeMux, db *sql.DB, tennisDB *sql.DB) {
	InitSchema(db)
	if tennisDB != nil {
		syncTennisAppointments(db, tennisDB)
		log.Println("  ✅ 计划与待办模块已注册（已开启网球约球计划自动同步）")
	} else {
		log.Println("  ✅ 计划与待办模块已注册")
	}

	mux.HandleFunc("/api/todo/tasks", tasksHandler(db, tennisDB))
	mux.HandleFunc("/api/todo/tasks/", taskOneHandler(db))
	mux.HandleFunc("/api/todo/stats", statsHandler(db, tennisDB))
	mux.HandleFunc("/api/todo/export", exportHandler(db))
	mux.HandleFunc("/api/todo/import", importHandler(db))
}

// InitSchema 幂等初始化 todo.db 表结构。
func InitSchema(db *sql.DB) {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS todo_tasks (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			external_id TEXT NOT NULL DEFAULT '',
			category TEXT NOT NULL DEFAULT '',
			title TEXT NOT NULL,
			description TEXT NOT NULL DEFAULT '',
			subtasks TEXT NOT NULL DEFAULT '[]',
			due_date TEXT NOT NULL DEFAULT '',
			reminder_time TEXT NOT NULL DEFAULT '',
			priority INTEGER NOT NULL DEFAULT 2,
			tags TEXT NOT NULL DEFAULT '[]',
			is_done INTEGER NOT NULL DEFAULT 0,
			completed_at INTEGER NOT NULL DEFAULT 0,
			source TEXT NOT NULL DEFAULT 'manual',
			created_at INTEGER NOT NULL DEFAULT 0,
			updated_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE INDEX IF NOT EXISTS idx_todo_done_date ON todo_tasks(is_done, due_date DESC, id DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_todo_external ON todo_tasks(external_id)`,
		`CREATE TABLE IF NOT EXISTS todo_dismissed_external (
			external_id TEXT PRIMARY KEY,
			dismissed_at INTEGER NOT NULL DEFAULT 0
		)`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			panic("todo init: " + err.Error())
		}
	}
}

func normalizePriority(p int) int {
	if p < 1 {
		return 2
	}
	if p > 4 {
		return 4
	}
	return p
}

func normalizeDueDate(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" || s == "0" || strings.HasPrefix(s, "1970-01-01") || strings.HasPrefix(s, "1970/01/01") {
		return ""
	}
	s = strings.ReplaceAll(s, "/", "-")
	if len(s) >= 10 {
		cand := s[:10]
		if _, err := time.Parse("2006-01-02", cand); err == nil {
			if cand == "1970-01-01" {
				return ""
			}
			return cand
		}
	}
	return ""
}

func normalizeReminder(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" || s == "0" || s == "00:00:00" {
		return ""
	}
	if len(s) >= 5 && s[2] == ':' {
		return s[:5]
	}
	return s
}

func normalizeTags(raw []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(raw))
	for _, t := range raw {
		t = strings.TrimSpace(strings.TrimPrefix(t, "#"))
		if t != "" && !seen[t] {
			seen[t] = true
			out = append(out, t)
		}
	}
	return out
}

func extractInlineTags(title string) []string {
	matches := reHashTag.FindAllStringSubmatch(title, -1)
	if len(matches) == 0 {
		return nil
	}
	out := make([]string, 0, len(matches))
	for _, m := range matches {
		if len(m) >= 2 && strings.TrimSpace(m[1]) != "" {
			out = append(out, strings.TrimSpace(m[1]))
		}
	}
	return out
}

func normalizeSubtasks(in []Subtask) []Subtask {
	out := make([]Subtask, 0, len(in))
	for _, st := range in {
		t := strings.TrimSpace(st.Title)
		if t != "" {
			out = append(out, Subtask{Title: t, Done: st.Done})
		}
	}
	return out
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

const taskCols = `id, external_id, category, title, description, subtasks, due_date, reminder_time,
	priority, tags, is_done, completed_at, source, created_at, updated_at`

func scanTask(sc interface{ Scan(...any) error }) (Task, error) {
	var t Task
	var subRaw, tagsRaw string
	var done int
	err := sc.Scan(
		&t.ID, &t.ExternalID, &t.Category, &t.Title, &t.Description, &subRaw,
		&t.DueDate, &t.ReminderTime, &t.Priority, &tagsRaw, &done,
		&t.CompletedAt, &t.Source, &t.CreatedAt, &t.UpdatedAt,
	)
	if err != nil {
		return t, err
	}
	_ = json.Unmarshal([]byte(subRaw), &t.Subtasks)
	if t.Subtasks == nil {
		t.Subtasks = []Subtask{}
	}
	_ = json.Unmarshal([]byte(tagsRaw), &t.Tags)
	if t.Tags == nil {
		t.Tags = []string{}
	}
	t.IsDone = done != 0
	return t, nil
}

func loadAllTasks(db *sql.DB) ([]Task, error) {
	rows, err := db.Query(`SELECT ` + taskCols + ` FROM todo_tasks ORDER BY is_done ASC, CASE WHEN due_date = '' THEN 1 ELSE 0 END, due_date DESC, priority DESC, id DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := make([]Task, 0)
	for rows.Next() {
		if t, err := scanTask(rows); err == nil {
			list = append(list, t)
		}
	}
	return list, nil
}

func loadOneTask(db *sql.DB, id int64) (*Task, error) {
	row := db.QueryRow(`SELECT `+taskCols+` FROM todo_tasks WHERE id = ?`, id)
	t, err := scanTask(row)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &t, nil
}

func computeStats(tasks []Task) Stats {
	today := time.Now().In(time.Local).Format("2006-01-02")
	st := Stats{
		Total:      len(tasks),
		Categories: []CountBucket{},
		Tags:       []CountBucket{},
		Months:     []MonthBucket{},
	}
	catMap := map[string]*CountBucket{}
	tagMap := map[string]*CountBucket{}
	monthMap := map[string]*MonthBucket{}

	for _, t := range tasks {
		if t.IsDone {
			st.Done++
		} else {
			st.Open++
			if t.DueDate != "" && t.DueDate < today {
				st.Overdue++
			}
			if t.DueDate == today {
				st.TodayOpen++
			}
		}
		if t.DueDate == "" {
			st.NoDate++
		} else if len(t.DueDate) >= 7 {
			m := t.DueDate[:7]
			mb := monthMap[m]
			if mb == nil {
				mb = &MonthBucket{Month: m}
				monthMap[m] = mb
			}
			mb.Total++
			if t.IsDone {
				mb.Done++
			} else {
				mb.Open++
			}
		}

		catName := strings.TrimSpace(t.Category)
		if catName == "" {
			catName = "未分类"
		}
		cb := catMap[catName]
		if cb == nil {
			cb = &CountBucket{Name: catName}
			catMap[catName] = cb
		}
		cb.Total++
		if t.IsDone {
			cb.Done++
		} else {
			cb.Open++
		}

		for _, tg := range t.Tags {
			tb := tagMap[tg]
			if tb == nil {
				tb = &CountBucket{Name: tg}
				tagMap[tg] = tb
			}
			tb.Total++
			if t.IsDone {
				tb.Done++
			} else {
				tb.Open++
			}
		}
	}

	if st.Total > 0 {
		st.CompletionRate = math.Round((float64(st.Done)/float64(st.Total))*1000) / 10
	}
	for _, v := range catMap {
		st.Categories = append(st.Categories, *v)
	}
	sort.Slice(st.Categories, func(i, j int) bool {
		if st.Categories[i].Total != st.Categories[j].Total {
			return st.Categories[i].Total > st.Categories[j].Total
		}
		return st.Categories[i].Name < st.Categories[j].Name
	})

	for _, v := range tagMap {
		st.Tags = append(st.Tags, *v)
	}
	sort.Slice(st.Tags, func(i, j int) bool {
		if st.Tags[i].Total != st.Tags[j].Total {
			return st.Tags[i].Total > st.Tags[j].Total
		}
		return st.Tags[i].Name < st.Tags[j].Name
	})

	for _, v := range monthMap {
		st.Months = append(st.Months, *v)
	}
	sort.Slice(st.Months, func(i, j int) bool { return st.Months[i].Month < st.Months[j].Month })

	return st
}

func tasksHandler(db *sql.DB, tennisDB *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			syncTennisAppointments(db, tennisDB)
			all, err := loadAllTasks(db)
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			stats := computeStats(all)

			status := strings.TrimSpace(r.URL.Query().Get("status")) // open | done | nodate | all
			category := strings.TrimSpace(r.URL.Query().Get("category"))
			tag := strings.TrimSpace(r.URL.Query().Get("tag"))
			month := strings.TrimSpace(r.URL.Query().Get("month")) // YYYY-MM
			q := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))

			filtered := make([]Task, 0, len(all))
			for _, t := range all {
				switch status {
				case "open":
					if t.IsDone {
						continue
					}
				case "done":
					if !t.IsDone {
						continue
					}
				case "nodate":
					if t.DueDate != "" {
						continue
					}
				}
				if category != "" && category != "all" {
					cName := strings.TrimSpace(t.Category)
					if cName == "" {
						cName = "未分类"
					}
					if cName != category {
						continue
					}
				}
				if month != "" && !strings.HasPrefix(t.DueDate, month) {
					continue
				}
				if tag != "" {
					ok := false
					for _, tg := range t.Tags {
						if tg == tag {
							ok = true
							break
						}
					}
					if !ok {
						continue
					}
				}
				if q != "" {
					var subTitles []string
					for _, st := range t.Subtasks {
						subTitles = append(subTitles, st.Title)
					}
					hay := strings.ToLower(strings.Join([]string{
						t.Title, t.Description, t.Category, strings.Join(t.Tags, " "), strings.Join(subTitles, " "),
					}, " "))
					if !strings.Contains(hay, q) {
						continue
					}
				}
				filtered = append(filtered, t)
			}

			util.WriteJSON(w, 200, map[string]any{
				"tasks": filtered,
				"stats": stats,
			})

		case http.MethodPost:
			var body Task
			if err := util.DecodeJSON(r, &body); err != nil {
				util.WriteJSON(w, 400, map[string]string{"error": "请求 JSON 无效: " + err.Error()})
				return
			}
			body.Title = strings.TrimSpace(body.Title)
			if body.Title == "" {
				util.WriteJSON(w, 400, map[string]string{"error": "待办内容不能为空"})
				return
			}
			body.Category = strings.TrimSpace(body.Category)
			if body.Category == "未分类" {
				body.Category = ""
			}
			body.DueDate = normalizeDueDate(body.DueDate)
			body.ReminderTime = normalizeReminder(body.ReminderTime)
			body.Priority = normalizePriority(body.Priority)
			body.Subtasks = normalizeSubtasks(body.Subtasks)
			mergedTags := append([]string{}, body.Tags...)
			mergedTags = append(mergedTags, extractInlineTags(body.Title)...)
			body.Tags = normalizeTags(mergedTags)
			if body.Source == "" {
				body.Source = "manual"
			}

			now := time.Now().UnixMilli()
			completedAt := int64(0)
			if body.IsDone {
				completedAt = now
			}
			subJSON, _ := json.Marshal(body.Subtasks)
			tagsJSON, _ := json.Marshal(body.Tags)

			res, err := db.Exec(`
				INSERT INTO todo_tasks (
					external_id, category, title, description, subtasks, due_date, reminder_time,
					priority, tags, is_done, completed_at, source, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`,
				strings.TrimSpace(body.ExternalID), body.Category, body.Title, strings.TrimSpace(body.Description),
				string(subJSON), body.DueDate, body.ReminderTime, body.Priority, string(tagsJSON),
				boolToInt(body.IsDone), completedAt, body.Source, now, now,
			)
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			id, _ := res.LastInsertId()
			created, _ := loadOneTask(db, id)
			util.WriteJSON(w, 200, map[string]any{"task": created})

		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	}
}

func taskOneHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		idStr := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/todo/tasks/"), "/")
		id, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil || id <= 0 {
			util.WriteJSON(w, 400, map[string]string{"error": "无效的待办 ID"})
			return
		}
		existing, err := loadOneTask(db, id)
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		if existing == nil {
			util.WriteJSON(w, 404, map[string]string{"error": "待办事项不存在"})
			return
		}

		switch r.Method {
		case http.MethodGet:
			util.WriteJSON(w, 200, map[string]any{"task": existing})

		case http.MethodPut:
			var body Task
			if err := util.DecodeJSON(r, &body); err != nil {
				util.WriteJSON(w, 400, map[string]string{"error": "请求 JSON 无效: " + err.Error()})
				return
			}
			title := strings.TrimSpace(body.Title)
			if title == "" {
				util.WriteJSON(w, 400, map[string]string{"error": "待办内容不能为空"})
				return
			}
			cat := strings.TrimSpace(body.Category)
			if cat == "未分类" {
				cat = ""
			}
			dueDate := normalizeDueDate(body.DueDate)
			rem := normalizeReminder(body.ReminderTime)
			prio := normalizePriority(body.Priority)
			subs := normalizeSubtasks(body.Subtasks)
			mergedTags := append([]string{}, body.Tags...)
			mergedTags = append(mergedTags, extractInlineTags(title)...)
			tags := normalizeTags(mergedTags)

			now := time.Now().UnixMilli()
			completedAt := existing.CompletedAt
			if body.IsDone && !existing.IsDone {
				completedAt = now
			} else if !body.IsDone {
				completedAt = 0
			}
			subJSON, _ := json.Marshal(subs)
			tagsJSON, _ := json.Marshal(tags)

			_, err := db.Exec(`
				UPDATE todo_tasks SET
					category = ?, title = ?, description = ?, subtasks = ?, due_date = ?,
					reminder_time = ?, priority = ?, tags = ?, is_done = ?, completed_at = ?, updated_at = ?
				WHERE id = ?
			`,
				cat, title, strings.TrimSpace(body.Description), string(subJSON), dueDate,
				rem, prio, string(tagsJSON), boolToInt(body.IsDone), completedAt, now, id,
			)
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			updated, _ := loadOneTask(db, id)
			util.WriteJSON(w, 200, map[string]any{"task": updated})

		case http.MethodDelete:
			if _, err := db.Exec(`DELETE FROM todo_tasks WHERE id = ?`, id); err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			if existing.Source == tennisSyncSource && existing.ExternalID != "" {
				_, _ = db.Exec(
					`INSERT OR REPLACE INTO todo_dismissed_external(external_id, dismissed_at) VALUES (?, ?)`,
					existing.ExternalID, time.Now().UnixMilli(),
				)
			}
			util.WriteJSON(w, 200, map[string]any{"deleted": id})

		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	}
}

func statsHandler(db *sql.DB, tennisDB *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		syncTennisAppointments(db, tennisDB)
		all, err := loadAllTasks(db)
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		util.WriteJSON(w, 200, map[string]any{"stats": computeStats(all)})
	}
}

func exportHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		all, err := loadAllTasks(db)
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		stamp := time.Now().In(time.Local).Format("20060102_150405")
		payload := ExportPayload{
			Schema:     "homeserver-todo",
			Version:    1,
			ExportedAt: time.Now().In(time.Local).Format(time.RFC3339),
			Count:      len(all),
			Tasks:      all,
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="todo_backup_%s.json"`, stamp))
		w.WriteHeader(200)
		enc := json.NewEncoder(w)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		_ = enc.Encode(payload)
	}
}
