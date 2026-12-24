package radar

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"homeserver/internal/db"
)

func TestRadarParsers(t *testing.T) {
	// 1. Google RSS
	rss := []byte(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <item>
    <title>OpenAI launches new model</title>
    <link>https://example.com/news/1</link>
    <pubDate>Thu, 24 Dec 2026 05:00:00 GMT</pubDate>
    <description>&lt;p&gt;Big &lt;b&gt;update&lt;/b&gt; today.&lt;/p&gt;</description>
    <source>TechCrunch</source>
  </item>
</channel></rss>`)
	gItems, err := parseGoogleRSS(rss, PlatformGoogle, 5)
	if err != nil || len(gItems) != 1 {
		t.Fatalf("parseGoogleRSS failed: err=%v len=%d", err, len(gItems))
	}
	if gItems[0].Author != "TechCrunch" || gItems[0].Summary != "Big update today." {
		t.Fatalf("unexpected google item: %+v", gItems[0])
	}

	// 2. GitHub JSON
	gh := []byte(`{"items":[{"full_name":"torvalds/linux","html_url":"https://github.com/torvalds/linux","description":"Linux kernel","stargazers_count":180000,"language":"C","updated_at":"2026-12-24T01:00:00Z","owner":{"login":"torvalds"}}]}`)
	ghItems, err := parseGitHubJSON(gh, 5)
	if err != nil || len(ghItems) != 1 {
		t.Fatalf("parseGitHubJSON failed: err=%v len=%d", err, len(ghItems))
	}
	if ghItems[0].Score != "★ 180000 · C" {
		t.Fatalf("unexpected github score: %q", ghItems[0].Score)
	}

	// 3. Reddit JSON
	rd := []byte(`{"data":{"children":[{"data":{"title":"Go 1.27 released","selftext":"Great release","permalink":"/r/golang/comments/123/go","subreddit_name_prefixed":"r/golang","author":"gopher","score":420,"num_comments":55,"created_utc":1766550000}}]}}`)
	rdItems, err := parseRedditJSON(rd, 5)
	if err != nil || len(rdItems) != 1 {
		t.Fatalf("parseRedditJSON failed: err=%v len=%d", err, len(rdItems))
	}
	if rdItems[0].URL != "https://www.reddit.com/r/golang/comments/123/go" {
		t.Fatalf("unexpected reddit url: %q", rdItems[0].URL)
	}

	// 4. YouTube ytInitialData
	yt := []byte(`<html><script>var ytInitialData = {"contents":{"twoColumnSearchResultsRenderer":{"primaryContents":{"sectionListRenderer":{"contents":[{"itemSectionRenderer":{"contents":[{"videoRenderer":{"videoId":"abc123","title":{"runs":[{"text":"AI Agent Tutorial"}]},"ownerText":{"runs":[{"text":"TechChannel"}]},"shortViewCountText":{"simpleText":"12K views"},"lengthText":{"simpleText":"10:20"},"publishedTimeText":{"simpleText":"2 days ago"}}}]}}]}}}}};</script></html>`)
	ytItems, err := parseYouTubeHTML(yt, 5)
	if err != nil || len(ytItems) != 1 {
		t.Fatalf("parseYouTubeHTML failed: err=%v len=%d", err, len(ytItems))
	}
	if ytItems[0].URL != "https://www.youtube.com/watch?v=abc123" || ytItems[0].Author != "TechChannel" {
		t.Fatalf("unexpected yt item: %+v", ytItems[0])
	}
}

func TestRadarDBAndAPI(t *testing.T) {
	d, err := db.Open(filepath.Join(t.TempDir(), "radar.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer d.Close()

	mux := http.NewServeMux()
	Register(mux, d, AIConfig{})

	// 1. Default topics seeded and feed returns 200
	req := httptest.NewRequest(http.MethodGet, "/api/radar/feed", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("feed code=%d body=%s", rec.Code, rec.Body.String())
	}
	var feedResp struct {
		Topics []Topic `json:"topics"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &feedResp); err != nil {
		t.Fatalf("unmarshal feed: %v", err)
	}
	if len(feedResp.Topics) < 3 {
		t.Fatalf("expected >=3 seeded topics, got %d", len(feedResp.Topics))
	}

	// 2. Create topic
	body, _ := json.Marshal(map[string]any{
		"name":      "Rust 生态",
		"query":     "Rust async",
		"platforms": []string{"github", "reddit"},
	})
	req2 := httptest.NewRequest(http.MethodPost, "/api/radar/topics", bytes.NewReader(body))
	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, req2)
	if rec2.Code != 200 {
		t.Fatalf("create topic code=%d body=%s", rec2.Code, rec2.Body.String())
	}

	// 3. Star a live search item & verify upsert preserves star
	starBody, _ := json.Marshal(map[string]any{
		"platform": "github",
		"title":    "example/repo",
		"url":      "https://github.com/example/repo",
		"summary":  "test repo",
	})
	req3 := httptest.NewRequest(http.MethodPost, "/api/radar/items/star", bytes.NewReader(starBody))
	rec3 := httptest.NewRecorder()
	mux.ServeHTTP(rec3, req3)
	if rec3.Code != 200 {
		t.Fatalf("star code=%d body=%s", rec3.Code, rec3.Body.String())
	}

	_, err = upsertItems(d, []FetchItem{{
		ItemKey:  makeItemKey(PlatformGitHub, "https://github.com/example/repo"),
		Platform: PlatformGitHub,
		Title:    "example/repo updated",
		URL:      "https://github.com/example/repo",
	}}, 0, "全网热点", true, 999999)
	if err != nil {
		t.Fatalf("upsertItems: %v", err)
	}

	req4 := httptest.NewRequest(http.MethodGet, "/api/radar/feed?starred=1", nil)
	rec4 := httptest.NewRecorder()
	mux.ServeHTTP(rec4, req4)
	var starredResp struct {
		Items []Item `json:"items"`
	}
	json.Unmarshal(rec4.Body.Bytes(), &starredResp)
	if len(starredResp.Items) != 1 || !starredResp.Items[0].IsStarred || starredResp.Items[0].Title != "example/repo updated" {
		t.Fatalf("expected starred item preserved & updated, got %+v", starredResp.Items)
	}
}
