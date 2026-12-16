// Package relation 提供网页端「人际关系」功能模块：
// 独立数据库 relations.db，头像保存在 storage/relations/avatars/，与手机端无同步冲突。
// 支持人物档案、亲密度管理、多维分类（关系/行业/兴趣/标签）、来往互动记录与统计洞察。
package relation

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"homeserver/internal/util"
)

const avatarRelDir = "relations/avatars"

var allowedAvatarExts = map[string]bool{
	".jpg": true, ".jpeg": true, ".png": true, ".gif": true,
	".webp": true, ".bmp": true, ".heic": true, ".avif": true,
}

// Person 表示一个人际关系人物档案。
type Person struct {
	ID            int64    `json:"id"`
	Name          string   `json:"name"`
	Nickname      string   `json:"nickname"`
	Avatar        string   `json:"avatar"`
	Gender        string   `json:"gender"`          // male / female / other / ""
	Intimacy      int      `json:"intimacy"`        // 1..100
	Category      string   `json:"category"`        // 关系分类：家人亲戚/挚友闺蜜/同事同行/兴趣搭子/同学发小/合作伙伴/其他
	Industry      string   `json:"industry"`        // 行业
	Company       string   `json:"company"`         // 公司/机构
	Role          string   `json:"role"`            // 职位/擅长领域
	City          string   `json:"city"`            // 所在城市
	Interests     []string `json:"interests"`       // 兴趣爱好
	Tags          []string `json:"tags"`            // 自定义特征标签
	Phone         string   `json:"phone"`           // 手机
	WeChat        string   `json:"wechat"`          // 微信号
	Birthday      string   `json:"birthday"`        // YYYY-MM-DD 或 MM-DD
	MetWay        string   `json:"met_way"`         // 认识途径
	MetDate       string   `json:"met_date"`        // 认识日期 YYYY-MM-DD
	RemindDays    int      `json:"remind_days"`     // 联系提醒周期（天，0=不提醒）
	Notes         string   `json:"notes"`           // 性格特点/送礼偏好/备注
	IsFavorite    bool     `json:"is_favorite"`     // 重点关注
	IsPinned      bool     `json:"is_pinned"`       // 置顶
	LastContactAt string   `json:"last_contact_at"` // 最近来往日期 YYYY-MM-DD
	ContactCount  int      `json:"contact_count"`   // 累计来往次数
	CreatedAt     int64    `json:"created_at"`      // Unix ms
	UpdatedAt     int64    `json:"updated_at"`      // Unix ms
}

// Interaction 表示一次人际来往互动记录。
type Interaction struct {
	ID            int64  `json:"id"`
	PersonID      int64  `json:"person_id"`
	PersonName    string `json:"person_name,omitempty"`
	PersonAvatar  string `json:"person_avatar,omitempty"`
	PersonCat     string `json:"person_category,omitempty"`
	EventDate     string `json:"event_date"`     // YYYY-MM-DD
	Kind          string `json:"kind"`           // 聚餐吃饭/打球运动/微信电话/喝咖啡聊天/送礼人情/帮忙协作/旅行同行/拜访偶遇/其他
	Title         string `json:"title"`          // 主题
	Content       string `json:"content"`        // 详细内容
	Location      string `json:"location"`       // 地点
	IntimacyDelta int    `json:"intimacy_delta"` // 亲密度变化 -20..+20
	IntimacyAfter int    `json:"intimacy_after"` // 互动后的亲密度快照
	GiftNote      string `json:"gift_note"`      // 人情往来/开销备注
	CreatedAt     int64  `json:"created_at"`     // Unix ms
}

// Register 注册所有 /api/relation/* 路由。
func Register(mux *http.ServeMux, db *sql.DB, storageRoot string) {
	InitSchema(db)
	avatarDir := filepath.Join(storageRoot, filepath.FromSlash(avatarRelDir))
	if err := os.MkdirAll(avatarDir, 0o755); err != nil {
		log.Printf("[relation] 创建头像目录失败: %v", err)
	}
	log.Println("  🤝 人际关系模块已注册")

	mux.HandleFunc("/api/relation/people", peopleHandler(db))
	mux.HandleFunc("/api/relation/people/", personRoutesHandler(db, storageRoot))
	mux.HandleFunc("/api/relation/interactions", interactionsListHandler(db))
	mux.HandleFunc("/api/relation/interactions/", interactionOneHandler(db))
	mux.HandleFunc("/api/relation/avatar/upload", avatarUploadHandler(storageRoot))
	mux.HandleFunc("/api/relation/stats", statsHandler(db))
	mux.HandleFunc("/api/relation/export", exportHandler(db))
}

