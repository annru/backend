package todo

import (
	"bytes"
	"database/sql"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"homeserver/internal/util"
)

type importResult struct {
	Mode     string `json:"mode"`
	Total    int    `json:"total"`
	Inserted int    `json:"inserted"`
	Updated  int    `json:"updated"`
	Skipped  int    `json:"skipped"`
}

// importHandler 支持直接 multipart/form-data 上传 .xls / .csv / .json 文件，
// 也支持 application/json 提交备份数据。
func importHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 25<<20)

		var (
			rawBytes []byte
			filename string
			mode     string
		)
		ct := strings.ToLower(r.Header.Get("Content-Type"))
		if strings.HasPrefix(ct, "multipart/form-data") {
			if err := r.ParseMultipartForm(25 << 20); err != nil {
				util.WriteJSON(w, 400, map[string]string{"error": "上传内容解析失败: " + err.Error()})
				return
			}
			mode = strings.ToLower(strings.TrimSpace(r.FormValue("mode")))
			f, header, err := r.FormFile("file")
			if err != nil {
				util.WriteJSON(w, 400, map[string]string{"error": "缺少 file 文件字段"})
				return
			}
			defer f.Close()
			filename = strings.ToLower(header.Filename)
			rawBytes, err = io.ReadAll(io.LimitReader(f, 25<<20))
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
		} else {
			var req struct {
				Mode    string `json:"mode"`
				Format  string `json:"format"`
				Content string `json:"content"`
			}
			if err := util.DecodeJSON(r, &req); err != nil {
				util.WriteJSON(w, 400, map[string]string{"error": "请求 JSON 无效: " + err.Error()})
				return
			}
			mode = strings.ToLower(strings.TrimSpace(req.Mode))
			filename = strings.ToLower(strings.TrimSpace(req.Format))
			rawBytes = []byte(req.Content)
		}

		if mode == "" {
			mode = "merge"
		}
		if mode != "merge" && mode != "skip" && mode != "replace" {
			util.WriteJSON(w, 400, map[string]string{"error": "导入模式无效（应为 merge / skip / replace）"})
			return
		}
		if len(rawBytes) == 0 {
			util.WriteJSON(w, 400, map[string]string{"error": "文件内容为空"})
			return
		}

		var (
			tasks []Task
			err   error
		)
		if len(rawBytes) >= 8 && string(rawBytes[:8]) == "\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" {
			rows, perr := parseXLSRows(rawBytes)
			if perr != nil {
				util.WriteJSON(w, 400, map[string]string{"error": "解析 .xls 失败: " + perr.Error()})
				return
			}
			tasks, err = rowsToTasks(rows, "todolist_xls")
		} else {
			trimmed := strings.TrimSpace(strings.TrimPrefix(string(rawBytes), "\uFEFF"))
			if strings.HasPrefix(trimmed, "{") || strings.HasPrefix(trimmed, "[") || strings.HasSuffix(filename, ".json") {
				tasks, err = parseTodoJSON(trimmed)
			} else {
				tasks, err = parseTodoCSV(trimmed)
			}
		}
		if err != nil {
			util.WriteJSON(w, 400, map[string]string{"error": err.Error()})
			return
		}
		if len(tasks) == 0 {
			util.WriteJSON(w, 400, map[string]string{"error": "未从文件中解析出有效的待办事项"})
			return
		}

		res, err := upsertImportedTasks(db, tasks, mode)
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		util.WriteJSON(w, 200, res)
	}
}

func parseBoolText(raw string) bool {
	v := strings.ToLower(strings.TrimSpace(raw))
	return v == "true" || v == "1" || v == "yes" || v == "是" || v == "已完成" || v == "完成" || v == "done"
}

func parseSubtasksText(raw string, parentDone bool) []Subtask {
	if strings.TrimSpace(raw) == "" {
		return []Subtask{}
	}
	lines := strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n")
	out := make([]Subtask, 0, len(lines))
	for _, l := range lines {
		t := strings.TrimSpace(l)
		if t == "" {
			continue
		}
		done := parentDone
		if strings.HasPrefix(t, "[x]") || strings.HasPrefix(t, "[X]") || strings.HasPrefix(t, "✓") {
			done = true
			t = strings.TrimSpace(strings.TrimPrefix(strings.TrimPrefix(strings.TrimPrefix(t, "[x]"), "[X]"), "✓"))
		} else if strings.HasPrefix(t, "[ ]") {
			done = false
			t = strings.TrimSpace(strings.TrimPrefix(t, "[ ]"))
		}
		if t != "" {
			out = append(out, Subtask{Title: t, Done: done})
		}
	}
	return out
}

