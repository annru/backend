package main

import (
	"embed"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"homeserver/internal/aaa"
	"homeserver/internal/ac"
	"homeserver/internal/autorunner"
	"homeserver/internal/bus"
	"homeserver/internal/cinema"
	"homeserver/internal/db"
	"homeserver/internal/diary"
	"homeserver/internal/diet"
	"homeserver/internal/emr"
	"homeserver/internal/finance"
	"homeserver/internal/invest"
	"homeserver/internal/library"
	"homeserver/internal/media"
	"homeserver/internal/mumu"
	"homeserver/internal/radar"
	"homeserver/internal/relation"
	"homeserver/internal/renttimeline"
	"homeserver/internal/review"
	"homeserver/internal/tennis"
	"homeserver/internal/todo"
	"homeserver/internal/topic"
	"homeserver/internal/trip"
	"homeserver/internal/wechat"
)

//go:embed web/*
var webFS embed.FS

func main() {
	cfg := loadConfig()

	if err := os.MkdirAll(cfg.StorageRoot, 0o755); err != nil {
		log.Fatalf("create storage root: %v", err)
	}

	dietDB, err := db.Open(filepath.Join(cfg.StorageRoot, "healthydietlog.db"))
	if err != nil {
		log.Fatalf("open diet db: %v", err)
	}
	tennisDB, err := db.Open(filepath.Join(cfg.StorageRoot, "tennislog.db"))
	if err != nil {
		log.Fatalf("open tennis db: %v", err)
	}
	// 专题管理为网页端专用数据，独立数据库，不参与任何同步/恢复
	topicDB, err := db.Open(filepath.Join(cfg.StorageRoot, "topics.db"))
	if err != nil {
		log.Fatalf("open topic db: %v", err)
	}
	// 我的日记为网页端专用数据，独立数据库，不参与手机端同步/恢复
	diaryDB, err := db.Open(filepath.Join(cfg.StorageRoot, "diary.db"))
	if err != nil {
		log.Fatalf("open diary db: %v", err)
	}
	// 人际关系为网页端专用数据，独立数据库，不参与手机端同步/恢复
	relationDB, err := db.Open(filepath.Join(cfg.StorageRoot, "relations.db"))
	if err != nil {
		log.Fatalf("open relation db: %v", err)
	}
	// 收支统计为网页端专用数据，独立数据库，支持独立导入导出，不参与手机端同步/恢复
	financeDB, err := db.Open(filepath.Join(cfg.StorageRoot, "finance.db"))
	if err != nil {
		log.Fatalf("open finance db: %v", err)
	}
	// 年度复盘为网页端专用数据，聚合全模块指标并保存历次复盘快照与个人感悟
	reviewDB, err := db.Open(filepath.Join(cfg.StorageRoot, "review.db"))
	if err != nil {
		log.Fatalf("open review db: %v", err)
	}
	// 阅读与影音为网页端专用数据，独立数据库，支持豆瓣导入与 JSON 备份，不参与手机端同步/恢复
	libraryDB, err := db.Open(filepath.Join(cfg.StorageRoot, "library.db"))
	if err != nil {
		log.Fatalf("open library db: %v", err)
	}
	// 计划与待办为网页端专用数据，独立数据库，支持 Todo清单 .xls / CSV / JSON 导入，不参与手机端同步/恢复
	todoDB, err := db.Open(filepath.Join(cfg.StorageRoot, "todo.db"))
	if err != nil {
		log.Fatalf("open todo db: %v", err)
	}
	// 木木记账分析为网页端专用快照数据库，仅同步「日常生活」账本，不修改木木原库
	mumuDB, err := db.Open(filepath.Join(cfg.StorageRoot, "mumu.db"))
	if err != nil {
		log.Fatalf("open mumu db: %v", err)
	}
	// 「啊啊啊」为网页端专用加密账单模块，独立目录 storage/aaa/，数据库记录与图片/视频全部加密落盘
	aaaDir := filepath.Join(cfg.StorageRoot, "aaa")
	if err := os.MkdirAll(aaaDir, 0o700); err != nil {
		log.Fatalf("create aaa dir: %v", err)
	}
	aaaDB, err := db.Open(filepath.Join(aaaDir, "aaa.db"))
	if err != nil {
		log.Fatalf("open aaa db: %v", err)
	}
	// 微信消息汇总为局域网只读通知汇总模块，独立数据库 storage/wechat.db，与主业务隔离
	wechatDB, err := db.Open(filepath.Join(cfg.StorageRoot, "wechat.db"))
	if err != nil {
		log.Fatalf("open wechat db: %v", err)
	}
	// 投资与建议模块：东方财富交割单导入、持仓盈亏统计与 AI 复盘建议
	investDB, err := db.Open(filepath.Join(cfg.StorageRoot, "invest.db"))
	if err != nil {
		log.Fatalf("open invest db: %v", err)
	}
	// 全网调研模块：多平台热点聚合、感兴趣话题订阅与实时搜索
	radarDB, err := db.Open(filepath.Join(cfg.StorageRoot, "radar.db"))
	if err != nil {
		log.Fatalf("open radar db: %v", err)
	}
	// 公交实时提醒模块：仪表盘早高峰班车倒计时与强提醒
	busDB, err := db.Open(filepath.Join(cfg.StorageRoot, "bus.db"))
	if err != nil {
		log.Fatalf("open bus db: %v", err)
	}
	// 定时助手云端同步模块（其他模块下的子模块）：独立数据库 storage/autorunner.db
	autorunnerDB, err := db.Open(filepath.Join(cfg.StorageRoot, "autorunner.db"))
	if err != nil {
		log.Fatalf("open autorunner db: %v", err)
	}
	// 本地影院（电视墙）模块：独立数据库 cinema.db，支持 Jellyfin 只读迁移与本机影视海报墙播放
	cinemaDB, err := db.Open(filepath.Join(cfg.StorageRoot, "cinema.db"))
	if err != nil {
		log.Fatalf("open cinema db: %v", err)
	}
	// 空调伴侣局域网控制模块：独立数据库 ac.db（仅在家里显示，可在 config.json 中隐藏）
	acDB, err := db.Open(filepath.Join(cfg.StorageRoot, "ac.db"))
	if err != nil {
		log.Fatalf("open ac db: %v", err)
	}
	// 租房时间线模块：独立数据库 renttimeline.db（基于木木记账标签聚合）
	rentTimelineDB, err := db.Open(filepath.Join(cfg.StorageRoot, "renttimeline.db"))
	if err != nil {
		log.Fatalf("open renttimeline db: %v", err)
	}
	defer dietDB.Close()
	defer tennisDB.Close()
	defer topicDB.Close()
	defer diaryDB.Close()
	defer relationDB.Close()
	defer financeDB.Close()
	defer reviewDB.Close()
	defer libraryDB.Close()
	defer todoDB.Close()
	defer mumuDB.Close()
	defer aaaDB.Close()
	defer wechatDB.Close()
	defer investDB.Close()
	defer radarDB.Close()
	defer busDB.Close()
	defer autorunnerDB.Close()
	defer cinemaDB.Close()
	defer acDB.Close()
	defer rentTimelineDB.Close()

	os.MkdirAll(filepath.Join(cfg.StorageRoot, "healthydietlog"), 0o755)
	os.MkdirAll(filepath.Join(cfg.StorageRoot, "tennislog", "snapshots"), 0o755)
	os.MkdirAll(filepath.Join(cfg.StorageRoot, "diary", "media"), 0o755)
	os.MkdirAll(filepath.Join(cfg.StorageRoot, "diary", "attachments"), 0o755)
	os.MkdirAll(filepath.Join(cfg.StorageRoot, "relations", "avatars"), 0o755)
	os.MkdirAll(filepath.Join(cfg.StorageRoot, "library", "covers"), 0o755)
	os.MkdirAll(filepath.Join(cfg.StorageRoot, "cinema", "art"), 0o755)

	mux := http.NewServeMux()

	// 本机 hidden_modules 热读取器：改完 config.json 无需重启 exe，刷新网页即生效
	hiddenStore := newHiddenModulesStore(cfg.ConfigPath, cfg.HiddenModules)

	// === API（不走鉴权中间件，token 单独在 API 层面验） ===
	// 通用
	mux.HandleFunc("/api/health", func(w http.ResponseWriter, r *http.Request) {
		hidden, _ := hiddenStore.get()
		writeJSON(w, 200, map[string]any{
			"status":         "ok",
			"version":        "0.5.0",
			"tennisRoot":     cfg.TennisVideoRoot,
			"hidden_modules": hidden,
		})
	})

	// 天气代理：和风天气（QWeather）优先，未配置 key 时 fallback Open-Meteo
	type weatherCache struct {
		data      []byte
		expiresAt time.Time
	}
	var weatherMu sync.Mutex
	weatherStore := map[string]*weatherCache{}

	mux.HandleFunc("/api/weather", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", 405)
			return
		}

		// 先查缓存
		weatherMu.Lock()
		if c, ok := weatherStore["default"]; ok && time.Now().Before(c.expiresAt) {
			cached := c.data
			weatherMu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			w.Write(cached)
			return
		}
		weatherMu.Unlock()

		client := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{Proxy: http.ProxyFromEnvironment}}

		var body []byte

		// 路径 A：和风天气（有 key 时）
		if cfg.WeatherKey != "" {
			body = fetchQWeather(client, cfg.WeatherKey, cfg.WeatherLocation)
		}

		// 路径 B：Open-Meteo fallback
		if body == nil {
			lat := r.URL.Query().Get("lat")
			lng := r.URL.Query().Get("lng")
			if lat == "" {
				lat = "31.2304"
			}
			if lng == "" {
				lng = "121.4737"
			}
			url := "https://api.open-meteo.com/v1/forecast?latitude=" + lat +
				"&longitude=" + lng +
				"&current=temperature_2m,weather_code,wind_speed_10m,relative_humidity_2m,apparent_temperature" +
				"&daily=weather_code,temperature_2m_max,temperature_2m_min" +
				"&past_days=1&forecast_days=4&timezone=Asia%2FShanghai"
			resp, err := client.Get(url)
			if err != nil {
				writeJSON(w, 502, map[string]any{"error": "weather upstream error: " + err.Error()})
				return
			}
			defer resp.Body.Close()
			body, _ = io.ReadAll(resp.Body)
		}

		weatherMu.Lock()
		weatherStore["default"] = &weatherCache{data: body, expiresAt: time.Now().Add(10 * time.Minute)}
		weatherMu.Unlock()

		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "public, max-age=600")
		w.Write(body)
	})

	// 静态媒体服务
	mux.Handle("/api/media/stored/", media.Handler(
		filepath.Join(cfg.StorageRoot),
	))
	mux.Handle("/api/media/external/tennis/", media.ExternalHandler(
		cfg.TennisVideoRoot,
		tennisDB,
	))

	// 各项目 API
	registerVPSSyncRoutes(mux, cfg)
	registerTransferRoutes(mux, cfg)
	diet.Register(mux, dietDB, filepath.Join(cfg.StorageRoot, "healthydietlog"))
	tennis.SetAIConfig(tennis.AIConfig{
		BaseURL:        cfg.OpenAIBaseURL,
		APIKey:         cfg.OpenAIAPIKey,
		Model:          cfg.OpenAIModel,
		TimeoutSeconds: cfg.OpenAITimeoutSeconds,
	})
	tennis.Register(mux, tennisDB, filepath.Join(cfg.StorageRoot, "tennislog", "snapshots"), filepath.Join(cfg.StorageRoot, "tennislog"), cfg.FfmpegPath, cfg.FfprobePath)
	trip.Register(mux, tennisDB, cfg.StorageRoot)
	emr.Register(mux, dietDB, cfg.StorageRoot, emr.AIConfig{
		BaseURL:        cfg.OpenAIBaseURL,
		APIKey:         cfg.OpenAIAPIKey,
		Model:          cfg.OpenAIModel,
		TimeoutSeconds: cfg.OpenAITimeoutSeconds,
	})
	topic.SetFfprobePath(cfg.FfprobePath)
	topic.Register(mux, topicDB, cfg.StorageRoot)
	diary.Register(mux, diaryDB, cfg.StorageRoot)
	relation.Register(mux, relationDB, cfg.StorageRoot)
	library.Register(mux, libraryDB, cfg.StorageRoot)
	cinema.Register(mux, cinemaDB, cfg.StorageRoot, cfg.FfmpegPath, cfg.FfprobePath)
	todo.RegisterWithTennis(mux, todoDB, tennisDB)
	wechat.Register(mux, wechatDB, cfg.Port)
	finance.Register(mux, financeDB, tennisDB)
	invest.Register(mux, investDB, invest.AIConfig{
		BaseURL:        cfg.OpenAIBaseURL,
		APIKey:         cfg.OpenAIAPIKey,
		Model:          cfg.OpenAIModel,
		TimeoutSeconds: cfg.OpenAITimeoutSeconds,
	})
	radar.Register(mux, radarDB, radar.AIConfig{
		BaseURL:        cfg.OpenAIBaseURL,
		APIKey:         cfg.OpenAIAPIKey,
		Model:          cfg.OpenAIModel,
		TimeoutSeconds: cfg.OpenAITimeoutSeconds,
	})
	bus.Register(mux, busDB)
	ac.Register(mux, acDB)
	autorunner.Register(mux, autorunnerDB, detectVPSAutoRunnerBase(cfg.ConfigPath))
	mumu.Register(mux, mumuDB, cfg.MumuDBPath)
	renttimeline.Register(mux, rentTimelineDB, mumuDB)
	finance.RegisterMumuLink(mux, financeDB, tennisDB, mumuDB)
	// backend 同级目录（用于发现木木导出的 mumu* 文件）
	workspaceDir := ""
	if cwd, err := os.Getwd(); err == nil {
		workspaceDir = filepath.Dir(cwd)
	} else if exePath, err := os.Executable(); err == nil {
		workspaceDir = filepath.Dir(filepath.Dir(exePath))
	}
	aaa.Register(mux, aaaDB, aaaDir, workspaceDir)
	review.Register(mux, reviewDB, review.Sources{
		DietDB:     dietDB,
		TennisDB:   tennisDB,
		TopicDB:    topicDB,
		DiaryDB:    diaryDB,
		RelationDB: relationDB,
		FinanceDB:  financeDB,
	}, review.AIConfig{
		BaseURL:        cfg.OpenAIBaseURL,
		APIKey:         cfg.OpenAIAPIKey,
		Model:          cfg.OpenAIModel,
		TimeoutSeconds: cfg.OpenAITimeoutSeconds,
	})

	// === 前端静态文件 ===
	// 去掉 embed 根目录前缀 "web/"
	sub, err := fs.Sub(webFS, "web")
	if err != nil {
		log.Fatalf("embed fs sub: %v", err)
	}
	// 优先从磁盘 ./web/ 目录读（开发模式，改了 JS 直接刷新就生效）
	// 磁盘没有才 fallback 到 embed 里的版本（发布模式，单 exe 即可）
	exeDir, _ := os.Executable()
	devWebDir := filepath.Join(filepath.Dir(exeDir), "web")
	// 桌面快捷方式会把工作目录设为项目根目录，此时优先使用项目里的 web，
	// 避免 exe 内嵌的旧前端覆盖磁盘上的最新版本。
	if cwd, err := os.Getwd(); err == nil {
		cwdWebDir := filepath.Join(cwd, "web")
		if _, err := os.Stat(cwdWebDir); err == nil {
			devWebDir = cwdWebDir
		}
	}
	if _, err := os.Stat(devWebDir); err == nil {
		log.Printf("  ⚙️  开发模式：从磁盘加载前端 → %s", devWebDir)
	}
	mux.Handle("/", spaHandler(sub, devWebDir))

	var handler http.Handler = mux
	handler = hiddenModulesStoreMiddleware(hiddenStore, handler)
	if initialHidden, _ := hiddenStore.get(); len(initialHidden) > 0 {
		log.Printf("  🙈 已隐藏模块       = %s（改 config.json 刷新网页即生效）", strings.Join(initialHidden, ", "))
	}
	if cfg.AuthToken != "" {
		handler = tokenMiddleware(cfg.AuthToken, handler)
	}

	addr := ":" + cfg.Port
	url := "http://localhost:" + cfg.Port
	log.Printf("HomeServer v0.5.0 listening on %s", addr)
	log.Printf("  网页端  → %s", url)
	log.Printf("  STORAGE_ROOT      = %s", cfg.StorageRoot)
	log.Printf("  TENNIS_VIDEO_ROOT = %s", cfg.TennisVideoRoot)
	if cfg.AuthToken == "" {
		log.Printf("  AUTH_TOKEN        = disabled")
	} else {
		log.Printf("  AUTH_TOKEN        = enabled")
	}

	// 自动开浏览器（Windows 专用，忽略错误）
	go func() {
		if runtime.GOOS == "windows" {
			exec.Command("cmd", "/c", "start", url).Run()
		}
	}()

	if err := http.ListenAndServe(addr, handler); err != nil {
		log.Fatalf("listen: %v", err)
	}
}

