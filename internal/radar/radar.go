package radar

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"homeserver/internal/util"
)

type AIConfig struct {
	BaseURL        string
	APIKey         string
	Model          string
	TimeoutSeconds int
}

type Topic struct {
	ID        int64    `json:"id"`
	Name      string   `json:"name"`
	Query     string   `json:"query"`
	Platforms []string `json:"platforms"`
	Enabled   bool     `json:"enabled"`
	SortOrder int      `json:"sort_order"`
	CreatedAt int64    `json:"created_at"`
	UpdatedAt int64    `json:"updated_at"`
}

type Item struct {
	ID          int64  `json:"id"`
	ItemKey     string `json:"item_key"`
	Platform    string `json:"platform"`
	TopicID     int64  `json:"topic_id"`
	TopicName   string `json:"topic_name"`
	Title       string `json:"title"`
	Summary     string `json:"summary"`
	URL         string `json:"url"`
	Author      string `json:"author"`
	Score       string `json:"score"`
	PublishedAt string `json:"published_at"`
	FetchedAt   int64  `json:"fetched_at"`
	IsStarred   bool   `json:"is_starred"`
	IsHot       bool   `json:"is_hot"`
}

func Register(mux *http.ServeMux, db *sql.DB, aiCfg AIConfig) {
	initSchema(db)
	seedDefaultTopics(db)
	pruneStaleItems(db, time.Now(), FeedMaxAge)

	mux.HandleFunc("/api/radar/feed", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		handleFeed(w, r, db)
	})

	mux.HandleFunc("/api/radar/search", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		handleSearch(w, r)
	})

	mux.HandleFunc("/api/radar/refresh", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		handleRefresh(w, r, db)
	})

	mux.HandleFunc("/api/radar/topics", func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			topics, err := listTopics(db)
			if err != nil {
				util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
				return
			}
			util.WriteJSON(w, 200, map[string]any{"topics": topics})
		case http.MethodPost:
			handleCreateTopic(w, r, db)
		case http.MethodPut:
			handleUpdateTopic(w, r, db)
		case http.MethodDelete:
			handleDeleteTopic(w, r, db)
		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	})

	mux.HandleFunc("/api/radar/items/star", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		handleToggleStar(w, r, db)
	})

	mux.HandleFunc("/api/radar/items/clear", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		res, err := db.Exec(`DELETE FROM radar_items WHERE is_starred = 0`)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		n, _ := res.RowsAffected()
		util.WriteJSON(w, 200, map[string]any{"deleted": n})
	})

	mux.HandleFunc("/api/radar/summarize", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		handleSummarize(w, r, aiCfg)
	})
}

