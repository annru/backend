package main

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

const (
	serverName    = "life-system-mcp"
	serverVersion = "1.0.0"
	maxRowsHard   = 500
	defaultRows   = 100
	maxCellChars  = 2000
)

// moduleSpec 定义允许访问的白名单模块。
// 安全原则：硬编码白名单，严格排除 storage/aaa/aaa.db（加密账单模块）。
type moduleSpec struct {
	Key         string
	DBFile      string
	Description string
}

var whitelistedModules = []moduleSpec{
	{Key: "diet", DBFile: "healthydietlog.db", Description: "饮食日志与病历健康档案 (diet_records, shops, diet_recipes, patients, medical_records, emr_ai_reports)"},
	{Key: "tennis", DBFile: "tennislog.db", Description: "网球日志与出行票务 (tennis_records, courts, partners, stringing_records, tickets, tennis_videos, ai_reports)"},
	{Key: "diary", DBFile: "diary.db", Description: "我的日记 (diaries, diary_tags)"},
	{Key: "relation", DBFile: "relations.db", Description: "人际关系与互动记录 (relation_people, relation_interactions)"},
	{Key: "library", DBFile: "library.db", Description: "阅读与影音 (library_items)"},
	{Key: "todo", DBFile: "todo.db", Description: "计划与待办 (todo_tasks)"},
	{Key: "finance", DBFile: "finance.db", Description: "月度收支统计 (finance_monthly)"},
	{Key: "mumu", DBFile: "mumu.db", Description: "木木记账分析快照 (mumu_records, mumu_assets)"},
	{Key: "review", DBFile: "review.db", Description: "年度复盘与快照 (annual_reviews, annual_review_history)"},
	{Key: "topic", DBFile: "topics.db", Description: "专题管理 (topics, topic_items)"},
}

var moduleIndex = func() map[string]moduleSpec {
	m := make(map[string]moduleSpec, len(whitelistedModules))
	for _, spec := range whitelistedModules {
		m[spec.Key] = spec
	}
	return m
}()

type lifeServer struct {
	storageRoot string
}

func resolveStorageRoot(flagVal string) string {
	if s := strings.TrimSpace(flagVal); s != "" {
		if abs, err := filepath.Abs(s); err == nil {
			return abs
		}
		return s
	}
	if s := strings.TrimSpace(os.Getenv("LIFEMCP_STORAGE_ROOT")); s != "" {
		if abs, err := filepath.Abs(s); err == nil {
			return abs
		}
		return s
	}
	if exe, err := os.Executable(); err == nil {
		cand := filepath.Join(filepath.Dir(exe), "storage")
		if info, err := os.Stat(cand); err == nil && info.IsDir() {
			return cand
		}
	}
	if cwd, err := os.Getwd(); err == nil {
		cand := filepath.Join(cwd, "storage")
		if info, err := os.Stat(cand); err == nil && info.IsDir() {
			return cand
		}
	}
	return "storage"
}

func (s *lifeServer) openReadOnly(module string) (*sql.DB, moduleSpec, error) {
	key := strings.ToLower(strings.TrimSpace(module))
	if key == "aaa" || strings.Contains(key, "aaa") {
		return nil, moduleSpec{}, errors.New("access denied: module is excluded by privacy policy")
	}
	spec, ok := moduleIndex[key]
	if !ok {
		return nil, moduleSpec{}, fmt.Errorf("unknown or non-whitelisted module %q (allowed: diet, tennis, diary, relation, library, todo, finance, mumu, review, topic)", module)
	}
	dbPath := filepath.Join(s.storageRoot, spec.DBFile)
	info, err := os.Stat(dbPath)
	if err != nil {
		return nil, spec, fmt.Errorf("database file for module %q not found at %s", key, dbPath)
	}
	if info.Size() == 0 {
		return nil, spec, fmt.Errorf("database file for module %q is empty", key)
	}
	// 使用 SQLite 只读 URI + query_only PRAGMA 双重锁死只读权限
	slashed := filepath.ToSlash(dbPath)
	if !strings.HasPrefix(slashed, "/") {
		slashed = "/" + slashed
	}
	u := url.URL{
		Scheme: "file",
		Path:   slashed,
	}
	q := u.Query()
	q.Set("mode", "ro")
	q.Add("_pragma", "query_only(ON)")
	q.Add("_pragma", "busy_timeout(3000)")
	u.RawQuery = q.Encode()

	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return nil, spec, fmt.Errorf("open %s readonly: %w", key, err)
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec("PRAGMA query_only = ON"); err != nil {
		db.Close()
		return nil, spec, fmt.Errorf("enforce query_only on %s: %w", key, err)
	}
	return db, spec, nil
}

// ---------- SQL 只读校验 ----------

