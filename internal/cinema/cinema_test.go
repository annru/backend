package cinema

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"homeserver/internal/db"
)

func TestCinemaScanJellyfinMigrationAndStream(t *testing.T) {
	tmp := t.TempDir()
	storageRoot := filepath.Join(tmp, "storage")
	movieDir := filepath.Join(tmp, "movies")
	tvDir := filepath.Join(tmp, "tv")
	epDir := filepath.Join(tvDir, "不够善良的我们", "Season1(2024)")
	artSrcDir := filepath.Join(tmp, "jf_art")

	for _, d := range []string{storageRoot, movieDir, epDir, artSrcDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}

	movieFile := filepath.Join(movieDir, "走走停停(2024).mp4")
	epFile := filepath.Join(epDir, "不够善良的我们S01E01.mp4")
	posterFile := filepath.Join(artSrcDir, "poster.jpg")
	backdropFile := filepath.Join(artSrcDir, "backdrop.jpg")
	_ = os.WriteFile(movieFile, []byte("fake-mp4-movie-content"), 0o644)
	_ = os.WriteFile(epFile, []byte("fake-mp4-episode-content"), 0o644)
	_ = os.WriteFile(posterFile, []byte("fake-poster-jpg"), 0o644)
	_ = os.WriteFile(backdropFile, []byte("fake-backdrop-jpg"), 0o644)

	// 构造模拟 Jellyfin SQLite 数据库
	jfPath := filepath.Join(tmp, "jellyfin.db")
	jfDB, err := db.Open(jfPath)
	if err != nil {
		t.Fatal(err)
	}
	_, err = jfDB.Exec(`
		CREATE TABLE BaseItems (
			Id TEXT PRIMARY KEY, Type TEXT, Name TEXT, OriginalTitle TEXT,
			ProductionYear INTEGER, CommunityRating REAL, Genres TEXT, Tagline TEXT, Overview TEXT,
			Path TEXT, RunTimeTicks INTEGER, Width INTEGER, Height INTEGER, Size INTEGER,
			ParentIndexNumber INTEGER, IndexNumber INTEGER, SeriesId TEXT
		);
		CREATE TABLE BaseItemImageInfos (ItemId TEXT, ImageType INTEGER, Path TEXT);
		CREATE TABLE MediaStreamInfos (ItemId TEXT, StreamIndex INTEGER, StreamType INTEGER, Codec TEXT);
		CREATE TABLE Peoples (Id TEXT PRIMARY KEY, Name TEXT, PersonType TEXT);
		CREATE TABLE PeopleBaseItemMap (ItemId TEXT, PeopleId TEXT, Role TEXT, ListOrder INTEGER, SortOrder INTEGER);
		CREATE TABLE UserData (ItemId TEXT, Played INTEGER, PlayCount INTEGER, PlaybackPositionTicks INTEGER, IsFavorite INTEGER, LastPlayedDate TEXT);
	`)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = jfDB.Exec(`INSERT INTO BaseItems VALUES ('m1','MediaBrowser.Controller.Entities.Movies.Movie','走走停停','Gold or Shit',2024,8.0,'剧情|喜剧','Tag','脆皮青年吴迪',?,62000000000,1920,800,22,0,0,'')`, movieFile)
	_, _ = jfDB.Exec(`INSERT INTO BaseItems VALUES ('s1','MediaBrowser.Controller.Entities.TV.Series','Imperfect Us','不够善良的我们',2024,8.1,'剧情','','双女主故事',?,0,0,0,0,0,0,'')`, filepath.Join(tvDir, "不够善良的我们"))
	_, _ = jfDB.Exec(`INSERT INTO BaseItems VALUES ('e1','MediaBrowser.Controller.Entities.TV.Episode','第一集','',2024,0,'','','首集简介',?,30000000000,1920,1080,24,1,1,'s1')`, epFile)
	_, _ = jfDB.Exec(`INSERT INTO BaseItemImageInfos VALUES ('m1',0,?),('m1',2,?),('s1',0,?)`, posterFile, backdropFile, posterFile)
	_, _ = jfDB.Exec(`INSERT INTO MediaStreamInfos VALUES ('m1',0,1,'h264'),('m1',1,0,'aac')`)
	_, _ = jfDB.Exec(`INSERT INTO Peoples VALUES ('p1','龙飞','Director'),('p2','胡歌','Actor')`)
	_, _ = jfDB.Exec(`INSERT INTO PeopleBaseItemMap VALUES ('m1','p1','',1,1),('m1','p2','吴迪',2,2)`)
	_, _ = jfDB.Exec(`INSERT INTO UserData VALUES ('m1',0,0,1200000000,1,'2026-12-20T12:00:00Z')`)
	jfDB.Close()

	// 初始化 cinema 服务（不触发后台自动扫描，先配置测试目录后手动触发扫描）
	cinemaDB, err := db.Open(filepath.Join(storageRoot, "cinema.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cinemaDB.Close() })
	InitSchema(cinemaDB)
	svc := &service{
		db:          cinemaDB,
		storageRoot: storageRoot,
		artDir:      filepath.Join(storageRoot, "cinema", "art"),
	}
	_ = os.MkdirAll(svc.artDir, 0o755)
	mux := http.NewServeMux()
	mux.HandleFunc("/api/cinema/items", svc.handleItems)
	mux.HandleFunc("/api/cinema/items/", svc.handleItemOne)
	mux.HandleFunc("/api/cinema/episodes/", svc.handleEpisodeOne)
	mux.HandleFunc("/api/cinema/scan", svc.handleScan)
	mux.HandleFunc("/api/cinema/settings", svc.handleSettings)
	mux.HandleFunc("/api/cinema/art/", svc.handleArt)
	mux.HandleFunc("/api/cinema/stream", svc.handleStream)

	// 保存测试目录设置
	cfgBody, _ := json.Marshal(map[string]any{
		"movie_dirs":       []string{movieDir},
		"tv_dirs":          []string{tvDir},
		"jellyfin_db_path": jfPath,
	})
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "/api/cinema/settings", bytes.NewReader(cfgBody)))
	if rec.Code != 200 {
		t.Fatalf("put settings status=%d body=%s", rec.Code, rec.Body.String())
	}

	// 执行扫描
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/cinema/scan", nil))
	if rec.Code != 200 {
		t.Fatalf("scan status=%d body=%s", rec.Code, rec.Body.String())
	}
	var scanRes ScanResult
	_ = json.Unmarshal(rec.Body.Bytes(), &scanRes)
	if scanRes.MoviesTotal != 1 || scanRes.SeriesTotal != 1 || scanRes.EpisodesTotal != 1 || scanRes.ArtworkCopied < 2 {
		t.Fatalf("unexpected scan result: %+v", scanRes)
	}

	// 查询列表与继续观看
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/cinema/items", nil))
	var listResp struct {
		Items            []Item         `json:"items"`
		ContinueWatching []ContinueItem `json:"continue_watching"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &listResp)
	if len(listResp.Items) != 2 || len(listResp.ContinueWatching) != 1 {
		t.Fatalf("expected 2 items & 1 continue watching, got %+v", listResp)
	}

	var movieItem, seriesItem Item
	for _, it := range listResp.Items {
		if it.Kind == "movie" {
			movieItem = it
		} else {
			seriesItem = it
		}
	}
	if movieItem.Title != "走走停停" || movieItem.PlayMode != "direct" || movieItem.Resolution != "1080P" || !movieItem.IsFavorite || movieItem.PosterPath == "" {
		t.Fatalf("unexpected movie item: %+v", movieItem)
	}
	// 剧集保留中文目录名，英文名作副标题
	if seriesItem.Title != "不够善良的我们" || seriesItem.OriginalTitle != "Imperfect Us" {
		t.Fatalf("unexpected series item: %+v", seriesItem)
	}

	// 验证海报静态接口
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/cinema/art/"+movieItem.PosterPath, nil))
	if rec.Code != 200 || rec.Body.String() != "fake-poster-jpg" {
		t.Fatalf("art serve failed: code=%d body=%q", rec.Code, rec.Body.String())
	}

	// 验证直连播放流
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/cinema/stream?type=movie&id="+jsonInt(movieItem.ID), nil))
	if rec.Code != 200 || rec.Body.String() != "fake-mp4-movie-content" {
		t.Fatalf("stream failed: code=%d body=%q", rec.Code, rec.Body.String())
	}

	// 模拟卸载 Jellyfin（删除 jellyfin.db 和原始海报目录）后再次扫描，验证已迁移的元数据与海报完全保留
	_ = os.Remove(jfPath)
	_ = os.RemoveAll(artSrcDir)
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/cinema/scan", nil))
	if rec.Code != 200 {
		t.Fatalf("rescan after uninstall status=%d body=%s", rec.Code, rec.Body.String())
	}
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/cinema/items/"+jsonInt(movieItem.ID), nil))
	var afterMovie struct {
		Item Item `json:"item"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &afterMovie)
	if afterMovie.Item.Rating != 8.0 || afterMovie.Item.Overview != "脆皮青年吴迪" || afterMovie.Item.BackdropPath == "" || len(afterMovie.Item.Actors) != 1 {
		t.Fatalf("metadata lost after jellyfin removal + rescan: %+v", afterMovie.Item)
	}
}

func jsonInt(n int64) string {
	b, _ := json.Marshal(n)
	return string(b)
}
