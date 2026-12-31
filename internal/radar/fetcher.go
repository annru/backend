package radar

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// FeedMaxAge is the freshness window for pushed radar feed items (~1 week).
const FeedMaxAge = 7 * 24 * time.Hour

// YouTube search filter parameter (sp) for "This week" upload date.
const youtubeThisWeekSP = "EgIIAw%3D%3D"

var (
	reRelCN = regexp.MustCompile(`(\d+)\s*(秒|分钟|小时|天|日|周|星期|个月|月|年)\s*前`)
	reRelEN = regexp.MustCompile(`(?i)(\d+)\s*(second|sec|minute|min|hour|hr|day|week|wk|month|mo|year|yr)s?\s*ago`)
)

func maxAgeDays(maxAge time.Duration) int {
	days := int(maxAge / (24 * time.Hour))
	if days < 1 {
		days = 1
	}
	return days
}

// parsePublishedTime parses absolute timestamps ("2006-01-02 15:04", RFC3339, RFC1123...)
// as well as relative timestamps (e.g. "4天前", "2周前", "1个月前", "3 days ago", "Streamed 2 days ago").
// Relative timestamps are resolved against refTime.
func parsePublishedTime(publishedAt string, refTime time.Time) (time.Time, bool) {
	s := strings.TrimSpace(publishedAt)
	if s == "" {
		return time.Time{}, false
	}
	if refTime.IsZero() {
		refTime = time.Now()
	}

	localLayouts := []string{
		"2006-01-02 15:04:05",
		"2006-01-02 15:04",
		"2006-01-02",
	}
	for _, layout := range localLayouts {
		if t, err := time.ParseInLocation(layout, s, time.Local); err == nil {
			return t, true
		}
	}
	tzLayouts := []string{
		time.RFC3339,
		time.RFC1123Z,
		time.RFC1123,
	}
	for _, layout := range tzLayouts {
		if t, err := time.Parse(layout, s); err == nil {
			return t, true
		}
	}

	lower := strings.ToLower(s)
	if strings.Contains(s, "刚刚") || strings.Contains(s, "正在直播") || strings.Contains(lower, "just now") || strings.Contains(lower, "live now") {
		return refTime, true
	}
	if strings.Contains(s, "昨天") || strings.Contains(lower, "yesterday") {
		return refTime.Add(-24 * time.Hour), true
	}
	if strings.Contains(s, "前天") {
		return refTime.Add(-48 * time.Hour), true
	}

	if m := reRelCN.FindStringSubmatch(s); len(m) == 3 {
		n, err := strconv.Atoi(m[1])
		if err == nil && n >= 0 {
			switch m[2] {
			case "秒":
				return refTime.Add(-time.Duration(n) * time.Second), true
			case "分钟":
				return refTime.Add(-time.Duration(n) * time.Minute), true
			case "小时":
				return refTime.Add(-time.Duration(n) * time.Hour), true
			case "天", "日":
				return refTime.Add(-time.Duration(n) * 24 * time.Hour), true
			case "周", "星期":
				return refTime.Add(-time.Duration(n) * 7 * 24 * time.Hour), true
			case "个月", "月":
				return refTime.Add(-time.Duration(n) * 30 * 24 * time.Hour), true
			case "年":
				return refTime.Add(-time.Duration(n) * 365 * 24 * time.Hour), true
			}
		}
	}

	if m := reRelEN.FindStringSubmatch(lower); len(m) == 3 {
		n, err := strconv.Atoi(m[1])
		if err == nil && n >= 0 {
			switch m[2] {
			case "second", "sec":
				return refTime.Add(-time.Duration(n) * time.Second), true
			case "minute", "min":
				return refTime.Add(-time.Duration(n) * time.Minute), true
			case "hour", "hr":
				return refTime.Add(-time.Duration(n) * time.Hour), true
			case "day":
				return refTime.Add(-time.Duration(n) * 24 * time.Hour), true
			case "week", "wk":
				return refTime.Add(-time.Duration(n) * 7 * 24 * time.Hour), true
			case "month", "mo":
				return refTime.Add(-time.Duration(n) * 30 * 24 * time.Hour), true
			case "year", "yr":
				return refTime.Add(-time.Duration(n) * 365 * 24 * time.Hour), true
			}
		}
	}

	return time.Time{}, false
}

