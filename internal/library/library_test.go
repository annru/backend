package library

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"homeserver/internal/db"
)

func setupTestMux(t *testing.T) *http.ServeMux {
	t.Helper()
	tmp := t.TempDir()
	sqlDB, err := db.Open(filepath.Join(tmp, "library.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() { sqlDB.Close() })
	mux := http.NewServeMux()
	Register(mux, sqlDB, tmp)
	return mux
}

func TestCRUDAndStats(t *testing.T) {
	mux := setupTestMux(t)

	// Create watching item
	body := `{"kind":"watching","subtype":"电影","title":"星际穿越","creator":"诺兰","year":"2014","status":"done","rating":5,"date":"2026-08-20","tags":["科幻","亲情"],"comment":"神作","is_favorite":true}`
	req := httptest.NewRequest(http.MethodPost, "/api/library/items", bytes.NewBufferString(body))
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("create status=%d body=%s", rec.Code, rec.Body.String())
	}
	var created struct {
		Item Item `json:"item"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if created.Item.ID <= 0 || created.Item.Title != "星际穿越" || !created.Item.IsFavorite {
		t.Fatalf("unexpected created item: %+v", created.Item)
	}

	// List watching items
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/library/items?kind=watching&tag=科幻", nil))
	if rec.Code != 200 {
		t.Fatalf("list status=%d", rec.Code)
	}
	var listed struct {
		Items []Item `json:"items"`
		Stats Stats  `json:"stats"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &listed); err != nil {
		t.Fatalf("unmarshal list: %v", err)
	}
	if len(listed.Items) != 1 || listed.Stats.Done != 1 || listed.Stats.AvgRating != 5 {
		t.Fatalf("unexpected list/stats: %+v", listed)
	}

	// Update item
	upd := `{"kind":"watching","subtype":"电影","title":"星际穿越","rating":4.5,"status":"done","date":"2026-08-20","tags":["科幻"]}`
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "/api/library/items/1", bytes.NewBufferString(upd)))
	if rec.Code != 200 {
		t.Fatalf("update status=%d body=%s", rec.Code, rec.Body.String())
	}

	// Delete item
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/api/library/items/1", nil))
	if rec.Code != 200 {
		t.Fatalf("delete status=%d", rec.Code)
	}
}

func TestDoubanCSVImportAndDedup(t *testing.T) {
	mux := setupTestMux(t)

	csvContent := "\uFEFF标题,导演,年份,状态,我的评分,标记日期,标签,短评,豆瓣链接\n" +
		"肖申克的救赎,弗兰克·德拉邦特,1994,看过,力荐,2026/05/01,经典 剧情,希望是美好的,https://movie.douban.com/subject/1292052/\n" +
		"三体,刘慈欣,2008,读过,★★★★☆,2026年06月10日,科幻,降维打击,https://book.douban.com/subject/2567698/\n"

	payload, _ := json.Marshal(map[string]any{
		"kind":    "watching",
		"mode":    "merge",
		"format":  "csv",
		"content": csvContent,
	})
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/library/import", bytes.NewReader(payload)))
	if rec.Code != 200 {
		t.Fatalf("import status=%d body=%s", rec.Code, rec.Body.String())
	}
	var res importResult
	_ = json.Unmarshal(rec.Body.Bytes(), &res)
	if res.Inserted != 2 || res.WatchingCount != 1 || res.ReadingCount != 1 {
		t.Fatalf("unexpected import result: %+v", res)
	}

	// Re-import same CSV with mode=merge should update, not duplicate
	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, httptest.NewRequest(http.MethodPost, "/api/library/import", bytes.NewReader(payload)))
	var res2 importResult
	_ = json.Unmarshal(rec2.Body.Bytes(), &res2)
	if res2.Inserted != 0 || res2.Updated != 2 {
		t.Fatalf("expected dedup update=2, got: %+v", res2)
	}

	// Verify reading item routed properly with normalized date & rating
	rec3 := httptest.NewRecorder()
	mux.ServeHTTP(rec3, httptest.NewRequest(http.MethodGet, "/api/library/items?kind=reading", nil))
	var listed struct {
		Items []Item `json:"items"`
	}
	_ = json.Unmarshal(rec3.Body.Bytes(), &listed)
	if len(listed.Items) != 1 || listed.Items[0].Date != "2026-06-10" || listed.Items[0].Rating != 4 || listed.Items[0].DoubanID != "2567698" {
		t.Fatalf("unexpected reading item: %+v", listed.Items)
	}
}