func rowsToTasks(rows [][]string, source string) ([]Task, error) {
	if len(rows) < 2 {
		return nil, fmt.Errorf("表格至少需要包含表头和一行数据")
	}
	headers := make([]string, len(rows[0]))
	for i, h := range rows[0] {
		headers[i] = strings.ToLower(strings.TrimSpace(strings.TrimPrefix(h, "\uFEFF")))
	}
	pick := func(m map[string]string, keys ...string) string {
		for _, k := range keys {
			if v, ok := m[strings.ToLower(k)]; ok && strings.TrimSpace(v) != "" {
				return strings.TrimSpace(v)
			}
		}
		return ""
	}

	out := make([]Task, 0, len(rows)-1)
	for _, rec := range rows[1:] {
		m := map[string]string{}
		nonEmpty := false
		for i, v := range rec {
			if i >= len(headers) || headers[i] == "" {
				continue
			}
			val := strings.TrimSpace(v)
			if val != "" {
				nonEmpty = true
				m[headers[i]] = val
			}
		}
		if !nonEmpty {
			continue
		}
		title := pick(m, "事件内容", "标题", "任务", "事项", "内容", "title", "task", "content", "name")
		if title == "" {
			continue
		}
		extID := pick(m, "taskid", "external_id", "id", "任务id")
		dueDate := normalizeDueDate(pick(m, "日期", "截止日期", "计划日期", "due_date", "date", "due date"))
		cat := pick(m, "分类", "清单", "分组", "项目", "category", "list", "list name", "folder")
		if cat == "未分类" || cat == "无分类" {
			cat = ""
		}
		desc := pick(m, "描述", "备注", "详情", "description", "notes", "note")
		done := parseBoolText(pick(m, "是否完成", "完成状态", "状态", "is_done", "done", "status", "completed"))
		subs := parseSubtasksText(pick(m, "子任务", "subtasks", "checklist"), done)
		prio := 2
		if ps := pick(m, "工作量", "优先级", "priority", "workload"); ps != "" {
			if n, err := strconv.Atoi(ps); err == nil {
				prio = normalizePriority(n)
			} else {
				switch {
				case strings.Contains(ps, "紧急"):
					prio = 4
				case strings.Contains(ps, "高"):
					prio = 3
				case strings.Contains(ps, "低"):
					prio = 1
				}
			}
		}
		rem := normalizeReminder(pick(m, "提醒时间", "提醒", "reminder_time", "reminder"))

		var tags []string
		if tg := pick(m, "标签", "tags", "tag"); tg != "" {
			rep := strings.NewReplacer("，", ",", "、", ",", ";", ",", "；", ",", " ", ",")
			tags = append(tags, strings.Split(rep.Replace(tg), ",")...)
		}
		tags = append(tags, extractInlineTags(title)...)

		out = append(out, Task{
			ExternalID:   extID,
			Category:     cat,
			Title:        title,
			Description:  desc,
			Subtasks:     subs,
			DueDate:      dueDate,
			ReminderTime: rem,
			Priority:     prio,
			Tags:         normalizeTags(tags),
			IsDone:       done,
			Source:       source,
		})
	}
	return out, nil
}

func parseTodoCSV(content string) ([]Task, error) {
	firstLine := content
	if idx := strings.IndexAny(content, "\r\n"); idx > 0 {
		firstLine = content[:idx]
	}
	comma := ','
	if strings.Count(firstLine, "\t") > strings.Count(firstLine, ",") {
		comma = '\t'
	}
	cr := csv.NewReader(bytes.NewBufferString(content))
	cr.Comma = comma
	cr.FieldsPerRecord = -1
	cr.LazyQuotes = true
	rows, err := cr.ReadAll()
	if err != nil {
		return nil, fmt.Errorf("CSV 解析失败: %v", err)
	}
	return rowsToTasks(rows, "csv")
}

