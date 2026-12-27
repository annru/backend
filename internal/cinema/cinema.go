// Package cinema 提供网页端「📺 本地影院（海报墙）」模块：
// 独立数据库 cinema.db + 本地海报/背景图缓存 storage/cinema/art/；
// 支持直接只读迁移本地 Jellyfin SQLite 元数据与海报（无需 Jellyfin 服务运行），
// 同时支持扫描本机电影/剧集目录、网页直连/FFmpeg 实时转码播放、断点续播与本机播放器联动。
package cinema

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"homeserver/internal/util"
)

const artRelDir = "cinema/art"

// Actor 表示演员与角色信息。
type Actor struct {
	Name string `json:"name"`
	Role string `json:"role,omitempty"`
}

// Episode 表示剧集中的单集（或分段电影的某一段）。
type Episode struct {
	ID           int64   `json:"id"`
	ItemID       int64   `json:"item_id"`
	JellyfinID   string  `json:"jellyfin_id,omitempty"`
	SeasonNum    int     `json:"season_num"`
	EpisodeNum   int     `json:"episode_num"`
	Title        string  `json:"title"`
	Overview     string  `json:"overview,omitempty"`
	ThumbPath    string  `json:"thumb_path,omitempty"`
	FilePath     string  `json:"file_path"`
	FileSize     int64   `json:"file_size"`
	DurationSec  int     `json:"duration_sec"`
	Width        int     `json:"width"`
	Height       int     `json:"height"`
	VideoCodec   string  `json:"video_codec,omitempty"`
	AudioCodec   string  `json:"audio_codec,omitempty"`
	PlayMode     string  `json:"play_mode"` // "direct" | "transcode"
	Watched      bool    `json:"watched"`
	PositionSec  float64 `json:"position_sec"`
	LastPlayedAt int64   `json:"last_played_at"`
}

// Item 表示海报墙中的一部电影或一部剧集。
type Item struct {
	ID            int64     `json:"id"`
	Kind          string    `json:"kind"` // "movie" | "series"
	JellyfinID    string    `json:"jellyfin_id,omitempty"`
	Title         string    `json:"title"`
	OriginalTitle string    `json:"original_title,omitempty"`
	Year          int       `json:"year"`
	Rating        float64   `json:"rating"`
	Genres        []string  `json:"genres"`
	Tagline       string    `json:"tagline,omitempty"`
	Overview      string    `json:"overview,omitempty"`
	Directors     []string  `json:"directors"`
	Actors        []Actor   `json:"actors"`
	PosterPath    string    `json:"poster_path,omitempty"`
	BackdropPath  string    `json:"backdrop_path,omitempty"`
	LogoPath      string    `json:"logo_path,omitempty"`
	FilePath      string    `json:"file_path"`
	FileSize      int64     `json:"file_size"`
	DurationSec   int       `json:"duration_sec"`
	Width         int       `json:"width"`
	Height        int       `json:"height"`
	VideoCodec    string    `json:"video_codec,omitempty"`
	AudioCodec    string    `json:"audio_codec,omitempty"`
	PlayMode      string    `json:"play_mode"` // "direct" | "transcode"
	Resolution    string    `json:"resolution,omitempty"`
	Watched       bool      `json:"watched"`
	PlayCount     int       `json:"play_count"`
	PositionSec   float64   `json:"position_sec"`
	IsFavorite    bool      `json:"is_favorite"`
	LastPlayedAt  int64     `json:"last_played_at"`
	DateAdded     int64     `json:"date_added"`
	UpdatedAt     int64     `json:"updated_at"`
	EpisodeCount  int       `json:"episode_count,omitempty"`
	WatchedCount  int       `json:"watched_count,omitempty"`
	Episodes      []Episode `json:"episodes,omitempty"`
}

// ContinueItem 表示「继续观看」条目的扁平视图（电影或正在追的某集）。
type ContinueItem struct {
	ItemID       int64   `json:"item_id"`
	EpisodeID    int64   `json:"episode_id,omitempty"`
	Kind         string  `json:"kind"`
	Title        string  `json:"title"`
	Subtitle     string  `json:"subtitle,omitempty"`
	PosterPath   string  `json:"poster_path,omitempty"`
	BackdropPath string  `json:"backdrop_path,omitempty"`
	PositionSec  float64 `json:"position_sec"`
	DurationSec  int     `json:"duration_sec"`
	ProgressPct  float64 `json:"progress_pct"`
	PlayMode     string  `json:"play_mode"`
	LastPlayedAt int64   `json:"last_played_at"`
}

// Settings 表示本地影院的媒体目录与 Jellyfin 迁移配置。
type Settings struct {
	MovieDirs        []string `json:"movie_dirs"`
	TVDirs           []string `json:"tv_dirs"`
	JellyfinDBPath   string   `json:"jellyfin_db_path"`
	FfmpegPath       string   `json:"ffmpeg_path"`
	FfprobePath      string   `json:"ffprobe_path"`
	JellyfinDetected bool     `json:"jellyfin_detected"`
	FfmpegDetected   bool     `json:"ffmpeg_detected"`
	LastScanAt       int64    `json:"last_scan_at"`
}

