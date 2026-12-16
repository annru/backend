package diary

import (
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"homeserver/internal/util"
)

// EDiaryImportOptions 控制 eDiary HTML 导出目录的导入行为。
type EDiaryImportOptions struct {
	SourceDir   string `json:"source_dir"`   // 导出根目录（如 E:\eDiary_export）
	IncludeDocs bool   `json:"include_docs"` // 是否一并导入「文档」目录
	AddSourceTag bool  `json:"add_source_tag"` // 是否统一添加 "eDiary" 标签
	DryRun      bool   `json:"dry_run"`      // 仅预览统计，不写入数据库或复制文件
}

// EDiaryImportSample 返回预览样例，方便用户在界面确认解析效果。
type EDiaryImportSample struct {
	Kind        string   `json:"kind"` // "diary" | "doc"
	DiaryDate   string   `json:"diary_date"`
	Title       string   `json:"title"`
	Location    string   `json:"location"`
	Weather     string   `json:"weather"`
	Tags        []string `json:"tags"`
	ImageCount  int      `json:"image_count"`
	AttachCount int      `json:"attach_count"`
	WordCount   int      `json:"word_count"`
	Excerpt     string   `json:"excerpt"`
}

// EDiaryImportResult 导入/预览统计结果。
type EDiaryImportResult struct {
	DryRun          bool                 `json:"dry_run"`
	SourceDir       string               `json:"source_dir"`
	TotalFound      int                  `json:"total_found"`
	DiariesFound    int                  `json:"diaries_found"`
	DocsFound       int                  `json:"docs_found"`
	Imported        int                  `json:"imported"`
	ImportedDiaries int                  `json:"imported_diaries"`
	ImportedDocs    int                  `json:"imported_docs"`
	Skipped         int                  `json:"skipped"`
	ImagesSaved     int                  `json:"images_saved"`
	AttachmentsSaved int                 `json:"attachments_saved"`
	AudioSaved      int                  `json:"audio_saved"`
	FilesSaved      int                  `json:"files_saved"`
	EarliestDate    string               `json:"earliest_date"`
	LatestDate      string               `json:"latest_date"`
	Errors          []string             `json:"errors"`
	Samples         []EDiaryImportSample `json:"samples"`
}

var (
	reBodyTag      = regexp.MustCompile(`(?is)<body[^>]*>(.*)</body>`)
	reScriptStyle  = regexp.MustCompile(`(?is)<(script|style)[^>]*>.*?</(script|style)>`)
	reImgTag       = regexp.MustCompile(`(?is)<img[^>]+src\s*=\s*["']([^"']+)["'][^>]*>`)
	reBlockBreak   = regexp.MustCompile(`(?i)</?(p|div|br|tr|li|h[1-6]|hr|blockquote)\b[^>]*>`)
	reCellBreak    = regexp.MustCompile(`(?i)</(td|th)\s*>`)
	reAnyTag       = regexp.MustCompile(`(?s)<[^>]+>`)
	reDirDate      = regexp.MustCompile(`^(\d{4})-(\d{1,2})-(\d{1,2})$`)
	reCNDate       = regexp.MustCompile(`(\d{4})年(\d{1,2})月(\d{1,2})日`)
	reHeaderPrefix = regexp.MustCompile(`^\s*(?:(\d{4})年(\d{1,2})月(\d{1,2})日|(\d{4})-(\d{1,2})-(\d{1,2}))`)
	reHeaderTime   = regexp.MustCompile(`\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b`)
	reWeekdayText  = regexp.MustCompile(`(?:星期|周)[一二三四五六日天]`)
	reLocationHead = regexp.MustCompile(`^\s*[(（]([^()（）]{1,24})[)）]\s*(.*)$`)

	reDocYMD       = regexp.MustCompile(`(\d{4})-(\d{1,2})-(\d{1,2})`)
	reDocYMDCompact = regexp.MustCompile(`\b((?:19|20)\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\b`)
	reDocYM        = regexp.MustCompile(`((?:19|20)\d{2})[-年](\d{1,2})月`)
	reDocHalfYear  = regexp.MustCompile(`((?:19|20)\d{2})\s*下半年`)
	reDocYear      = regexp.MustCompile(`((?:19|20)\d{2})\s*年`)
)

