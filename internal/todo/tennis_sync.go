package todo

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	tennisSyncSource         = "tennis_sync"
	tennisExternalIDPrefix   = "tennis_appt_"
	defaultTennisDurationMin = 60
)

var tennisSyncMu sync.Mutex

type tennisApptRow struct {
	ID              int64
	Timestamp       int64
	DurationMinutes int
	CourtCustom     string
	CourtName       string
	CourtLocation   string
	Partner         string
	MatchType       string
	AppointType     string
	Fee             float64
	Notes           string
	IsCancelled     int
}

func parseTennisTime(ts int64) time.Time {
	if ts > 1_000_000_000_000 {
		return time.UnixMilli(ts).In(time.Local)
	}
	return time.Unix(ts, 0).In(time.Local)
}

func formatTennisFee(fee float64) string {
	if fee <= 0 {
		return ""
	}
	if math.Abs(fee-math.Round(fee)) < 0.005 {
		return fmt.Sprintf("¥%.0f", fee)
	}
	return fmt.Sprintf("¥%.2f", fee)
}

func buildTennisTodoFields(r tennisApptRow) (title, desc, dueDate, reminder string, tags []string, startAt, endAt time.Time) {
	startAt = parseTennisTime(r.Timestamp)
	dur := r.DurationMinutes
	if dur <= 0 {
		dur = defaultTennisDurationMin
	}
	endAt = startAt.Add(time.Duration(dur) * time.Minute)

	dueDate = startAt.Format("2006-01-02")
	reminder = startAt.Format("15:04")

	appointType := strings.TrimSpace(r.AppointType)
	if appointType == "" {
		appointType = "约球"
	}
	partner := strings.TrimSpace(r.Partner)
	venue := strings.TrimSpace(r.CourtCustom)
	if venue == "" {
		venue = strings.TrimSpace(r.CourtName)
	}

	// 标题：🎾 约球 · Hui Liu @ 伟劲
	var tb strings.Builder
	tb.WriteString("🎾 ")
	tb.WriteString(appointType)
	if partner != "" {
		tb.WriteString(" · ")
		tb.WriteString(partner)
	}
	if venue != "" {
		tb.WriteString(" @ ")
		tb.WriteString(venue)
	}
	title = tb.String()

	// 描述：时间段、时长、赛制、费用、地点与备注
	parts := []string{fmt.Sprintf("%s-%s（%d分钟）", startAt.Format("15:04"), endAt.Format("15:04"), dur)}
	if mt := strings.TrimSpace(r.MatchType); mt != "" {
		parts = append(parts, mt)
	}
	if feeStr := formatTennisFee(r.Fee); feeStr != "" {
		if appointType == "陪练" {
			parts = append(parts, "陪练费 "+feeStr)
		} else {
			parts = append(parts, "场地费 "+feeStr)
		}
	}
	if loc := strings.TrimSpace(r.CourtLocation); loc != "" && loc != venue {
		parts = append(parts, loc)
	}
	desc = strings.Join(parts, " · ")
	if notes := strings.TrimSpace(r.Notes); notes != "" {
		desc += "\n" + notes
	}

	rawTags := []string{"约球计划", appointType}
	if mt := strings.TrimSpace(r.MatchType); mt != "" {
		rawTags = append(rawTags, mt)
	}
	tags = normalizeTags(rawTags)
	return
}

func queryTennisRowByID(tennisDB *sql.DB, id int64) (*tennisApptRow, error) {
	row := tennisDB.QueryRow(`
		SELECT r.id, r.timestamp, COALESCE(r.duration_minutes, 0),
		       COALESCE(r.court_name_custom, ''), COALESCE(c.name, ''), COALESCE(c.location, ''),
		       COALESCE(r.partner, ''), COALESCE(r.type, ''), COALESCE(r.appoint_type, '约球'),
		       COALESCE(r.fee, 0), COALESCE(r.notes, ''), COALESCE(r.is_cancelled, 0)
		FROM tennis_records r
		LEFT JOIN courts c ON r.court_id = c.id
		WHERE r.id = ?
	`, id)
	var r tennisApptRow
	err := row.Scan(
		&r.ID, &r.Timestamp, &r.DurationMinutes,
		&r.CourtCustom, &r.CourtName, &r.CourtLocation,
		&r.Partner, &r.MatchType, &r.AppointType,
		&r.Fee, &r.Notes, &r.IsCancelled,
	)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &r, nil
}

// syncTennisAppointments 将 tennislog.db 中未来的网球约球/陪练计划自动同步到 todo_tasks：
//   - 新增：尚未结束且未取消的约球记录自动生成分类为「网球」的待办（含日期与开始时间）
//   - 更新：原约球时间、球场、球友、备注变化时自动同步更新对应待办
//   - 取消/删除：原约球取消或删除时自动移除对应待办
//   - 结束自动完成：已过结束时间的同步待办自动标记为已完成，避免误报逾期
//   - 尊重手动删除：用户在待办里手动删除过的同步项记入 todo_dismissed_external，不再重复写入
func syncTennisAppointments(todoDB *sql.DB, tennisDB *sql.DB) {
	syncTennisAppointmentsAt(todoDB, tennisDB, time.Now().In(time.Local))
}

