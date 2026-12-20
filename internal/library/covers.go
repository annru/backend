package library

import (
	"bytes"
	"context"
	"crypto/sha1"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"homeserver/internal/util"
)

var (
	reSeasonSuffix = regexp.MustCompile(`\s*(第[一二三四五六七八九十\d]+季|Season\s*\d+|S\d+)\s*$`)
	reAmazonV1     = regexp.MustCompile(`\._V1_[^.]*\.`)
)

var validImdbVideoQIDs = map[string]bool{
	"movie":        true,
	"tvSeries":     true,
	"tvMiniSeries": true,
	"tvMovie":      true,
	"tvSpecial":    true,
	"short":        true,
	"video":        true,
}

func newCoverHTTPClient() *http.Client {
	return &http.Client{
		Timeout:   12 * time.Second,
		Transport: &http.Transport{Proxy: http.ProxyFromEnvironment},
	}
}

type imdbSuggestResp struct {
	D []struct {
		ID  string `json:"id"`
		L   string `json:"l"`
		QID string `json:"qid"`
		Y   int    `json:"y"`
		I   *struct {
			ImageURL string `json:"imageUrl"`
		} `json:"i"`
	} `json:"d"`
}

func searchImdbPoster(ctx context.Context, client *http.Client, title, origTitle, yearStr string) string {
	targetYear, _ := strconv.Atoi(strings.TrimSpace(yearStr))

	// 构建去重查询词列表：优先片名、去掉季数后缀的片名、原名/外文名
	queries := make([]string, 0, 4)
	addQ := func(s string) {
		s = strings.TrimSpace(s)
		if s == "" {
			return
		}
		for _, ex := range queries {
			if strings.EqualFold(ex, s) {
				return
			}
		}
		queries = append(queries, s)
	}
	addQ(title)
	if cleaned := strings.TrimSpace(reSeasonSuffix.ReplaceAllString(title, "")); cleaned != "" && cleaned != title {
		addQ(cleaned)
	}
	if idx := strings.IndexAny(title, "：:"); idx > 1 {
		addQ(strings.TrimSpace(title[:idx]))
	}
	addQ(origTitle)
	if origTitle != "" {
		if cleaned := strings.TrimSpace(reSeasonSuffix.ReplaceAllString(origTitle, "")); cleaned != "" && cleaned != origTitle {
			addQ(cleaned)
		}
	}

	bestURL := ""
	bestScore := -1

	for qIdx, q := range queries {
		endpoint := fmt.Sprintf("https://v3.sg.media-imdb.com/suggestion/x/%s.json", url.PathEscape(q))
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
		if err != nil {
			continue
		}
		req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
		resp, err := client.Do(req)
		if err != nil {
			continue
		}
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512<<10))
		resp.Body.Close()
		if resp.StatusCode != 200 {
			continue
		}

		var data imdbSuggestResp
		if json.Unmarshal(body, &data) != nil {
			continue
		}
		for idx, c := range data.D {
			if c.I == nil || strings.TrimSpace(c.I.ImageURL) == "" {
				continue
			}
			if !validImdbVideoQIDs[c.QID] {
				continue
			}
			score := 10 - idx
			if score < 1 {
				score = 1
			}
			if qIdx == 0 {
				score += 5
			}
			if targetYear > 0 {
				if c.Y == 0 {
					continue
				}
				diff := c.Y - targetYear
				if diff < 0 {
					diff = -diff
				}
				if diff == 0 {
					score += 100
				} else if diff == 1 {
					score += 45
				} else if diff == 2 {
					score += 10
				} else {
					continue
				}
			}
			if origTitle != "" && strings.EqualFold(strings.TrimSpace(c.L), strings.TrimSpace(origTitle)) {
				score += 50
			}
			if score > bestScore {
				bestScore = score
				bestURL = c.I.ImageURL
			}
		}
		// 已经命中年份完全一致的高置信度结果，提前结束后续查询
		if bestScore >= 100 {
			break
		}
	}

	if bestURL != "" {
		// 将原图缩放为 360px 宽的轻量海报（约 20~40KB），加载快且足够清晰
		bestURL = reAmazonV1.ReplaceAllString(bestURL, "._V1_UX360_.")
	}
	return bestURL
}

type bgmSearchResp struct {
	Data []struct {
		Name   string `json:"name"`
		NameCN string `json:"name_cn"`
		Date   string `json:"date"`
		Images struct {
			Large  string `json:"large"`
			Common string `json:"common"`
			Medium string `json:"medium"`
		} `json:"images"`
	} `json:"data"`
}