var (
	reLineComment  = regexp.MustCompile(`(?m)--[^\n]*$`)
	reBlockComment = regexp.MustCompile(`(?s)/\*.*?\*/`)
	reForbiddenSQL = regexp.MustCompile(`(?i)\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|LOAD_EXTENSION)\b`)
)

func validateReadOnlySQL(raw string) (string, error) {
	cleaned := strings.TrimSpace(raw)
	if cleaned == "" {
		return "", errors.New("sql query is empty")
	}
	noComments := reBlockComment.ReplaceAllString(cleaned, " ")
	noComments = reLineComment.ReplaceAllString(noComments, " ")
	noComments = strings.TrimSpace(noComments)
	noComments = strings.TrimRight(noComments, "; \t\r\n")
	if noComments == "" {
		return "", errors.New("sql query is empty after removing comments")
	}
	// 禁止多语句（粗粒度检测分号，忽略单引号内字符串字面量）
	if hasUnquotedSemicolon(noComments) {
		return "", errors.New("multiple SQL statements are not allowed")
	}
	upper := strings.ToUpper(noComments)
	if !strings.HasPrefix(upper, "SELECT ") && !strings.HasPrefix(upper, "SELECT\n") && !strings.HasPrefix(upper, "SELECT\t") &&
		!strings.HasPrefix(upper, "WITH ") && !strings.HasPrefix(upper, "WITH\n") && !strings.HasPrefix(upper, "WITH\t") {
		return "", errors.New("only SELECT / WITH read-only queries are allowed")
	}
	// 去掉字符串字面量后再检查危险关键字
	strippedLiterals := stripSingleQuotedStrings(noComments)
	if m := reForbiddenSQL.FindString(strippedLiterals); m != "" {
		return "", fmt.Errorf("forbidden SQL keyword %q in read-only mode", strings.ToUpper(m))
	}
	return noComments, nil
}

func hasUnquotedSemicolon(s string) bool {
	inSingle := false
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c == '\'' {
			if inSingle && i+1 < len(s) && s[i+1] == '\'' {
				i++
				continue
			}
			inSingle = !inSingle
		} else if c == ';' && !inSingle {
			return true
		}
	}
	return false
}

func stripSingleQuotedStrings(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	inSingle := false
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c == '\'' {
			if inSingle && i+1 < len(s) && s[i+1] == '\'' {
				i++
				continue
			}
			inSingle = !inSingle
			b.WriteByte(' ')
			continue
		}
		if !inSingle {
			b.WriteByte(c)
		}
	}
	return b.String()
}

func runQueryRows(ctx context.Context, db *sql.DB, query string, maxRows int, args ...any) ([]string, []map[string]any, bool, error) {
	if maxRows <= 0 {
		maxRows = defaultRows
	}
	if maxRows > maxRowsHard {
		maxRows = maxRowsHard
	}
	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, nil, false, err
	}
	defer rows.Close()

	cols, err := rows.Columns()
	if err != nil {
		return nil, nil, false, err
	}
	result := make([]map[string]any, 0, 16)
	truncated := false
	for rows.Next() {
		if len(result) >= maxRows {
			truncated = true
			break
		}
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, nil, false, err
		}
		rowMap := make(map[string]any, len(cols))
		for i, col := range cols {
			rowMap[col] = normalizeCell(vals[i])
		}
		result = append(result, rowMap)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, false, err
	}
	return cols, result, truncated, nil
}

func normalizeCell(v any) any {
	switch x := v.(type) {
	case nil:
		return nil
	case []byte:
		return truncateStr(string(x), maxCellChars)
	case string:
		return truncateStr(x, maxCellChars)
	default:
		return x
	}
}

func truncateStr(s string, maxRunes int) string {
	r := []rune(s)
	if len(r) <= maxRunes {
		return s
	}
	return string(r[:maxRunes]) + "...(truncated)"
}

func hasTable(db *sql.DB, table string) bool {
	var name string
	err := db.QueryRow(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`, table).Scan(&name)
	return err == nil && name != ""
}

// ---------- MCP 工具实现 ----------

func (s *lifeServer) toolListModules(ctx context.Context) (any, error) {
	type tableCount struct {
		Table string `json:"table"`
		Rows  int64  `json:"rows"`
	}
	type modInfo struct {
		Module      string       `json:"module"`
		DBFile      string       `json:"db_file"`
		Description string       `json:"description"`
		Available   bool         `json:"available"`
		Tables      []tableCount `json:"tables,omitempty"`
	}
	out := make([]modInfo, 0, len(whitelistedModules))
	for _, spec := range whitelistedModules {
		mi := modInfo{
			Module:      spec.Key,
			DBFile:      spec.DBFile,
			Description: spec.Description,
		}
		db, _, err := s.openReadOnly(spec.Key)
		if err == nil {
			mi.Available = true
			rows, qerr := db.QueryContext(ctx, `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
			if qerr == nil {
				var names []string
				for rows.Next() {
					var n string
					if rows.Scan(&n) == nil {
						names = append(names, n)
					}
				}
				rows.Close()
				for _, n := range names {
					var cnt int64
					_ = db.QueryRowContext(ctx, fmt.Sprintf(`SELECT COUNT(*) FROM "%s"`, strings.ReplaceAll(n, `"`, `""`))).Scan(&cnt)
					mi.Tables = append(mi.Tables, tableCount{Table: n, Rows: cnt})
				}
			}
			db.Close()
		}
		out = append(out, mi)
	}
	return map[string]any{
		"storage_root":   s.storageRoot,
		"privacy_policy": "read-only whitelist; encrypted module 'aaa' is strictly excluded",
		"modules":        out,
	}, nil
}