// isItemRecent checks whether an item falls within maxAge of now.
// For relative published_at strings, fetchedAtMs is used as the reference timestamp so stored items age out accurately.
func isItemRecent(publishedAt string, fetchedAtMs int64, now time.Time, maxAge time.Duration) bool {
	if maxAge <= 0 {
		return true
	}
	if now.IsZero() {
		now = time.Now()
	}
	refTime := now
	if fetchedAtMs > 0 {
		ft := time.UnixMilli(fetchedAtMs)
		if now.Sub(ft) >= time.Minute {
			refTime = ft
		}
	}
	if t, ok := parsePublishedTime(publishedAt, refTime); ok {
		return now.Sub(t) <= maxAge
	}
	if fetchedAtMs > 0 {
		return now.Sub(time.UnixMilli(fetchedAtMs)) <= maxAge
	}
	return true
}

// Platform constants
const (
	PlatformGoogle        = "google"
	PlatformGoogleFinance = "gfinance"
	PlatformYouTube       = "youtube"
	PlatformReddit        = "reddit"
	PlatformX             = "x"
	PlatformGitHub        = "github"
)

var AllPlatforms = []string{
	PlatformGoogle,
	PlatformGoogleFinance,
	PlatformYouTube,
	PlatformReddit,
	PlatformX,
	PlatformGitHub,
}

type FetchItem struct {
	ItemKey     string `json:"item_key"`
	Platform    string `json:"platform"`
	Title       string `json:"title"`
	Summary     string `json:"summary"`
	URL         string `json:"url"`
	Author      string `json:"author"`
	Score       string `json:"score"`
	PublishedAt string `json:"published_at"`
}

type PlatformResult struct {
	Platform string `json:"platform"`
	OK       bool   `json:"ok"`
	Count    int    `json:"count"`
	Error    string `json:"error,omitempty"`
}

func newHTTPClient(timeout time.Duration) *http.Client {
	return &http.Client{
		Timeout: timeout,
		Transport: &http.Transport{
			Proxy: http.ProxyFromEnvironment,
		},
	}
}

func makeItemKey(platform, rawURL string) string {
	h := sha256.Sum256([]byte(platform + "|" + strings.TrimSpace(rawURL)))
	return hex.EncodeToString(h[:16])
}

func cleanHTML(s string) string {
	s = html.UnescapeString(s)
	reTag := regexp.MustCompile(`<[^>]+>`)
	s = reTag.ReplaceAllString(s, " ")
	s = strings.Join(strings.Fields(s), " ")
	return strings.TrimSpace(s)
}

func truncateRunes(s string, max int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) <= max {
		return string(r)
	}
	return string(r[:max]) + "..."
}

func hasCJK(s string) bool {
	for _, r := range s {
		if r >= 0x4E00 && r <= 0x9FFF {
			return true
		}
	}
	return false
}

// FetchAcrossPlatforms concurrently fetches trending or query-specific items across the selected platforms.
func FetchAcrossPlatforms(ctx context.Context, query string, platforms []string, limitPerPlatform int) ([]FetchItem, map[string]PlatformResult) {
	return FetchAcrossPlatformsWithMaxAge(ctx, query, platforms, limitPerPlatform, 0)
}