// ScanResult 表示扫描与迁移结果汇总。
type ScanResult struct {
	MoviesTotal    int      `json:"movies_total"`
	SeriesTotal    int      `json:"series_total"`
	EpisodesTotal  int      `json:"episodes_total"`
	JellyfinLoaded int      `json:"jellyfin_loaded"`
	ArtworkCopied  int      `json:"artwork_copied"`
	RemovedMissing int      `json:"removed_missing"`
	DurationMs     int64    `json:"duration_ms"`
	Warnings       []string `json:"warnings,omitempty"`
}

type service struct {
	db          *sql.DB
	storageRoot string
	artDir      string
	defaultFF   string
	defaultFP   string
	scanMu      sync.Mutex
}

// Register 注册所有 /api/cinema/* 路由。
func Register(mux *http.ServeMux, db *sql.DB, storageRoot, ffmpegPath, ffprobePath string) {
	InitSchema(db)
	artDir := filepath.Join(storageRoot, filepath.FromSlash(artRelDir))
	if err := os.MkdirAll(artDir, 0o755); err != nil {
		log.Printf("[cinema] 创建海报缓存目录失败: %v", err)
	}

	svc := &service{
		db:          db,
		storageRoot: storageRoot,
		artDir:      artDir,
		defaultFF:   detectExecutable(ffmpegPath, `E:\Program Files\Jellyfin\Server\ffmpeg.exe`, `C:\ffmpeg\bin\ffmpeg.exe`, "ffmpeg"),
		defaultFP:   detectExecutable(ffprobePath, `E:\Program Files\Jellyfin\Server\ffprobe.exe`, `C:\ffmpeg\bin\ffprobe.exe`, "ffprobe"),
	}
	svc.seedDefaultSettings()

	// 首次启动且库为空时自动后台迁移 Jellyfin 数据 + 扫描媒体目录
	var cnt int
	_ = db.QueryRow(`SELECT COUNT(*) FROM cinema_items`).Scan(&cnt)
	if cnt == 0 {
		go func() {
			res, err := svc.scanAll()
			if err != nil {
				log.Printf("[cinema] 首次自动扫描失败: %v", err)
				return
			}
			log.Printf("  📺 本地影院首次迁移完成：电影 %d 部 · 剧集 %d 部（%d 集）· 缓存海报 %d 张（%dms）",
				res.MoviesTotal, res.SeriesTotal, res.EpisodesTotal, res.ArtworkCopied, res.DurationMs)
		}()
	}

	log.Println("  📺 本地影院（电视墙）模块已注册")

	mux.HandleFunc("/api/cinema/items", svc.handleItems)
	mux.HandleFunc("/api/cinema/items/", svc.handleItemOne)
	mux.HandleFunc("/api/cinema/episodes/", svc.handleEpisodeOne)
	mux.HandleFunc("/api/cinema/scan", svc.handleScan)
	mux.HandleFunc("/api/cinema/settings", svc.handleSettings)
	mux.HandleFunc("/api/cinema/art/", svc.handleArt)
	mux.HandleFunc("/api/cinema/stream", svc.handleStream)
	mux.HandleFunc("/api/cinema/open-local", svc.handleOpenLocal)
}

