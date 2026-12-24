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
	"strings"
	"sync"
	"time"
)

// Platform constants
const (
	PlatformGoogle  = "google"
	PlatformYouTube = "youtube"
	PlatformReddit  = "reddit"
	PlatformX       = "x"
	PlatformGitHub  = "github"
)

var AllPlatforms = []string{
	PlatformGoogle,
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
				items, err = fetchGoogleNews(pCtx, client, query, limitPerPlatform)
			case PlatformYouTube:
				items, err = fetchYouTube(pCtx, client, query, limitPerPlatform)
			case PlatformReddit:
				items, err = fetchReddit(pCtx, client, query, limitPerPlatform)
			case PlatformX:
				items, err = fetchX(pCtx, client, query, limitPerPlatform)
			case PlatformGitHub:
				items, err = fetchGitHub(pCtx, client, query, limitPerPlatform)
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

func fetchGoogleNews(ctx context.Context, client *http.Client, query string, limit int) ([]FetchItem, error) {
	q := strings.TrimSpace(query)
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
	return parseGoogleRSS(body, PlatformGoogle, limit)
}

func parseGoogleRSS(body []byte, platform string, limit int) ([]FetchItem, error) {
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
			pub = t.Local().Format("2006-01-02 15:04")
		} else if t, err := time.Parse(time.RFC1123, pub); err == nil {
			pub = t.Local().Format("2006-01-02 15:04")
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

func fetchX(ctx context.Context, client *http.Client, query string, limit int) ([]FetchItem, error) {
	q := strings.TrimSpace(query)
	var searchExpr string
	if q == "" {
		searchExpr = "site:x.com OR site:twitter.com"
	} else {
		searchExpr = "(site:x.com OR site:twitter.com) " + q
	}
	targetURL := "https://news.google.com/rss/search?q=" + url.QueryEscape(searchExpr) + "&hl=en-US&gl=US&ceid=US:en"
	body, _, err := doGet(ctx, client, targetURL, nil)
	if err != nil {
		return nil, err
	}
	items, err := parseGoogleRSS(body, PlatformX, limit)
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
		Owner       struct {
			Login string `json:"login"`
		} `json:"owner"`
	} `json:"items"`
}

func fetchGitHub(ctx context.Context, client *http.Client, query string, limit int) ([]FetchItem, error) {
	q := strings.TrimSpace(query)
	if q == "" {
		since := time.Now().AddDate(0, 0, -7).Format("2006-01-02")
		q = "created:>" + since
	}
	targetURL := fmt.Sprintf("https://api.github.com/search/repositories?q=%s&sort=stars&order=desc&per_page=%d", url.QueryEscape(q), limit)
	body, _, err := doGet(ctx, client, targetURL, map[string]string{
		"Accept": "application/vnd.github+json",
	})
	if err != nil {
		return nil, err
	}
	return parseGitHubJSON(body, limit)
}

func parseGitHubJSON(body []byte, limit int) ([]FetchItem, error) {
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
		pub := repo.UpdatedAt
		if t, err := time.Parse(time.RFC3339, repo.UpdatedAt); err == nil {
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

func fetchReddit(ctx context.Context, client *http.Client, query string, limit int) ([]FetchItem, error) {
	q := strings.TrimSpace(query)
	var targetURL string
	if q == "" {
		targetURL = fmt.Sprintf("https://www.reddit.com/r/popular/hot.json?limit=%d", limit)
	} else {
		targetURL = fmt.Sprintf("https://www.reddit.com/search.json?q=%s&sort=hot&limit=%d", url.QueryEscape(q), limit)
	}
	body, _, err := doGet(ctx, client, targetURL, map[string]string{
		"User-Agent": "homeserver-radar/1.0 (personal research aggregator)",
		"Accept":     "application/json",
	})
	if err == nil {
		if items, perr := parseRedditJSON(body, limit); perr == nil && len(items) > 0 {
			return items, nil
		}
	}

	// Fallback: Reddit blocks some proxy IPs on .json (403/429); query site:reddit.com via Google News RSS
	searchExpr := "site:reddit.com"
	if q != "" {
		searchExpr = "site:reddit.com " + q
	}
	fbURL := "https://news.google.com/rss/search?q=" + url.QueryEscape(searchExpr) + "&hl=en-US&gl=US&ceid=US:en"
	fbBody, _, fbErr := doGet(ctx, client, fbURL, nil)
	if fbErr != nil {
		if err != nil {
			return nil, err
		}
		return nil, fbErr
	}
	items, fbParseErr := parseGoogleRSS(fbBody, PlatformReddit, limit)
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
			pub = time.Unix(int64(d.CreatedUTC), 0).Local().Format("2006-01-02 15:04")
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

func fetchYouTube(ctx context.Context, client *http.Client, query string, limit int) ([]FetchItem, error) {
	q := strings.TrimSpace(query)
	if q == "" {
		q = "tech AI trending"
	}
	targetURL := "https://www.youtube.com/results?search_query=" + url.QueryEscape(q)
	body, _, err := doGet(ctx, client, targetURL, map[string]string{
		"Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
	})
	if err != nil {
		return nil, err
	}
	return parseYouTubeHTML(body, limit)
}

func parseYouTubeHTML(body []byte, limit int) ([]FetchItem, error) {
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