func (s *lifeServer) toolDescribeSchema(ctx context.Context, args map[string]any) (any, error) {
	mod, _ := args["module"].(string)
	tableFilter, _ := args["table"].(string)
	db, spec, err := s.openReadOnly(mod)
	if err != nil {
		return nil, err
	}
	defer db.Close()

	query := `SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`
	var qargs []any
	if strings.TrimSpace(tableFilter) != "" {
		query += ` AND name = ?`
		qargs = append(qargs, strings.TrimSpace(tableFilter))
	}
	query += ` ORDER BY name`

	rows, err := db.QueryContext(ctx, query, qargs...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	type tableSchema struct {
		Name string `json:"name"`
		DDL  string `json:"ddl"`
	}
	var tables []tableSchema
	for rows.Next() {
		var name string
		var ddl sql.NullString
		if err := rows.Scan(&name, &ddl); err == nil {
			tables = append(tables, tableSchema{Name: name, DDL: ddl.String})
		}
	}
	return map[string]any{
		"module":      spec.Key,
		"description": spec.Description,
		"tables":      tables,
	}, nil
}

func (s *lifeServer) toolQueryReadOnly(ctx context.Context, args map[string]any) (any, error) {
	mod, _ := args["module"].(string)
	rawSQL, _ := args["sql"].(string)
	limit := defaultRows
	if f, ok := args["limit"].(float64); ok && f > 0 {
		limit = int(f)
	}
	if limit > maxRowsHard {
		limit = maxRowsHard
	}

	cleanedSQL, err := validateReadOnlySQL(rawSQL)
	if err != nil {
		return nil, err
	}
	db, spec, err := s.openReadOnly(mod)
	if err != nil {
		return nil, err
	}
	defer db.Close()

	qctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	cols, rows, truncated, err := runQueryRows(qctx, db, cleanedSQL, limit)
	if err != nil {
		return nil, fmt.Errorf("query error on %s: %w", spec.Key, err)
	}
	return map[string]any{
		"module":    spec.Key,
		"columns":   cols,
		"row_count": len(rows),
		"truncated": truncated,
		"rows":      rows,
	}, nil
}

func (s *lifeServer) toolSearchLife(ctx context.Context, args map[string]any) (any, error) {
	keyword, _ := args["keyword"].(string)
	keyword = strings.TrimSpace(keyword)
	if keyword == "" {
		return nil, errors.New("keyword is required")
	}
	limitPerMod := 10
	if f, ok := args["limit_per_module"].(float64); ok && f > 0 {
		limitPerMod = int(f)
		if limitPerMod > 50 {
			limitPerMod = 50
		}
	}
	like := "%" + keyword + "%"
	results := map[string]any{}

	// 1. diary
	if db, _, err := s.openReadOnly("diary"); err == nil {
		if hasTable(db, "diaries") {
			_, rows, _, qerr := runQueryRows(ctx, db,
				`SELECT id, diary_date, title, mood, location, tags, substr(content, 1, 300) AS snippet
				 FROM diaries
				 WHERE title LIKE ? OR content LIKE ? OR tags LIKE ? OR location LIKE ?
				 ORDER BY diary_date DESC LIMIT ?`,
				limitPerMod, like, like, like, like, limitPerMod)
			if qerr == nil && len(rows) > 0 {
				results["diary"] = rows
			}
		}
		db.Close()
	}

	// 2. tennis + trip
	if db, _, err := s.openReadOnly("tennis"); err == nil {
		if hasTable(db, "tennis_records") {
			_, rows, _, qerr := runQueryRows(ctx, db,
				`SELECT r.id, datetime(r.timestamp/1000, 'unixepoch', 'localtime') AS time,
				        r.appoint_type, r.partner, COALESCE(NULLIF(r.court_name_custom,''), c.name, '') AS court,
				        r.duration_minutes, r.fee, r.transportation_mode, r.transportation_fee, r.score,
				        substr(r.notes, 1, 200) AS notes
				 FROM tennis_records r
				 LEFT JOIN courts c ON c.id = r.court_id
				 WHERE r.partner LIKE ? OR r.opponent_name LIKE ? OR r.notes LIKE ? OR r.court_name_custom LIKE ? OR c.name LIKE ? OR r.transportation_mode LIKE ?
				 ORDER BY r.timestamp DESC LIMIT ?`,
				limitPerMod, like, like, like, like, like, like, limitPerMod)
			if qerr == nil && len(rows) > 0 {
				results["tennis"] = rows
			}
		}
		if hasTable(db, "tickets") {
			_, rows, _, qerr := runQueryRows(ctx, db,
				`SELECT id, type, travel_date, from_name, to_name, number, price, passenger_name, substr(note, 1, 200) AS note
				 FROM tickets
				 WHERE from_name LIKE ? OR to_name LIKE ? OR number LIKE ? OR passenger_name LIKE ? OR note LIKE ?
				 ORDER BY travel_date DESC LIMIT ?`,
				limitPerMod, like, like, like, like, like, limitPerMod)
			if qerr == nil && len(rows) > 0 {
				results["trip_tickets"] = rows
			}
		}
		db.Close()
	}

	// 3. relation
	if db, _, err := s.openReadOnly("relation"); err == nil {
		if hasTable(db, "relation_people") {
			_, rows, _, qerr := runQueryRows(ctx, db,
				`SELECT id, name, nickname, category, company, role, intimacy, substr(notes, 1, 250) AS notes
				 FROM relation_people
				 WHERE name LIKE ? OR nickname LIKE ? OR company LIKE ? OR role LIKE ? OR notes LIKE ?
				 ORDER BY intimacy DESC LIMIT ?`,
				limitPerMod, like, like, like, like, like, limitPerMod)
			if qerr == nil && len(rows) > 0 {
				results["relation_people"] = rows
			}
		}
		if hasTable(db, "relation_interactions") {
			_, rows, _, qerr := runQueryRows(ctx, db,
				`SELECT i.id, p.name AS person, i.event_date, i.kind, i.title, i.location, substr(i.content, 1, 250) AS content
				 FROM relation_interactions i
				 LEFT JOIN relation_people p ON p.id = i.person_id
				 WHERE i.title LIKE ? OR i.content LIKE ? OR i.location LIKE ? OR p.name LIKE ?
				 ORDER BY i.event_date DESC LIMIT ?`,
				limitPerMod, like, like, like, like, limitPerMod)
			if qerr == nil && len(rows) > 0 {
				results["relation_interactions"] = rows
			}
		}
		db.Close()
	}

	// 4. diet + emr
	if db, _, err := s.openReadOnly("diet"); err == nil {
		if hasTable(db, "diet_records") {
			_, rows, _, qerr := runQueryRows(ctx, db,
				`SELECT id, datetime(timestamp/1000, 'unixepoch', 'localtime') AS time, meal_type, title, shop_name, tags, substr(notes, 1, 200) AS notes
				 FROM diet_records
				 WHERE title LIKE ? OR shop_name LIKE ? OR tags LIKE ? OR description LIKE ? OR notes LIKE ?
				 ORDER BY timestamp DESC LIMIT ?`,
				limitPerMod, like, like, like, like, like, limitPerMod)
			if qerr == nil && len(rows) > 0 {
				results["diet"] = rows
			}
		}
		if hasTable(db, "medical_records") {
			_, rows, _, qerr := runQueryRows(ctx, db,
				`SELECT id, datetime(date/1000, 'unixepoch', 'localtime') AS visit_date, title, hospital_name, department, symptoms
				 FROM medical_records
				 WHERE title LIKE ? OR hospital_name LIKE ? OR department LIKE ? OR symptoms LIKE ?
				 ORDER BY date DESC LIMIT ?`,
				limitPerMod, like, like, like, like, limitPerMod)
			if qerr == nil && len(rows) > 0 {
				results["emr"] = rows
			}
		}
		db.Close()
	}

	// 5. library
	if db, _, err := s.openReadOnly("library"); err == nil {
		if hasTable(db, "library_items") {
			_, rows, _, qerr := runQueryRows(ctx, db,
				`SELECT id, kind, subtype, title, creator, year, status, rating, substr(review, 1, 250) AS review
				 FROM library_items
				 WHERE title LIKE ? OR original_title LIKE ? OR creator LIKE ? OR review LIKE ?
				 ORDER BY id DESC LIMIT ?`,
				limitPerMod, like, like, like, like, limitPerMod)
			if qerr == nil && len(rows) > 0 {
				results["library"] = rows
			}
		}
		db.Close()
	}

	// 6. todo
	if db, _, err := s.openReadOnly("todo"); err == nil {
		if hasTable(db, "todo_tasks") {
			_, rows, _, qerr := runQueryRows(ctx, db,
				`SELECT id, category, title, due_date, priority, is_done, substr(description, 1, 200) AS description
				 FROM todo_tasks
				 WHERE title LIKE ? OR description LIKE ? OR category LIKE ? OR tags LIKE ?
				 ORDER BY is_done ASC, id DESC LIMIT ?`,
				limitPerMod, like, like, like, like, limitPerMod)
			if qerr == nil && len(rows) > 0 {
				results["todo"] = rows
			}
		}
		db.Close()
	}

	// 7. topic
	if db, _, err := s.openReadOnly("topic"); err == nil {
		if hasTable(db, "topics") {
			_, rows, _, qerr := runQueryRows(ctx, db,
				`SELECT id, name, description FROM topics WHERE name LIKE ? OR description LIKE ? LIMIT ?`,
				limitPerMod, like, like, limitPerMod)
			if qerr == nil && len(rows) > 0 {
				results["topics"] = rows
			}
		}
		db.Close()
	}

	return map[string]any{
		"keyword": keyword,
		"matches": results,
	}, nil
}

func (s *lifeServer) toolPersonBrief(ctx context.Context, args map[string]any) (any, error) {
	name, _ := args["name"].(string)
	name = strings.TrimSpace(name)
	if name == "" {
		return nil, errors.New("name is required")
	}
	like := "%" + name + "%"
	brief := map[string]any{"name": name}

	// 1. 人际关系档案与互动
	if db, _, err := s.openReadOnly("relation"); err == nil {
		if hasTable(db, "relation_people") {
			_, people, _, qerr := runQueryRows(ctx, db,
				`SELECT * FROM relation_people WHERE name LIKE ? OR nickname LIKE ? ORDER BY intimacy DESC LIMIT 10`,
				10, like, like)
			if qerr == nil && len(people) > 0 {
				brief["relation_profiles"] = people
				if hasTable(db, "relation_interactions") {
					_, inters, _, ierr := runQueryRows(ctx, db,
						`SELECT i.event_date, i.kind, i.title, i.location, i.intimacy_delta, i.gift_note, substr(i.content, 1, 300) AS content
						 FROM relation_interactions i
						 JOIN relation_people p ON p.id = i.person_id
						 WHERE p.name LIKE ? OR p.nickname LIKE ?
						 ORDER BY i.event_date DESC LIMIT 20`,
						20, like, like)
					if ierr == nil {
						brief["relation_interactions"] = inters
					}
				}
			}
		}
		db.Close()
	}

	// 2. 网球搭档与约球记录
	if db, _, err := s.openReadOnly("tennis"); err == nil {
		if hasTable(db, "partners") {
			_, pRows, _, qerr := runQueryRows(ctx, db,
				`SELECT * FROM partners WHERE name LIKE ? LIMIT 5`, 5, like)
			if qerr == nil && len(pRows) > 0 {
				brief["tennis_partner_profiles"] = pRows
			}
		}
		if hasTable(db, "tennis_records") {
			var count int64
			var totalMins int64
			var totalFee float64
			_ = db.QueryRowContext(ctx,
				`SELECT COUNT(*), COALESCE(SUM(duration_minutes),0), COALESCE(SUM(fee),0)
				 FROM tennis_records
				 WHERE is_cancelled = 0 AND (partner LIKE ? OR opponent_name LIKE ?)`,
				like, like).Scan(&count, &totalMins, &totalFee)
			_, recent, _, qerr := runQueryRows(ctx, db,
				`SELECT datetime(r.timestamp/1000, 'unixepoch', 'localtime') AS time,
				        r.appoint_type, r.partner, COALESCE(NULLIF(r.court_name_custom,''), c.name, '') AS court,
				        r.duration_minutes, r.fee, r.score, substr(r.notes, 1, 200) AS notes
				 FROM tennis_records r
				 LEFT JOIN courts c ON c.id = r.court_id
				 WHERE r.is_cancelled = 0 AND (r.partner LIKE ? OR r.opponent_name LIKE ?)
				 ORDER BY r.timestamp DESC LIMIT 15`,
				15, like, like)
			if qerr == nil && (count > 0 || len(recent) > 0) {
				brief["tennis_summary"] = map[string]any{
					"valid_sessions": count,
					"total_minutes":  totalMins,
					"total_fee":      totalFee,
					"recent_records": recent,
				}
			}
		}
		db.Close()
	}

	// 3. 日记中提到
	if db, _, err := s.openReadOnly("diary"); err == nil {
		if hasTable(db, "diaries") {
			_, rows, _, qerr := runQueryRows(ctx, db,
				`SELECT diary_date, title, mood, location, substr(content, 1, 300) AS snippet
				 FROM diaries
				 WHERE title LIKE ? OR content LIKE ?
				 ORDER BY diary_date DESC LIMIT 15`,
				15, like, like)
			if qerr == nil && len(rows) > 0 {
				brief["diary_mentions"] = rows
			}
		}
		db.Close()
	}

	// 4. 待办中提到
	if db, _, err := s.openReadOnly("todo"); err == nil {
		if hasTable(db, "todo_tasks") {
			_, rows, _, qerr := runQueryRows(ctx, db,
				`SELECT category, title, due_date, is_done, substr(description, 1, 200) AS description
				 FROM todo_tasks
				 WHERE title LIKE ? OR description LIKE ?
				 ORDER BY is_done ASC, id DESC LIMIT 10`,
				10, like, like)
			if qerr == nil && len(rows) > 0 {
				brief["todo_mentions"] = rows
			}
		}
		db.Close()
	}

	return brief, nil
}

func (s *lifeServer) toolPeriodSummary(ctx context.Context, args map[string]any) (any, error) {
	now := time.Now()
	endStr, _ := args["end_date"].(string)
	startStr, _ := args["start_date"].(string)
	if strings.TrimSpace(endStr) == "" {
		endStr = now.Format("2006-01-02")
	}
	endTime, err := time.ParseInLocation("2006-01-02", strings.TrimSpace(endStr), time.Local)
	if err != nil {
		return nil, fmt.Errorf("invalid end_date %q (expected YYYY-MM-DD)", endStr)
	}
	if strings.TrimSpace(startStr) == "" {
		startStr = endTime.AddDate(0, 0, -29).Format("2006-01-02")
	}
	startTime, err := time.ParseInLocation("2006-01-02", strings.TrimSpace(startStr), time.Local)
	if err != nil {
		return nil, fmt.Errorf("invalid start_date %q (expected YYYY-MM-DD)", startStr)
	}
	startMs := startTime.UnixMilli()
	endMs := endTime.AddDate(0, 0, 1).UnixMilli() - 1

	summary := map[string]any{
		"start_date": startStr,
		"end_date":   endStr,
	}

	// 1. Tennis + Trip
	if db, _, err := s.openReadOnly("tennis"); err == nil {
		if hasTable(db, "tennis_records") {
			var total, appointCnt, sparCnt, mins int64
			var feeSum, transSum float64
			_ = db.QueryRowContext(ctx,
				`SELECT COUNT(*),
				        COALESCE(SUM(CASE WHEN appoint_type='约球' THEN 1 ELSE 0 END), 0),
				        COALESCE(SUM(CASE WHEN appoint_type='陪练' THEN 1 ELSE 0 END), 0),
				        COALESCE(SUM(duration_minutes), 0),
				        COALESCE(SUM(CASE WHEN discount_percentage > 0 AND discount_percentage < 100 THEN fee * discount_percentage / 100.0 ELSE fee END), 0),
				        COALESCE(SUM(transportation_fee), 0)
				 FROM tennis_records
				 WHERE is_cancelled = 0 AND timestamp BETWEEN ? AND ?`,
				startMs, endMs).Scan(&total, &appointCnt, &sparCnt, &mins, &feeSum, &transSum)
			_, topPartners, _, _ := runQueryRows(ctx, db,
				`SELECT partner, COUNT(*) AS sessions FROM tennis_records
				 WHERE is_cancelled = 0 AND partner != '' AND timestamp BETWEEN ? AND ?
				 GROUP BY partner ORDER BY sessions DESC LIMIT 8`,
				8, startMs, endMs)
			summary["tennis"] = map[string]any{
				"valid_sessions":     total,
				"appoint_sessions":   appointCnt,
				"sparring_sessions":  sparCnt,
				"total_minutes":      mins,
				"court_fee_total":    feeSum,
				"transport_fee_sum":  transSum,
				"top_partners":       topPartners,
			}
		}
		if hasTable(db, "tickets") {
			var cnt int64
			var km, price float64
			_ = db.QueryRowContext(ctx,
				`SELECT COUNT(*), COALESCE(SUM(distance_km),0), COALESCE(SUM(price),0)
				 FROM tickets
				 WHERE refund_fee_percent IS NULL AND travel_date BETWEEN ? AND ?`,
				startStr, endStr).Scan(&cnt, &km, &price)
			summary["trip"] = map[string]any{
				"ticket_count": cnt,
				"distance_km":  km,
				"price_sum":    price,
			}
		}
		db.Close()
	}

	// 2. Diet + EMR
	if db, _, err := s.openReadOnly("diet"); err == nil {
		if hasTable(db, "diet_records") {
			var cnt int64
			_ = db.QueryRowContext(ctx,
				`SELECT COUNT(*) FROM diet_records WHERE timestamp BETWEEN ? AND ?`,
				startMs, endMs).Scan(&cnt)
			_, byMeal, _, _ := runQueryRows(ctx, db,
				`SELECT meal_type, COUNT(*) AS count FROM diet_records
				 WHERE timestamp BETWEEN ? AND ? GROUP BY meal_type ORDER BY count DESC`,
				10, startMs, endMs)
			summary["diet"] = map[string]any{
				"record_count": cnt,
				"by_meal_type": byMeal,
			}
		}
		if hasTable(db, "medical_records") {
			var cnt int64
			var cost float64
			_ = db.QueryRowContext(ctx,
				`SELECT COUNT(*), COALESCE(SUM(total_cost), 0) FROM medical_records WHERE date BETWEEN ? AND ?`,
				startMs, endMs).Scan(&cnt, &cost)
			if cnt > 0 {
				summary["emr"] = map[string]any{"visit_count": cnt, "total_cost": cost}
			}
		}
		db.Close()
	}

	// 3. Diary
	if db, _, err := s.openReadOnly("diary"); err == nil {
		if hasTable(db, "diaries") {
			var cnt int64
			_ = db.QueryRowContext(ctx,
				`SELECT COUNT(*) FROM diaries WHERE diary_date BETWEEN ? AND ?`,
				startStr, endStr).Scan(&cnt)
			_, moods, _, _ := runQueryRows(ctx, db,
				`SELECT mood, COUNT(*) AS count FROM diaries
				 WHERE diary_date BETWEEN ? AND ? AND mood != '' GROUP BY mood ORDER BY count DESC`,
				10, startStr, endStr)
			_, recent, _, _ := runQueryRows(ctx, db,
				`SELECT diary_date, title, mood, substr(content, 1, 120) AS snippet
				 FROM diaries WHERE diary_date BETWEEN ? AND ? ORDER BY diary_date DESC LIMIT 10`,
				10, startStr, endStr)
			summary["diary"] = map[string]any{
				"entry_count":   cnt,
				"moods":         moods,
				"recent_titles": recent,
			}
		}
		db.Close()
	}

	// 4. Todo
	if db, _, err := s.openReadOnly("todo"); err == nil {
		if hasTable(db, "todo_tasks") {
			var pending, doneInPeriod, overdue int64
			_ = db.QueryRowContext(ctx, `SELECT COUNT(*) FROM todo_tasks WHERE is_done = 0`).Scan(&pending)
			_ = db.QueryRowContext(ctx, `SELECT COUNT(*) FROM todo_tasks WHERE is_done = 1 AND completed_at BETWEEN ? AND ?`, startMs, endMs).Scan(&doneInPeriod)
			_ = db.QueryRowContext(ctx, `SELECT COUNT(*) FROM todo_tasks WHERE is_done = 0 AND due_date != '' AND due_date < ?`, endStr).Scan(&overdue)
			summary["todo"] = map[string]any{
				"pending_total":       pending,
				"completed_in_period": doneInPeriod,
				"overdue_pending":     overdue,
			}
		}
		db.Close()
	}

	// 5. Mumu spending (if available)
	if db, _, err := s.openReadOnly("mumu"); err == nil {
		if hasTable(db, "mumu_records") {
			var expSum, incSum float64
			var cnt int64
			_ = db.QueryRowContext(ctx,
				`SELECT COUNT(*),
				        COALESCE(SUM(CASE WHEN income = 2 THEN amount ELSE 0 END), 0),
				        COALESCE(SUM(CASE WHEN income = 1 THEN amount ELSE 0 END), 0)
				 FROM mumu_records WHERE date_str BETWEEN ? AND ?`,
				startStr, endStr).Scan(&cnt, &expSum, &incSum)
			if cnt > 0 {
				summary["mumu"] = map[string]any{
					"record_count": cnt,
					"expense_sum":  expSum,
					"income_sum":   incSum,
				}
			}
		}
		db.Close()
	}

	return summary, nil
}

// ---------- MCP JSON-RPC 2.0 协议层 ----------

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

func toolDefinitions() []map[string]any {
	moduleEnum := make([]string, 0, len(whitelistedModules))
	for _, m := range whitelistedModules {
		moduleEnum = append(moduleEnum, m.Key)
	}
	sort.Strings(moduleEnum)

	return []map[string]any{
		{
			"name":        "list_modules",
			"description": "List all whitelisted read-only life-system SQLite modules, availability, and table row counts. Encrypted module 'aaa' is strictly excluded.",
			"inputSchema": map[string]any{
				"type":       "object",
				"properties": map[string]any{},
			},
		},
		{
			"name":        "describe_schema",
			"description": "Inspect CREATE TABLE schemas of a whitelisted module before writing custom read-only SQL.",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"module": map[string]any{"type": "string", "enum": moduleEnum, "description": "Whitelisted module name"},
					"table":  map[string]any{"type": "string", "description": "Optional specific table name"},
				},
				"required": []string{"module"},
			},
		},
		{
			"name":        "query_readonly",
			"description": "Execute a single read-only SELECT/WITH SQL query against a whitelisted module database (SQLite query_only=ON enforced).",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"module": map[string]any{"type": "string", "enum": moduleEnum, "description": "Whitelisted module name"},
					"sql":    map[string]any{"type": "string", "description": "Single read-only SELECT or WITH SQL query"},
					"limit":  map[string]any{"type": "integer", "description": "Max rows to return (default 100, max 500)"},
				},
				"required": []string{"module", "sql"},
			},
		},
		{
			"name":        "search_life",
			"description": "Cross-module keyword search across diary, tennis, trip tickets, relations, diet, medical records, library, todo, and topics.",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"keyword":          map[string]any{"type": "string", "description": "Search keyword (person, place, court, food, book, etc.)"},
					"limit_per_module": map[string]any{"type": "integer", "description": "Max results per module (default 10, max 50)"},
				},
				"required": []string{"keyword"},
			},
		},
		{
			"name":        "person_brief",
			"description": "Generate a cross-module brief for a person by aggregating relation profile, interactions, tennis sessions together, diary mentions, and todos.",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"name": map[string]any{"type": "string", "description": "Person name or nickname"},
				},
				"required": []string{"name"},
			},
		},
		{
			"name":        "period_summary",
			"description": "Generate a cross-module summary (tennis, trip, diet, medical, diary, todo, mumu spending) for a date range.",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"start_date": map[string]any{"type": "string", "description": "Start date YYYY-MM-DD (default: 30 days ago)"},
					"end_date":   map[string]any{"type": "string", "description": "End date YYYY-MM-DD (default: today)"},
				},
			},
		},
	}
}