// InitSchema 幂等初始化 cinema.db 表结构。
func InitSchema(db *sql.DB) {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS cinema_config (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL DEFAULT ''
		)`,
		`CREATE TABLE IF NOT EXISTS cinema_items (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			kind TEXT NOT NULL,
			jellyfin_id TEXT NOT NULL DEFAULT '',
			title TEXT NOT NULL,
			original_title TEXT NOT NULL DEFAULT '',
			year INTEGER NOT NULL DEFAULT 0,
			rating REAL NOT NULL DEFAULT 0,
			genres TEXT NOT NULL DEFAULT '[]',
			tagline TEXT NOT NULL DEFAULT '',
			overview TEXT NOT NULL DEFAULT '',
			directors TEXT NOT NULL DEFAULT '[]',
			actors TEXT NOT NULL DEFAULT '[]',
			poster_path TEXT NOT NULL DEFAULT '',
			backdrop_path TEXT NOT NULL DEFAULT '',
			logo_path TEXT NOT NULL DEFAULT '',
			file_path TEXT NOT NULL UNIQUE,
			file_size INTEGER NOT NULL DEFAULT 0,
			duration_sec INTEGER NOT NULL DEFAULT 0,
			width INTEGER NOT NULL DEFAULT 0,
			height INTEGER NOT NULL DEFAULT 0,
			video_codec TEXT NOT NULL DEFAULT '',
			audio_codec TEXT NOT NULL DEFAULT '',
			watched INTEGER NOT NULL DEFAULT 0,
			play_count INTEGER NOT NULL DEFAULT 0,
			position_sec REAL NOT NULL DEFAULT 0,
			is_favorite INTEGER NOT NULL DEFAULT 0,
			last_played_at INTEGER NOT NULL DEFAULT 0,
			date_added INTEGER NOT NULL DEFAULT 0,
			updated_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE INDEX IF NOT EXISTS idx_cinema_items_kind ON cinema_items(kind, year DESC, rating DESC)`,
		`CREATE TABLE IF NOT EXISTS cinema_episodes (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			item_id INTEGER NOT NULL,
			jellyfin_id TEXT NOT NULL DEFAULT '',
			season_num INTEGER NOT NULL DEFAULT 1,
			episode_num INTEGER NOT NULL DEFAULT 1,
			title TEXT NOT NULL DEFAULT '',
			overview TEXT NOT NULL DEFAULT '',
			thumb_path TEXT NOT NULL DEFAULT '',
			file_path TEXT NOT NULL UNIQUE,
			file_size INTEGER NOT NULL DEFAULT 0,
			duration_sec INTEGER NOT NULL DEFAULT 0,
			width INTEGER NOT NULL DEFAULT 0,
			height INTEGER NOT NULL DEFAULT 0,
			video_codec TEXT NOT NULL DEFAULT '',
			audio_codec TEXT NOT NULL DEFAULT '',
			watched INTEGER NOT NULL DEFAULT 0,
			position_sec REAL NOT NULL DEFAULT 0,
			last_played_at INTEGER NOT NULL DEFAULT 0,
			FOREIGN KEY (item_id) REFERENCES cinema_items(id) ON DELETE CASCADE
		)`,
		`CREATE INDEX IF NOT EXISTS idx_cinema_episodes_item ON cinema_episodes(item_id, season_num, episode_num)`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			panic("cinema init: " + err.Error())
		}
	}
}

func detectExecutable(candidates ...string) string {
	for _, c := range candidates {
		c = strings.TrimSpace(c)
		if c == "" {
			continue
		}
		if filepath.IsAbs(c) {
			if st, err := os.Stat(c); err == nil && !st.IsDir() {
				return c
			}
		} else if p, err := exec.LookPath(c); err == nil {
			return p
		}
	}
	return ""
}

func detectJellyfinDBPath() string {
	candidates := []string{
		`E:\ProgramData\Jellyfin\Server\data\jellyfin.db`,
		`C:\ProgramData\Jellyfin\Server\data\jellyfin.db`,
		filepath.Join(os.Getenv("LOCALAPPDATA"), "jellyfin", "data", "jellyfin.db"),
	}
	for _, c := range candidates {
		if c != "" {
			if st, err := os.Stat(c); err == nil && !st.IsDir() {
				return c
			}
		}
	}
	return ""
}

func (s *service) getConfig(key string) string {
	var v string
	_ = s.db.QueryRow(`SELECT value FROM cinema_config WHERE key = ?`, key).Scan(&v)
	return v
}

func (s *service) setConfig(key, value string) {
	_, _ = s.db.Exec(`INSERT OR REPLACE INTO cinema_config(key, value) VALUES (?, ?)`, key, value)
}

func (s *service) seedDefaultSettings() {
	if s.getConfig("movie_dirs") == "" {
		dirs := []string{}
		if st, err := os.Stat(`H:\电影`); err == nil && st.IsDir() {
			dirs = append(dirs, `H:\电影`)
		}
		b, _ := json.Marshal(dirs)
		s.setConfig("movie_dirs", string(b))
	}
	if s.getConfig("tv_dirs") == "" {
		dirs := []string{}
		if st, err := os.Stat(`H:\电视剧`); err == nil && st.IsDir() {
			dirs = append(dirs, `H:\电视剧`)
		}
		b, _ := json.Marshal(dirs)
		s.setConfig("tv_dirs", string(b))
	}
	if s.getConfig("jellyfin_db_path") == "" {
		if p := detectJellyfinDBPath(); p != "" {
			s.setConfig("jellyfin_db_path", p)
		}
	}
}

func (s *service) loadSettings() Settings {
	var movieDirs, tvDirs []string
	_ = json.Unmarshal([]byte(s.getConfig("movie_dirs")), &movieDirs)
	_ = json.Unmarshal([]byte(s.getConfig("tv_dirs")), &tvDirs)
	if movieDirs == nil {
		movieDirs = []string{}
	}
	if tvDirs == nil {
		tvDirs = []string{}
	}
	jfPath := strings.TrimSpace(s.getConfig("jellyfin_db_path"))
	if jfPath == "" {
		jfPath = detectJellyfinDBPath()
	}
	ffPath := strings.TrimSpace(s.getConfig("ffmpeg_path"))
	if ffPath == "" {
		ffPath = s.defaultFF
	}
	fpPath := strings.TrimSpace(s.getConfig("ffprobe_path"))
	if fpPath == "" {
		fpPath = s.defaultFP
	}
	lastScan, _ := strconv.ParseInt(s.getConfig("last_scan_at"), 10, 64)

	jfOk := false
	if jfPath != "" {
		if st, err := os.Stat(jfPath); err == nil && !st.IsDir() {
			jfOk = true
		}
	}
	ffOk := detectExecutable(ffPath) != ""

	return Settings{
		MovieDirs:        movieDirs,
		TVDirs:           tvDirs,
		JellyfinDBPath:   jfPath,
		FfmpegPath:       ffPath,
		FfprobePath:      fpPath,
		JellyfinDetected: jfOk,
		FfmpegDetected:   ffOk,
		LastScanAt:       lastScan,
	}
}

func resolutionLabel(w, h int) string {
	if w >= 3800 || h >= 2000 {
		return "4K"
	}
	if w >= 1900 || h >= 1000 {
		return "1080P"
	}
	if w >= 1200 || h >= 700 {
		return "720P"
	}
	if w > 0 || h > 0 {
		return "SD"
	}
	return ""
}

func recommendPlayMode(filePath, videoCodec, audioCodec string) string {
	ext := strings.ToLower(filepath.Ext(filePath))
	vc := strings.ToLower(strings.TrimSpace(videoCodec))
	ac := strings.ToLower(strings.TrimSpace(audioCodec))

	// 浏览器原生直接播放最稳的组合：mp4/webm/m4v + h264/vp8/vp9/av1 + aac/mp3/opus/vorbis/空
	if ext == ".mp4" || ext == ".m4v" || ext == ".webm" {
		badVideo := vc != "" && vc != "h264" && vc != "avc" && vc != "vp8" && vc != "vp9" && vc != "av1"
		badAudio := ac != "" && ac != "aac" && ac != "mp3" && ac != "opus" && ac != "vorbis" && ac != "flac"
		if !badVideo && !badAudio {
			return "direct"
		}
	}
	return "transcode"
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

const itemCols = `id, kind, jellyfin_id, title, original_title, year, rating, genres, tagline, overview,
	directors, actors, poster_path, backdrop_path, logo_path, file_path, file_size, duration_sec,
	width, height, video_codec, audio_codec, watched, play_count, position_sec, is_favorite,
	last_played_at, date_added, updated_at`

func scanItem(sc interface{ Scan(...any) error }) (Item, error) {
	var it Item
	var genresRaw, dirsRaw, actorsRaw string
	var watched, fav int
	err := sc.Scan(
		&it.ID, &it.Kind, &it.JellyfinID, &it.Title, &it.OriginalTitle, &it.Year, &it.Rating,
		&genresRaw, &it.Tagline, &it.Overview, &dirsRaw, &actorsRaw,
		&it.PosterPath, &it.BackdropPath, &it.LogoPath, &it.FilePath, &it.FileSize, &it.DurationSec,
		&it.Width, &it.Height, &it.VideoCodec, &it.AudioCodec, &watched, &it.PlayCount, &it.PositionSec,
		&fav, &it.LastPlayedAt, &it.DateAdded, &it.UpdatedAt,
	)
	if err != nil {
		return it, err
	}
	_ = json.Unmarshal([]byte(genresRaw), &it.Genres)
	if it.Genres == nil {
		it.Genres = []string{}
	}
	_ = json.Unmarshal([]byte(dirsRaw), &it.Directors)
	if it.Directors == nil {
		it.Directors = []string{}
	}
	_ = json.Unmarshal([]byte(actorsRaw), &it.Actors)
	if it.Actors == nil {
		it.Actors = []Actor{}
	}
	it.Watched = watched != 0
	it.IsFavorite = fav != 0
	it.Resolution = resolutionLabel(it.Width, it.Height)
	if it.Kind == "movie" {
		it.PlayMode = recommendPlayMode(it.FilePath, it.VideoCodec, it.AudioCodec)
	}
	return it, nil
}

const epCols = `id, item_id, jellyfin_id, season_num, episode_num, title, overview, thumb_path,
	file_path, file_size, duration_sec, width, height, video_codec, audio_codec,
	watched, position_sec, last_played_at`

func scanEpisode(sc interface{ Scan(...any) error }) (Episode, error) {
	var ep Episode
	var watched int
	err := sc.Scan(
		&ep.ID, &ep.ItemID, &ep.JellyfinID, &ep.SeasonNum, &ep.EpisodeNum, &ep.Title, &ep.Overview,
		&ep.ThumbPath, &ep.FilePath, &ep.FileSize, &ep.DurationSec, &ep.Width, &ep.Height,
		&ep.VideoCodec, &ep.AudioCodec, &watched, &ep.PositionSec, &ep.LastPlayedAt,
	)
	if err != nil {
		return ep, err
	}
	ep.Watched = watched != 0
	ep.PlayMode = recommendPlayMode(ep.FilePath, ep.VideoCodec, ep.AudioCodec)
	return ep, nil
}

func (s *service) loadEpisodes(itemID int64) []Episode {
	rows, err := s.db.Query(`SELECT `+epCols+` FROM cinema_episodes WHERE item_id = ? ORDER BY season_num ASC, episode_num ASC, id ASC`, itemID)
	if err != nil {
		return []Episode{}
	}
	defer rows.Close()
	out := make([]Episode, 0)
	for rows.Next() {
		if ep, err := scanEpisode(rows); err == nil {
			out = append(out, ep)
		}
	}
	return out
}

func (s *service) loadItemByID(id int64) (*Item, error) {
	row := s.db.QueryRow(`SELECT `+itemCols+` FROM cinema_items WHERE id = ?`, id)
	it, err := scanItem(row)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	eps := s.loadEpisodes(it.ID)
	it.Episodes = eps
	it.EpisodeCount = len(eps)
	for _, ep := range eps {
		if ep.Watched {
			it.WatchedCount++
		}
	}
	return &it, nil
}

func (s *service) handleItems(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	rows, err := s.db.Query(`SELECT ` + itemCols + ` FROM cinema_items`)
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	all := make([]Item, 0)
	for rows.Next() {
		if it, err := scanItem(rows); err == nil {
			all = append(all, it)
		}
	}
	rows.Close()

	// 汇总每个剧集的集数 / 已看集数 / 继续观看进度
	epCounts := map[int64]int{}
	epWatched := map[int64]int{}
	epRows, err := s.db.Query(`SELECT ` + epCols + ` FROM cinema_episodes ORDER BY season_num ASC, episode_num ASC`)
	allEps := make([]Episode, 0)
	if err == nil {
		for epRows.Next() {
			if ep, err := scanEpisode(epRows); err == nil {
				epCounts[ep.ItemID]++
				if ep.Watched {
					epWatched[ep.ItemID]++
				}
				allEps = append(allEps, ep)
			}
		}
		epRows.Close()
	}

	itemByID := map[int64]*Item{}
	genreCount := map[string]int{}
	yearCount := map[int]int{}
	movieCount, seriesCount, watchedCount, favCount := 0, 0, 0, 0

	for i := range all {
		it := &all[i]
		it.EpisodeCount = epCounts[it.ID]
		it.WatchedCount = epWatched[it.ID]
		if it.Kind == "series" && it.EpisodeCount > 0 && it.WatchedCount == it.EpisodeCount {
			it.Watched = true
		}
		itemByID[it.ID] = it

		if it.Kind == "movie" {
			movieCount++
		} else {
			seriesCount++
		}
		if it.Watched {
			watchedCount++
		}
		if it.IsFavorite {
			favCount++
		}
		for _, g := range it.Genres {
			if g != "" {
				genreCount[g]++
			}
		}
		if it.Year > 0 {
			yearCount[it.Year]++
		}
	}

	// 构建「继续观看」列表（播放进度 >= 15 秒且未看完）
	continueList := make([]ContinueItem, 0)
	for _, it := range all {
		if it.Kind == "movie" && !it.Watched && it.PositionSec >= 15 {
			pct := 0.0
			if it.DurationSec > 0 {
				pct = (it.PositionSec / float64(it.DurationSec)) * 100
				if pct > 99 {
					pct = 99
				}
			}
			continueList = append(continueList, ContinueItem{
				ItemID:       it.ID,
				Kind:         "movie",
				Title:        it.Title,
				Subtitle:     fmt.Sprintf("%d · %s", it.Year, it.Resolution),
				PosterPath:   it.PosterPath,
				BackdropPath: it.BackdropPath,
				PositionSec:  it.PositionSec,
				DurationSec:  it.DurationSec,
				ProgressPct:  pct,
				PlayMode:     it.PlayMode,
				LastPlayedAt: it.LastPlayedAt,
			})
		}
	}
	for _, ep := range allEps {
		if !ep.Watched && ep.PositionSec >= 15 {
			parent := itemByID[ep.ItemID]
			if parent == nil {
				continue
			}
			pct := 0.0
			if ep.DurationSec > 0 {
				pct = (ep.PositionSec / float64(ep.DurationSec)) * 100
				if pct > 99 {
					pct = 99
				}
			}
			sub := fmt.Sprintf("S%02dE%02d", ep.SeasonNum, ep.EpisodeNum)
			if ep.Title != "" && ep.Title != sub {
				sub += " · " + ep.Title
			}
			continueList = append(continueList, ContinueItem{
				ItemID:       parent.ID,
				EpisodeID:    ep.ID,
				Kind:         "episode",
				Title:        parent.Title,
				Subtitle:     sub,
				PosterPath:   parent.PosterPath,
				BackdropPath: firstNonEmpty(ep.ThumbPath, parent.BackdropPath),
				PositionSec:  ep.PositionSec,
				DurationSec:  ep.DurationSec,
				ProgressPct:  pct,
				PlayMode:     ep.PlayMode,
				LastPlayedAt: ep.LastPlayedAt,
			})
		}
	}
	sort.Slice(continueList, func(i, j int) bool {
		return continueList[i].LastPlayedAt > continueList[j].LastPlayedAt
	})
	if len(continueList) > 10 {
		continueList = continueList[:10]
	}

	// 过滤
	kind := strings.TrimSpace(r.URL.Query().Get("kind"))
	genre := strings.TrimSpace(r.URL.Query().Get("genre"))
	yearStr := strings.TrimSpace(r.URL.Query().Get("year"))
	watchedFilter := strings.TrimSpace(r.URL.Query().Get("watched")) // "1" | "0"
	favOnly := r.URL.Query().Get("favorite") == "1"
	q := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
	sortBy := strings.TrimSpace(r.URL.Query().Get("sort"))

	filtered := make([]Item, 0, len(all))
	for _, it := range all {
		if kind != "" && kind != "all" && it.Kind != kind {
			continue
		}
		if favOnly && !it.IsFavorite {
			continue
		}
		if watchedFilter == "1" && !it.Watched {
			continue
		}
		if watchedFilter == "0" && it.Watched {
			continue
		}
		if yearStr != "" && yearStr != "all" && strconv.Itoa(it.Year) != yearStr {
			continue
		}
		if genre != "" && genre != "all" {
			matched := false
			for _, g := range it.Genres {
				if g == genre {
					matched = true
					break
				}
			}
			if !matched {
				continue
			}
		}
		if q != "" {
			var actorNames []string
			for _, a := range it.Actors {
				actorNames = append(actorNames, a.Name)
			}
			hay := strings.ToLower(strings.Join([]string{
				it.Title, it.OriginalTitle, it.Overview, it.Tagline,
				strings.Join(it.Genres, " "), strings.Join(it.Directors, " "),
				strings.Join(actorNames, " "), filepath.Base(it.FilePath),
			}, " "))
			if !strings.Contains(hay, q) {
				continue
			}
		}
		filtered = append(filtered, it)
	}

	switch sortBy {
	case "year":
		sort.Slice(filtered, func(i, j int) bool {
			if filtered[i].Year != filtered[j].Year {
				return filtered[i].Year > filtered[j].Year
			}
			return filtered[i].Rating > filtered[j].Rating
		})
	case "title":
		sort.Slice(filtered, func(i, j int) bool {
			return filtered[i].Title < filtered[j].Title
		})
	case "recent":
		sort.Slice(filtered, func(i, j int) bool {
			if filtered[i].LastPlayedAt != filtered[j].LastPlayedAt {
				return filtered[i].LastPlayedAt > filtered[j].LastPlayedAt
			}
			return filtered[i].Rating > filtered[j].Rating
		})
	case "added":
		sort.Slice(filtered, func(i, j int) bool {
			if filtered[i].DateAdded != filtered[j].DateAdded {
				return filtered[i].DateAdded > filtered[j].DateAdded
			}
			return filtered[i].ID > filtered[j].ID
		})
	default: // rating
		sort.Slice(filtered, func(i, j int) bool {
			if filtered[i].Rating != filtered[j].Rating {
				return filtered[i].Rating > filtered[j].Rating
			}
			if filtered[i].Year != filtered[j].Year {
				return filtered[i].Year > filtered[j].Year
			}
			return filtered[i].Title < filtered[j].Title
		})
	}

	type bucket struct {
		Name  string `json:"name"`
		Count int    `json:"count"`
	}
	genres := make([]bucket, 0, len(genreCount))
	for k, v := range genreCount {
		genres = append(genres, bucket{Name: k, Count: v})
	}
	sort.Slice(genres, func(i, j int) bool {
		if genres[i].Count != genres[j].Count {
			return genres[i].Count > genres[j].Count
		}
		return genres[i].Name < genres[j].Name
	})

	years := make([]int, 0, len(yearCount))
	for y := range yearCount {
		years = append(years, y)
	}
	sort.Sort(sort.Reverse(sort.IntSlice(years)))

	util.WriteJSON(w, 200, map[string]any{
		"items":             filtered,
		"continue_watching": continueList,
		"genres":            genres,
		"years":             years,
		"settings":          s.loadSettings(),
		"stats": map[string]any{
			"total":         len(all),
			"movies":        movieCount,
			"series":        seriesCount,
			"episodes":      len(allEps),
			"watched":       watchedCount,
			"unwatched":     len(all) - watchedCount,
			"favorites":     favCount,
			"total_display": len(filtered),
		},
	})
}

func (s *service) handleItemOne(w http.ResponseWriter, r *http.Request) {
	idStr := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/cinema/items/"), "/")
	id, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil || id <= 0 {
		util.WriteJSON(w, 400, map[string]string{"error": "无效的条目 ID"})
		return
	}

	existing, err := s.loadItemByID(id)
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	if existing == nil {
		util.WriteJSON(w, 404, map[string]string{"error": "条目不存在"})
		return
	}

	switch r.Method {
	case http.MethodGet:
		util.WriteJSON(w, 200, map[string]any{"item": existing})

	case http.MethodPatch, http.MethodPut:
		var body struct {
			Watched     *bool    `json:"watched"`
			IsFavorite  *bool    `json:"is_favorite"`
			PositionSec *float64 `json:"position_sec"`
			Title       *string  `json:"title"`
			Year        *int     `json:"year"`
			Rating      *float64 `json:"rating"`
			Overview    *string  `json:"overview"`
			Genres      []string `json:"genres"`
			HasGenres   bool     `json:"has_genres"`
		}
		if err := util.DecodeJSON(r, &body); err != nil {
			util.WriteJSON(w, 400, map[string]string{"error": "无效 JSON: " + err.Error()})
			return
		}
		watched := existing.Watched
		fav := existing.IsFavorite
		pos := existing.PositionSec
		playCount := existing.PlayCount
		lastPlayed := existing.LastPlayedAt
		title := existing.Title
		year := existing.Year
		rating := existing.Rating
		overview := existing.Overview
		genres := existing.Genres
		now := time.Now().UnixMilli()

		if body.Watched != nil {
			watched = *body.Watched
			if watched {
				pos = 0
				if playCount == 0 {
					playCount = 1
				}
				lastPlayed = now
			}
		}
		if body.IsFavorite != nil {
			fav = *body.IsFavorite
		}
		if body.PositionSec != nil {
			pos = *body.PositionSec
			if pos < 0 {
				pos = 0
			}
			lastPlayed = now
			if existing.DurationSec > 0 && pos >= float64(existing.DurationSec)*0.9 {
				watched = true
				pos = 0
				playCount++
			}
		}
		if body.Title != nil && strings.TrimSpace(*body.Title) != "" {
			title = strings.TrimSpace(*body.Title)
		}
		if body.Year != nil && *body.Year >= 0 {
			year = *body.Year
		}
		if body.Rating != nil && *body.Rating >= 0 && *body.Rating <= 10 {
			rating = *body.Rating
		}
		if body.Overview != nil {
			overview = strings.TrimSpace(*body.Overview)
		}
		if body.HasGenres {
			genres = body.Genres
		}
		genresJSON, _ := json.Marshal(genres)

		_, err := s.db.Exec(`
			UPDATE cinema_items SET
				title = ?, year = ?, rating = ?, overview = ?, genres = ?,
				watched = ?, play_count = ?, position_sec = ?, is_favorite = ?,
				last_played_at = ?, updated_at = ?
			WHERE id = ?
		`, title, year, rating, overview, string(genresJSON),
			boolToInt(watched), playCount, pos, boolToInt(fav), lastPlayed, now, id)
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		updated, _ := s.loadItemByID(id)
		util.WriteJSON(w, 200, map[string]any{"item": updated})

	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func (s *service) handleEpisodeOne(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPatch && r.Method != http.MethodPut {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	idStr := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/cinema/episodes/"), "/")
	id, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil || id <= 0 {
		util.WriteJSON(w, 400, map[string]string{"error": "无效的剧集 ID"})
		return
	}
	row := s.db.QueryRow(`SELECT `+epCols+` FROM cinema_episodes WHERE id = ?`, id)
	ep, err := scanEpisode(row)
	if err == sql.ErrNoRows {
		util.WriteJSON(w, 404, map[string]string{"error": "剧集不存在"})
		return
	}
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}

	var body struct {
		Watched     *bool    `json:"watched"`
		PositionSec *float64 `json:"position_sec"`
	}
	if err := util.DecodeJSON(r, &body); err != nil {
		util.WriteJSON(w, 400, map[string]string{"error": "无效 JSON"})
		return
	}
	watched := ep.Watched
	pos := ep.PositionSec
	lastPlayed := ep.LastPlayedAt
	now := time.Now().UnixMilli()

	if body.Watched != nil {
		watched = *body.Watched
		if watched {
			pos = 0
			lastPlayed = now
		}
	}
	if body.PositionSec != nil {
		pos = *body.PositionSec
		if pos < 0 {
			pos = 0
		}
		lastPlayed = now
		if ep.DurationSec > 0 && pos >= float64(ep.DurationSec)*0.9 {
			watched = true
			pos = 0
		}
	}

	_, err = s.db.Exec(`
		UPDATE cinema_episodes SET watched = ?, position_sec = ?, last_played_at = ? WHERE id = ?
	`, boolToInt(watched), pos, lastPlayed, id)
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	// 更新父剧集的最近观看时间
	if lastPlayed > 0 {
		_, _ = s.db.Exec(`UPDATE cinema_items SET last_played_at = ?, updated_at = ? WHERE id = ?`, lastPlayed, now, ep.ItemID)
	}
	updatedRow := s.db.QueryRow(`SELECT `+epCols+` FROM cinema_episodes WHERE id = ?`, id)
	updated, _ := scanEpisode(updatedRow)
	util.WriteJSON(w, 200, map[string]any{"episode": updated})
}

func (s *service) handleScan(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	res, err := s.scanAll()
	if err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	util.WriteJSON(w, 200, res)
}

func (s *service) handleSettings(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		util.WriteJSON(w, 200, s.loadSettings())
	case http.MethodPut, http.MethodPost:
		var body struct {
			MovieDirs      []string `json:"movie_dirs"`
			TVDirs         []string `json:"tv_dirs"`
			JellyfinDBPath string   `json:"jellyfin_db_path"`
			FfmpegPath     string   `json:"ffmpeg_path"`
			FfprobePath    string   `json:"ffprobe_path"`
		}
		if err := util.DecodeJSON(r, &body); err != nil {
			util.WriteJSON(w, 400, map[string]string{"error": "无效 JSON: " + err.Error()})
			return
		}
		cleanDirs := func(in []string) []string {
			seen := map[string]bool{}
			out := make([]string, 0, len(in))
			for _, d := range in {
				d = strings.TrimSpace(d)
				if d == "" {
					continue
				}
				d = filepath.Clean(d)
				key := strings.ToLower(d)
				if !seen[key] {
					seen[key] = true
					out = append(out, d)
				}
			}
			return out
		}
		mb, _ := json.Marshal(cleanDirs(body.MovieDirs))
		tb, _ := json.Marshal(cleanDirs(body.TVDirs))
		s.setConfig("movie_dirs", string(mb))
		s.setConfig("tv_dirs", string(tb))
		s.setConfig("jellyfin_db_path", strings.TrimSpace(body.JellyfinDBPath))
		if strings.TrimSpace(body.FfmpegPath) != "" {
			s.setConfig("ffmpeg_path", strings.TrimSpace(body.FfmpegPath))
		}
		if strings.TrimSpace(body.FfprobePath) != "" {
			s.setConfig("ffprobe_path", strings.TrimSpace(body.FfprobePath))
		}
		util.WriteJSON(w, 200, s.loadSettings())
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func (s *service) handleArt(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	name := filepath.Base(strings.TrimPrefix(r.URL.Path, "/api/cinema/art/"))
	if name == "" || name == "." || name == ".." || strings.ContainsAny(name, `/\`) {
		http.NotFound(w, r)
		return
	}
	abs := filepath.Join(s.artDir, name)
	if _, err := os.Stat(abs); err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=604800")
	http.ServeFile(w, r, abs)
}

// handleOpenLocal 允许在本机桌面使用系统默认播放器播放视频或在资源管理器中定位文件。
// 严格校验目标路径必须存在于 cinema_items / cinema_episodes 中，杜绝任意路径执行。
func (s *service) handleOpenLocal(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var body struct {
		Type   string `json:"type"`   // "movie" | "episode" | "series"
		ID     int64  `json:"id"`
		Action string `json:"action"` // "play" | "reveal"
	}
	if err := util.DecodeJSON(r, &body); err != nil {
		util.WriteJSON(w, 400, map[string]string{"error": "无效 JSON"})
		return
	}

	targetPath, err := s.resolveMediaPath(body.Type, body.ID)
	if err != nil || targetPath == "" {
		util.WriteJSON(w, 404, map[string]string{"error": "未找到对应的本地文件"})
		return
	}
	if _, err := os.Stat(targetPath); err != nil {
		util.WriteJSON(w, 404, map[string]string{"error": "本地文件不存在或磁盘未挂载: " + targetPath})
		return
	}

	if runtime.GOOS != "windows" {
		util.WriteJSON(w, 400, map[string]string{"error": "当前仅 Windows 桌面端支持调用本机播放器"})
		return
	}

	var cmd *exec.Cmd
	if body.Action == "reveal" {
		cmd = exec.Command("explorer.exe", "/select,"+targetPath)
	} else {
		cmd = exec.Command("cmd.exe", "/c", "start", "", targetPath)
	}
	if err := cmd.Start(); err != nil {
		util.WriteJSON(w, 500, map[string]string{"error": "调用本机程序失败: " + err.Error()})
		return
	}
	go cmd.Wait()
	util.WriteJSON(w, 200, map[string]any{"ok": true, "path": targetPath})
}

func (s *service) resolveMediaPath(kind string, id int64) (string, error) {
	var p string
	switch kind {
	case "episode":
		err := s.db.QueryRow(`SELECT file_path FROM cinema_episodes WHERE id = ?`, id).Scan(&p)
		return p, err
	case "movie", "series":
		err := s.db.QueryRow(`SELECT file_path FROM cinema_items WHERE id = ?`, id).Scan(&p)
		return p, err
	default:
		return "", fmt.Errorf("unknown media type")
	}
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}