// FetchAcrossPlatformsWithMaxAge fetches items across platforms, optionally restricting results to maxAge (e.g. FeedMaxAge).
func FetchAcrossPlatformsWithMaxAge(ctx context.Context, query string, platforms []string, limitPerPlatform int, maxAge time.Duration) ([]FetchItem, map[string]PlatformResult) {
	if len(platforms) == 0 {
		platforms = AllPlatforms
	}
	if limitPerPlatform <= 0 {
		limitPerPlatform = 10
	}

	client := newHTTPClient(12 * time.Second)
	var mu sync.Mutex
	var allItems []FetchItem
	statuses := make(map[string]PlatformResult, len(platforms))

	var wg sync.WaitGroup
	for _, p := range platforms {
		plat := strings.ToLower(strings.TrimSpace(p))
		if plat == "" {
			continue
		}
		wg.Add(1)
		go func(platform string) {
			defer wg.Done()
			pCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
			defer cancel()

			var items []FetchItem
			var err error
			switch platform {
			case PlatformGoogle:
				items, err = fetchGoogleNews(pCtx, client, query, limitPerPlatform, maxAge)
			case PlatformGoogleFinance:
				items, err = fetchGoogleFinance(pCtx, client, query, limitPerPlatform, maxAge)
			case PlatformYouTube:
				items, err = fetchYouTube(pCtx, client, query, limitPerPlatform, maxAge)
			case PlatformReddit:
				items, err = fetchReddit(pCtx, client, query, limitPerPlatform, maxAge)
			case PlatformX:
				items, err = fetchX(pCtx, client, query, limitPerPlatform, maxAge)
			case PlatformGitHub:
				items, err = fetchGitHub(pCtx, client, query, limitPerPlatform, maxAge)
			default:
				err = fmt.Errorf("unknown platform: %s", platform)
			}

			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				statuses[platform] = PlatformResult{Platform: platform, OK: false, Count: len(items), Error: err.Error()}
			} else {
				statuses[platform] = PlatformResult{Platform: platform, OK: true, Count: len(items)}
			}
			allItems = append(allItems, items...)
		}(plat)
	}
	wg.Wait()

	return allItems, statuses
}

func doGet(ctx context.Context, client *http.Client, targetURL string, headers map[string]string) ([]byte, int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, resp.StatusCode, err
	}
	if resp.StatusCode >= 400 {
		return body, resp.StatusCode, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return body, resp.StatusCode, nil
}

// --- Google News RSS ---

type rssDocument struct {
	Channel struct {
		Items []rssItem `xml:"item"`
	} `xml:"channel"`
}

type rssItem struct {
	Title       string `xml:"title"`
	Link        string `xml:"link"`
	PubDate     string `xml:"pubDate"`
	Description string `xml:"description"`
	Source      string `xml:"source"`
}

func fetchGoogleNews(ctx context.Context, client *http.Client, query string, limit int, maxAge time.Duration) ([]FetchItem, error) {
	q := strings.TrimSpace(query)
	if q != "" && maxAge > 0 && !strings.Contains(strings.ToLower(q), "when:") {
		q = fmt.Sprintf("%s when:%dd", q, maxAgeDays(maxAge))
	}
	var targetURL string
	if q == "" {
		targetURL = "https://news.google.com/rss?hl=zh-CN&gl=CN&ceid=CN:zh-Hans"
	} else if hasCJK(q) {
		targetURL = "https://news.google.com/rss/search?q=" + url.QueryEscape(q) + "&hl=zh-CN&gl=CN&ceid=CN:zh-Hans"
	} else {
		targetURL = "https://news.google.com/rss/search?q=" + url.QueryEscape(q) + "&hl=en-US&gl=US&ceid=US:en"
	}

	body, _, err := doGet(ctx, client, targetURL, nil)
	if err != nil {
		return nil, err
	}
	return parseGoogleRSSWithMaxAge(body, PlatformGoogle, limit, time.Now(), maxAge)
}