func parseTodoJSON(content string) ([]Task, error) {
	var payload ExportPayload
	if err := json.Unmarshal([]byte(content), &payload); err == nil && payload.Schema == "homeserver-todo" && len(payload.Tasks) > 0 {
		out := make([]Task, 0, len(payload.Tasks))
		for _, t := range payload.Tasks {
			t.Title = strings.TrimSpace(t.Title)
			if t.Title == "" {
				continue
			}
			t.DueDate = normalizeDueDate(t.DueDate)
			t.ReminderTime = normalizeReminder(t.ReminderTime)
			t.Priority = normalizePriority(t.Priority)
			t.Subtasks = normalizeSubtasks(t.Subtasks)
			t.Tags = normalizeTags(append(t.Tags, extractInlineTags(t.Title)...))
			if t.Source == "" {
				t.Source = "json"
			}
			out = append(out, t)
		}
		return out, nil
	}
	var arr []Task
	if err := json.Unmarshal([]byte(content), &arr); err == nil && len(arr) > 0 {
		out := make([]Task, 0, len(arr))
		for _, t := range arr {
			t.Title = strings.TrimSpace(t.Title)
			if t.Title == "" {
				continue
			}
			t.DueDate = normalizeDueDate(t.DueDate)
			t.ReminderTime = normalizeReminder(t.ReminderTime)
			t.Priority = normalizePriority(t.Priority)
			t.Subtasks = normalizeSubtasks(t.Subtasks)
			t.Tags = normalizeTags(append(t.Tags, extractInlineTags(t.Title)...))
			out = append(out, t)
		}
		return out, nil
	}
	return nil, fmt.Errorf("JSON 格式无法识别，请上传本系统导出的备份 JSON 或 Todo清单 .xls / CSV 文件")
}

func upsertImportedTasks(db *sql.DB, tasks []Task, mode string) (importResult, error) {
	res := importResult{Mode: mode, Total: len(tasks)}
	tx, err := db.Begin()
	if err != nil {
		return res, err
	}
	defer tx.Rollback()

	if mode == "replace" {
		if _, err := tx.Exec(`DELETE FROM todo_tasks`); err != nil {
			return res, err
		}
	}

	byExt := map[string]int64{}
	byKey := map[string]int64{}
	if rows, err := tx.Query(`SELECT id, external_id, category, title, due_date FROM todo_tasks`); err == nil {
		for rows.Next() {
			var id int64
			var ext, cat, title, due string
			if rows.Scan(&id, &ext, &cat, &title, &due) == nil {
				if ext != "" {
					byExt[ext] = id
				}
				k := strings.ToLower(strings.TrimSpace(title)) + "|" + due + "|" + cat
				byKey[k] = id
			}
		}
		rows.Close()
	}

	now := time.Now().UnixMilli()
	for _, t := range tasks {
		t.Title = strings.TrimSpace(t.Title)
		if t.Title == "" {
			res.Skipped++
			continue
		}
		t.Priority = normalizePriority(t.Priority)
		t.Subtasks = normalizeSubtasks(t.Subtasks)
		t.Tags = normalizeTags(t.Tags)
		subJSON, _ := json.Marshal(t.Subtasks)
		tagsJSON, _ := json.Marshal(t.Tags)

		var existingID int64
		if t.ExternalID != "" {
			existingID = byExt[t.ExternalID]
		}
		k := strings.ToLower(t.Title) + "|" + t.DueDate + "|" + t.Category
		if existingID == 0 {
			existingID = byKey[k]
		}

		completedAt := t.CompletedAt
		if t.IsDone && completedAt <= 0 {
			completedAt = now
		}

		if existingID > 0 {
			if mode == "skip" {
				res.Skipped++
				continue
			}
			_, err := tx.Exec(`
				UPDATE todo_tasks SET
					category = ?, title = ?, description = ?, subtasks = ?, due_date = ?,
					reminder_time = ?, priority = ?, tags = ?, is_done = ?, completed_at = ?, updated_at = ?
				WHERE id = ?
			`,
				t.Category, t.Title, t.Description, string(subJSON), t.DueDate,
				t.ReminderTime, t.Priority, string(tagsJSON), boolToInt(t.IsDone), completedAt, now, existingID,
			)
			if err != nil {
				return res, err
			}
			res.Updated++
			continue
		}

		createdAt := t.CreatedAt
		if createdAt <= 0 {
			createdAt = now
		}
		r, err := tx.Exec(`
			INSERT INTO todo_tasks (
				external_id, category, title, description, subtasks, due_date, reminder_time,
				priority, tags, is_done, completed_at, source, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`,
			t.ExternalID, t.Category, t.Title, t.Description, string(subJSON), t.DueDate,
			t.ReminderTime, t.Priority, string(tagsJSON), boolToInt(t.IsDone), completedAt,
			t.Source, createdAt, now,
		)
		if err != nil {
			return res, err
		}
		newID, _ := r.LastInsertId()
		if t.ExternalID != "" {
			byExt[t.ExternalID] = newID
		}
		byKey[k] = newID
		res.Inserted++
	}

	if err := tx.Commit(); err != nil {
		return res, err
	}
	return res, nil
}