func (s *lifeServer) handleRequest(ctx context.Context, req rpcRequest) *rpcResponse {
	// Notifications (no ID) must not receive a response
	isNotification := len(req.ID) == 0 || string(req.ID) == "null"

	switch req.Method {
	case "initialize":
		protoVersion := "2024-11-05"
		var p struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		if json.Unmarshal(req.Params, &p) == nil && p.ProtocolVersion != "" {
			protoVersion = p.ProtocolVersion
		}
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"protocolVersion": protoVersion,
				"capabilities": map[string]any{
					"tools": map[string]any{},
				},
				"serverInfo": map[string]any{
					"name":    serverName,
					"version": serverVersion,
				},
			},
		}
	case "notifications/initialized", "notifications/cancelled":
		return nil
	case "ping":
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{}}
	case "resources/list":
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{"resources": []any{}}}
	case "prompts/list":
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{"prompts": []any{}}}
	case "tools/list":
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result:  map[string]any{"tools": toolDefinitions()},
		}
	case "tools/call":
		var p struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &p); err != nil {
			return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Error: &rpcError{Code: -32602, Message: "invalid params: " + err.Error()}}
		}
		if p.Arguments == nil {
			p.Arguments = map[string]any{}
		}
		var data any
		var err error
		switch p.Name {
		case "list_modules":
			data, err = s.toolListModules(ctx)
		case "describe_schema":
			data, err = s.toolDescribeSchema(ctx, p.Arguments)
		case "query_readonly":
			data, err = s.toolQueryReadOnly(ctx, p.Arguments)
		case "search_life":
			data, err = s.toolSearchLife(ctx, p.Arguments)
		case "person_brief":
			data, err = s.toolPersonBrief(ctx, p.Arguments)
		case "period_summary":
			data, err = s.toolPeriodSummary(ctx, p.Arguments)
		default:
			return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Error: &rpcError{Code: -32601, Message: "unknown tool: " + p.Name}}
		}
		if err != nil {
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Result: map[string]any{
					"isError": true,
					"content": []map[string]any{{"type": "text", "text": "Error: " + err.Error()}},
				},
			}
		}
		b, _ := json.MarshalIndent(data, "", "  ")
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"content": []map[string]any{{"type": "text", "text": string(b)}},
			},
		}
	default:
		if isNotification {
			return nil
		}
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Error:   &rpcError{Code: -32601, Message: "method not found: " + req.Method},
		}
	}
}

