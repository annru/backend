package main

import (
	"embed"
	"encoding/json"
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
	"homeserver/internal/diet"
	"homeserver/internal/media"
	"homeserver/internal/tennis"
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
	defer dietDB.Close()
	defer tennisDB.Close()

	os.MkdirAll(filepath.Join(cfg.StorageRoot, "healthydietlog"), 0o755)
	os.MkdirAll(filepath.Join(cfg.StorageRoot, "tennislog", "snapshots"), 0o755)

	mux := http.NewServeMux()

	// === API（不走鉴权中间件，token 单独在 API 层面验） ===
	// 通用
	mux.HandleFunc("/api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]any{
			"status":    "ok",
			"version":   "0.2.0",
			"tennisRoot": cfg.TennisVideoRoot,
		})
	})

	// 天气代理：Open-Meteo 免 key 免费服务
	// 一次请求拿过去1天 + 未来4天 = 含昨天在内的约6天数据
	// 带 5 分钟内存缓存，避免每次都走代理超时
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
		lat := r.URL.Query().Get("lat")
		lng := r.URL.Query().Get("lng")
		if lat == "" {
			lat = "31.2304"
		}
		if lng == "" {
			lng = "121.4737"
		}
		cacheKey := lat + "," + lng

		// 先查缓存
		weatherMu.Lock()
		if c, ok := weatherStore[cacheKey]; ok && time.Now().Before(c.expiresAt) {
			cached := c.data
			weatherMu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			w.Write(cached)
			return
		}
		weatherMu.Unlock()

		client := &http.Client{
			Timeout: 15 * time.Second,
			Transport: &http.Transport{
				Proxy: http.ProxyFromEnvironment,
			},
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
		body, err := io.ReadAll(resp.Body)
		if err != nil {
			writeJSON(w, 502, map[string]any{"error": "read error: " + err.Error()})
			return
		}

		// 写入缓存（5 分钟）
		weatherMu.Lock()
		weatherStore[cacheKey] = &weatherCache{data: body, expiresAt: time.Now().Add(5 * time.Minute)}
		weatherMu.Unlock()

		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "public, max-age=300")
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
	tennis.Register(mux, tennisDB, filepath.Join(cfg.StorageRoot, "tennislog", "snapshots"), filepath.Join(cfg.StorageRoot, "tennislog"))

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
	log.Printf("HomeServer v0.2.0 listening on %s", addr)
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