func fetchGoogleFinance(ctx context.Context, client *http.Client, query string, limit int, maxAge time.Duration) ([]FetchItem, error) {
	rawQ := strings.TrimSpace(query)
	q := rawQ
	if q != "" {
		if hasCJK(q) {
			q = fmt.Sprintf("%s (财经 OR 财报 OR 股票 OR 股市)", q)
		} else {
			q = fmt.Sprintf("%s (finance OR stock OR earnings OR market)", q)
		}
		if maxAge > 0 && !strings.Contains(strings.ToLower(q), "when:") {
			q = fmt.Sprintf("%s when:%dd", q, maxAgeDays(maxAge))
		}
	}

	var targetURL string
	if rawQ == "" {
		targetURL = "https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=zh-CN&gl=CN&ceid=CN:zh-Hans"
	} else if hasCJK(rawQ) {
		targetURL = "https://news.google.com/rss/search?q=" + url.QueryEscape(q) + "&hl=zh-CN&gl=CN&ceid=CN:zh-Hans"
	} else {
		targetURL = "https://news.google.com/rss/search?q=" + url.QueryEscape(q) + "&hl=en-US&gl=US&ceid=US:en"
	}

	body, _, err := doGet(ctx, client, targetURL, nil)
	if err != nil {
		return nil, err
	}
	items, err := parseGoogleRSSWithMaxAge(body, PlatformGoogleFinance, limit, time.Now(), maxAge)
	if err != nil {
		return nil, err
	}
	for i := range items {
		if items[i].Author == "Google News" || items[i].Author == "" {
			items[i].Author = "Google 财经"
		}
	}
	if rawQ != "" {
		gfURL := "https://www.google.com/finance/?q=" + url.QueryEscape(rawQ)
		direct := FetchItem{
			ItemKey:     makeItemKey(PlatformGoogleFinance, gfURL),
			Platform:    PlatformGoogleFinance,
			Title:       fmt.Sprintf("💹 Google 财经深度研究：%s", rawQ),
			Summary:     "点击直达 Google 财经官网，使用您的 Google AI 会员深度搜索与财报分析权限查看实时行情与研报。",
			URL:         gfURL,
			Author:      "Google Finance · AI会员",
			PublishedAt: time.Now().Format("2006-01-02 15:04"),
		}
		items = append([]FetchItem{direct}, items...)
		if limit > 0 && len(items) > limit {
			items = items[:limit]
		}
	}
	return items, nil
}

func parseGoogleRSS(body []byte, platform string, limit int) ([]FetchItem, error) {
	return parseGoogleRSSWithMaxAge(body, platform, limit, time.Now(), 0)
}

func parseGoogleRSSWithMaxAge(body []byte, platform string, limit int, now time.Time, maxAge time.Duration) ([]FetchItem, error) {
	var doc rssDocument
	if err := xml.Unmarshal(body, &doc); err != nil {
		return nil, fmt.Errorf("parse rss: %w", err)
	}
	var out []FetchItem
	for _, it := range doc.Channel.Items {
		if len(out) >= limit {
			break
		}
		link := strings.TrimSpace(it.Link)
		title := strings.TrimSpace(it.Title)
		if link == "" || title == "" {
			continue
		}
		summary := truncateRunes(cleanHTML(it.Description), 220)
		if summary == title {
			summary = ""
		}
		pub := strings.TrimSpace(it.PubDate)
		if t, err := time.Parse(time.RFC1123Z, pub); err == nil {
			if maxAge > 0 && now.Sub(t) > maxAge {
				continue
			}
			pub = t.Local().Format("2006-01-02 15:04")
		} else if t, err := time.Parse(time.RFC1123, pub); err == nil {
			if maxAge > 0 && now.Sub(t) > maxAge {
				continue
			}
			pub = t.Local().Format("2006-01-02 15:04")
		} else if maxAge > 0 && !isItemRecent(pub, 0, now, maxAge) {
			continue
		}
		author := strings.TrimSpace(it.Source)
		if author == "" {
			author = "Google News"
		}
		out = append(out, FetchItem{
			ItemKey:     makeItemKey(platform, link),
			Platform:    platform,
			Title:       title,
			Summary:     summary,
			URL:         link,
			Author:      author,
			PublishedAt: pub,
		})
	}
	return out, nil
}

// --- X (Twitter) via Google News site:x.com / twitter discussion ---

func fetchX(ctx context.Context, client *http.Client, query string, limit int, maxAge time.Duration) ([]FetchItem, error) {
	q := strings.TrimSpace(query)
	var searchExpr string
	if q == "" {
		searchExpr = "site:x.com OR site:twitter.com"
	} else {
		searchExpr = "(site:x.com OR site:twitter.com) " + q
	}
	if maxAge > 0 && !strings.Contains(strings.ToLower(searchExpr), "when:") {
		searchExpr += fmt.Sprintf(" when:%dd", maxAgeDays(maxAge))
	}
	targetURL := "https://news.google.com/rss/search?q=" + url.QueryEscape(searchExpr) + "&hl=en-US&gl=US&ceid=US:en"
	body, _, err := doGet(ctx, client, targetURL, nil)
	if err != nil {
		return nil, err
	}
	items, err := parseGoogleRSSWithMaxAge(body, PlatformX, limit, time.Now(), maxAge)
	if err != nil {
		return nil, err
	}
	for i := range items {
		if items[i].Author == "Google News" || items[i].Author == "" {
			items[i].Author = "X / Twitter"
		}
	}
	return items, nil
}