func searchBangumiPoster(ctx context.Context, client *http.Client, title, yearStr string, subjectTypes []int) string {
	keyword := strings.TrimSpace(title)
	if keyword == "" {
		return ""
	}
	payload, _ := json.Marshal(map[string]any{
		"keyword": keyword,
		"filter":  map[string]any{"type": subjectTypes},
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.bgm.tv/v0/search/subjects?limit=5", bytes.NewReader(payload))
	if err != nil {
		return ""
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "HomeServer/0.4 (personal-library)")
	resp, err := client.Do(req)
	if err != nil {
		return ""
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 512<<10))
	resp.Body.Close()
	if resp.StatusCode != 200 {
		return ""
	}
	var res bgmSearchResp
	if json.Unmarshal(body, &res) != nil || len(res.Data) == 0 {
		return ""
	}

	targetYear, _ := strconv.Atoi(strings.TrimSpace(yearStr))
	for _, it := range res.Data {
		img := strings.TrimSpace(it.Images.Common)
		if img == "" {
			img = strings.TrimSpace(it.Images.Large)
		}
		if img == "" {
			img = strings.TrimSpace(it.Images.Medium)
		}
		if img == "" {
			continue
		}
		// 标题完全匹配或包含匹配
		nameMatch := strings.EqualFold(strings.TrimSpace(it.NameCN), keyword) ||
			strings.EqualFold(strings.TrimSpace(it.Name), keyword) ||
			strings.Contains(strings.ToLower(it.NameCN), strings.ToLower(keyword)) ||
			strings.Contains(strings.ToLower(keyword), strings.ToLower(strings.TrimSpace(it.NameCN)))
		if !nameMatch && len(res.Data) > 1 {
			continue
		}
		if targetYear > 0 && len(it.Date) >= 4 {
			if y, err := strconv.Atoi(it.Date[:4]); err == nil {
				diff := y - targetYear
				if diff < 0 {
					diff = -diff
				}
				if diff > 2 {
					continue
				}
			}
		}
		return img
	}
	return ""
}

func searchOpenLibraryPoster(ctx context.Context, client *http.Client, title, creator string) string {
	q := strings.TrimSpace(title)
	if q == "" {
		return ""
	}
	u := "https://openlibrary.org/search.json?limit=5&title=" + url.QueryEscape(q)
	if strings.TrimSpace(creator) != "" {
		u += "&author=" + url.QueryEscape(strings.TrimSpace(creator))
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return ""
	}
	req.Header.Set("User-Agent", "HomeServer/0.4 (personal-library)")
	resp, err := client.Do(req)
	if err != nil {
		return ""
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 512<<10))
	resp.Body.Close()
	if resp.StatusCode != 200 {
		return ""
	}
	var data struct {
		Docs []struct {
			CoverI int `json:"cover_i"`
		} `json:"docs"`
	}
	if json.Unmarshal(body, &data) != nil {
		return ""
	}
	for _, d := range data.Docs {
		if d.CoverI > 0 {
			return fmt.Sprintf("https://covers.openlibrary.org/b/id/%d-M.jpg", d.CoverI)
		}
	}
	return ""
}

func findPosterURL(ctx context.Context, client *http.Client, kind, title, origTitle, creator, year string) string {
	if kind == "reading" {
		if u := searchBangumiPoster(ctx, client, title, year, []int{1}); u != "" {
			return u
		}
		if origTitle != "" {
			if u := searchBangumiPoster(ctx, client, origTitle, year, []int{1}); u != "" {
				return u
			}
		}
		return searchOpenLibraryPoster(ctx, client, title, creator)
	}
	// watching：优先 IMDb（覆盖绝大多数中外电影/剧集/纪录片），其次 Bangumi（补全动漫/日剧/华语剧集）
	if u := searchImdbPoster(ctx, client, title, origTitle, year); u != "" {
		return u
	}
	return searchBangumiPoster(ctx, client, title, year, []int{2, 6})
}

func downloadCoverLocal(ctx context.Context, client *http.Client, storageRoot, remoteURL, keyHint string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, remoteURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return "", fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 5<<20))
	if err != nil {
		return "", err
	}
	if len(data) < 1024 {
		return "", fmt.Errorf("image too small (%d bytes)", len(data))
	}
	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	ext := ".jpg"
	switch {
	case strings.Contains(ct, "png"):
		ext = ".png"
	case strings.Contains(ct, "webp"):
		ext = ".webp"
	case strings.Contains(ct, "gif"):
		ext = ".gif"
	case strings.Contains(ct, "jpeg") || strings.Contains(ct, "jpg") || ct == "":
		ext = ".jpg"
	default:
		if !strings.HasPrefix(ct, "image/") {
			return "", fmt.Errorf("unexpected content-type: %s", ct)
		}
	}

	h := sha1.Sum([]byte(keyHint + "|" + remoteURL))
	fname := fmt.Sprintf("auto_%s%s", hex.EncodeToString(h[:])[:12], ext)
	relPath := coverRelDir + "/" + fname
	fullPath := filepath.Join(storageRoot, filepath.FromSlash(relPath))
	if err := os.MkdirAll(filepath.Dir(fullPath), 0o755); err != nil {
		return "", err
	}
	if err := os.WriteFile(fullPath, data, 0o644); err != nil {
		return "", err
	}
	return relPath, nil
}