// InitSchema 幂等初始化人际关系数据库表结构。
func InitSchema(db *sql.DB) {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS relation_people (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL,
			nickname TEXT NOT NULL DEFAULT '',
			avatar TEXT NOT NULL DEFAULT '',
			gender TEXT NOT NULL DEFAULT '',
			intimacy INTEGER NOT NULL DEFAULT 50,
			category TEXT NOT NULL DEFAULT '',
			industry TEXT NOT NULL DEFAULT '',
			company TEXT NOT NULL DEFAULT '',
			role TEXT NOT NULL DEFAULT '',
			city TEXT NOT NULL DEFAULT '',
			interests TEXT NOT NULL DEFAULT '[]',
			tags TEXT NOT NULL DEFAULT '[]',
			phone TEXT NOT NULL DEFAULT '',
			wechat TEXT NOT NULL DEFAULT '',
			birthday TEXT NOT NULL DEFAULT '',
			met_way TEXT NOT NULL DEFAULT '',
			met_date TEXT NOT NULL DEFAULT '',
			remind_days INTEGER NOT NULL DEFAULT 0,
			notes TEXT NOT NULL DEFAULT '',
			is_favorite INTEGER NOT NULL DEFAULT 0,
			is_pinned INTEGER NOT NULL DEFAULT 0,
			last_contact_at TEXT NOT NULL DEFAULT '',
			contact_count INTEGER NOT NULL DEFAULT 0,
			created_at INTEGER NOT NULL DEFAULT 0,
			updated_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE INDEX IF NOT EXISTS idx_rel_people_intimacy ON relation_people(is_pinned DESC, intimacy DESC, updated_at DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_rel_people_category ON relation_people(category)`,
		`CREATE INDEX IF NOT EXISTS idx_rel_people_industry ON relation_people(industry)`,
		`CREATE TABLE IF NOT EXISTS relation_interactions (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			person_id INTEGER NOT NULL,
			event_date TEXT NOT NULL,
			kind TEXT NOT NULL DEFAULT '',
			title TEXT NOT NULL DEFAULT '',
			content TEXT NOT NULL DEFAULT '',
			location TEXT NOT NULL DEFAULT '',
			intimacy_delta INTEGER NOT NULL DEFAULT 0,
			intimacy_after INTEGER NOT NULL DEFAULT 0,
			gift_note TEXT NOT NULL DEFAULT '',
			created_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE INDEX IF NOT EXISTS idx_rel_inter_person ON relation_interactions(person_id, event_date DESC, created_at DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_rel_inter_date ON relation_interactions(event_date DESC, created_at DESC)`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			panic("relation init: " + err.Error())
		}
	}
}

func clampIntimacy(v int) int {
	if v < 1 {
		return 1
	}
	if v > 100 {
		return 100
	}
	return v
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func parseStringSlice(raw string) []string {
	var out []string
	if strings.TrimSpace(raw) == "" {
		return []string{}
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil || out == nil {
		return []string{}
	}
	return out
}

func cleanStringSlice(in []string) []string {
	seen := make(map[string]bool, len(in))
	out := make([]string, 0, len(in))
	for _, s := range in {
		v := strings.TrimSpace(s)
		if v == "" || seen[v] {
			continue
		}
		seen[v] = true
		out = append(out, v)
	}
	return out
}

func scanPerson(scanner interface{ Scan(...any) error }) (Person, error) {
	var p Person
	var interestsRaw, tagsRaw string
	var fav, pinned int
	err := scanner.Scan(
		&p.ID, &p.Name, &p.Nickname, &p.Avatar, &p.Gender, &p.Intimacy,
		&p.Category, &p.Industry, &p.Company, &p.Role, &p.City,
		&interestsRaw, &tagsRaw, &p.Phone, &p.WeChat, &p.Birthday,
		&p.MetWay, &p.MetDate, &p.RemindDays, &p.Notes,
		&fav, &pinned, &p.LastContactAt, &p.ContactCount,
		&p.CreatedAt, &p.UpdatedAt,
	)
	if err != nil {
		return p, err
	}
	p.Interests = parseStringSlice(interestsRaw)
	p.Tags = parseStringSlice(tagsRaw)
	p.IsFavorite = fav != 0
	p.IsPinned = pinned != 0
	return p, nil
}

const personSelectCols = `id, name, nickname, avatar, gender, intimacy,
	category, industry, company, role, city,
	interests, tags, phone, wechat, birthday,
	met_way, met_date, remind_days, notes,
	is_favorite, is_pinned, last_contact_at, contact_count,
	created_at, updated_at`

func getPersonByID(db *sql.DB, id int64) (Person, error) {
	row := db.QueryRow(`SELECT `+personSelectCols+` FROM relation_people WHERE id = ?`, id)
	return scanPerson(row)
}

func intimacyTierKey(score int) string {
	switch {
	case score >= 85:
		return "core" // 挚友至亲
	case score >= 65:
		return "close" // 亲密来往
	case score >= 45:
		return "familiar" // 熟悉朋友
	case score >= 25:
		return "acquaintance" // 点头之交
	default:
		return "distant" // 渐行渐远
	}
}

func daysSinceDate(dateStr string, now time.Time) int {
	if len(dateStr) < 10 {
		return -1
	}
	t, err := time.ParseInLocation("2006-01-02", dateStr[:10], now.Location())
	if err != nil {
		return -1
	}
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	return int(today.Sub(t).Hours() / 24)
}

func isPersonOverdue(p Person, now time.Time) bool {
	threshold := p.RemindDays
	if threshold <= 0 {
		if p.IsFavorite {
			threshold = 45
		} else {
			return false
		}
	}
	if p.LastContactAt == "" {
		// 尚未有互动记录：按创建至今是否已超阈值判断（至少创建超过 3 天才提醒）
		days := int(now.Sub(time.UnixMilli(p.CreatedAt)).Hours() / 24)
		return days >= threshold
	}
	d := daysSinceDate(p.LastContactAt, now)
	return d >= threshold
}

// ===================== 人物档案 CRUD =====================

func peopleHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			listPeople(w, r, db)
		case http.MethodPost:
			createPerson(w, r, db)
		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

func listPeople(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	q := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
	category := strings.TrimSpace(r.URL.Query().Get("category"))
	industry := strings.TrimSpace(r.URL.Query().Get("industry"))
	interest := strings.TrimSpace(r.URL.Query().Get("interest"))
	tag := strings.TrimSpace(r.URL.Query().Get("tag"))
	tier := strings.TrimSpace(r.URL.Query().Get("tier"))
	favOnly := r.URL.Query().Get("favorite") == "1"
	overdueOnly := r.URL.Query().Get("overdue") == "1"
	sortBy := strings.TrimSpace(r.URL.Query().Get("sort"))

	rows, err := db.Query(`SELECT ` + personSelectCols + ` FROM relation_people ORDER BY is_pinned DESC, intimacy DESC, updated_at DESC`)
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	defer rows.Close()

	now := time.Now()
	list := make([]Person, 0)
	for rows.Next() {
		p, err := scanPerson(rows)
		if err != nil {
			continue
		}
		if favOnly && !p.IsFavorite {
			continue
		}
		if category != "" && p.Category != category {
			continue
		}
		if industry != "" && p.Industry != industry {
			continue
		}
		if tier != "" && intimacyTierKey(p.Intimacy) != tier {
			continue
		}
		if overdueOnly && !isPersonOverdue(p, now) {
			continue
		}
		if interest != "" && !sliceContains(p.Interests, interest) {
			continue
		}
		if tag != "" && !sliceContains(p.Tags, tag) {
			continue
		}
		if q != "" {
			hay := strings.ToLower(strings.Join([]string{
				p.Name, p.Nickname, p.Category, p.Industry, p.Company, p.Role,
				p.City, p.MetWay, p.Notes, p.Phone, p.WeChat,
				strings.Join(p.Interests, " "), strings.Join(p.Tags, " "),
			}, " "))
			if !strings.Contains(hay, q) {
				continue
			}
		}
		list = append(list, p)
	}

	switch sortBy {
	case "recent":
		sort.SliceStable(list, func(i, j int) bool {
			if list[i].IsPinned != list[j].IsPinned {
				return list[i].IsPinned
			}
			if list[i].LastContactAt != list[j].LastContactAt {
				return list[i].LastContactAt > list[j].LastContactAt
			}
			return list[i].Intimacy > list[j].Intimacy
		})
	case "cold":
		sort.SliceStable(list, func(i, j int) bool {
			if list[i].IsPinned != list[j].IsPinned {
				return list[i].IsPinned
			}
			ai, aj := list[i].LastContactAt, list[j].LastContactAt
			if ai == "" && aj != "" {
				return true
			}
			if ai != "" && aj == "" {
				return false
			}
			if ai != aj {
				return ai < aj
			}
			return list[i].Intimacy > list[j].Intimacy
		})
	case "name":
		sort.SliceStable(list, func(i, j int) bool {
			if list[i].IsPinned != list[j].IsPinned {
				return list[i].IsPinned
			}
			return list[i].Name < list[j].Name
		})
	}

	util.WriteJSON(w, 200, list)
}

func sliceContains(arr []string, target string) bool {
	for _, x := range arr {
		if x == target {
			return true
		}
	}
	return false
}

type personPayload struct {
	Name       string   `json:"name"`
	Nickname   string   `json:"nickname"`
	Avatar     string   `json:"avatar"`
	Gender     string   `json:"gender"`
	Intimacy   *int     `json:"intimacy"`
	Category   string   `json:"category"`
	Industry   string   `json:"industry"`
	Company    string   `json:"company"`
	Role       string   `json:"role"`
	City       string   `json:"city"`
	Interests  []string `json:"interests"`
	Tags       []string `json:"tags"`
	Phone      string   `json:"phone"`
	WeChat     string   `json:"wechat"`
	Birthday   string   `json:"birthday"`
	MetWay     string   `json:"met_way"`
	MetDate    string   `json:"met_date"`
	RemindDays int      `json:"remind_days"`
	Notes      string   `json:"notes"`
	IsFavorite bool     `json:"is_favorite"`
	IsPinned   bool     `json:"is_pinned"`
}

func createPerson(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	var p personPayload
	if err := util.DecodeJSON(r, &p); err != nil {
		util.WriteJSON(w, 400, map[string]string{"error": "invalid json: " + err.Error()})
		return
	}
	p.Name = strings.TrimSpace(p.Name)
	if p.Name == "" {
		util.WriteJSON(w, 400, map[string]string{"error": "姓名不能为空"})
		return
	}
	intimacy := 50
	if p.Intimacy != nil {
		intimacy = clampIntimacy(*p.Intimacy)
	}
	if p.RemindDays < 0 {
		p.RemindDays = 0
	}
	interestsJSON, _ := json.Marshal(cleanStringSlice(p.Interests))
	tagsJSON, _ := json.Marshal(cleanStringSlice(p.Tags))
	now := time.Now().UnixMilli()

	res, err := db.Exec(
		`INSERT INTO relation_people(
			name, nickname, avatar, gender, intimacy,
			category, industry, company, role, city,
			interests, tags, phone, wechat, birthday,
			met_way, met_date, remind_days, notes,
			is_favorite, is_pinned, last_contact_at, contact_count,
			created_at, updated_at
		) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		p.Name, strings.TrimSpace(p.Nickname), strings.TrimSpace(p.Avatar), strings.TrimSpace(p.Gender), intimacy,
		strings.TrimSpace(p.Category), strings.TrimSpace(p.Industry), strings.TrimSpace(p.Company), strings.TrimSpace(p.Role), strings.TrimSpace(p.City),
		string(interestsJSON), string(tagsJSON), strings.TrimSpace(p.Phone), strings.TrimSpace(p.WeChat), strings.TrimSpace(p.Birthday),
		strings.TrimSpace(p.MetWay), strings.TrimSpace(p.MetDate), p.RemindDays, strings.TrimRight(p.Notes, " \t\r\n"),
		boolToInt(p.IsFavorite), boolToInt(p.IsPinned), "", 0,
		now, now,
	)
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	id, _ := res.LastInsertId()
	created, err := getPersonByID(db, id)
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	util.WriteJSON(w, 201, created)
}

// personRoutesHandler 处理 /api/relation/people/{id} 及 /api/relation/people/{id}/interactions。
func personRoutesHandler(db *sql.DB, storageRoot string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		rest := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/relation/people/"), "/")
		parts := strings.Split(rest, "/")
		id, err := strconv.ParseInt(parts[0], 10, 64)
		if err != nil || id <= 0 {
			util.WriteJSON(w, 400, map[string]string{"error": "invalid person id"})
			return
		}

		// /api/relation/people/{id}/interactions
		if len(parts) == 2 && parts[1] == "interactions" {
			switch r.Method {
			case http.MethodGet:
				list, err := queryPersonInteractions(db, id)
				if err != nil {
					util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
					return
				}
				util.WriteJSON(w, 200, list)
			case http.MethodPost:
				createInteraction(w, r, db, id)
			default:
				http.Error(w, "method not allowed", 405)
			}
			return
		}

		if len(parts) != 1 {
			http.NotFound(w, r)
			return
		}

		switch r.Method {
		case http.MethodGet:
			person, err := getPersonByID(db, id)
			if err == sql.ErrNoRows {
				util.WriteJSON(w, 404, map[string]string{"error": "not found"})
				return
			}
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			inters, _ := queryPersonInteractions(db, id)
			util.WriteJSON(w, 200, map[string]any{
				"person":       person,
				"interactions": inters,
			})

		case http.MethodPut:
			oldPerson, err := getPersonByID(db, id)
			if err == sql.ErrNoRows {
				util.WriteJSON(w, 404, map[string]string{"error": "not found"})
				return
			}
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			var p personPayload
			if err := util.DecodeJSON(r, &p); err != nil {
				util.WriteJSON(w, 400, map[string]string{"error": "invalid json: " + err.Error()})
				return
			}
			p.Name = strings.TrimSpace(p.Name)
			if p.Name == "" {
				util.WriteJSON(w, 400, map[string]string{"error": "姓名不能为空"})
				return
			}
			intimacy := oldPerson.Intimacy
			if p.Intimacy != nil {
				intimacy = clampIntimacy(*p.Intimacy)
			}
			if p.RemindDays < 0 {
				p.RemindDays = 0
			}
			interestsJSON, _ := json.Marshal(cleanStringSlice(p.Interests))
			tagsJSON, _ := json.Marshal(cleanStringSlice(p.Tags))
			now := time.Now().UnixMilli()
			newAvatar := strings.TrimSpace(p.Avatar)

			_, err = db.Exec(
				`UPDATE relation_people
				 SET name=?, nickname=?, avatar=?, gender=?, intimacy=?,
				     category=?, industry=?, company=?, role=?, city=?,
				     interests=?, tags=?, phone=?, wechat=?, birthday=?,
				     met_way=?, met_date=?, remind_days=?, notes=?,
				     is_favorite=?, is_pinned=?, updated_at=?
				 WHERE id=?`,
				p.Name, strings.TrimSpace(p.Nickname), newAvatar, strings.TrimSpace(p.Gender), intimacy,
				strings.TrimSpace(p.Category), strings.TrimSpace(p.Industry), strings.TrimSpace(p.Company), strings.TrimSpace(p.Role), strings.TrimSpace(p.City),
				string(interestsJSON), string(tagsJSON), strings.TrimSpace(p.Phone), strings.TrimSpace(p.WeChat), strings.TrimSpace(p.Birthday),
				strings.TrimSpace(p.MetWay), strings.TrimSpace(p.MetDate), p.RemindDays, strings.TrimRight(p.Notes, " \t\r\n"),
				boolToInt(p.IsFavorite), boolToInt(p.IsPinned), now, id,
			)
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			if oldPerson.Avatar != "" && oldPerson.Avatar != newAvatar {
				cleanupUnusedAvatar(db, storageRoot, oldPerson.Avatar)
			}
			updated, _ := getPersonByID(db, id)
			util.WriteJSON(w, 200, updated)

		case http.MethodPatch:
			existing, err := getPersonByID(db, id)
			if err == sql.ErrNoRows {
				util.WriteJSON(w, 404, map[string]string{"error": "not found"})
				return
			}
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			var patch struct {
				IsFavorite *bool `json:"is_favorite"`
				IsPinned   *bool `json:"is_pinned"`
				Intimacy   *int  `json:"intimacy"`
			}
			if err := util.DecodeJSON(r, &patch); err != nil {
				util.WriteJSON(w, 400, map[string]string{"error": "invalid json"})
				return
			}
			fav := existing.IsFavorite
			pinned := existing.IsPinned
			intimacy := existing.Intimacy
			if patch.IsFavorite != nil {
				fav = *patch.IsFavorite
			}
			if patch.IsPinned != nil {
				pinned = *patch.IsPinned
			}
			if patch.Intimacy != nil {
				intimacy = clampIntimacy(*patch.Intimacy)
			}
			now := time.Now().UnixMilli()
			if _, err := db.Exec(
				`UPDATE relation_people SET is_favorite=?, is_pinned=?, intimacy=?, updated_at=? WHERE id=?`,
				boolToInt(fav), boolToInt(pinned), intimacy, now, id,
			); err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			updated, _ := getPersonByID(db, id)
			util.WriteJSON(w, 200, updated)

		case http.MethodDelete:
			oldPerson, err := getPersonByID(db, id)
			if err == sql.ErrNoRows {
				util.WriteJSON(w, 404, map[string]string{"error": "not found"})
				return
			}
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			_, _ = db.Exec(`DELETE FROM relation_interactions WHERE person_id = ?`, id)
			if _, err := db.Exec(`DELETE FROM relation_people WHERE id = ?`, id); err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			if oldPerson.Avatar != "" {
				cleanupUnusedAvatar(db, storageRoot, oldPerson.Avatar)
			}
			util.WriteJSON(w, 200, map[string]any{"ok": true, "id": id})

		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

func cleanupUnusedAvatar(db *sql.DB, storageRoot, avatarPath string) {
	norm := filepath.ToSlash(strings.TrimPrefix(strings.TrimSpace(avatarPath), "/"))
	if !strings.HasPrefix(norm, avatarRelDir+"/") {
		return
	}
	var cnt int
	_ = db.QueryRow(`SELECT COUNT(*) FROM relation_people WHERE avatar = ?`, norm).Scan(&cnt)
	if cnt > 0 {
		return
	}
	baseDir := filepath.Clean(filepath.Join(storageRoot, filepath.FromSlash(avatarRelDir)))
	abs := filepath.Clean(filepath.Join(storageRoot, filepath.FromSlash(norm)))
	rel, err := filepath.Rel(baseDir, abs)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return
	}
	_ = os.Remove(abs)
}

// ===================== 来往互动记录 =====================

func queryPersonInteractions(db *sql.DB, personID int64) ([]Interaction, error) {
	rows, err := db.Query(
		`SELECT i.id, i.person_id, p.name, p.avatar, p.category,
		        i.event_date, i.kind, i.title, i.content, i.location,
		        i.intimacy_delta, i.intimacy_after, i.gift_note, i.created_at
		 FROM relation_interactions i
		 LEFT JOIN relation_people p ON p.id = i.person_id
		 WHERE i.person_id = ?
		 ORDER BY i.event_date DESC, i.created_at DESC`, personID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := make([]Interaction, 0)
	for rows.Next() {
		var it Interaction
		var pName, pAvatar, pCat sql.NullString
		if err := rows.Scan(
			&it.ID, &it.PersonID, &pName, &pAvatar, &pCat,
			&it.EventDate, &it.Kind, &it.Title, &it.Content, &it.Location,
			&it.IntimacyDelta, &it.IntimacyAfter, &it.GiftNote, &it.CreatedAt,
		); err == nil {
			it.PersonName = pName.String
			it.PersonAvatar = pAvatar.String
			it.PersonCat = pCat.String
			list = append(list, it)
		}
	}
	return list, nil
}

func refreshPersonContactSummary(db *sql.DB, personID int64) {
	var cnt int
	var lastDate sql.NullString
	_ = db.QueryRow(`SELECT COUNT(*), MAX(event_date) FROM relation_interactions WHERE person_id = ?`, personID).Scan(&cnt, &lastDate)
	_, _ = db.Exec(
		`UPDATE relation_people SET contact_count = ?, last_contact_at = ?, updated_at = ? WHERE id = ?`,
		cnt, lastDate.String, time.Now().UnixMilli(), personID,
	)
}

type interactionPayload struct {
	PersonID      int64  `json:"person_id"`
	EventDate     string `json:"event_date"`
	Kind          string `json:"kind"`
	Title         string `json:"title"`
	Content       string `json:"content"`
	Location      string `json:"location"`
	IntimacyDelta int    `json:"intimacy_delta"`
	GiftNote      string `json:"gift_note"`
}

func createInteraction(w http.ResponseWriter, r *http.Request, db *sql.DB, personID int64) {
	person, err := getPersonByID(db, personID)
	if err == sql.ErrNoRows {
		util.WriteJSON(w, 404, map[string]string{"error": "人物不存在"})
		return
	}
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	var p interactionPayload
	if err := util.DecodeJSON(r, &p); err != nil {
		util.WriteJSON(w, 400, map[string]string{"error": "invalid json: " + err.Error()})
		return
	}
	p.EventDate = strings.TrimSpace(p.EventDate)
	if p.EventDate == "" {
		p.EventDate = time.Now().Format("2006-01-02")
	}
	p.Kind = strings.TrimSpace(p.Kind)
	if p.Kind == "" {
		p.Kind = "聚餐吃饭"
	}
	p.Title = strings.TrimSpace(p.Title)
	p.Content = strings.TrimRight(p.Content, " \t\r\n")
	if p.Title == "" && p.Content == "" {
		util.WriteJSON(w, 400, map[string]string{"error": "主题或内容至少填写一项"})
		return
	}
	if p.IntimacyDelta > 20 {
		p.IntimacyDelta = 20
	} else if p.IntimacyDelta < -20 {
		p.IntimacyDelta = -20
	}
	newIntimacy := clampIntimacy(person.Intimacy + p.IntimacyDelta)
	now := time.Now().UnixMilli()

	res, err := db.Exec(
		`INSERT INTO relation_interactions(
			person_id, event_date, kind, title, content, location,
			intimacy_delta, intimacy_after, gift_note, created_at
		) VALUES(?,?,?,?,?,?,?,?,?,?)`,
		personID, p.EventDate, p.Kind, p.Title, p.Content, strings.TrimSpace(p.Location),
		p.IntimacyDelta, newIntimacy, strings.TrimSpace(p.GiftNote), now,
	)
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	id, _ := res.LastInsertId()

	// 同步更新人物亲密度、最近联系日期与总次数
	_, _ = db.Exec(`UPDATE relation_people SET intimacy = ? WHERE id = ?`, newIntimacy, personID)
	refreshPersonContactSummary(db, personID)

	util.WriteJSON(w, 201, Interaction{
		ID:            id,
		PersonID:      personID,
		PersonName:    person.Name,
		PersonAvatar:  person.Avatar,
		PersonCat:     person.Category,
		EventDate:     p.EventDate,
		Kind:          p.Kind,
		Title:         p.Title,
		Content:       p.Content,
		Location:      strings.TrimSpace(p.Location),
		IntimacyDelta: p.IntimacyDelta,
		IntimacyAfter: newIntimacy,
		GiftNote:      strings.TrimSpace(p.GiftNote),
		CreatedAt:     now,
	})
}

func interactionsListHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			q := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
			kind := strings.TrimSpace(r.URL.Query().Get("kind"))
			personIDStr := strings.TrimSpace(r.URL.Query().Get("person_id"))
			var personID int64
			if personIDStr != "" {
				personID, _ = strconv.ParseInt(personIDStr, 10, 64)
			}

			rows, err := db.Query(
				`SELECT i.id, i.person_id, p.name, p.avatar, p.category,
				        i.event_date, i.kind, i.title, i.content, i.location,
				        i.intimacy_delta, i.intimacy_after, i.gift_note, i.created_at
				 FROM relation_interactions i
				 LEFT JOIN relation_people p ON p.id = i.person_id
				 ORDER BY i.event_date DESC, i.created_at DESC
				 LIMIT 500`,
			)
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			defer rows.Close()

			list := make([]Interaction, 0)
			for rows.Next() {
				var it Interaction
				var pName, pAvatar, pCat sql.NullString
				if err := rows.Scan(
					&it.ID, &it.PersonID, &pName, &pAvatar, &pCat,
					&it.EventDate, &it.Kind, &it.Title, &it.Content, &it.Location,
					&it.IntimacyDelta, &it.IntimacyAfter, &it.GiftNote, &it.CreatedAt,
				); err != nil {
					continue
				}
				it.PersonName = pName.String
				it.PersonAvatar = pAvatar.String
				it.PersonCat = pCat.String
				if personID > 0 && it.PersonID != personID {
					continue
				}
				if kind != "" && it.Kind != kind {
					continue
				}
				if q != "" {
					hay := strings.ToLower(strings.Join([]string{
						it.PersonName, it.Title, it.Content, it.Location, it.Kind, it.GiftNote,
					}, " "))
					if !strings.Contains(hay, q) {
						continue
					}
				}
				list = append(list, it)
			}
			util.WriteJSON(w, 200, list)

		case http.MethodPost:
			// 也允许直接 POST /api/relation/interactions 传 person_id
			var p interactionPayload
			raw, err := io.ReadAll(r.Body)
			if err != nil {
				util.WriteJSON(w, 400, map[string]string{"error": "read body failed"})
				return
			}
			if err := json.Unmarshal(raw, &p); err != nil || p.PersonID <= 0 {
				util.WriteJSON(w, 400, map[string]string{"error": "请选择有效的人物"})
				return
			}
			r2 := r.Clone(r.Context())
			r2.Body = io.NopCloser(strings.NewReader(string(raw)))
			createInteraction(w, r2, db, p.PersonID)

		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

func interactionOneHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		idStr := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/relation/interactions/"), "/")
		id, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil || id <= 0 {
			util.WriteJSON(w, 400, map[string]string{"error": "invalid interaction id"})
			return
		}
		var personID int64
		err = db.QueryRow(`SELECT person_id FROM relation_interactions WHERE id = ?`, id).Scan(&personID)
		if err == sql.ErrNoRows {
			util.WriteJSON(w, 404, map[string]string{"error": "not found"})
			return
		}
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}

		switch r.Method {
		case http.MethodPut:
			var p interactionPayload
			if err := util.DecodeJSON(r, &p); err != nil {
				util.WriteJSON(w, 400, map[string]string{"error": "invalid json"})
				return
			}
			p.EventDate = strings.TrimSpace(p.EventDate)
			if p.EventDate == "" {
				p.EventDate = time.Now().Format("2006-01-02")
			}
			if _, err := db.Exec(
				`UPDATE relation_interactions
				 SET event_date=?, kind=?, title=?, content=?, location=?, gift_note=?
				 WHERE id=?`,
				p.EventDate, strings.TrimSpace(p.Kind), strings.TrimSpace(p.Title),
				strings.TrimRight(p.Content, " \t\r\n"), strings.TrimSpace(p.Location),
				strings.TrimSpace(p.GiftNote), id,
			); err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			refreshPersonContactSummary(db, personID)
			util.WriteJSON(w, 200, map[string]any{"ok": true, "id": id})

		case http.MethodDelete:
			if _, err := db.Exec(`DELETE FROM relation_interactions WHERE id = ?`, id); err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			refreshPersonContactSummary(db, personID)
			util.WriteJSON(w, 200, map[string]any{"ok": true, "id": id})

		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

// ===================== 头像上传 =====================

var avatarNameSanitizer = strings.NewReplacer(
	`\`, "_", `/`, "_", `:`, "_", `*`, "_", `?`, "_",
	`"`, "_", `<`, "_", `>`, "_", `|`, "_", " ", "_",
)

func avatarUploadHandler(storageRoot string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", 405)
			return
		}
		if err := r.ParseMultipartForm(16 << 20); err != nil {
			util.WriteJSON(w, 400, map[string]string{"error": "parse multipart: " + err.Error()})
			return
		}
		f, fh, err := r.FormFile("file")
		if err != nil {
			util.WriteJSON(w, 400, map[string]string{"error": "missing file"})
			return
		}
		defer f.Close()

		ext := strings.ToLower(filepath.Ext(fh.Filename))
		if ext == "" {
			ext = ".jpg"
		}
		if !allowedAvatarExts[ext] {
			util.WriteJSON(w, 400, map[string]string{"error": "不支持的图片格式: " + ext})
			return
		}
		dir := filepath.Join(storageRoot, filepath.FromSlash(avatarRelDir))
		if err := os.MkdirAll(dir, 0o755); err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		base := strings.TrimSuffix(avatarNameSanitizer.Replace(filepath.Base(fh.Filename)), filepath.Ext(fh.Filename))
		if base == "" {
			base = "avatar"
		}
		if runes := []rune(base); len(runes) > 24 {
			base = string(runes[:24])
		}
		name := fmt.Sprintf("%s_%d%s", base, time.Now().UnixNano(), ext)
		dstPath := filepath.Join(dir, name)
		dst, err := os.Create(dstPath)
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		_, copyErr := io.Copy(dst, f)
		closeErr := dst.Close()
		if copyErr != nil || closeErr != nil {
			os.Remove(dstPath)
			util.WriteJSON(w, 500, map[string]string{"error": "save avatar failed"})
			return
		}
		util.WriteJSON(w, 200, map[string]string{
			"path": filepath.ToSlash(filepath.Join(avatarRelDir, name)),
		})
	}
}

// ===================== 统计洞察与导出 =====================

func calcUpcomingBirthdayDays(bday string, now time.Time) (int, string, bool) {
	s := strings.TrimSpace(bday)
	if s == "" {
		return 0, "", false
	}
	var month, day int
	if len(s) >= 10 && s[4] == '-' && s[7] == '-' {
		month, _ = strconv.Atoi(s[5:7])
		day, _ = strconv.Atoi(s[8:10])
	} else if len(s) == 5 && s[2] == '-' {
		month, _ = strconv.Atoi(s[0:2])
		day, _ = strconv.Atoi(s[3:5])
	}
	if month < 1 || month > 12 || day < 1 || day > 31 {
		return 0, "", false
	}
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	next := time.Date(now.Year(), time.Month(month), day, 0, 0, 0, 0, now.Location())
	if next.Before(today) {
		next = time.Date(now.Year()+1, time.Month(month), day, 0, 0, 0, 0, now.Location())
	}
	diff := int(next.Sub(today).Hours() / 24)
	return diff, fmt.Sprintf("%02d-%02d", month, day), true
}

func statsHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", 405)
			return
		}
		now := time.Now()
		thisMonth := now.Format("2006-01")

		rows, err := db.Query(`SELECT ` + personSelectCols + ` FROM relation_people ORDER BY intimacy DESC, id ASC`)
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		defer rows.Close()

		type countItem struct {
			Name  string `json:"name"`
			Count int    `json:"count"`
		}
		type overdueItem struct {
			Person     Person `json:"person"`
			DaysPassed int    `json:"days_passed"`
			Threshold  int    `json:"threshold"`
		}
		type birthdayItem struct {
			Person    Person `json:"person"`
			DaysUntil int    `json:"days_until"`
			MD        string `json:"md"`
		}

		totalPeople := 0
		coreCount := 0
		favCount := 0
		intimacySum := 0
		tierCounts := map[string]int{
			"core": 0, "close": 0, "familiar": 0, "acquaintance": 0, "distant": 0,
		}
		catCounts := map[string]int{}
		indCounts := map[string]int{}
		intCounts := map[string]int{}
		tagCounts := map[string]int{}
		cityCounts := map[string]int{}
		overdueList := make([]overdueItem, 0)
		birthdayList := make([]birthdayItem, 0)
		allPeople := make([]Person, 0)

		for rows.Next() {
			p, err := scanPerson(rows)
			if err != nil {
				continue
			}
			allPeople = append(allPeople, p)
			totalPeople++
			intimacySum += p.Intimacy
			if p.IsFavorite {
				favCount++
			}
			tk := intimacyTierKey(p.Intimacy)
			tierCounts[tk]++
			if p.Intimacy >= 85 {
				coreCount++
			}
			cat := p.Category
			if cat == "" {
				cat = "未分类"
			}
			catCounts[cat]++
			if p.Industry != "" {
				indCounts[p.Industry]++
			}
			if p.City != "" {
				cityCounts[p.City]++
			}
			for _, in := range p.Interests {
				intCounts[in]++
			}
			for _, tg := range p.Tags {
				tagCounts[tg]++
			}
			if isPersonOverdue(p, now) {
				threshold := p.RemindDays
				if threshold <= 0 {
					threshold = 45
				}
				days := daysSinceDate(p.LastContactAt, now)
				if days < 0 {
					days = int(now.Sub(time.UnixMilli(p.CreatedAt)).Hours() / 24)
				}
				overdueList = append(overdueList, overdueItem{
					Person:     p,
					DaysPassed: days,
					Threshold:  threshold,
				})
			}
			if diff, md, ok := calcUpcomingBirthdayDays(p.Birthday, now); ok && diff <= 30 {
				birthdayList = append(birthdayList, birthdayItem{
					Person:    p,
					DaysUntil: diff,
					MD:        md,
				})
			}
		}
		rows.Close()

		sort.Slice(overdueList, func(i, j int) bool { return overdueList[i].DaysPassed > overdueList[j].DaysPassed })
		sort.Slice(birthdayList, func(i, j int) bool { return birthdayList[i].DaysUntil < birthdayList[j].DaysUntil })

		// 互动统计
		totalInteractions := 0
		thisMonthInteractions := 0
		kindCounts := map[string]int{}
		monthCounts := map[string]int{}

		iRows, err := db.Query(`SELECT event_date, kind FROM relation_interactions`)
		if err == nil {
			for iRows.Next() {
				var dt, kd string
				if err := iRows.Scan(&dt, &kd); err == nil {
					totalInteractions++
					if kd != "" {
						kindCounts[kd]++
					}
					if len(dt) >= 7 {
						ym := dt[:7]
						monthCounts[ym]++
						if ym == thisMonth {
							thisMonthInteractions++
						}
					}
				}
			}
			iRows.Close()
		}

		toSorted := func(m map[string]int) []countItem {
			out := make([]countItem, 0, len(m))
			for k, v := range m {
				out = append(out, countItem{Name: k, Count: v})
			}
			sort.Slice(out, func(i, j int) bool {
				if out[i].Count != out[j].Count {
					return out[i].Count > out[j].Count
				}
				return out[i].Name < out[j].Name
			})
			return out
		}

		type monthPoint struct {
			Month string `json:"month"`
			Count int    `json:"count"`
		}
		trend := make([]monthPoint, 0, 12)
		for i := 11; i >= 0; i-- {
			m := time.Date(now.Year(), now.Month()-time.Month(i), 1, 0, 0, 0, 0, now.Location()).Format("2006-01")
			trend = append(trend, monthPoint{Month: m, Count: monthCounts[m]})
		}

		// 最常联系人物 Top 8
		topActive := append([]Person(nil), allPeople...)
		sort.Slice(topActive, func(i, j int) bool {
			if topActive[i].ContactCount != topActive[j].ContactCount {
				return topActive[i].ContactCount > topActive[j].ContactCount
			}
			return topActive[i].Intimacy > topActive[j].Intimacy
		})
		if len(topActive) > 8 {
			topActive = topActive[:8]
		}

		avgIntimacy := 0
		if totalPeople > 0 {
			avgIntimacy = intimacySum / totalPeople
		}

		util.WriteJSON(w, 200, map[string]any{
			"total_people":            totalPeople,
			"core_count":              coreCount,
			"favorite_count":          favCount,
			"avg_intimacy":            avgIntimacy,
			"total_interactions":      totalInteractions,
			"this_month_interactions": thisMonthInteractions,
			"tier_counts":             tierCounts,
			"by_category":             toSorted(catCounts),
			"by_industry":             toSorted(indCounts),
			"by_interest":             toSorted(intCounts),
			"by_tag":                  toSorted(tagCounts),
			"by_city":                 toSorted(cityCounts),
			"by_kind":                 toSorted(kindCounts),
			"monthly_trend":           trend,
			"overdue_list":            overdueList,
			"upcoming_birthdays":      birthdayList,
			"top_active":              topActive,
		})
	}
}

func exportHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", 405)
			return
		}
		format := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("format")))
		rows, err := db.Query(`SELECT ` + personSelectCols + ` FROM relation_people ORDER BY intimacy DESC, id ASC`)
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		defer rows.Close()
		people := make([]Person, 0)
		for rows.Next() {
			if p, err := scanPerson(rows); err == nil {
				people = append(people, p)
			}
		}

		stamp := time.Now().Format("20060102")
		if format == "md" || format == "markdown" {
			var sb strings.Builder
			sb.WriteString("# 人际关系档案导出\n\n")
			sb.WriteString(fmt.Sprintf("> 导出时间：%s · 共 %d 位联系人\n\n", time.Now().Format("2006-01-02 15:04"), len(people)))
			for _, p := range people {
				sb.WriteString(fmt.Sprintf("## %s", p.Name))
				if p.Nickname != "" {
					sb.WriteString(fmt.Sprintf("（%s）", p.Nickname))
				}
				sb.WriteString(fmt.Sprintf(" · 亲密度 %d\n\n", p.Intimacy))
				meta := []string{}
				if p.Category != "" {
					meta = append(meta, "关系："+p.Category)
				}
				if p.Industry != "" {
					meta = append(meta, "行业："+p.Industry)
				}
				if p.Company != "" || p.Role != "" {
					meta = append(meta, "职业："+strings.TrimSpace(p.Company+" "+p.Role))
				}
				if p.City != "" {
					meta = append(meta, "城市："+p.City)
				}
				if len(p.Interests) > 0 {
					meta = append(meta, "兴趣："+strings.Join(p.Interests, " / "))
				}
				if len(p.Tags) > 0 {
					meta = append(meta, "标签："+strings.Join(p.Tags, " / "))
				}
				if len(meta) > 0 {
					sb.WriteString("- " + strings.Join(meta, " · ") + "\n")
				}
				if p.Notes != "" {
					sb.WriteString("\n" + p.Notes + "\n")
				}
				sb.WriteString("\n---\n\n")
			}
			w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
			w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="relations_%s.md"`, stamp))
			w.WriteHeader(200)
			w.Write([]byte(sb.String()))
			return
		}

		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="relations_%s.json"`, stamp))
		w.WriteHeader(200)
		enc := json.NewEncoder(w)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		enc.Encode(map[string]any{
			"exported_at": time.Now().Format(time.RFC3339),
			"count":       len(people),
			"people":      people,
		})
	}
}
