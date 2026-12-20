package library

import (
	"bytes"
	"database/sql"
	"encoding/csv"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"html"
	"io"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"homeserver/internal/util"
)

var (
	reDoubanSubject = regexp.MustCompile(`douban\.com/subject/(\d+)`)
	reDateYMD       = regexp.MustCompile(`(\d{4})\D+(\d{1,2})\D+(\d{1,2})`)
	reYear4         = regexp.MustCompile(`\b(19\d{2}|20\d{2})\b`)
	reNumFloat      = regexp.MustCompile(`\d+(?:\.\d+)?`)
	reImgSrc        = regexp.MustCompile(`<img[^>]+src=["']([^"']+)["']`)
	reHTMLTag       = regexp.MustCompile(`<[^>]+>`)
	reDoubanPeople  = regexp.MustCompile(`douban\.com/people/([^/?#]+)`)
	reRuntimeMin    = regexp.MustCompile(`^\d+\s*分钟`)
	reDatePrefix    = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}`)
)

var knownRegions = map[string]bool{
	"中国大陆": true, "中国香港": true, "中国台湾": true, "中国": true, "香港": true, "台湾": true,
	"美国": true, "日本": true, "韩国": true, "英国": true, "法国": true, "德国": true,
	"意大利": true, "西班牙": true, "加拿大": true, "澳大利亚": true, "新西兰": true,
	"印度": true, "泰国": true, "俄罗斯": true, "苏联": true, "瑞典": true, "丹麦": true,
	"挪威": true, "芬兰": true, "冰岛": true, "爱尔兰": true, "比利时": true, "荷兰": true,
	"瑞士": true, "奥地利": true, "波兰": true, "捷克": true, "匈牙利": true, "希腊": true,
	"葡萄牙": true, "墨西哥": true, "巴西": true, "阿根廷": true, "智利": true, "哥伦比亚": true,
	"伊朗": true, "土耳其": true, "以色列": true, "新加坡": true, "马来西亚": true, "越南": true,
	"印度尼西亚": true, "菲律宾": true, "南非": true, "塞尔维亚": true, "乌克兰": true,
}

var knownGenres = map[string]bool{
	"剧情": true, "喜剧": true, "动作": true, "爱情": true, "科幻": true, "动画": true,
	"悬疑": true, "惊悚": true, "恐怖": true, "犯罪": true, "同性": true, "音乐": true,
	"歌舞": true, "传记": true, "历史": true, "战争": true, "西部": true, "奇幻": true,
	"冒险": true, "灾难": true, "武侠": true, "古装": true, "家庭": true, "运动": true,
	"纪录片": true, "短片": true, "情色": true, "儿童": true, "真人秀": true, "脱口秀": true,
	"黑色电影": true, "戏曲": true,
}

// parseDoubanFilmInfo 从纳豆导出的「影片信息」（/ 分隔）中尽量提取地区、导演与题材标签。
func parseDoubanFilmInfo(rawInfo string) (region, director string, genres []string) {
	if strings.TrimSpace(rawInfo) == "" {
		return "", "", nil
	}
	parts := strings.Split(rawInfo, " / ")
	var regions []string
	seenRegion := map[string]bool{}
	seenGenre := map[string]bool{}
	runtimeIdx := -1

	for i, raw := range parts {
		p := strings.TrimSpace(raw)
		if p == "" {
			continue
		}
		if knownRegions[p] && !seenRegion[p] {
			seenRegion[p] = true
			regions = append(regions, p)
		}
		if knownGenres[p] && !seenGenre[p] {
			seenGenre[p] = true
			genres = append(genres, p)
		}
		if runtimeIdx == -1 && reRuntimeMin.MatchString(p) {
			runtimeIdx = i
		}
	}

	if len(regions) > 0 {
		if len(regions) > 2 {
			regions = regions[:2]
		}
		region = strings.Join(regions, " / ")
	}

	// 豆瓣影片信息中，紧邻「XX分钟」前方的非日期/非网址/非地区项通常为导演
	if runtimeIdx > 0 {
		for j := runtimeIdx - 1; j >= 0 && j >= runtimeIdx-3; j-- {
			cand := strings.TrimSpace(parts[j])
			if cand == "" || knownRegions[cand] || reDatePrefix.MatchString(cand) ||
				strings.Contains(cand, ".") && !strings.Contains(cand, "·") ||
				strings.Contains(cand, "http") || reRuntimeMin.MatchString(cand) {
				continue
			}
			director = cand
			break
		}
	}
	return region, director, genres
}

func extractDoubanID(raw string) string {
	m := reDoubanSubject.FindStringSubmatch(raw)
	if len(m) >= 2 {
		return m[1]
	}
	s := strings.TrimSpace(raw)
	if s != "" {
		allDigit := true
		for _, r := range s {
			if r < '0' || r > '9' {
				allDigit = false
				break
			}
		}
		if allDigit && len(s) >= 5 {
			return s
		}
	}
	return ""
}

func inferKindFromURL(raw string) string {
	low := strings.ToLower(raw)
	if strings.Contains(low, "book.douban.com") {
		return "reading"
	}
	if strings.Contains(low, "movie.douban.com") {
		return "watching"
	}
	return ""
}

func normalizeDateStr(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	// 先尝试 RFC1123 / RFC1123Z（豆瓣 RSS pubDate）
	for _, layout := range []string{
		time.RFC1123, time.RFC1123Z, time.RFC3339,
		"Mon, 2 Jan 2006 15:04:05 MST",
		"Mon, 2 Jan 2006 15:04:05 -0700",
		"2006-01-02 15:04:05",
		"2006/01/02 15:04:05",
		"2006-01-02",
	} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.In(time.Local).Format("2006-01-02")
		}
	}
	if m := reDateYMD.FindStringSubmatch(s); len(m) == 4 {
		y, _ := strconv.Atoi(m[1])
		mo, _ := strconv.Atoi(m[2])
		d, _ := strconv.Atoi(m[3])
		if y >= 1900 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31 {
			return fmt.Sprintf("%04d-%02d-%02d", y, mo, d)
		}
	}
	return ""
}

func parseDoubanRating(raw string) float64 {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0
	}
	switch {
	case strings.Contains(s, "力荐"):
		return 5
	case strings.Contains(s, "推荐"):
		return 4
	case strings.Contains(s, "还行"):
		return 3
	case strings.Contains(s, "较差"):
		return 2
	case strings.Contains(s, "很差"):
		return 1
	}
	// 星号计数（如 ★★★★☆）
	if stars := strings.Count(s, "★"); stars > 0 {
		return normalizeRating(float64(stars))
	}
	if m := reNumFloat.FindString(s); m != "" {
		if f, err := strconv.ParseFloat(m, 64); err == nil {
			return normalizeRating(f)
		}
	}
	return 0
}

func splitFlexibleTags(raw string) []string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return []string{}
	}
	// JSON 数组字符串兼容
	if strings.HasPrefix(s, "[") && strings.HasSuffix(s, "]") {
		var arr []string
		if json.Unmarshal([]byte(s), &arr) == nil {
			return normalizeTags(arr)
		}
	}
	replacer := strings.NewReplacer("，", ",", "、", ",", ";", ",", "；", ",", "/", ",", "|", ",", " ", ",")
	parts := strings.Split(replacer.Replace(s), ",")
	return normalizeTags(parts)
}

func inferSubtype(kind, rawSubtype, rawInfo string, tags []string) string {
	st := strings.TrimSpace(rawSubtype)
	if st != "" {
		low := strings.ToLower(st)
		if kind == "watching" {
			switch {
			case strings.Contains(low, "纪录") || strings.Contains(low, "documentary"):
				return "纪录片"
			case strings.Contains(low, "动漫") || strings.Contains(low, "动画") || strings.Contains(low, "anime"):
				return "动漫"
			case strings.Contains(low, "综艺") || strings.Contains(low, "真人秀"):
				return "综艺"
			case strings.Contains(low, "剧") || strings.Contains(low, "tv") || strings.Contains(low, "series"):
				return "剧集"
			case strings.Contains(low, "短片"):
				return "短片"
			case strings.Contains(low, "电影") || strings.Contains(low, "movie") || strings.Contains(low, "film"):
				return "电影"
			default:
				return st
			}
		}
		return st
	}
	// 从标签或简介自动推断影音子分类
	if kind == "watching" {
		joined := strings.ToLower(rawInfo + " " + strings.Join(tags, " "))
		switch {
		case strings.Contains(joined, "纪录片") || strings.Contains(joined, "documentary"):
			return "纪录片"
		case strings.Contains(joined, "动漫") || strings.Contains(joined, "动画") || strings.Contains(joined, "番剧"):
			return "动漫"
		case strings.Contains(joined, "综艺") || strings.Contains(joined, "脱口秀"):
			return "综艺"
		case strings.Contains(joined, "美剧") || strings.Contains(joined, "日剧") || strings.Contains(joined, "韩剧") ||
			strings.Contains(joined, "英剧") || strings.Contains(joined, "国产剧") || strings.Contains(joined, "电视剧") ||
			strings.Contains(joined, "剧集") || strings.Contains(joined, "第一季") || strings.Contains(joined, "第二季"):
			return "剧集"
		default:
			return "电影"
		}
	}
	return "书籍"
}

type importReq struct {
	Kind    string `json:"kind"`    // "reading" | "watching" | "all"（当文件无法区分时作为默认子模块）
	Mode    string `json:"mode"`    // "merge" | "skip" | "replace"
	Format  string `json:"format"`  // "auto" | "csv" | "json"
	Content string `json:"content"` // 文件文本内容
}

func importHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 25<<20)
		var req importReq
		if err := util.DecodeJSON(r, &req); err != nil {
			util.WriteJSON(w, 400, map[string]string{"error": "请求 JSON 无效: " + err.Error()})
			return
		}
		content := strings.TrimPrefix(req.Content, "\uFEFF")
		content = strings.TrimSpace(content)
		if content == "" {
			util.WriteJSON(w, 400, map[string]string{"error": "导入文件内容为空"})
			return
		}
		defaultKind := normalizeKind(req.Kind)
		if defaultKind == "" {
			defaultKind = "watching"
		}
		mode := strings.ToLower(strings.TrimSpace(req.Mode))
		if mode == "" {
			mode = "merge"
		}
		if mode != "merge" && mode != "skip" && mode != "replace" {
			util.WriteJSON(w, 400, map[string]string{"error": "导入模式无效（应为 merge / skip / replace）"})
			return
		}

		format := strings.ToLower(strings.TrimSpace(req.Format))
		if format == "" || format == "auto" {
			if strings.HasPrefix(content, "{") || strings.HasPrefix(content, "[") {
				format = "json"
			} else {
				format = "csv"
			}
		}

		var (
			parsed []Item
			err    error
		)
		if format == "json" {
			parsed, err = parseImportJSON(content, defaultKind)
		} else {
			parsed, err = parseImportCSV(content, defaultKind)
		}
		if err != nil {
			util.WriteJSON(w, 400, map[string]string{"error": err.Error()})
			return
		}
		if len(parsed) == 0 {
			util.WriteJSON(w, 400, map[string]string{"error": "未能从文件中解析出有效记录，请检查列名或文件格式"})
			return
		}

		// 若用户指定了具体子模块（reading / watching），但文件内既含书又含影（如豆瓣全量导出），
		// 若导入来自标准本系统备份则全部保留；来自豆瓣导出时允许按 URL 自动分流到对应子模块。
		stats, err := upsertImportedItems(db, parsed, mode, normalizeKind(req.Kind))
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		util.WriteJSON(w, 200, stats)
	}
}

func parseImportJSON(content, defaultKind string) ([]Item, error) {
	// 情况 1：本系统标准导出 ExportPayload
	var payload ExportPayload
	if err := json.Unmarshal([]byte(content), &payload); err == nil && payload.Schema == "homeserver-library" && len(payload.Items) > 0 {
		out := make([]Item, 0, len(payload.Items))
		for _, it := range payload.Items {
			it.Kind = normalizeKind(it.Kind)
			if it.Kind == "" {
				it.Kind = defaultKind
			}
			it.Title = strings.TrimSpace(it.Title)
			if it.Title == "" {
				continue
			}
			it.Status = normalizeStatus(it.Status)
			it.Rating = normalizeRating(it.Rating)
			it.Date = normalizeDateStr(it.Date)
			it.Tags = normalizeTags(it.Tags)
			if it.Subtype == "" {
				it.Subtype = defaultSubtype(it.Kind)
			}
			if it.DoubanURL != "" && it.DoubanID == "" {
				it.DoubanID = extractDoubanID(it.DoubanURL)
			}
			out = append(out, it)
		}
		return out, nil
	}

	// 情况 2：通用 JSON 数组或包裹在常见字段中的数组（兼容豆伴/豆坟/自定义 JSON）
	var rawAny any
	if err := json.Unmarshal([]byte(content), &rawAny); err != nil {
		return nil, fmt.Errorf("JSON 格式解析失败: %v", err)
	}

	var rows []map[string]any
	switch v := rawAny.(type) {
	case []any:
		rows = anySliceToMaps(v)
	case map[string]any:
		for _, k := range []string{"items", "records", "data", "movies", "books", "interests", "list"} {
			if sub, ok := v[k].([]any); ok && len(sub) > 0 {
				rows = append(rows, anySliceToMaps(sub)...)
			}
		}
	}
	if len(rows) == 0 {
		return nil, fmt.Errorf("JSON 中未找到可导入的数组数据")
	}

	out := make([]Item, 0, len(rows))
	for _, row := range rows {
		it := mapRowToItem(row, defaultKind)
		if it.Title != "" {
			out = append(out, it)
		}
	}
	return out, nil
}

func anySliceToMaps(arr []any) []map[string]any {
	out := make([]map[string]any, 0, len(arr))
	for _, el := range arr {
		if m, ok := el.(map[string]any); ok {
			out = append(out, m)
		}
	}
	return out
}

func anyToString(v any) string {
	if v == nil {
		return ""
	}
	switch t := v.(type) {
	case string:
		return strings.TrimSpace(t)
	case float64:
		if t == math.Trunc(t) {
			return strconv.FormatInt(int64(t), 10)
		}
		return strconv.FormatFloat(t, 'f', -1, 64)
	case bool:
		if t {
			return "true"
		}
		return "false"
	case []any:
		parts := make([]string, 0, len(t))
		for _, x := range t {
			if s := anyToString(x); s != "" {
				parts = append(parts, s)
			}
		}
		return strings.Join(parts, ",")
	case map[string]any:
		// 兼容豆瓣 API 嵌套对象（如 rating: {value: 4} 或 subject: {title: ...}）
		for _, k := range []string{"value", "name", "title", "url", "small", "large"} {
			if val, ok := t[k]; ok {
				return anyToString(val)
			}
		}
	}
	return ""
}

func pickField(flat map[string]string, aliases ...string) string {
	for _, a := range aliases {
		if v, ok := flat[strings.ToLower(a)]; ok && strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func mapRowToItem(row map[string]any, defaultKind string) Item {
	flat := map[string]string{}
	// 如果存在 subject 嵌套（豆瓣接口原始导出结构），先展开 subject 字段
	if subj, ok := row["subject"].(map[string]any); ok {
		for k, v := range subj {
			flat[strings.ToLower(strings.TrimSpace(k))] = anyToString(v)
		}
	}
	for k, v := range row {
		if k == "subject" {
			continue
		}
		flat[strings.ToLower(strings.TrimSpace(k))] = anyToString(v)
	}
	return flatFieldsToItem(flat, defaultKind)
}

func flatFieldsToItem(flat map[string]string, defaultKind string) Item {
	title := pickField(flat, "标题", "片名", "书名", "名称", "作品名", "title", "name", "subject_title")
	if title == "" {
		return Item{}
	}
	doubanURL := pickField(flat, "豆瓣链接", "链接", "条目链接", "网址", "douban_url", "url", "link", "alt")
	doubanID := pickField(flat, "豆瓣条目id", "豆瓣id", "条目id", "douban_id", "subject_id", "id")
	if doubanID == "" && doubanURL != "" {
		doubanID = extractDoubanID(doubanURL)
	} else if doubanID != "" {
		if extracted := extractDoubanID(doubanID); extracted != "" {
			doubanID = extracted
		}
	}

	rawKind := pickField(flat, "kind", "大类", "类别", "频道")
	kind := normalizeKind(rawKind)
	if kind == "" {
		kind = inferKindFromURL(doubanURL)
	}
	rawStatus := pickField(flat, "状态", "标记状态", "观看状态", "阅读状态", "status", "state")
	if kind == "" {
		if strings.Contains(rawStatus, "读") {
			kind = "reading"
		} else if strings.Contains(rawStatus, "看") {
			kind = "watching"
		}
	}
	if kind == "" {
		kind = defaultKind
	}

	rawInfo := pickField(flat, "影片信息", "简介", "信息", "card_subtitle", "intro", "info", "metadata")
	infoRegion, infoDirector, infoGenres := parseDoubanFilmInfo(rawInfo)

	creator := pickField(flat, "导演", "作者", "创作者", "director", "directors", "author", "authors", "creator")
	if creator == "" && infoDirector != "" {
		creator = infoDirector
	}
	year := pickField(flat, "年份", "上映年份", "出版年", "出版年份", "year", "pubdate", "release_year")
	if year != "" {
		if m := reYear4.FindString(year); m != "" {
			year = m
		}
	} else if rawInfo != "" {
		if m := reYear4.FindString(rawInfo); m != "" {
			year = m
		}
	}
	region := pickField(flat, "国家", "地区", "制片国家/地区", "出版社", "region", "country", "countries", "publisher")
	if region == "" && infoRegion != "" {
		region = infoRegion
	}
	ratingStr := pickField(flat, "星级", "我的评分", "个人评分", "我的评分(10分)", "打分", "评分", "rating", "my_rating", "score", "star")
	dateStr := pickField(flat, "标记日期", "观看日期", "阅读日期", "打分日期", "创建日期", "日期", "时间", "date", "create_time", "created_at", "updated_at", "watch_date", "read_date")
	tagsRaw := pickField(flat, "我的标签", "个人标签", "标签", "tags", "genres", "tag")
	comment := pickField(flat, "我的短评", "短评", "评论", "评价", "影评", "书评", "comment", "review", "short_comment")
	notes := pickField(flat, "笔记", "书摘", "备注", "notes", "note")
	cover := pickField(flat, "封面链接", "封面", "海报", "图片", "封面图", "cover", "poster", "pic", "image", "cover_url")
	origTitle := pickField(flat, "原名/别名", "原名", "外文名", "original_title", "aka")
	rawSubtype := pickField(flat, "子类型", "类型", "分类", "格式", "subtype", "category", "type")

	tags := splitFlexibleTags(tagsRaw)
	if len(tags) == 0 && len(infoGenres) > 0 {
		tags = normalizeTags(infoGenres)
	}
	subtype := inferSubtype(kind, rawSubtype, rawInfo, tags)
	rating := parseDoubanRating(ratingStr)
	source := "manual"
	if doubanURL != "" || doubanID != "" || strings.Contains(strings.ToLower(pickField(flat, "source", "来源")), "douban") || strings.Contains(pickField(flat, "来源"), "豆瓣") {
		source = "douban"
	}

	return Item{
		Kind:          kind,
		Subtype:       subtype,
		Title:         title,
		OriginalTitle: origTitle,
		Creator:       creator,
		Year:          year,
		Region:        region,
		Status:        normalizeStatus(rawStatus),
		Rating:        rating,
		Date:          normalizeDateStr(dateStr),
		Tags:          tags,
		Comment:       comment,
		Notes:         notes,
		Cover:         cover,
		Source:        source,
		DoubanID:      doubanID,
		DoubanURL:     doubanURL,
		IsFavorite:    rating >= 5,
	}
}

func parseImportCSV(content, defaultKind string) ([]Item, error) {
	// 自动判断逗号还是制表符分隔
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

	records, err := cr.ReadAll()
	if err != nil {
		return nil, fmt.Errorf("CSV 解析失败: %v", err)
	}
	if len(records) < 2 {
		return nil, fmt.Errorf("CSV 至少需要包含表头和一行数据")
	}

	headers := make([]string, len(records[0]))
	for i, h := range records[0] {
		headers[i] = strings.ToLower(strings.TrimSpace(strings.TrimPrefix(h, "\uFEFF")))
	}

	out := make([]Item, 0, len(records)-1)
	for _, rec := range records[1:] {
		flat := map[string]string{}
		nonEmpty := false
		for i, val := range rec {
			if i >= len(headers) || headers[i] == "" {
				continue
			}
			v := strings.TrimSpace(val)
			if v != "" {
				nonEmpty = true
				flat[headers[i]] = v
			}
		}
		if !nonEmpty {
			continue
		}
		it := flatFieldsToItem(flat, defaultKind)
		if it.Title != "" {
			out = append(out, it)
		}
	}
	return out, nil
}

type importResult struct {
	Mode          string `json:"mode"`
	Total         int    `json:"total"`
	Inserted      int    `json:"inserted"`
	Updated       int    `json:"updated"`
	Skipped       int    `json:"skipped"`
	ReadingCount  int    `json:"reading_count"`
	WatchingCount int    `json:"watching_count"`
}

func upsertImportedItems(db *sql.DB, items []Item, mode string, replaceKind string) (importResult, error) {
	res := importResult{Mode: mode, Total: len(items)}
	tx, err := db.Begin()
	if err != nil {
		return res, err
	}
	defer tx.Rollback()

	if mode == "replace" {
		if replaceKind != "" {
			if _, err := tx.Exec(`DELETE FROM library_items WHERE kind = ?`, replaceKind); err != nil {
				return res, err
			}
		} else {
			if _, err := tx.Exec(`DELETE FROM library_items`); err != nil {
				return res, err
			}
		}
	}

	// 建立现有数据索引用于去重（优先 douban_id，其次 kind+title+date）
	byDouban := map[string]int64{}
	byTitleDate := map[string]int64{}
	byTitleOnly := map[string]int64{}
	if rows, err := tx.Query(`SELECT id, kind, title, date, douban_id FROM library_items`); err == nil {
		for rows.Next() {
			var id int64
			var k, t, d, did string
			if rows.Scan(&id, &k, &t, &d, &did) == nil {
				if did != "" {
					byDouban[k+"|"+did] = id
				}
				tk := k + "|" + strings.ToLower(strings.TrimSpace(t))
				byTitleDate[tk+"|"+d] = id
				if _, exists := byTitleOnly[tk]; !exists {
					byTitleOnly[tk] = id
				}
			}
		}
		rows.Close()
	}

	now := time.Now().UnixMilli()
	for _, it := range items {
		it.Kind = normalizeKind(it.Kind)
		if it.Kind == "" {
			it.Kind = "watching"
		}
		if it.Kind == "reading" {
			res.ReadingCount++
		} else {
			res.WatchingCount++
		}
		it.Title = strings.TrimSpace(it.Title)
		if it.Title == "" {
			res.Skipped++
			continue
		}
		if it.Subtype == "" {
			it.Subtype = defaultSubtype(it.Kind)
		}
		it.Status = normalizeStatus(it.Status)
		it.Rating = normalizeRating(it.Rating)
		it.Tags = normalizeTags(it.Tags)
		tagsJSON, _ := json.Marshal(it.Tags)

		var existingID int64
		if it.DoubanID != "" {
			existingID = byDouban[it.Kind+"|"+it.DoubanID]
		}
		tk := it.Kind + "|" + strings.ToLower(it.Title)
		if existingID == 0 && it.Date != "" {
			existingID = byTitleDate[tk+"|"+it.Date]
		}
		if existingID == 0 && it.Date == "" {
			existingID = byTitleOnly[tk]
		}

		if existingID > 0 {
			if mode == "skip" {
				res.Skipped++
				continue
			}
			_, err := tx.Exec(`
				UPDATE library_items SET
					subtype = CASE WHEN ? != '' THEN ? ELSE subtype END,
					original_title = CASE WHEN ? != '' THEN ? ELSE original_title END,
					creator = CASE WHEN ? != '' THEN ? ELSE creator END,
					year = CASE WHEN ? != '' THEN ? ELSE year END,
					region = CASE WHEN ? != '' THEN ? ELSE region END,
					status = ?,
					rating = CASE WHEN ? > 0 THEN ? ELSE rating END,
					date = CASE WHEN ? != '' THEN ? ELSE date END,
					tags = CASE WHEN ? != '[]' THEN ? ELSE tags END,
					comment = CASE WHEN ? != '' THEN ? ELSE comment END,
					notes = CASE WHEN ? != '' THEN ? ELSE notes END,
					cover = CASE WHEN ? != '' THEN ? ELSE cover END,
					douban_id = CASE WHEN ? != '' THEN ? ELSE douban_id END,
					douban_url = CASE WHEN ? != '' THEN ? ELSE douban_url END,
					updated_at = ?
				WHERE id = ?
			`,
				it.Subtype, it.Subtype,
				it.OriginalTitle, it.OriginalTitle,
				it.Creator, it.Creator,
				it.Year, it.Year,
				it.Region, it.Region,
				it.Status,
				it.Rating, it.Rating,
				it.Date, it.Date,
				string(tagsJSON), string(tagsJSON),
				it.Comment, it.Comment,
				it.Notes, it.Notes,
				it.Cover, it.Cover,
				it.DoubanID, it.DoubanID,
				it.DoubanURL, it.DoubanURL,
				now, existingID,
			)
			if err != nil {
				return res, err
			}
			res.Updated++
			continue
		}

		createdAt := it.CreatedAt
		if createdAt <= 0 {
			createdAt = now
		}
		r, err := tx.Exec(`
			INSERT INTO library_items (
				kind, subtype, title, original_title, creator, year, region, status, rating,
				progress, date, tags, comment, notes, cover, source, douban_id, douban_url,
				is_favorite, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`,
			it.Kind, it.Subtype, it.Title, it.OriginalTitle, it.Creator, it.Year, it.Region,
			it.Status, it.Rating, it.Progress, it.Date, string(tagsJSON),
			it.Comment, it.Notes, it.Cover, it.Source, it.DoubanID, it.DoubanURL,
			boolToInt(it.IsFavorite), createdAt, now,
		)
		if err != nil {
			return res, err
		}
		newID, _ := r.LastInsertId()
		if it.DoubanID != "" {
			byDouban[it.Kind+"|"+it.DoubanID] = newID
		}
		byTitleDate[tk+"|"+it.Date] = newID
		if _, ok := byTitleOnly[tk]; !ok {
			byTitleOnly[tk] = newID
		}
		res.Inserted++
	}

	if err := tx.Commit(); err != nil {
		return res, err
	}
	return res, nil
}

// ========== 豆瓣公开 RSS 同步 ==========

type rssFeed struct {
	Channel struct {
		Title string    `xml:"title"`
		Items []rssItem `xml:"item"`
	} `xml:"channel"`
}

type rssItem struct {
	Title       string `xml:"title"`
	Link        string `xml:"link"`
	Description string `xml:"description"`
	PubDate     string `xml:"pubDate"`
}

func extractDoubanUser(raw string) string {
	s := strings.TrimSpace(raw)
	if m := reDoubanPeople.FindStringSubmatch(s); len(m) >= 2 {
		return strings.Trim(m[1], "/")
	}
	s = strings.Trim(s, "/")
	if strings.ContainsAny(s, " /?#") {
		return ""
	}
	return s
}

func parseDoubanRSSXML(data []byte, kindFilter string) ([]Item, error) {
	var feed rssFeed
	if err := xml.Unmarshal(data, &feed); err != nil {
		return nil, fmt.Errorf("解析豆瓣 RSS XML 失败: %v", err)
	}
	out := make([]Item, 0, len(feed.Channel.Items))
	for _, ri := range feed.Channel.Items {
		link := strings.TrimSpace(ri.Link)
		kind := inferKindFromURL(link)
		if kind == "" {
			// 跳过音乐、游戏等其他非书影音条目
			continue
		}
		if kindFilter != "" && kind != kindFilter {
			continue
		}

		rawTitle := strings.TrimSpace(ri.Title)
		status := "done"
		title := rawTitle
		prefixes := []struct {
			p string
			s string
		}{
			{"看过", "done"}, {"读过", "done"},
			{"在看", "doing"}, {"在读", "doing"},
			{"想看", "wish"}, {"想读", "wish"},
		}
		for _, pf := range prefixes {
			if strings.HasPrefix(rawTitle, pf.p) {
				status = pf.s
				title = strings.TrimSpace(strings.TrimPrefix(rawTitle, pf.p))
				break
			}
		}
		if title == "" {
			continue
		}

		desc := html.UnescapeString(ri.Description)
		cover := ""
		if m := reImgSrc.FindStringSubmatch(desc); len(m) >= 2 {
			cover = strings.TrimSpace(m[1])
		}
		plain := strings.ReplaceAll(desc, "</p>", "\n")
		plain = strings.ReplaceAll(plain, "<br/>", "\n")
		plain = strings.ReplaceAll(plain, "<br>", "\n")
		plain = reHTMLTag.ReplaceAllString(plain, "")

		var rating float64
		var tags []string
		var commentLines []string
		for _, line := range strings.Split(plain, "\n") {
			l := strings.TrimSpace(line)
			if l == "" {
				continue
			}
			switch {
			case strings.HasPrefix(l, "推荐:") || strings.HasPrefix(l, "推荐："):
				rating = parseDoubanRating(l)
			case strings.HasPrefix(l, "标签:") || strings.HasPrefix(l, "标签："):
				v := strings.TrimSpace(strings.TrimPrefix(strings.TrimPrefix(l, "标签:"), "标签："))
				tags = splitFlexibleTags(v)
			case strings.HasPrefix(l, "备注:") || strings.HasPrefix(l, "备注："):
				v := strings.TrimSpace(strings.TrimPrefix(strings.TrimPrefix(l, "备注:"), "备注："))
				if v != "" {
					commentLines = append(commentLines, v)
				}
			}
		}

		out = append(out, Item{
			Kind:       kind,
			Subtype:    inferSubtype(kind, "", title, tags),
			Title:      title,
			Status:     status,
			Rating:     rating,
			Date:       normalizeDateStr(ri.PubDate),
			Tags:       tags,
			Comment:    strings.Join(commentLines, "\n"),
			Cover:      cover,
			Source:     "douban",
			DoubanID:   extractDoubanID(link),
			DoubanURL:  link,
			IsFavorite: rating >= 5,
		})
	}
	return out, nil
}

func doubanRSSHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var req struct {
			DoubanUser string `json:"douban_user"`
			Kind       string `json:"kind"` // "all" | "reading" | "watching"
			Mode       string `json:"mode"` // "merge" | "skip"
		}
		if err := util.DecodeJSON(r, &req); err != nil {
			util.WriteJSON(w, 400, map[string]string{"error": "请求 JSON 无效: " + err.Error()})
			return
		}
		user := extractDoubanUser(req.DoubanUser)
		if user == "" {
			util.WriteJSON(w, 400, map[string]string{"error": "请输入有效的豆瓣用户名/ID 或主页链接（如 https://www.douban.com/people/xxxx/）"})
			return
		}
		mode := strings.ToLower(strings.TrimSpace(req.Mode))
		if mode != "skip" {
			mode = "merge"
		}
		kindFilter := normalizeKind(req.Kind)

		rssURL := fmt.Sprintf("https://www.douban.com/feed/people/%s/interests", user)
		client := &http.Client{
			Timeout:   15 * time.Second,
			Transport: &http.Transport{Proxy: http.ProxyFromEnvironment},
		}
		httpReq, _ := http.NewRequestWithContext(r.Context(), http.MethodGet, rssURL, nil)
		httpReq.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
		httpReq.Header.Set("Accept", "application/rss+xml, application/xml, text/xml, */*")

		resp, err := client.Do(httpReq)
		if err != nil {
			util.WriteJSON(w, 502, map[string]string{"error": "请求豆瓣 RSS 失败（请检查网络或改用 CSV/JSON 文件导入）: " + err.Error()})
			return
		}
		defer resp.Body.Close()
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
		if resp.StatusCode != 200 {
			util.WriteJSON(w, 502, map[string]string{"error": fmt.Sprintf("豆瓣 RSS 返回 HTTP %d（可能该主页未公开或暂时限流，建议使用 CSV/JSON 文件导入）", resp.StatusCode)})
			return
		}

		items, err := parseDoubanRSSXML(body, kindFilter)
		if err != nil {
			util.WriteJSON(w, 502, map[string]string{"error": err.Error()})
			return
		}
		if len(items) == 0 {
			util.WriteJSON(w, 200, importResult{Mode: mode})
			return
		}
		stats, err := upsertImportedItems(db, items, mode, "")
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		util.WriteJSON(w, 200, stats)
	}
}