// spaHandler 前端文件服务：开发模式优先读磁盘 ./web/，发布模式读 embed。
// 加 no-cache 头防止浏览器缓存 JS。
func spaHandler(sub fs.FS, devDir string) http.HandlerFunc {
	embedFileServer := http.FileServer(http.FS(sub))
	diskFileServer := http.FileServer(http.Dir(devDir))
	useDisk := false
	if _, err := os.Stat(devDir); err == nil {
		useDisk = true
	}
	return func(w http.ResponseWriter, r *http.Request) {
		// 开发模式加 no-cache，刷新就生效
		if useDisk {
			w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
			w.Header().Set("Pragma", "no-cache")
		}
		path := r.URL.Path
		// 未注册的 /api/* 请求直接返回 404 JSON，避免回退到 index.html 导致 301 重定向循环
		if strings.HasPrefix(path, "/api/") {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "API 接口不存在: " + path})
			return
		}
		name := strings.TrimPrefix(path, "/")
		if name == "" {
			name = "index.html"
		}
		// 尝试磁盘（开发模式）
		if useDisk {
			full := filepath.Join(devDir, name)
			if fi, err := os.Stat(full); err == nil && !fi.IsDir() {
				diskFileServer.ServeHTTP(w, r)
				return
			}
		}
		// 尝试 embed
		if f, err := sub.Open(name); err == nil {
			f.Close()
			embedFileServer.ServeHTTP(w, r)
			return
		}
		// SPA 回退
		r2 := r.Clone(r.Context())
		r2.URL.Path = "/index.html"
		if useDisk {
			diskFileServer.ServeHTTP(w, r2)
		} else {
			embedFileServer.ServeHTTP(w, r2)
		}
	}
}