func syncTennisAppointmentsAt(todoDB *sql.DB, tennisDB *sql.DB, now time.Time) {
	if todoDB == nil || tennisDB == nil {
		return
	}
	tennisSyncMu.Lock()
	defer tennisSyncMu.Unlock()

	// 1. 加载已被用户手动删除忽略的 external_id
	dismissed := map[string]bool{}
	if dRows, err := todoDB.Query(`SELECT external_id FROM todo_dismissed_external`); err == nil {
		for dRows.Next() {
			var ext string
			if dRows.Scan(&ext) == nil && ext != "" {
				dismissed[ext] = true
			}
		}
		dRows.Close()
	}

	// 2. 加载当前 todo_tasks 中所有已同步的网球约球待办
	existingByExt := map[string]Task{}
	if eRows, err := todoDB.Query(`SELECT `+taskCols+` FROM todo_tasks WHERE source = ? AND external_id LIKE ?`,
		tennisSyncSource, tennisExternalIDPrefix+"%"); err == nil {
		for eRows.Next() {
			if t, err := scanTask(eRows); err == nil && t.ExternalID != "" {
				existingByExt[t.ExternalID] = t
			}
		}
		eRows.Close()
	}

	// 3. 查询近期及未来的网球记录（从 24 小时前起，兼容跨午夜和正在进行的场次）
	cutoffMs := now.Add(-24 * time.Hour).UnixMilli()
	tRows, err := tennisDB.Query(`
		SELECT r.id, r.timestamp, COALESCE(r.duration_minutes, 0),
		       COALESCE(r.court_name_custom, ''), COALESCE(c.name, ''), COALESCE(c.location, ''),
		       COALESCE(r.partner, ''), COALESCE(r.type, ''), COALESCE(r.appoint_type, '约球'),
		       COALESCE(r.fee, 0), COALESCE(r.notes, ''), COALESCE(r.is_cancelled, 0)
		FROM tennis_records r
		LEFT JOIN courts c ON r.court_id = c.id
		WHERE r.timestamp >= ?
		ORDER BY r.timestamp ASC
	`, cutoffMs)
	if err != nil {
		// tennis_records 表尚未初始化时静默跳过，不阻断待办功能
		return
	}
	defer tRows.Close()

	seenExt := map[string]bool{}
	nowMs := now.UnixMilli()

	syncOne := func(r tennisApptRow) {
		extID := fmt.Sprintf("%s%d", tennisExternalIDPrefix, r.ID)
		seenExt[extID] = true
		existing, hasExisting := existingByExt[extID]

		// 已取消：若已同步则移除
		if r.IsCancelled != 0 {
			if hasExisting {
				_, _ = todoDB.Exec(`DELETE FROM todo_tasks WHERE id = ?`, existing.ID)
			}
			return
		}

		title, desc, dueDate, reminder, tags, _, endAt := buildTennisTodoFields(r)
		tagsJSON, _ := json.Marshal(tags)

		if !hasExisting {
			// 仅为尚未结束的新约球计划创建待办，不把历史已结束场次灌入待办
			if !endAt.After(now) || dismissed[extID] {
				return
			}
			_, _ = todoDB.Exec(`
				INSERT INTO todo_tasks (
					external_id, category, title, description, subtasks, due_date, reminder_time,
					priority, tags, is_done, completed_at, source, created_at, updated_at
				) VALUES (?, '网球', ?, ?, '[]', ?, ?, 2, ?, 0, 0, ?, ?, ?)
			`,
				extID, title, desc, dueDate, reminder, string(tagsJSON),
				tennisSyncSource, nowMs, nowMs,
			)
			return
		}

		// 已存在：检查是否需要更新内容或自动完结
		nextDone := existing.IsDone
		nextCompletedAt := existing.CompletedAt
		if !endAt.After(now) && !existing.IsDone {
			nextDone = true
			nextCompletedAt = endAt.UnixMilli()
		} else if endAt.After(now) && existing.IsDone && (existing.DueDate != dueDate || existing.ReminderTime != reminder) {
			// 如果约球被改期到了新的未来时间，恢复为待办
			nextDone = false
			nextCompletedAt = 0
		}

		oldTagsJSON, _ := json.Marshal(existing.Tags)
		changed := existing.Title != title ||
			existing.Description != desc ||
			existing.DueDate != dueDate ||
			existing.ReminderTime != reminder ||
			string(oldTagsJSON) != string(tagsJSON) ||
			existing.IsDone != nextDone ||
			existing.CompletedAt != nextCompletedAt

		if changed {
			_, _ = todoDB.Exec(`
				UPDATE todo_tasks SET
					category = '网球', title = ?, description = ?, due_date = ?, reminder_time = ?,
					tags = ?, is_done = ?, completed_at = ?, updated_at = ?
				WHERE id = ?
			`,
				title, desc, dueDate, reminder, string(tagsJSON),
				boolToInt(nextDone), nextCompletedAt, nowMs, existing.ID,
			)
		}
	}

	for tRows.Next() {
		var r tennisApptRow
		if err := tRows.Scan(
			&r.ID, &r.Timestamp, &r.DurationMinutes,
			&r.CourtCustom, &r.CourtName, &r.CourtLocation,
			&r.Partner, &r.MatchType, &r.AppointType,
			&r.Fee, &r.Notes, &r.IsCancelled,
		); err == nil {
			syncOne(r)
		}
	}

	// 4. 补检已存在但不在近 24 小时查询窗口内的旧同步待办（例如已过期的未完成待办，或被改期/删除的记录）
	for extID, existing := range existingByExt {
		if seenExt[extID] {
			continue
		}
		idStr := strings.TrimPrefix(extID, tennisExternalIDPrefix)
		tid, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil || tid <= 0 {
			continue
		}
		row, err := queryTennisRowByID(tennisDB, tid)
		if err != nil {
			continue
		}
		if row == nil || row.IsCancelled != 0 {
			_, _ = todoDB.Exec(`DELETE FROM todo_tasks WHERE id = ?`, existing.ID)
			continue
		}
		syncOne(*row)
	}
}