// --- GitHub Search API ---

type ghSearchResp struct {
	Items []struct {
		FullName    string `json:"full_name"`
		HTMLURL     string `json:"html_url"`
		Description string `json:"description"`
		Stars       int    `json:"stargazers_count"`
		Language    string `json:"language"`
		UpdatedAt   string `json:"updated_at"`
		PushedAt    string `json:"pushed_at"`
		Owner       struct {
			Login string `json:"login"`
		} `json:"owner"`
	} `json:"items"`
}

func fetchGitHub(ctx context.Context, client *http.Client, query string, limit int, maxAge time.Duration) ([]FetchItem, error) {
	q := strings.TrimSpace(query)
	days := 7
	if maxAge > 0 {
		days = maxAgeDays(maxAge)
	}
	since := time.Now().AddDate(0, 0, -days).Format("2006-01-02")
	if q == "" {
		q = "created:>" + since
	} else if maxAge > 0 {
		lq := strings.ToLower(q)
		if !strings.Contains(lq, "pushed:") && !strings.Contains(lq, "created:") {
			q += " pushed:>" + since
		}
	}
	perPage := limit
	if maxAge > 0 && perPage < 20 {
		perPage = limit * 2
		if perPage > 30 {
			perPage = 30
		}
	}
	targetURL := fmt.Sprintf("https://api.github.com/search/repositories?q=%s&sort=stars&order=desc&per_page=%d", url.QueryEscape(q), perPage)
	body, _, err := doGet(ctx, client, targetURL, map[string]string{
		"Accept": "application/vnd.github+json",
	})
	if err != nil {
		return nil, err
	}
	return parseGitHubJSONWithMaxAge(body, limit, time.Now(), maxAge)
}

func parseGitHubJSON(body []byte, limit int) ([]FetchItem, error) {
	return parseGitHubJSONWithMaxAge(body, limit, time.Now(), 0)
}

func parseGitHubJSONWithMaxAge(body []byte, limit int, now time.Time, maxAge time.Duration) ([]FetchItem, error) {
	var resp ghSearchResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("parse github: %w", err)
	}
	var out []FetchItem
	for _, repo := range resp.Items {
		if len(out) >= limit {
			break
		}
		if repo.HTMLURL == "" || repo.FullName == "" {
			continue
		}
		score := fmt.Sprintf("★ %d", repo.Stars)
		if repo.Language != "" {
			score += " · " + repo.Language
		}
		tsRaw := repo.PushedAt
		if tsRaw == "" {
			tsRaw = repo.UpdatedAt
		}
		pub := tsRaw
		if t, err := time.Parse(time.RFC3339, tsRaw); err == nil {
			if maxAge > 0 && now.Sub(t) > maxAge {
				continue
			}
			pub = t.Local().Format("2006-01-02 15:04")
		}
		out = append(out, FetchItem{
			ItemKey:     makeItemKey(PlatformGitHub, repo.HTMLURL),
			Platform:    PlatformGitHub,
			Title:       repo.FullName,
			Summary:     truncateRunes(repo.Description, 220),
			URL:         repo.HTMLURL,
			Author:      repo.Owner.Login,
			Score:       score,
			PublishedAt: pub,
		})
	}
	return out, nil
}

// --- Reddit JSON ---

type redditListing struct {
	Data struct {
		Children []struct {
			Data struct {
				Title       string  `json:"title"`
				Selftext    string  `json:"selftext"`
				Permalink   string  `json:"permalink"`
				Subreddit   string  `json:"subreddit_name_prefixed"`
				Author      string  `json:"author"`
				Score       int     `json:"score"`
				NumComments int     `json:"num_comments"`
				CreatedUTC  float64 `json:"created_utc"`
			} `json:"data"`
		} `json:"children"`
	} `json:"data"`
}