func initSchema(db *sql.DB) {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS radar_topics (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL,
			query TEXT NOT NULL,
			platforms TEXT NOT NULL DEFAULT 'google,youtube,reddit,x,github',
			enabled INTEGER NOT NULL DEFAULT 1,
			sort_order INTEGER NOT NULL DEFAULT 0,
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS radar_items (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			item_key TEXT NOT NULL UNIQUE,
			platform TEXT NOT NULL,
			topic_id INTEGER NOT NULL DEFAULT 0,
			topic_name TEXT NOT NULL DEFAULT '',
			title TEXT NOT NULL,
			summary TEXT NOT NULL DEFAULT '',
			url TEXT NOT NULL,
			author TEXT NOT NULL DEFAULT '',
			score TEXT NOT NULL DEFAULT '',
			published_at TEXT NOT NULL DEFAULT '',
			fetched_at INTEGER NOT NULL,
			is_starred INTEGER NOT NULL DEFAULT 0,
			is_hot INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE INDEX IF NOT EXISTS idx_radar_items_fetched ON radar_items(fetched_at DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_radar_items_platform ON radar_items(platform)`,
		`CREATE INDEX IF NOT EXISTS idx_radar_items_topic ON radar_items(topic_id)`,
		`CREATE TABLE IF NOT EXISTS radar_meta (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL
		)`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			panic(fmt.Errorf("radar init schema: %w", err))
		}
	}
}

func seedDefaultTopics(db *sql.DB) {
	var cnt int
	if err := db.QueryRow(`SELECT COUNT(*) FROM radar_topics`).Scan(&cnt); err != nil || cnt > 0 {
		return
	}
	now := time.Now().UnixMilli()
	defaults := []struct {
		name      string
		query     string
		platforms string
		order     int
	}{
		{"AI 与大模型", "AI LLM agent", "google,youtube,reddit,x,github", 1},
		{"开源热榜", "open source AI tools", "github,reddit,x", 2},
		{"健康与饮食", "nutrition diet longevity", "google,youtube,reddit", 3},
	}
	for _, d := range defaults {
		db.Exec(`INSERT INTO radar_topics (name, query, platforms, enabled, sort_order, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)`,
			d.name, d.query, d.platforms, d.order, now, now)
	}
}

func splitPlatforms(s string) []string {
	var out []string
	for _, p := range strings.Split(s, ",") {
		p = strings.TrimSpace(strings.ToLower(p))
		if p != "" {
			out = append(out, p)
		}
	}
	if len(out) == 0 {
		return append([]string{}, AllPlatforms...)
	}
	return out
}

func listTopics(db *sql.DB) ([]Topic, error) {
	rows, err := db.Query(`SELECT id, name, query, platforms, enabled, sort_order, created_at, updated_at FROM radar_topics ORDER BY sort_order ASC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Topic{}
	for rows.Next() {
		var t Topic
		var plats string
		var enabled int
		if err := rows.Scan(&t.ID, &t.Name, &t.Query, &plats, &enabled, &t.SortOrder, &t.CreatedAt, &t.UpdatedAt); err != nil {
			return nil, err
		}
		t.Platforms = splitPlatforms(plats)
		t.Enabled = enabled != 0
		out = append(out, t)
	}
	return out, nil
}

func handleFeed(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	q := r.URL.Query()
	platform := strings.TrimSpace(strings.ToLower(q.Get("platform")))
	topicIDStr := strings.TrimSpace(q.Get("topic_id"))
	starredOnly := q.Get("starred") == "1" || q.Get("starred") == "true"
	hotOnly := q.Get("hot") == "1" || q.Get("hot") == "true"
	searchKW := strings.TrimSpace(q.Get("q"))
	limit := 120
	if l, err := strconv.Atoi(q.Get("limit")); err == nil && l > 0 && l <= 500 {
		limit = l
	}

	var where []string
	var args []any
	if platform != "" && platform != "all" {
		where = append(where, "platform = ?")
		args = append(args, platform)
	}
	if topicIDStr != "" {
		if tid, err := strconv.ParseInt(topicIDStr, 10, 64); err == nil && tid > 0 {
			where = append(where, "topic_id = ?")
			args = append(args, tid)
		}
	}
	if starredOnly {
		where = append(where, "is_starred = 1")
	}
	if hotOnly {
		where = append(where, "is_hot = 1")
	}
	if searchKW != "" {
		like := "%" + searchKW + "%"
		where = append(where, "(title LIKE ? OR summary LIKE ? OR author LIKE ? OR topic_name LIKE ?)")
		args = append(args, like, like, like, like)
	}

	sqlStr := `SELECT id, item_key, platform, topic_id, topic_name, title, summary, url, author, score, published_at, fetched_at, is_starred, is_hot FROM radar_items`
	if len(where) > 0 {
		sqlStr += " WHERE " + strings.Join(where, " AND ")
	}
	sqlStr += " ORDER BY fetched_at DESC, id DESC"
	if starredOnly {
		sqlStr += " LIMIT ?"
		args = append(args, limit)
	}

	rows, err := db.Query(sqlStr, args...)
	if err != nil {
		util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
		return
	}
	defer rows.Close()

	now := time.Now()
	items := []Item{}
	for rows.Next() {
		var it Item
		var starred, hot int
		if err := rows.Scan(&it.ID, &it.ItemKey, &it.Platform, &it.TopicID, &it.TopicName, &it.Title, &it.Summary, &it.URL, &it.Author, &it.Score, &it.PublishedAt, &it.FetchedAt, &starred, &hot); err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		it.IsStarred = starred != 0
		it.IsHot = hot != 0
		if !starredOnly && !isItemRecent(it.PublishedAt, it.FetchedAt, now, FeedMaxAge) {
			continue
		}
		items = append(items, it)
		if len(items) >= limit {
			break
		}
	}

	topics, _ := listTopics(db)
	var lastRefresh string
	db.QueryRow(`SELECT value FROM radar_meta WHERE key = 'last_refresh_at'`).Scan(&lastRefresh)
	var starredCount int
	db.QueryRow(`SELECT COUNT(*) FROM radar_items WHERE is_starred = 1`).Scan(&starredCount)
	var totalCount int
	db.QueryRow(`SELECT COUNT(*) FROM radar_items`).Scan(&totalCount)

	util.WriteJSON(w, 200, map[string]any{
		"items":           items,
		"topics":          topics,
		"last_refresh_at": lastRefresh,
		"starred_count":   starredCount,
		"total_count":     totalCount,
	})
}

func handleSearch(w http.ResponseWriter, r *http.Request) {
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if query == "" {
		util.WriteJSON(w, 400, map[string]any{"error": "请输入搜索关键词"})
		return
	}
	platsRaw := strings.TrimSpace(r.URL.Query().Get("platforms"))
	var platforms []string
	if platsRaw == "" || platsRaw == "all" {
		platforms = AllPlatforms
	} else {
		platforms = splitPlatforms(platsRaw)
	}

	limit := 8
	if l, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && l > 0 && l <= 20 {
		limit = l
	}

	items, statuses := FetchAcrossPlatforms(r.Context(), query, platforms, limit)
	util.WriteJSON(w, 200, map[string]any{
		"query":           query,
		"items":           items,
		"platform_status": statuses,
		"count":           len(items),
	})
}

func handleRefresh(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	var body struct {
		Mode      string   `json:"mode"`     // "all" | "hot" | "topic"
		TopicID   int64    `json:"topic_id"` // when mode == "topic"
		Platforms []string `json:"platforms"`
	}
	_ = util.DecodeJSON(r, &body)
	if body.Mode == "" {
		body.Mode = "all"
	}

	now := time.Now().UnixMilli()
	allStatuses := map[string]PlatformResult{}
	totalSaved := 0

	mergeStatus := func(st map[string]PlatformResult) {
		for k, v := range st {
			prev, ok := allStatuses[k]
			if !ok {
				allStatuses[k] = v
				continue
			}
			prev.Count += v.Count
			if v.OK {
				prev.OK = true
			}
			if prev.Error == "" && v.Error != "" {
				prev.Error = v.Error
			}
			allStatuses[k] = prev
		}
	}

	// 1. 全网热点（仅抓取近 7 天）
	if body.Mode == "all" || body.Mode == "hot" {
		plats := body.Platforms
		if len(plats) == 0 {
			plats = AllPlatforms
		}
		items, st := FetchAcrossPlatformsWithMaxAge(r.Context(), "", plats, 8, FeedMaxAge)
		mergeStatus(st)
		n, _ := upsertItems(db, items, 0, "全网热点", true, now)
		totalSaved += n
	}

	// 2. 感兴趣的话题（仅抓取近 7 天）
	if body.Mode == "all" || body.Mode == "topic" {
		topics, _ := listTopics(db)
		for _, t := range topics {
			if body.Mode == "topic" && t.ID != body.TopicID {
				continue
			}
			if body.Mode == "all" && !t.Enabled {
				continue
			}
			plats := t.Platforms
			if len(body.Platforms) > 0 {
				plats = body.Platforms
			}
			items, st := FetchAcrossPlatformsWithMaxAge(r.Context(), t.Query, plats, 6, FeedMaxAge)
			mergeStatus(st)
			n, _ := upsertItems(db, items, t.ID, t.Name, false, now)
			totalSaved += n
		}
	}

	pruned := pruneStaleItems(db, time.Now(), FeedMaxAge)

	db.Exec(`INSERT INTO radar_meta (key, value) VALUES ('last_refresh_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
		strconv.FormatInt(now, 10))

	util.WriteJSON(w, 200, map[string]any{
		"saved":           totalSaved,
		"pruned":          pruned,
		"last_refresh_at": strconv.FormatInt(now, 10),
		"platform_status": allStatuses,
	})
}

// pruneStaleItems deletes non-starred items older than maxAge so the feed stays fresh.
func pruneStaleItems(db *sql.DB, now time.Time, maxAge time.Duration) int {
	if maxAge <= 0 {
		return 0
	}
	rows, err := db.Query(`SELECT id, published_at, fetched_at FROM radar_items WHERE is_starred = 0`)
	if err != nil {
		return 0
	}
	var staleIDs []int64
	for rows.Next() {
		var id, fetchedAt int64
		var pub string
		if err := rows.Scan(&id, &pub, &fetchedAt); err != nil {
			continue
		}
		if !isItemRecent(pub, fetchedAt, now, maxAge) {
			staleIDs = append(staleIDs, id)
		}
	}
	rows.Close()
	if len(staleIDs) == 0 {
		return 0
	}
	tx, err := db.Begin()
	if err != nil {
		return 0
	}
	defer tx.Rollback()
	stmt, err := tx.Prepare(`DELETE FROM radar_items WHERE id = ? AND is_starred = 0`)
	if err != nil {
		return 0
	}
	defer stmt.Close()
	deleted := 0
	for _, id := range staleIDs {
		if res, err := stmt.Exec(id); err == nil {
			if n, _ := res.RowsAffected(); n > 0 {
				deleted++
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return 0
	}
	return deleted
}

func upsertItems(db *sql.DB, items []FetchItem, topicID int64, topicName string, isHot bool, fetchedAt int64) (int, error) {
	if len(items) == 0 {
		return 0, nil
	}
	tx, err := db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()

	stmt, err := tx.Prepare(`
		INSERT INTO radar_items (item_key, platform, topic_id, topic_name, title, summary, url, author, score, published_at, fetched_at, is_starred, is_hot)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
		ON CONFLICT(item_key) DO UPDATE SET
			topic_id = CASE WHEN excluded.topic_id > 0 THEN excluded.topic_id ELSE radar_items.topic_id END,
			topic_name = CASE WHEN excluded.topic_name != '' THEN excluded.topic_name ELSE radar_items.topic_name END,
			title = excluded.title,
			summary = CASE WHEN excluded.summary != '' THEN excluded.summary ELSE radar_items.summary END,
			score = CASE WHEN excluded.score != '' THEN excluded.score ELSE radar_items.score END,
			published_at = CASE WHEN excluded.published_at != '' THEN excluded.published_at ELSE radar_items.published_at END,
			fetched_at = excluded.fetched_at,
			is_hot = MAX(radar_items.is_hot, excluded.is_hot)
	`)
	if err != nil {
		return 0, err
	}
	defer stmt.Close()

	hotInt := 0
	if isHot {
		hotInt = 1
	}
	count := 0
	for _, it := range items {
		if _, err := stmt.Exec(it.ItemKey, it.Platform, topicID, topicName, it.Title, it.Summary, it.URL, it.Author, it.Score, it.PublishedAt, fetchedAt, hotInt); err == nil {
			count++
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return count, nil
}

func handleCreateTopic(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	var body struct {
		Name      string   `json:"name"`
		Query     string   `json:"query"`
		Platforms []string `json:"platforms"`
	}
	if err := util.DecodeJSON(r, &body); err != nil {
		util.WriteJSON(w, 400, map[string]any{"error": "invalid json"})
		return
	}
	body.Name = strings.TrimSpace(body.Name)
	body.Query = strings.TrimSpace(body.Query)
	if body.Name == "" {
		util.WriteJSON(w, 400, map[string]any{"error": "话题名称不能为空"})
		return
	}
	if body.Query == "" {
		body.Query = body.Name
	}
	plats := body.Platforms
	if len(plats) == 0 {
		plats = AllPlatforms
	}
	now := time.Now().UnixMilli()
	res, err := db.Exec(`INSERT INTO radar_topics (name, query, platforms, enabled, sort_order, created_at, updated_at) VALUES (?, ?, ?, 1, 10, ?, ?)`,
		body.Name, body.Query, strings.Join(plats, ","), now, now)
	if err != nil {
		util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
		return
	}
	id, _ := res.LastInsertId()
	util.WriteJSON(w, 200, map[string]any{"id": id})
}

func handleUpdateTopic(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	var body struct {
		ID        int64    `json:"id"`
		Name      string   `json:"name"`
		Query     string   `json:"query"`
		Platforms []string `json:"platforms"`
		Enabled   *bool    `json:"enabled"`
	}
	if err := util.DecodeJSON(r, &body); err != nil || body.ID <= 0 {
		util.WriteJSON(w, 400, map[string]any{"error": "invalid topic payload"})
		return
	}
	now := time.Now().UnixMilli()
	if body.Enabled != nil && body.Name == "" && body.Query == "" {
		en := 0
		if *body.Enabled {
			en = 1
		}
		_, err := db.Exec(`UPDATE radar_topics SET enabled = ?, updated_at = ? WHERE id = ?`, en, now, body.ID)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		util.WriteJSON(w, 200, map[string]any{"ok": true})
		return
	}
	body.Name = strings.TrimSpace(body.Name)
	body.Query = strings.TrimSpace(body.Query)
	if body.Name == "" {
		util.WriteJSON(w, 400, map[string]any{"error": "话题名称不能为空"})
		return
	}
	if body.Query == "" {
		body.Query = body.Name
	}
	plats := body.Platforms
	if len(plats) == 0 {
		plats = AllPlatforms
	}
	en := 1
	if body.Enabled != nil && !*body.Enabled {
		en = 0
	}
	_, err := db.Exec(`UPDATE radar_topics SET name = ?, query = ?, platforms = ?, enabled = ?, updated_at = ? WHERE id = ?`,
		body.Name, body.Query, strings.Join(plats, ","), en, now, body.ID)
	if err != nil {
		util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
		return
	}
	util.WriteJSON(w, 200, map[string]any{"ok": true})
}

func handleDeleteTopic(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	id, err := strconv.ParseInt(r.URL.Query().Get("id"), 10, 64)
	if err != nil || id <= 0 {
		util.WriteJSON(w, 400, map[string]any{"error": "invalid id"})
		return
	}
	db.Exec(`DELETE FROM radar_topics WHERE id = ?`, id)
	db.Exec(`DELETE FROM radar_items WHERE topic_id = ? AND is_starred = 0`, id)
	util.WriteJSON(w, 200, map[string]any{"ok": true})
}

func handleToggleStar(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	var body struct {
		ItemKey     string `json:"item_key"`
		Platform    string `json:"platform"`
		Title       string `json:"title"`
		Summary     string `json:"summary"`
		URL         string `json:"url"`
		Author      string `json:"author"`
		Score       string `json:"score"`
		PublishedAt string `json:"published_at"`
		TopicName   string `json:"topic_name"`
		Starred     *bool  `json:"starred"`
	}
	if err := util.DecodeJSON(r, &body); err != nil {
		util.WriteJSON(w, 400, map[string]any{"error": "invalid json"})
		return
	}
	if body.ItemKey == "" && body.URL != "" {
		body.ItemKey = makeItemKey(body.Platform, body.URL)
	}
	if body.ItemKey == "" {
		util.WriteJSON(w, 400, map[string]any{"error": "item_key required"})
		return
	}

	var cur int
	err := db.QueryRow(`SELECT is_starred FROM radar_items WHERE item_key = ?`, body.ItemKey).Scan(&cur)
	next := 1
	if err == nil {
		if body.Starred != nil {
			if *body.Starred {
				next = 1
			} else {
				next = 0
			}
		} else if cur != 0 {
			next = 0
		}
		if _, err := db.Exec(`UPDATE radar_items SET is_starred = ? WHERE item_key = ?`, next, body.ItemKey); err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
	} else {
		if body.Starred != nil && !*body.Starred {
			next = 0
		}
		now := time.Now().UnixMilli()
		_, err := db.Exec(`
			INSERT INTO radar_items (item_key, platform, topic_id, topic_name, title, summary, url, author, score, published_at, fetched_at, is_starred, is_hot)
			VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
		`, body.ItemKey, body.Platform, body.TopicName, body.Title, body.Summary, body.URL, body.Author, body.Score, body.PublishedAt, now, next)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
	}

	util.WriteJSON(w, 200, map[string]any{"is_starred": next != 0})
}

func handleSummarize(w http.ResponseWriter, r *http.Request, aiCfg AIConfig) {
	if strings.TrimSpace(aiCfg.APIKey) == "" {
		util.WriteJSON(w, 400, map[string]any{"error": "未配置 AI API Key（config.json 中的 openai_api_key）"})
		return
	}
	var body struct {
		Topic string      `json:"topic"`
		Items []FetchItem `json:"items"`
	}
	if err := util.DecodeJSON(r, &body); err != nil {
		util.WriteJSON(w, 400, map[string]any{"error": "invalid json"})
		return
	}
	if len(body.Items) == 0 {
		util.WriteJSON(w, 400, map[string]any{"error": "没有可总结的内容"})
		return
	}
	if len(body.Items) > 25 {
		body.Items = body.Items[:25]
	}

	var sb strings.Builder
	sb.WriteString("请根据以下全网调研抓取出的数据，用简洁清晰的中文输出一份【全网调研简报】：\n")
	sb.WriteString("1. 核心趋势与热点提炼（3-5条要点）\n2. 值得重点关注的项目/讨论/视频及原因\n3. 建议进一步跟踪的关键词或方向\n\n")
	if body.Topic != "" {
		sb.WriteString("当前主题/搜索词：" + body.Topic + "\n\n")
	}
	for i, it := range body.Items {
		sb.WriteString(fmt.Sprintf("%d. [%s] %s", i+1, strings.ToUpper(it.Platform), it.Title))
		if it.Score != "" {
			sb.WriteString(" (" + it.Score + ")")
		}
		if it.Summary != "" {
			sb.WriteString("\n   摘要: " + truncateRunes(it.Summary, 140))
		}
		sb.WriteString("\n")
	}

	baseURL := strings.TrimRight(strings.TrimSpace(aiCfg.BaseURL), "/")
	if baseURL == "" {
		baseURL = "https://api.openai.com/v1"
	}
	model := strings.TrimSpace(aiCfg.Model)
	if model == "" {
		model = "gpt-4o-mini"
	}
	timeout := 60 * time.Second
	if aiCfg.TimeoutSeconds > 0 {
		timeout = time.Duration(aiCfg.TimeoutSeconds) * time.Second
	}

	reqPayload := map[string]any{
		"model": model,
		"messages": []map[string]string{
			{"role": "system", "content": "你是一个高效的全网情报与技术/热点调研助手，擅长从多平台碎片信息中提炼结构化洞察。"},
			{"role": "user", "content": sb.String()},
		},
		"temperature": 0.4,
	}
	raw, _ := json.Marshal(reqPayload)
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/chat/completions", bytes.NewReader(raw))
	if err != nil {
		util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+aiCfg.APIKey)

	client := newHTTPClient(timeout)
	resp, err := client.Do(req)
	if err != nil {
		util.WriteJSON(w, 502, map[string]any{"error": "AI 请求失败: " + err.Error()})
		return
	}
	defer resp.Body.Close()
	respBytes, _ := io.ReadAll(resp.Body)
	if resp.StatusCode >= 400 {
		util.WriteJSON(w, 502, map[string]any{"error": fmt.Sprintf("AI 返回错误 HTTP %d: %s", resp.StatusCode, truncateRunes(string(respBytes), 200))})
		return
	}

	var aiResp struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(respBytes, &aiResp); err != nil || len(aiResp.Choices) == 0 {
		util.WriteJSON(w, 502, map[string]any{"error": "AI 响应解析失败"})
		return
	}
	util.WriteJSON(w, 200, map[string]any{"summary": aiResp.Choices[0].Message.Content})
}
