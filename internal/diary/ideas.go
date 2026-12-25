package diary

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"homeserver/internal/util"
)

// Idea 表示一条「零碎想法 / 灵感」记录。
type Idea struct {
	ID         int64    `json:"id"`
	Content    string   `json:"content"`
	Tags       []string `json:"tags"`
	IsPinned   bool     `json:"is_pinned"`
	IsArchived bool     `json:"is_archived"`
	CreatedAt  int64    `json:"created_at"`
	UpdatedAt  int64    `json:"updated_at"`
}

func initIdeasSchema(db *sql.DB) {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS diary_ideas (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			content TEXT NOT NULL DEFAULT '',
			tags TEXT NOT NULL DEFAULT '[]',
			is_pinned INTEGER NOT NULL DEFAULT 0,
			is_archived INTEGER NOT NULL DEFAULT 0,
			created_at INTEGER NOT NULL DEFAULT 0,
			updated_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE INDEX IF NOT EXISTS idx_diary_ideas_pinned_created ON diary_ideas(is_pinned DESC, created_at DESC)`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			panic("diary ideas init: " + err.Error())
		}
	}
}

func registerIdeaRoutes(mux *http.ServeMux, db *sql.DB) {
	mux.HandleFunc("/api/diary/ideas", ideasHandler(db))
	mux.HandleFunc("/api/diary/ideas/", ideaOneHandler(db))
}

func ideasHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			q := strings.TrimSpace(r.URL.Query().Get("q"))
			tagFilter := strings.TrimSpace(r.URL.Query().Get("tag"))
			archived := r.URL.Query().Get("archived") == "1"
			pinnedOnly := r.URL.Query().Get("pinned") == "1"

			archInt := 0
			if archived {
				archInt = 1
			}
			sqlStr := `SELECT id, content, tags, is_pinned, is_archived, created_at, updated_at FROM diary_ideas WHERE is_archived = ?`
			args := []any{archInt}
			if pinnedOnly {
				sqlStr += ` AND is_pinned = 1`
			}
			if q != "" {
				like := "%" + q + "%"
				sqlStr += ` AND (content LIKE ? OR tags LIKE ?)`
				args = append(args, like, like)
			}
			sqlStr += ` ORDER BY is_pinned DESC, created_at DESC, id DESC`

			rows, err := db.Query(sqlStr, args...)
			if err != nil {
				util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
				return
			}
			defer rows.Close()

			allIdeas := []Idea{}
			tagCounts := map[string]int{}
			for rows.Next() {
				var it Idea
				var tagsRaw string
				var pinned, arch int
				if err := rows.Scan(&it.ID, &it.Content, &tagsRaw, &pinned, &arch, &it.CreatedAt, &it.UpdatedAt); err != nil {
					util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
					return
				}
				it.IsPinned = pinned != 0
				it.IsArchived = arch != 0
				_ = json.Unmarshal([]byte(tagsRaw), &it.Tags)
				if it.Tags == nil {
					it.Tags = []string{}
				}
				for _, tg := range it.Tags {
					tagCounts[tg]++
				}
				if tagFilter != "" {
					matched := false
					for _, tg := range it.Tags {
						if tg == tagFilter {
							matched = true
							break
						}
					}
					if !matched {
						continue
					}
				}
				allIdeas = append(allIdeas, it)
			}

			type tagStat struct {
				Name  string `json:"name"`
				Count int    `json:"count"`
			}
			tagsList := make([]tagStat, 0, len(tagCounts))
			for k, v := range tagCounts {
				tagsList = append(tagsList, tagStat{Name: k, Count: v})
			}
			sort.Slice(tagsList, func(i, j int) bool {
				if tagsList[i].Count != tagsList[j].Count {
					return tagsList[i].Count > tagsList[j].Count
				}
				return tagsList[i].Name < tagsList[j].Name
			})

			util.WriteJSON(w, 200, map[string]any{
				"ideas": allIdeas,
				"tags":  tagsList,
			})

		case http.MethodPost:
			var body struct {
				Content  string   `json:"content"`
				Tags     []string `json:"tags"`
				IsPinned bool     `json:"is_pinned"`
			}
			if err := util.DecodeJSON(r, &body); err != nil {
				util.WriteJSON(w, 400, map[string]any{"error": "无效的 JSON"})
				return
			}
			content := strings.TrimSpace(body.Content)
			if content == "" {
				util.WriteJSON(w, 400, map[string]any{"error": "想法内容不能为空"})
				return
			}
			tags := normalizeIdeaTags(body.Tags)
			tagsJSON, _ := json.Marshal(tags)
			now := time.Now().UnixMilli()
			pinnedInt := 0
			if body.IsPinned {
				pinnedInt = 1
			}
			res, err := db.Exec(
				`INSERT INTO diary_ideas (content, tags, is_pinned, is_archived, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)`,
				content, string(tagsJSON), pinnedInt, now, now,
			)
			if err != nil {
				util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
				return
			}
			id, _ := res.LastInsertId()
			util.WriteJSON(w, 200, Idea{
				ID:        id,
				Content:   content,
				Tags:      tags,
				IsPinned:  body.IsPinned,
				CreatedAt: now,
				UpdatedAt: now,
			})

		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	}
}

func ideaOneHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		idStr := strings.TrimPrefix(r.URL.Path, "/api/diary/ideas/")
		idStr = strings.Trim(idStr, "/")
		id, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil || id <= 0 {
			util.WriteJSON(w, 400, map[string]any{"error": "invalid idea id"})
			return
		}

		switch r.Method {
		case http.MethodPut:
			var body struct {
				Content    *string  `json:"content"`
				Tags       []string `json:"tags"`
				HasTags    bool     `json:"has_tags"`
				IsPinned   *bool    `json:"is_pinned"`
				IsArchived *bool    `json:"is_archived"`
			}
			if err := util.DecodeJSON(r, &body); err != nil {
				util.WriteJSON(w, 400, map[string]any{"error": "无效的 JSON"})
				return
			}
			var cur Idea
			var tagsRaw string
			var pinned, arch int
			err := db.QueryRow(`SELECT id, content, tags, is_pinned, is_archived, created_at, updated_at FROM diary_ideas WHERE id = ?`, id).
				Scan(&cur.ID, &cur.Content, &tagsRaw, &pinned, &arch, &cur.CreatedAt, &cur.UpdatedAt)
			if err == sql.ErrNoRows {
				util.WriteJSON(w, 404, map[string]any{"error": "想法不存在"})
				return
			}
			if err != nil {
				util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
				return
			}
			cur.IsPinned = pinned != 0
			cur.IsArchived = arch != 0
			_ = json.Unmarshal([]byte(tagsRaw), &cur.Tags)

			if body.Content != nil {
				c := strings.TrimSpace(*body.Content)
				if c == "" {
					util.WriteJSON(w, 400, map[string]any{"error": "想法内容不能为空"})
					return
				}
				cur.Content = c
			}
			if body.HasTags || body.Tags != nil {
				cur.Tags = normalizeIdeaTags(body.Tags)
			}
			if body.IsPinned != nil {
				cur.IsPinned = *body.IsPinned
			}
			if body.IsArchived != nil {
				cur.IsArchived = *body.IsArchived
			}
			cur.UpdatedAt = time.Now().UnixMilli()
			tagsJSON, _ := json.Marshal(cur.Tags)
			pInt, aInt := 0, 0
			if cur.IsPinned {
				pInt = 1
			}
			if cur.IsArchived {
				aInt = 1
			}
			if _, err := db.Exec(`UPDATE diary_ideas SET content = ?, tags = ?, is_pinned = ?, is_archived = ?, updated_at = ? WHERE id = ?`,
				cur.Content, string(tagsJSON), pInt, aInt, cur.UpdatedAt, id); err != nil {
				util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
				return
			}
			util.WriteJSON(w, 200, cur)

		case http.MethodDelete:
			res, err := db.Exec(`DELETE FROM diary_ideas WHERE id = ?`, id)
			if err != nil {
				util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
				return
			}
			n, _ := res.RowsAffected()
			if n == 0 {
				util.WriteJSON(w, 404, map[string]any{"error": "想法不存在"})
				return
			}
			util.WriteJSON(w, 200, map[string]any{"ok": true})

		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	}
}

func normalizeIdeaTags(raw []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, s := range raw {
		t := strings.TrimSpace(strings.TrimPrefix(s, "#"))
		if t == "" || seen[t] {
			continue
		}
		seen[t] = true
		out = append(out, t)
	}
	return out
}