func tokenMiddleware(token string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 前端页面放行（/ 或 /xxx.html 或 /assets/...）
		if !strings.HasPrefix(r.URL.Path, "/api/") {
			next.ServeHTTP(w, r)
			return
		}
		// 健康检查也放行
		if r.URL.Path == "/api/health" {
			next.ServeHTTP(w, r)
			return
		}
		got := r.Header.Get("X-App-Token")
		if got == "" {
			got = r.URL.Query().Get("token")
		}
		if got != token {
			writeJSON(w, 401, map[string]string{"error": "unauthorized"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	enc.Encode(v)
}

// fetchQWeather 调和风天气 now + 7d + air，返回 Open-Meteo 兼容 JSON
func fetchQWeather(client *http.Client, key, loc string) []byte {
	base := "https://nn4wcfybr9.re.qweatherapi.com/v7"
	q := "?location=" + loc + "&key=" + key

	type rawResult struct {
		data []byte
		err  error
	}
	fetch := func(path string) rawResult {
		resp, err := client.Get(base + path + q)
		if err != nil {
			return rawResult{err: err}
		}
		defer resp.Body.Close()
		body, _ := io.ReadAll(resp.Body)
		return rawResult{data: body}
	}

	var nowJSON, dailyJSON, airJSON map[string]any

	done := make(chan struct{}, 3)
	go func() {
		defer func() { done <- struct{}{} }()
		r := fetch("/weather/now")
		if r.err == nil {
			json.Unmarshal(r.data, &nowJSON)
		}
	}()
	go func() {
		defer func() { done <- struct{}{} }()
		r := fetch("/weather/7d")
		if r.err == nil {
			json.Unmarshal(r.data, &dailyJSON)
		}
	}()
	go func() {
		defer func() { done <- struct{}{} }()
		r := fetch("/air/now")
		if r.err == nil {
			json.Unmarshal(r.data, &airJSON)
		}
	}()
	for i := 0; i < 3; i++ {
		<-done
	}

	if nowJSON == nil && dailyJSON == nil {
		return nil // 上游失败，fallback Open-Meteo
	}

	out := map[string]any{}

	if nowJSON != nil {
		if n, ok := nowJSON["now"].(map[string]any); ok {
			text, _ := n["text"].(string)
			out["current"] = map[string]any{
				"temperature_2m":       parseFloat(n["temp"]),
				"apparent_temperature": parseFloat(n["feelsLike"]),
				"weather_code":         qwCode(text),
				"wind_speed_10m":       parseFloat(n["windSpeed"]),
				"relative_humidity_2m": parseFloat(n["humidity"]),
				"_raw_text":            text,
				"_raw_wind_dir":        n["windDir"],
				"_raw_wind_scale":      n["windScale"],
				"_is_rainy":            strings.Contains(text, "雨") || strings.Contains(text, "雪"),
				"_uv":                  uvTextFrom(nowJSON),
				"_aqi":                 aqiTextFrom(airJSON),
			}
		}
	}

	if dailyJSON != nil {
		if arr, ok := dailyJSON["daily"].([]any); ok {
			times, maxT, minT, codes := []string{}, []float64{}, []float64{}, []int{}
			rainyFlags := []bool{}
			for _, item := range arr {
				if len(times) >= 6 {
					break
				}
				if d, ok := item.(map[string]any); ok {
					dateStr, _ := d["fxDate"].(string)
					times = append(times, dateStr)
					maxT = append(maxT, parseFloat(d["tempMax"]))
					minT = append(minT, parseFloat(d["tempMin"]))
					cond, _ := d["textDay"].(string)
					codes = append(codes, qwCode(cond))
					rainyFlags = append(rainyFlags, strings.Contains(cond, "雨") || strings.Contains(cond, "雪"))
				}
			}
			if len(times) > 0 {
				out["daily"] = map[string]any{
					"time":               times,
					"temperature_2m_max": maxT,
					"temperature_2m_min": minT,
					"weather_code":       codes,
					"_rainy_flags":       rainyFlags,
				}
			}
		}
	}

	body, err := json.Marshal(out)
	if err != nil {
		return nil
	}
	return body
}

func parseFloat(v any) float64 {
	if v == nil {
		return 0
	}
	switch t := v.(type) {
	case float64:
		return t
	case int:
		return float64(t)
	case string:
		var f float64
		_, err := fmt.Sscanf(t, "%f", &f)
		if err != nil {
			return 0
		}
		return f
	}
	return 0
}

// qwCode 和风天气的中文描述 → Open-Meteo weather_code（粗映射，UI 只用来判断晴/雨）
func qwCode(text string) int {
	switch {
	case strings.Contains(text, "雷") || strings.Contains(text, "电"):
		return 96
	case strings.Contains(text, "雨"):
		return 61
	case strings.Contains(text, "雪"):
		return 71
	case strings.Contains(text, "雾") || strings.Contains(text, "霾") || strings.Contains(text, "沙尘"):
		return 45
	case strings.Contains(text, "云"):
		return 3
	default:
		return 1 // 晴
	}
}

func uvTextFrom(j map[string]any) string {
	// 和风 weather/now 本身不带 UV，这里占位；如果以后要精确 UV，需要单独调 /indices/1d?type=5
	return ""
}

func aqiTextFrom(j map[string]any) string {
	if j == nil {
		return ""
	}
	if n, ok := j["now"].(map[string]any); ok {
		if c, ok := n["category"].(string); ok {
			return c
		}
	}
	return ""
}

// hiddenModulesStore 缓存并按 config.json 修改时间热更新 hidden_modules。
type hiddenModulesStore struct {
	mu       sync.RWMutex
	cfgPath  string
	modTime  time.Time
	size     int64
	fallback []string
	hidden   []string
	prefixes []string
}

func newHiddenModulesStore(cfgPath string, initial []string) *hiddenModulesStore {
	s := &hiddenModulesStore{
		cfgPath:  cfgPath,
		fallback: cleanStringList(initial),
	}
	s.hidden = append([]string{}, s.fallback...)
	s.prefixes = resolveHiddenAPIPrefixes(s.hidden)
	if cfgPath != "" {
		if fi, err := os.Stat(cfgPath); err == nil {
			s.modTime = fi.ModTime()
			s.size = fi.Size()
		}
	}
	return s
}

func (s *hiddenModulesStore) get() ([]string, []string) {
	if s.cfgPath != "" {
		if fi, err := os.Stat(s.cfgPath); err == nil {
			s.mu.RLock()
			changed := !fi.ModTime().Equal(s.modTime) || fi.Size() != s.size
			s.mu.RUnlock()
			if changed {
				s.reload(fi)
			}
		}
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.hidden == nil {
		return []string{}, s.prefixes
	}
	return s.hidden, s.prefixes
}

func (s *hiddenModulesStore) reload(fi os.FileInfo) {
	data, err := os.ReadFile(s.cfgPath)
	if err != nil {
		return
	}
	var fc Config
	if err := json.Unmarshal(decodeConfigBytes(data), &fc); err != nil {
		return
	}
	list := cleanStringList(fc.HiddenModules)
	if list == nil {
		list = []string{}
	}
	prefixes := resolveHiddenAPIPrefixes(list)
	s.mu.Lock()
	s.modTime = fi.ModTime()
	s.size = fi.Size()
	s.hidden = list
	s.prefixes = prefixes
	s.mu.Unlock()
	log.Printf("  🔄 已热更新 hidden_modules = %v", list)
}

func hiddenModulesStoreMiddleware(store *hiddenModulesStore, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, prefixes := store.get()
		p := r.URL.Path
		for _, pref := range prefixes {
			if strings.HasPrefix(p, pref) {
				writeJSON(w, http.StatusNotFound, map[string]any{"error": "module disabled"})
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// hiddenModulesMiddleware 根据 config.json 中的 hidden_modules，在后端直接屏蔽对应独立模块的 API。
// 支持填写中文菜单大模块名（如 "我的日记"、"其他"）、独立子模块名（如 "啊啊啊"、"收支统计"）、
// "大模块/子模块"（如 "其他/啊啊啊"）或英文 key（如 "diary"、"other-aaa"）。
func hiddenModulesMiddleware(hidden []string, next http.Handler) http.Handler {
	prefixes := resolveHiddenAPIPrefixes(hidden)
	if len(prefixes) == 0 {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		for _, pref := range prefixes {
			if strings.HasPrefix(p, pref) {
				writeJSON(w, http.StatusNotFound, map[string]any{"error": "module disabled"})
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func resolveHiddenAPIPrefixes(hidden []string) []string {
	prefixMap := map[string][]string{
		"健康饮食日志":        {"/api/diet/"},
		"diet":          {"/api/diet/"},
		"健康档案":          {"/api/emr/"},
		"emr":           {"/api/emr/"},
		"网球日志":          {"/api/tennis/"},
		"tennis":        {"/api/tennis/"},
		"我的旅行":          {"/api/trip/"},
		"trip":          {"/api/trip/"},
		"我的日记":          {"/api/diary/"},
		"diary":         {"/api/diary/"},
		"阅读与影音":         {"/api/library/"},
		"library":       {"/api/library/"},
		"计划与待办":         {"/api/todo/"},
		"todo":          {"/api/todo/"},
		"人际关系":          {"/api/relations/"},
		"relation":      {"/api/relations/"},
		"专题管理":          {"/api/topics/"},
		"topic":         {"/api/topics/"},
		"其他":            {"/api/finance/", "/api/mumu/", "/api/review/", "/api/aaa/", "/api/autorunner/", "/api/rent-timeline/"},
		"other":         {"/api/finance/", "/api/mumu/", "/api/review/", "/api/aaa/", "/api/autorunner/", "/api/rent-timeline/"},
		"收支统计":          {"/api/finance/"},
		"其他/收支统计":       {"/api/finance/"},
		"other-finance": {"/api/finance/"},
		"木木记账":          {"/api/mumu/"},
		"其他/木木记账":       {"/api/mumu/"},
		"other-mumu":    {"/api/mumu/"},
		"mumu":          {"/api/mumu/"},
		"年度复盘":          {"/api/review/"},
		"其他/年度复盘":       {"/api/review/"},
		"other-review":  {"/api/review/"},
		"啊啊啊":           {"/api/aaa/"},
		"其他/啊啊啊":        {"/api/aaa/"},
		"other-aaa":     {"/api/aaa/"},
		"定时助手":          {"/api/autorunner/"},
		"其他/定时助手":       {"/api/autorunner/"},
		"other-autorunner": {"/api/autorunner/"},
		"租房时间线":         {"/api/rent-timeline/"},
		"其他/租房时间线":      {"/api/rent-timeline/"},
		"other-renttimeline": {"/api/rent-timeline/"},
		"空调伴侣":          {"/api/ac/"},
		"ac":            {"/api/ac/"},
		"微信消息":          {"/api/wechat/"},
		"wechat":        {"/api/wechat/"},
		"全网调研":          {"/api/radar/"},
		"radar":         {"/api/radar/"},
		"文件中转":          {"/api/transfer/"},
		"transfer":      {"/api/transfer/"},
	}
	seen := map[string]bool{}
	var out []string
	for _, raw := range hidden {
		k := normalizeModuleRule(raw)
		for _, pref := range prefixMap[k] {
			if !seen[pref] {
				seen[pref] = true
				out = append(out, pref)
			}
		}
	}
	return out
}

func normalizeModuleRule(s string) string {
	s = strings.TrimSpace(s)
	s = strings.ReplaceAll(s, "\\", "/")
	parts := strings.Split(s, "/")
	for i, p := range parts {
		parts[i] = strings.ToLower(strings.TrimSpace(stripLeadingNonText(p)))
	}
	return strings.Join(parts, "/")
}

// stripLeadingNonText 容错去掉用户可能顺手复制进来的 emoji 图标（如 "🔐 啊啊啊" → "啊啊啊"）。
func stripLeadingNonText(s string) string {
	s = strings.TrimSpace(s)
	for len(s) > 0 {
		r := []rune(s)[0]
		if (r >= '0' && r <= '9') || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') ||
			(r >= 0x4E00 && r <= 0x9FFF) || r == '_' || r == '-' {
			break
		}
		s = strings.TrimSpace(string([]rune(s)[1:]))
	}
	return s
}

func detectVPSAutoRunnerBase(cfgPath string) string {
	dir := "."
	if cfgPath != "" {
		dir = filepath.Dir(cfgPath)
	}
	b, err := os.ReadFile(filepath.Join(dir, "sync.json"))
	if err != nil {
		return ""
	}
	var sc struct {
		Host string `json:"host"`
	}
	if json.Unmarshal(b, &sc) == nil && strings.TrimSpace(sc.Host) != "" {
		return "http://" + strings.TrimSpace(sc.Host) + ":8080"
	}
	return ""
}