func fetchReddit(ctx context.Context, client *http.Client, query string, limit int, maxAge time.Duration) ([]FetchItem, error) {
	q := strings.TrimSpace(query)
	reqLimit := limit
	if maxAge > 0 {
		reqLimit = limit * 2
		if reqLimit > 30 {
			reqLimit = 30
		}
	}
	var targetURL string
	if q == "" {
		targetURL = fmt.Sprintf("https://www.reddit.com/r/popular/hot.json?limit=%d", reqLimit)
	} else {
		timeParam := ""
		if maxAge > 0 {
			days := maxAgeDays(maxAge)
			if days <= 1 {
				timeParam = "&t=day"
			} else if days <= 7 {
				timeParam = "&t=week"
			} else {
				timeParam = "&t=month"
			}
		}
		targetURL = fmt.Sprintf("https://www.reddit.com/search.json?q=%s&sort=hot%s&limit=%d", url.QueryEscape(q), timeParam, reqLimit)
	}
	body, _, err := doGet(ctx, client, targetURL, map[string]string{
		"User-Agent": "homeserver-radar/1.0 (personal research aggregator)",
		"Accept":     "application/json",
	})
	if err == nil {
		if items, perr := parseRedditJSONWithMaxAge(body, limit, time.Now(), maxAge); perr == nil && len(items) > 0 {
			return items, nil
		}
	}

	// Fallback: Reddit blocks some proxy IPs on .json (403/429); query site:reddit.com via Google News RSS
	searchExpr := "site:reddit.com"
	if q != "" {
		searchExpr = "site:reddit.com " + q
	}
	if maxAge > 0 && !strings.Contains(strings.ToLower(searchExpr), "when:") {
		searchExpr += fmt.Sprintf(" when:%dd", maxAgeDays(maxAge))
	}
	fbURL := "https://news.google.com/rss/search?q=" + url.QueryEscape(searchExpr) + "&hl=en-US&gl=US&ceid=US:en"
	fbBody, _, fbErr := doGet(ctx, client, fbURL, nil)
	if fbErr != nil {
		if err != nil {
			return nil, err
		}
		return nil, fbErr
	}
	items, fbParseErr := parseGoogleRSSWithMaxAge(fbBody, PlatformReddit, limit, time.Now(), maxAge)
	if fbParseErr != nil {
		return nil, fbParseErr
	}
	for i := range items {
		if items[i].Author == "Google News" || items[i].Author == "" {
			items[i].Author = "Reddit"
		}
	}
	return items, nil
}

func parseRedditJSON(body []byte, limit int) ([]FetchItem, error) {
	return parseRedditJSONWithMaxAge(body, limit, time.Now(), 0)
}

func parseRedditJSONWithMaxAge(body []byte, limit int, now time.Time, maxAge time.Duration) ([]FetchItem, error) {
	var listing redditListing
	if err := json.Unmarshal(body, &listing); err != nil {
		return nil, fmt.Errorf("parse reddit: %w", err)
	}
	var out []FetchItem
	for _, ch := range listing.Data.Children {
		if len(out) >= limit {
			break
		}
		d := ch.Data
		if d.Title == "" || d.Permalink == "" {
			continue
		}
		fullURL := "https://www.reddit.com" + d.Permalink
		author := d.Subreddit
		if d.Author != "" {
			author = d.Subreddit + " · u/" + d.Author
		}
		score := fmt.Sprintf("▲ %d · 💬 %d", d.Score, d.NumComments)
		pub := ""
		if d.CreatedUTC > 0 {
			created := time.Unix(int64(d.CreatedUTC), 0)
			if maxAge > 0 && now.Sub(created) > maxAge {
				continue
			}
			pub = created.Local().Format("2006-01-02 15:04")
		}
		out = append(out, FetchItem{
			ItemKey:     makeItemKey(PlatformReddit, fullURL),
			Platform:    PlatformReddit,
			Title:       d.Title,
			Summary:     truncateRunes(d.Selftext, 220),
			URL:         fullURL,
			Author:      author,
			Score:       score,
			PublishedAt: pub,
		})
	}
	return out, nil
}

// --- YouTube (ytInitialData scraping) ---

