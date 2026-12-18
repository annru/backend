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

	"homeserver/internal/db"
	"homeserver/internal/diary"
	"homeserver/internal/diet"
	"homeserver/internal/emr"
	"homeserver/internal/finance"
	"homeserver/internal/media"
	"homeserver/internal/relation"
	"homeserver/internal/review"
	"homeserver/internal/tennis"
	"homeserver/internal/topic"
	"homeserver/internal/trip"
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
	defer dietDB.Close()
	defer tennisDB.Close()
	defer topicDB.Close()
	defer diaryDB.Close()
	defer relationDB.Close()
	defer financeDB.Close()
	defer reviewDB.Close()

	os.MkdirAll(filepath.Join(cfg.StorageRoot, "healthydietlog"), 0o755)
	os.MkdirAll(filepath.Join(cfg.StorageRoot, "tennislog", "snapshots"), 0o755)
	os.MkdirAll(filepath.Join(cfg.StorageRoot, "diary", "media"), 0o755)
	os.MkdirAll(filepath.Join(cfg.StorageRoot, "diary", "attachments"), 0o755)
	os.MkdirAll(filepath.Join(cfg.StorageRoot, "relations", "avatars"), 0o755)

	mux := http.NewServeMux()

	// === API（不走鉴权中间件，token 单独在 API 层面验） ===
	// 通用
	mux.HandleFunc("/api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]any{
			"status":     "ok",
			"version":    "0.4.0",
			"tennisRoot": cfg.TennisVideoRoot,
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
	diet.Register(mux, dietDB, filepath.Join(cfg.StorageRoot, "healthydietlog"))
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
	finance.Register(mux, financeDB, tennisDB)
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
	if cfg.AuthToken != "" {
		handler = tokenMiddleware(cfg.AuthToken, mux)
	}

	addr := ":" + cfg.Port
	url := "http://localhost:" + cfg.Port
	log.Printf("HomeServer v0.4.0 listening on %s", addr)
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