func main() {
	storageFlag := flag.String("storage", "", "Path to HomeServer storage directory")
	flag.Parse()

	srv := &lifeServer{
		storageRoot: resolveStorageRoot(*storageFlag),
	}

	reader := bufio.NewReaderSize(os.Stdin, 256*1024)
	writer := bufio.NewWriter(os.Stdout)

	for {
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 {
			trimmed := strings.TrimSpace(string(line))
			if trimmed != "" {
				var req rpcRequest
				if uerr := json.Unmarshal([]byte(trimmed), &req); uerr != nil {
					resp := rpcResponse{
						JSONRPC: "2.0",
						Error:   &rpcError{Code: -32700, Message: "parse error: " + uerr.Error()},
					}
					b, _ := json.Marshal(resp)
					writer.Write(b)
					writer.WriteByte('\n')
					writer.Flush()
				} else {
					if resp := srv.handleRequest(context.Background(), req); resp != nil {
						b, _ := json.Marshal(resp)
						writer.Write(b)
						writer.WriteByte('\n')
						writer.Flush()
					}
				}
			}
		}
		if err != nil {
			if errors.Is(err, io.EOF) {
				return
			}
			fmt.Fprintf(os.Stderr, "lifemcp read error: %v\n", err)
			return
		}
	}
}