func fetchYouTube(ctx context.Context, client *http.Client, query string, limit int, maxAge time.Duration) ([]FetchItem, error) {
	q := strings.TrimSpace(query)
	if q == "" {
		q = "tech AI trending"
	}
	targetURL := "https://www.youtube.com/results?search_query=" + url.QueryEscape(q)
	if maxAge > 0 {
		targetURL += "&sp=" + youtubeThisWeekSP
	}
	body, _, err := doGet(ctx, client, targetURL, map[string]string{
		"Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
	})
	if err != nil {
		return nil, err
	}
	return parseYouTubeHTMLWithMaxAge(body, limit, time.Now(), maxAge)
}

func parseYouTubeHTML(body []byte, limit int) ([]FetchItem, error) {
	return parseYouTubeHTMLWithMaxAge(body, limit, time.Now(), 0)
}

func parseYouTubeHTMLWithMaxAge(body []byte, limit int, now time.Time, maxAge time.Duration) ([]FetchItem, error) {
	s := string(body)
	marker := "var ytInitialData = "
	idx := strings.Index(s, marker)
	if idx < 0 {
		marker = "window[\"ytInitialData\"] = "
		idx = strings.Index(s, marker)
	}
	if idx < 0 {
		return nil, fmt.Errorf("ytInitialData not found")
	}
	rest := s[idx+len(marker):]
	endIdx := strings.Index(rest, ";</script>")
	if endIdx < 0 {
		endIdx = strings.Index(rest, ";\n")
	}
	if endIdx < 0 {
		return nil, fmt.Errorf("ytInitialData end not found")
	}
	jsonBytes := []byte(strings.TrimSpace(rest[:endIdx]))

	var root any
	if err := json.Unmarshal(jsonBytes, &root); err != nil {
		return nil, fmt.Errorf("parse ytInitialData: %w", err)
	}

	var out []FetchItem
	seen := map[string]bool{}
	var walk func(v any)
	walk = func(v any) {
		if len(out) >= limit {
			return
		}
		switch node := v.(type) {
		case map[string]any:
			if vr, ok := node["videoRenderer"].(map[string]any); ok {
				if item, ok := extractVideoRenderer(vr); ok && !seen[item.URL] {
					if maxAge > 0 && !isItemRecent(item.PublishedAt, 0, now, maxAge) {
						return
					}
					seen[item.URL] = true
					out = append(out, item)
					return
				}
			}
			for _, val := range node {
				walk(val)
			}
		case []any:
			for _, elem := range node {
				walk(elem)
			}
		}
	}
	walk(root)
	return out, nil
}

func extractVideoRenderer(vr map[string]any) (FetchItem, bool) {
	vid, _ := vr["videoId"].(string)
	if vid == "" {
		return FetchItem{}, false
	}
	title := extractYTText(vr["title"])
	if title == "" {
		return FetchItem{}, false
	}
	author := extractYTText(vr["ownerText"])
	views := extractYTText(vr["shortViewCountText"])
	if views == "" {
		views = extractYTText(vr["viewCountText"])
	}
	length := extractYTText(vr["lengthText"])
	pub := extractYTText(vr["publishedTimeText"])

	var scoreParts []string
	if views != "" {
		scoreParts = append(scoreParts, views)
	}
	if length != "" {
		scoreParts = append(scoreParts, length)
	}

	link := "https://www.youtube.com/watch?v=" + vid
	return FetchItem{
		ItemKey:     makeItemKey(PlatformYouTube, link),
		Platform:    PlatformYouTube,
		Title:       title,
		Summary:     extractYTText(vr["descriptionSnippet"]),
		URL:         link,
		Author:      author,
		Score:       strings.Join(scoreParts, " · "),
		PublishedAt: pub,
	}, true
}

func extractYTText(v any) string {
	m, ok := v.(map[string]any)
	if !ok {
		return ""
	}
	if s, ok := m["simpleText"].(string); ok {
		return strings.TrimSpace(s)
	}
	if runs, ok := m["runs"].([]any); ok {
		var sb strings.Builder
		for _, r := range runs {
			if rm, ok := r.(map[string]any); ok {
				if t, ok := rm["text"].(string); ok {
					sb.WriteString(t)
				}
			}
		}
		return strings.TrimSpace(sb.String())
	}
	return ""
}