func importEDiaryHandler(db *sql.DB, storageRoot string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", 405)
			return
		}
		var opts EDiaryImportOptions
		if err := util.DecodeJSON(r, &opts); err != nil {
			util.WriteJSON(w, 400, map[string]string{"error": "invalid json: " + err.Error()})
			return
		}
		opts.SourceDir = strings.TrimSpace(opts.SourceDir)
		if opts.SourceDir == "" {
			util.WriteJSON(w, 400, map[string]string{"error": "请填写 eDiary 导出目录路径"})
			return
		}
		res, err := ImportEDiaryDir(db, storageRoot, opts)
		if err != nil {
			util.WriteJSON(w, 400, map[string]string{"error": err.Error()})
			return
		}
		util.WriteJSON(w, 200, res)
	}
}

type ediaryTask struct {
	htmlPath  string
	sourceKey string
	isDoc     bool
	docDirs   []string // 相对于「文档」根目录的子目录列表
}

// ImportEDiaryDir 扫描并导入 eDiary 导出的 HTML 目录。
func ImportEDiaryDir(db *sql.DB, storageRoot string, opts EDiaryImportOptions) (*EDiaryImportResult, error) {
	InitSchema(db)

	srcDir := filepath.Clean(strings.TrimSpace(opts.SourceDir))
	info, err := os.Stat(srcDir)
	if err != nil || !info.IsDir() {
		return nil, fmt.Errorf("导出目录不存在或不可访问: %s", srcDir)
	}

	var tasks []ediaryTask
	diarySub := filepath.Join(srcDir, "日记")
	docSub := filepath.Join(srcDir, "文档")
	hasDiarySub := isDir(diarySub)
	hasDocSub := isDir(docSub)

	if hasDiarySub || hasDocSub {
		if hasDiarySub {
			if err := collectHTMLTasks(diarySub, false, "日记", &tasks); err != nil {
				return nil, err
			}
		}
		if opts.IncludeDocs && hasDocSub {
			if err := collectHTMLTasks(docSub, true, "文档", &tasks); err != nil {
				return nil, err
			}
		}
	} else {
		// 兼容用户直接指定「日记」子目录的情况
		if err := collectHTMLTasks(srcDir, false, filepath.Base(srcDir), &tasks); err != nil {
			return nil, err
		}
	}

	sort.Slice(tasks, func(i, j int) bool {
		return tasks[i].htmlPath < tasks[j].htmlPath
	})

	// 查已导入的 source_key 实现幂等去重
	existingKeys := map[string]bool{}
	if rows, err := db.Query(`SELECT source_key FROM diaries WHERE source_key != ''`); err == nil {
		for rows.Next() {
			var k string
			if err := rows.Scan(&k); err == nil && k != "" {
				existingKeys[k] = true
			}
		}
		rows.Close()
	}

	mediaDir := filepath.Join(storageRoot, filepath.FromSlash(mediaRelDir))
	attachDir := filepath.Join(storageRoot, filepath.FromSlash(attachmentRelDir))
	if !opts.DryRun {
		if err := os.MkdirAll(mediaDir, 0o755); err != nil {
			return nil, err
		}
		if err := os.MkdirAll(attachDir, 0o755); err != nil {
			return nil, err
		}
	}

	res := &EDiaryImportResult{
		DryRun:    opts.DryRun,
		SourceDir: srcDir,
		Errors:    []string{},
		Samples:   []EDiaryImportSample{},
	}

	var usedTags []string
	seenTag := map[string]bool{}
	recordTag := func(t string) {
		if t != "" && !seenTag[t] {
			seenTag[t] = true
			usedTags = append(usedTags, t)
		}
	}

	for _, task := range tasks {
		res.TotalFound++
		if task.isDoc {
			res.DocsFound++
		} else {
			res.DiariesFound++
		}

		if existingKeys[task.sourceKey] {
			res.Skipped++
			continue
		}

		parsed, err := parseEDiaryHTML(task, opts, mediaDir, attachDir)
		if err != nil {
			res.Errors = append(res.Errors, fmt.Sprintf("%s: %v", task.sourceKey, err))
			continue
		}

		if res.EarliestDate == "" || (parsed.DiaryDate != "" && parsed.DiaryDate < res.EarliestDate) {
			res.EarliestDate = parsed.DiaryDate
		}
		if res.LatestDate == "" || (parsed.DiaryDate != "" && parsed.DiaryDate > res.LatestDate) {
			res.LatestDate = parsed.DiaryDate
		}

		res.ImagesSaved += len(parsed.Images)
		res.AttachmentsSaved += len(parsed.Attachments)
		for _, a := range parsed.Attachments {
			if a.Kind == "audio" {
				res.AudioSaved++
			} else {
				res.FilesSaved++
			}
		}

		// 记录最多 8 条代表性样例（涵盖日记、文档、带图/附件）
		if len(res.Samples) < 8 || (task.isDoc && countDocSamples(res.Samples) < 3) || (len(parsed.Attachments) > 0 && len(res.Samples) < 12) {
			excerpt := strings.ReplaceAll(strings.TrimSpace(parsed.Content), "\n", " ")
			if runes := []rune(excerpt); len(runes) > 70 {
				excerpt = string(runes[:70]) + "…"
			}
			kind := "diary"
			if task.isDoc {
				kind = "doc"
			}
			res.Samples = append(res.Samples, EDiaryImportSample{
				Kind:        kind,
				DiaryDate:   parsed.DiaryDate,
				Title:       parsed.Title,
				Location:    parsed.Location,
				Weather:     parsed.Weather,
				Tags:        parsed.Tags,
				ImageCount:  len(parsed.Images),
				AttachCount: len(parsed.Attachments),
				WordCount:   parsed.WordCount,
				Excerpt:     excerpt,
			})
		}

		if opts.DryRun {
			res.Imported++
			if task.isDoc {
				res.ImportedDocs++
			} else {
				res.ImportedDiaries++
			}
			continue
		}

		tagsJSON, _ := json.Marshal(parsed.Tags)
		imagesJSON, _ := json.Marshal(parsed.Images)
		attachJSON, _ := json.Marshal(parsed.Attachments)

		_, err = db.Exec(
			`INSERT INTO diaries(diary_date, title, content, mood, weather, location, tags, images, attachments,
			                     is_favorite, is_pinned, word_count, source_key, created_at, updated_at)
			 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			parsed.DiaryDate, parsed.Title, parsed.Content, parsed.Mood, parsed.Weather, parsed.Location,
			string(tagsJSON), string(imagesJSON), string(attachJSON),
			0, 0, parsed.WordCount, task.sourceKey, parsed.CreatedAt, parsed.UpdatedAt,
		)
		if err != nil {
			res.Errors = append(res.Errors, fmt.Sprintf("写入失败 %s: %v", task.sourceKey, err))
			continue
		}
		existingKeys[task.sourceKey] = true
		for _, t := range parsed.Tags {
			recordTag(t)
		}
		res.Imported++
		if task.isDoc {
			res.ImportedDocs++
		} else {
			res.ImportedDiaries++
		}
	}

	if !opts.DryRun && len(usedTags) > 0 {
		ensureImportedTags(db, usedTags)
	}

	return res, nil
}

func countDocSamples(samples []EDiaryImportSample) int {
	n := 0
	for _, s := range samples {
		if s.Kind == "doc" {
			n++
		}
	}
	return n
}

func isDir(p string) bool {
	fi, err := os.Stat(p)
	return err == nil && fi.IsDir()
}

func collectHTMLTasks(root string, isDoc bool, keyPrefix string, out *[]ediaryTask) error {
	return filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			// 跳过 .html.附件 附属目录，它们随主 HTML 一起处理
			if strings.HasSuffix(strings.ToLower(d.Name()), ".附件") {
				return filepath.SkipDir
			}
			return nil
		}
		ext := strings.ToLower(filepath.Ext(d.Name()))
		if ext != ".html" && ext != ".htm" {
			return nil
		}
		rel, err := filepath.Rel(root, p)
		if err != nil {
			return err
		}
		relSlash := filepath.ToSlash(rel)
		var docDirs []string
		if isDoc {
			dirPart := filepath.ToSlash(filepath.Dir(rel))
			if dirPart != "." && dirPart != "" {
				for _, seg := range strings.Split(dirPart, "/") {
					seg = strings.TrimSpace(seg)
					if seg != "" {
						docDirs = append(docDirs, seg)
					}
				}
			}
		}
		*out = append(*out, ediaryTask{
			htmlPath:  p,
			sourceKey: "ediary:" + keyPrefix + "/" + relSlash,
			isDoc:     isDoc,
			docDirs:   docDirs,
		})
		return nil
	})
}

type parsedEDiary struct {
	DiaryDate   string
	Title       string
	Content     string
	Mood        string
	Weather     string
	Location    string
	Tags        []string
	Images      []string
	Attachments []Attachment
	WordCount   int
	CreatedAt   int64
	UpdatedAt   int64
}

func parseEDiaryHTML(task ediaryTask, opts EDiaryImportOptions, mediaDir, attachDir string) (*parsedEDiary, error) {
	rawBytes, err := os.ReadFile(task.htmlPath)
	if err != nil {
		return nil, err
	}
	raw := string(rawBytes)
	body := raw
	if m := reBodyTag.FindStringSubmatch(raw); len(m) == 2 {
		body = m[1]
	}
	body = reScriptStyle.ReplaceAllString(body, "")

	// 1. 提取内嵌图片（base64 或相对路径图片）
	var images []string
	imgSeen := map[string]bool{}
	addImg := func(relPath string) {
		if relPath != "" && !imgSeen[relPath] {
			imgSeen[relPath] = true
			images = append(images, relPath)
		}
	}

	imgMatches := reImgTag.FindAllStringSubmatch(body, -1)
	for _, m := range imgMatches {
		src := strings.TrimSpace(m[1])
		if strings.HasPrefix(strings.ToLower(src), "data:image/") {
			relPath, err := saveDataURIImage(src, mediaDir, opts.DryRun)
			if err == nil && relPath != "" {
				addImg(relPath)
			}
		} else if !strings.HasPrefix(strings.ToLower(src), "http://") && !strings.HasPrefix(strings.ToLower(src), "https://") {
			candidate := filepath.Join(filepath.Dir(task.htmlPath), filepath.FromSlash(html.UnescapeString(src)))
			if fi, err := os.Stat(candidate); err == nil && !fi.IsDir() {
				if relPath, err := copyFileToDiaryMedia(candidate, mediaDir, opts.DryRun); err == nil {
					addImg(relPath)
				}
			}
		}
	}

	// 2. HTML 转为整洁纯文本行
	text := reCellBreak.ReplaceAllString(body, "\t")
	text = reBlockBreak.ReplaceAllString(text, "\n")
	text = reAnyTag.ReplaceAllString(text, "")
	text = html.UnescapeString(text)
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.ReplaceAll(text, "\r", "\n")
	text = strings.ReplaceAll(text, "\u00a0", " ")

	rawLines := strings.Split(text, "\n")
	lines := make([]string, 0, len(rawLines))
	for _, ln := range rawLines {
		trimmed := strings.TrimSpace(ln)
		lines = append(lines, trimmed)
	}
	// 去掉开头连续空行
	for len(lines) > 0 && lines[0] == "" {
		lines = lines[1:]
	}

	// 3. 解析日期、时间、地点、天气与标题
	baseName := strings.TrimSuffix(filepath.Base(task.htmlPath), filepath.Ext(task.htmlPath))
	cleanBase := strings.TrimSpace(baseName)
	parentDirName := filepath.Base(filepath.Dir(task.htmlPath))

	diaryDate := ""
	location := ""
	weather := ""
	title := ""
	hour, minute, second := 12, 0, 0
	hasExactTime := false

	if !task.isDoc {
		// 日记：优先从父目录 YYYY-MM-DD 取日期
		if m := reDirDate.FindStringSubmatch(parentDirName); len(m) == 4 {
			diaryDate = formatDateParts(m[1], m[2], m[3])
		}
		// 解析第一行题头
		if len(lines) > 0 && reHeaderPrefix.MatchString(lines[0]) {
			hDate, hHour, hMin, hSec, hHasTime, hLoc, hWeather := parseEDiaryHeaderLine(lines[0])
			if diaryDate == "" && hDate != "" {
				diaryDate = hDate
			}
			if hHasTime {
				hour, minute, second = hHour, hMin, hSec
				hasExactTime = true
			}
			location = hLoc
			weather = formatWeatherWithEmoji(hWeather)
			lines = lines[1:]
			for len(lines) > 0 && lines[0] == "" {
				lines = lines[1:]
			}
		}
		// 标题：若文件名不是纯日期且不是 (无标题)
		if cleanBase != "" && cleanBase != "(无标题)" && cleanBase != diaryDate && !reDirDate.MatchString(cleanBase) {
			title = cleanBase
		}
	} else {
		// 文档：标题取文件名，日期优先从文件名提取，其次看正文前 3 行，再回退文件修改时间
		if cleanBase != "" && cleanBase != "(无标题)" {
			title = cleanBase
		}
		diaryDate = inferDocDate(cleanBase, lines, task.htmlPath)
	}

	if diaryDate == "" {
		if fi, err := os.Stat(task.htmlPath); err == nil {
			diaryDate = fi.ModTime().Format("2006-01-02")
		} else {
			diaryDate = time.Now().Format("2006-01-02")
		}
	}

	// 去除正文开头与 title 完全重复的标题行（最多去重 2 次，兼容 eDiary 自动输出标题 + 原文首行自带标题）
	if title != "" {
		normTitle := collapseSpaces(title)
		for removed := 0; removed < 2 && len(lines) > 0; removed++ {
			if collapseSpaces(lines[0]) == normTitle {
				lines = lines[1:]
				for len(lines) > 0 && lines[0] == "" {
					lines = lines[1:]
				}
			} else {
				break
			}
		}
	}

	// 压缩正文多余连续空行（最多保留 1 个空行）
	content := joinCleanParagraphs(lines)

	// 4. 扫描附属目录 `<htmlPath>.附件`
	var attachments []Attachment
	attDir := task.htmlPath + ".附件"
	if isDir(attDir) {
		entries, err := os.ReadDir(attDir)
		if err == nil {
			sort.Slice(entries, func(i, j int) bool { return entries[i].Name() < entries[j].Name() })
			for _, de := range entries {
				if de.IsDir() {
					continue
				}
				full := filepath.Join(attDir, de.Name())
				ext := strings.ToLower(filepath.Ext(de.Name()))
				if allowedImageExts[ext] {
					if relPath, err := copyFileToDiaryMedia(full, mediaDir, opts.DryRun); err == nil {
						addImg(relPath)
					}
				} else {
					if att, err := copyFileToDiaryAttachment(full, de.Name(), attachDir, opts.DryRun); err == nil {
						attachments = append(attachments, att)
					}
				}
			}
		}
	}

	// 5. 组装标签
	tags := make([]string, 0, 4)
	if opts.AddSourceTag {
		tags = append(tags, "eDiary")
	}
	if task.isDoc {
		tags = append(tags, "文档")
		tags = append(tags, task.docDirs...)
	}
	tags = cleanStringSlice(tags)

	// 6. 计算精确时间戳（按本地时区）
	createdAt := time.Now().UnixMilli()
	if t, err := time.ParseInLocation("2006-01-02", diaryDate, time.Local); err == nil {
		if hasExactTime {
			t = time.Date(t.Year(), t.Month(), t.Day(), hour, minute, second, 0, time.Local)
		} else {
			t = time.Date(t.Year(), t.Month(), t.Day(), 12, 0, 0, 0, time.Local)
		}
		createdAt = t.UnixMilli()
	}

	if images == nil {
		images = []string{}
	}
	if attachments == nil {
		attachments = []Attachment{}
	}

	wc := countWords(title) + countWords(content)
	return &parsedEDiary{
		DiaryDate:   diaryDate,
		Title:       title,
		Content:     content,
		Mood:        "",
		Weather:     weather,
		Location:    location,
		Tags:        tags,
		Images:      images,
		Attachments: attachments,
		WordCount:   wc,
		CreatedAt:   createdAt,
		UpdatedAt:   createdAt,
	}, nil
}

func parseEDiaryHeaderLine(line string) (dateStr string, hour, minute, second int, hasTime bool, location, weather string) {
	rest := strings.TrimSpace(line)

	// 提取日期并去除重复出现的日期（如 "2026年12月1日2026年12月1日 ..."）
	if m := reCNDate.FindStringSubmatch(rest); len(m) == 4 {
		dateStr = formatDateParts(m[1], m[2], m[3])
		rest = reCNDate.ReplaceAllString(rest, " ")
	} else if m := reDocYMD.FindStringSubmatch(rest); len(m) == 4 {
		dateStr = formatDateParts(m[1], m[2], m[3])
		rest = reDocYMD.ReplaceAllString(rest, " ")
	}

	// 去除星期
	rest = reWeekdayText.ReplaceAllString(rest, " ")

	// 提取时间 HH:MM(:SS)
	if m := reHeaderTime.FindStringSubmatch(rest); len(m) >= 3 {
		hour, _ = strconv.Atoi(m[1])
		minute, _ = strconv.Atoi(m[2])
		if m[3] != "" {
			second, _ = strconv.Atoi(m[3])
		}
		hasTime = true
		rest = reHeaderTime.ReplaceAllString(rest, " ")
	}

	// 清理分隔符与多余空白
	rest = strings.ReplaceAll(rest, "|", " ")
	rest = collapseSpaces(rest)

	// 提取城市地点，如 "(上海市) 多云转阴 15℃~23℃ <3级风"
	if m := reLocationHead.FindStringSubmatch(rest); len(m) == 3 {
		location = strings.TrimSpace(m[1])
		rest = strings.TrimSpace(m[2])
	}
	weather = strings.TrimSpace(rest)
	return
}

func formatDateParts(y, m, d string) string {
	yi, _ := strconv.Atoi(y)
	mi, _ := strconv.Atoi(m)
	di, _ := strconv.Atoi(d)
	if yi < 1900 || mi < 1 || mi > 12 || di < 1 || di > 31 {
		return ""
	}
	return fmt.Sprintf("%04d-%02d-%02d", yi, mi, di)
}

func inferDocDate(name string, bodyLines []string, filePath string) string {
	extractFromText := func(s string) string {
		if m := reDocYMD.FindStringSubmatch(s); len(m) == 4 {
			if d := formatDateParts(m[1], m[2], m[3]); d != "" {
				return d
			}
		}
		if m := reCNDate.FindStringSubmatch(s); len(m) == 4 {
			if d := formatDateParts(m[1], m[2], m[3]); d != "" {
				return d
			}
		}
		if m := reDocYMDCompact.FindStringSubmatch(s); len(m) == 4 {
			if d := formatDateParts(m[1], m[2], m[3]); d != "" {
				return d
			}
		}
		return ""
	}

	if d := extractFromText(name); d != "" {
		return d
	}
	if m := reDocYM.FindStringSubmatch(name); len(m) == 3 {
		if d := formatDateParts(m[1], m[2], "1"); d != "" {
			return d
		}
	}
	if m := reDocHalfYear.FindStringSubmatch(name); len(m) == 2 {
		if d := formatDateParts(m[1], "7", "1"); d != "" {
			return d
		}
	}
	if m := reDocYear.FindStringSubmatch(name); len(m) == 2 {
		if d := formatDateParts(m[1], "1", "1"); d != "" {
			return d
		}
	}
	// 兜底：检查正文前 3 个非空行（去掉可能重复的标题行后）
	checked := 0
	for _, ln := range bodyLines {
		s := strings.TrimSpace(ln)
		if s == "" || collapseSpaces(s) == collapseSpaces(name) {
			continue
		}
		if d := extractFromText(s); d != "" {
			return d
		}
		checked++
		if checked >= 3 {
			break
		}
	}
	if fi, err := os.Stat(filePath); err == nil {
		return fi.ModTime().Format("2006-01-02")
	}
	return time.Now().Format("2006-01-02")
}

func formatWeatherWithEmoji(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	// 如果已经自带 emoji 就不重复加
	for _, prefix := range []string{"☀️", "⛅", "☁️", "🌦️", "🌧️", "⛈️", "❄️", "🌫️", "💨"} {
		if strings.HasPrefix(s, prefix) {
			return s
		}
	}
	switch {
	case strings.Contains(s, "雷"):
		return "⛈️ " + s
	case strings.Contains(s, "雪"):
		return "❄️ " + s
	case strings.Contains(s, "暴雨") || strings.Contains(s, "大雨") || strings.Contains(s, "中雨"):
		return "🌧️ " + s
	case strings.Contains(s, "雨"):
		return "🌦️ " + s
	case strings.Contains(s, "雾") || strings.Contains(s, "霾") || strings.Contains(s, "沙"):
		return "🌫️ " + s
	case strings.Contains(s, "多云"):
		return "⛅ " + s
	case strings.Contains(s, "阴"):
		return "☁️ " + s
	case strings.Contains(s, "晴"):
		return "☀️ " + s
	case strings.Contains(s, "风"):
		return "💨 " + s
	default:
		return s
	}
}

func collapseSpaces(s string) string {
	return strings.Join(strings.Fields(s), " ")
}

func joinCleanParagraphs(lines []string) string {
	out := make([]string, 0, len(lines))
	prevEmpty := false
	for _, ln := range lines {
		if ln == "" {
			if len(out) == 0 || prevEmpty {
				continue
			}
			prevEmpty = true
			out = append(out, "")
		} else {
			prevEmpty = false
			out = append(out, ln)
		}
	}
	for len(out) > 0 && out[len(out)-1] == "" {
		out = out[:len(out)-1]
	}
	return strings.Join(out, "\n")
}

func saveDataURIImage(dataURI, mediaDir string, dryRun bool) (string, error) {
	comma := strings.IndexByte(dataURI, ',')
	if comma < 0 {
		return "", fmt.Errorf("invalid data uri")
	}
	meta := strings.ToLower(dataURI[:comma])
	b64 := strings.Map(func(r rune) rune {
		if r == ' ' || r == '\t' || r == '\r' || r == '\n' {
			return -1
		}
		return r
	}, dataURI[comma+1:])

	data, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		// 尝试 RawStdEncoding 兼容无 padding 的 base64
		data, err = base64.RawStdEncoding.DecodeString(strings.TrimRight(b64, "="))
		if err != nil {
			return "", err
		}
	}
	if len(data) == 0 {
		return "", fmt.Errorf("empty image data")
	}

	ext := ".jpg"
	switch {
	case strings.Contains(meta, "image/png"):
		ext = ".png"
	case strings.Contains(meta, "image/gif"):
		ext = ".gif"
	case strings.Contains(meta, "image/webp"):
		ext = ".webp"
	case strings.Contains(meta, "image/bmp"):
		ext = ".bmp"
	case strings.Contains(meta, "image/jpeg") || strings.Contains(meta, "image/jpg"):
		ext = ".jpg"
	}

	sum := sha256.Sum256(data)
	name := fmt.Sprintf("ediary_%s%s", hex.EncodeToString(sum[:8]), ext)
	relPath := filepath.ToSlash(filepath.Join(mediaRelDir, name))

	if !dryRun {
		dst := filepath.Join(mediaDir, name)
		if _, err := os.Stat(dst); os.IsNotExist(err) {
			if err := os.WriteFile(dst, data, 0o644); err != nil {
				return "", err
			}
		}
	}
	return relPath, nil
}

func copyFileToDiaryMedia(srcPath, mediaDir string, dryRun bool) (string, error) {
	data, err := os.ReadFile(srcPath)
	if err != nil {
		return "", err
	}
	ext := strings.ToLower(filepath.Ext(srcPath))
	if ext == ".jpeg" {
		ext = ".jpg"
	}
	if !allowedImageExts[ext] {
		return "", fmt.Errorf("unsupported image ext: %s", ext)
	}
	sum := sha256.Sum256(data)
	name := fmt.Sprintf("ediary_%s%s", hex.EncodeToString(sum[:8]), ext)
	relPath := filepath.ToSlash(filepath.Join(mediaRelDir, name))
	if !dryRun {
		dst := filepath.Join(mediaDir, name)
		if _, err := os.Stat(dst); os.IsNotExist(err) {
			if err := os.WriteFile(dst, data, 0o644); err != nil {
				return "", err
			}
		}
	}
	return relPath, nil
}

func copyFileToDiaryAttachment(srcPath, origName, attachDir string, dryRun bool) (Attachment, error) {
	fi, err := os.Stat(srcPath)
	if err != nil {
		return Attachment{}, err
	}
	f, err := os.Open(srcPath)
	if err != nil {
		return Attachment{}, err
	}
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		f.Close()
		return Attachment{}, err
	}
	f.Close()

	ext := strings.ToLower(filepath.Ext(origName))
	base := strings.TrimSuffix(fileNameSanitizer.Replace(origName), filepath.Ext(origName))
	if base == "" {
		base = "file"
	}
	if runes := []rune(base); len(runes) > 32 {
		base = string(runes[:32])
	}
	hashHex := hex.EncodeToString(h.Sum(nil)[:6])
	storedName := fmt.Sprintf("ediary_%s_%s%s", hashHex, base, ext)
	relPath := filepath.ToSlash(filepath.Join(attachmentRelDir, storedName))

	if !dryRun {
		dst := filepath.Join(attachDir, storedName)
		if _, err := os.Stat(dst); os.IsNotExist(err) {
			in, err := os.Open(srcPath)
			if err != nil {
				return Attachment{}, err
			}
			out, err := os.Create(dst)
			if err != nil {
				in.Close()
				return Attachment{}, err
			}
			_, copyErr := io.Copy(out, in)
			in.Close()
			closeErr := out.Close()
			if copyErr != nil || closeErr != nil {
				os.Remove(dst)
				return Attachment{}, fmt.Errorf("copy attachment failed")
			}
		}
	}

	kind := "file"
	if allowedAudioExts[ext] {
		kind = "audio"
	}
	return Attachment{
		Path: relPath,
		Name: origName,
		Size: fi.Size(),
		Kind: kind,
	}, nil
}

func ensureImportedTags(db *sql.DB, tags []string) {
	styleMap := map[string]struct {
		icon  string
		color string
	}{
		"eDiary":   {"📥", "#6366f1"},
		"文档":      {"📄", "#0ea5e9"},
		"个人健康记录": {"🏥", "#10b981"},
		"健康记录":    {"🏥", "#10b981"},
		"健康与预防":  {"🩺", "#14b8a6"},
		"健康知识讲堂": {"🩺", "#14b8a6"},
		"养生":      {"🍵", "#10b981"},
		"体重等数据":  {"⚖️", "#06b6d4"},
		"年度总结流水账": {"🗓️", "#f59e0b"},
		"目标与计划":  {"🎯", "#f59e0b"},
		"股票研究":    {"📈", "#ef4444"},
		"读书笔记":    {"📚", "#8b5cf6"},
		"生活经验记录": {"🌿", "#10b981"},
		"那些年吃过的亏": {"💡", "#f97316"},
	}
	now := time.Now().UnixMilli()
	for _, name := range tags {
		if name == "" {
			continue
		}
		icon := "🏷️"
		color := "#10b981"
		if st, ok := styleMap[name]; ok {
			icon = st.icon
			color = st.color
		}
		_, _ = db.Exec(
			`INSERT OR IGNORE INTO diary_tags(name, color, icon, sort_order, created_at) VALUES(?,?,?,0,?)`,
			name, color, icon, now,
		)
	}
}