func TestParseDoubanRSSXML(t *testing.T) {
	xmlData := `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>测试豆瓣</title>
<item>
  <title>看过奥本海默</title>
  <link>https://movie.douban.com/subject/35593344/</link>
  <description><![CDATA[<img src="https://img1.doubanio.com/view/photo/s_ratio_poster/public/p123.jpg" /><p>推荐: 力荐</p><p>标签: 传记 历史</p><p>备注: 节奏紧凑</p>]]></description>
  <pubDate>Fri, 18 Dec 2026 10:00:00 GMT</pubDate>
</item>
<item>
  <title>读过百年孤独</title>
  <link>https://book.douban.com/subject/6082808/</link>
  <description><![CDATA[<p>推荐: 推荐</p><p>标签: 文学 魔幻现实</p>]]></description>
  <pubDate>Thu, 17 Dec 2026 08:00:00 GMT</pubDate>
</item>
</channel></rss>`

	items, err := parseDoubanRSSXML([]byte(xmlData), "")
	if err != nil {
		t.Fatalf("parse rss: %v", err)
	}
	if len(items) != 2 {
		t.Fatalf("expected 2 items, got %d", len(items))
	}
	if items[0].Kind != "watching" || items[0].Title != "奥本海默" || items[0].Rating != 5 || items[0].DoubanID != "35593344" || items[0].Comment != "节奏紧凑" {
		t.Fatalf("unexpected movie rss item: %+v", items[0])
	}
	if items[1].Kind != "reading" || items[1].Title != "百年孤独" || items[1].Rating != 4 || items[1].DoubanID != "6082808" {
		t.Fatalf("unexpected book rss item: %+v", items[1])
	}
}

func TestNadouCSVImport(t *testing.T) {
	csvData := `"状态","豆瓣条目ID","片名","原名/别名","豆瓣链接","封面链接","影片信息","我的评分(10分)","星级","标记日期","标签","短评"` + "\n" +
		`"看过","35801819","珀尔","Pearl","https://movie.douban.com/subject/35801819","","2022-09-03(威尼斯电影节) / 米娅·高斯 / 新西兰 / 美国 / 缇·威斯特 / 102分钟 / 珀尔 / 恐怖 / 英语","8","4","2026-02-23","惊悚 犯罪",""` + "\n" +
		`"看过","5989818","萤火之森","蛍火の杜へ","https://movie.douban.com/subject/5989818","","2011-09-17(日本) / 佐仓绫音 / 日本 / www.hotarubi.info / 大森贵弘 / 45分钟 / 剧情 / 爱情 / 动画 / 奇幻","6","3","2024-02-20","",""` + "\n"

	items, err := parseImportCSV(csvData, "watching")
	if err != nil {
		t.Fatalf("parse nadou csv: %v", err)
	}
	if len(items) != 2 {
		t.Fatalf("expected 2 items, got %d", len(items))
	}
	if items[0].DoubanID != "35801819" || items[0].OriginalTitle != "Pearl" || items[0].Year != "2022" || items[0].Region != "新西兰 / 美国" || items[0].Creator != "缇·威斯特" || items[0].Rating != 4 {
		t.Fatalf("unexpected item[0]: %+v", items[0])
	}
	if items[1].Subtype != "动漫" || items[1].Creator != "大森贵弘" || items[1].Region != "日本" || len(items[1].Tags) < 3 {
		t.Fatalf("unexpected item[1]: %+v", items[1])
	}
}