func coverFetchHandler(db *sql.DB, storageRoot string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var req struct {
			ID            int64  `json:"id"`
			Kind          string `json:"kind"`
			Title         string `json:"title"`
			OriginalTitle string `json:"original_title"`
			Creator       string `json:"creator"`
			Year          string `json:"year"`
			Batch         bool   `json:"batch"`
			Limit         int    `json:"limit"`
		}
		if err := util.DecodeJSON(r, &req); err != nil {
			util.WriteJSON(w, 400, map[string]string{"error": "请求 JSON 无效: " + err.Error()})
			return
		}
		client := newCoverHTTPClient()

		// 模式 A：批量补全缺少封面的记录
		if req.Batch {
			kind := normalizeKind(req.Kind)
			all, err := loadAllItems(db, kind)
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			targets := make([]Item, 0)
			for _, it := range all {
				if strings.TrimSpace(it.Cover) == "" {
					targets = append(targets, it)
				}
			}
			if req.Limit > 0 && len(targets) > req.Limit {
				targets = targets[:req.Limit]
			}
			if len(targets) == 0 {
				util.WriteJSON(w, 200, map[string]any{
					"total": 0, "matched": 0, "failed": 0, "remaining": 0,
				})
				return
			}

			type result struct {
				id   int64
				path string
			}
			jobs := make(chan Item, len(targets))
			results := make(chan result, len(targets))
			for _, it := range targets {
				jobs <- it
			}
			close(jobs)

			workers := 6
			if len(targets) < workers {
				workers = len(targets)
			}
			var wg sync.WaitGroup
			for i := 0; i < workers; i++ {
				wg.Add(1)
				go func() {
					defer wg.Done()
					for it := range jobs {
						if r.Context().Err() != nil {
							return
						}
						u := findPosterURL(r.Context(), client, it.Kind, it.Title, it.OriginalTitle, it.Creator, it.Year)
						if u == "" {
							results <- result{id: it.ID}
							continue
						}
						localPath, err := downloadCoverLocal(r.Context(), client, storageRoot, u, fmt.Sprintf("%d_%s", it.ID, it.Title))
						if err != nil {
							results <- result{id: it.ID}
							continue
						}
						results <- result{id: it.ID, path: localPath}
					}
				}()
			}
			wg.Wait()
			close(results)

			matched, failed := 0, 0
			now := time.Now().UnixMilli()
			for res := range results {
				if res.path != "" {
					if _, err := db.Exec(`UPDATE library_items SET cover = ?, updated_at = ? WHERE id = ?`, res.path, now, res.id); err == nil {
						matched++
						continue
					}
				}
				failed++
			}
			// 统计剩余仍无封面的数量
			remaining := 0
			if after, err := loadAllItems(db, kind); err == nil {
				for _, it := range after {
					if strings.TrimSpace(it.Cover) == "" {
						remaining++
					}
				}
			}
			util.WriteJSON(w, 200, map[string]any{
				"total":     len(targets),
				"matched":   matched,
				"failed":    failed,
				"remaining": remaining,
			})
			return
		}

		// 模式 B：单条查找并缓存封面
		kind := normalizeKind(req.Kind)
		title := strings.TrimSpace(req.Title)
		origTitle := strings.TrimSpace(req.OriginalTitle)
		creator := strings.TrimSpace(req.Creator)
		year := strings.TrimSpace(req.Year)

		if req.ID > 0 {
			existing, err := loadOneItem(db, req.ID)
			if err != nil || existing == nil {
				util.WriteJSON(w, 404, map[string]string{"error": "记录不存在"})
				return
			}
			if kind == "" {
				kind = existing.Kind
			}
			if title == "" {
				title = existing.Title
			}
			if origTitle == "" {
				origTitle = existing.OriginalTitle
			}
			if creator == "" {
				creator = existing.Creator
			}
			if year == "" {
				year = existing.Year
			}
		}
		if kind == "" {
			kind = "watching"
		}
		if title == "" {
			util.WriteJSON(w, 400, map[string]string{"error": "请先填写名称再匹配封面"})
			return
		}

		u := findPosterURL(r.Context(), client, kind, title, origTitle, creator, year)
		if u == "" {
			util.WriteJSON(w, 404, map[string]string{"error": "未找到匹配的封面图，可手动粘贴图片链接或上传本地图片"})
			return
		}
		localPath, err := downloadCoverLocal(r.Context(), client, storageRoot, u, fmt.Sprintf("%d_%s", req.ID, title))
		if err != nil {
			util.WriteJSON(w, 502, map[string]string{"error": "下载封面失败: " + err.Error()})
			return
		}
		if req.ID > 0 {
			_, _ = db.Exec(`UPDATE library_items SET cover = ?, updated_at = ? WHERE id = ?`, localPath, time.Now().UnixMilli(), req.ID)
		}
		util.WriteJSON(w, 200, map[string]string{
			"path":       localPath,
			"remote_url": u,
		})
	}
}
