package main

import (
	"bytes"
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/encoding/simplifiedchinese"
)

type Config struct {
	Port                 string `json:"port"`              // 监听端口，默认 8080
	StorageRoot          string `json:"storage_root"`      // 快照存储根目录（zip 文件落这里）
	TennisVideoRoot      string `json:"tennis_video_root"` // TennisLog 视频根目录（绝对路径，不拷贝，直接 ServeFile）
	AuthToken            string `json:"auth_token"`        // 简单鉴权 token，空则不鉴权
	WeatherKey           string `json:"weather_key"`       // 和风天气 API key（网球日志手机端同款）
	WeatherLocation      string `json:"weather_location"`  // 和风天气 location id，默认上海 101020100
	OpenAIBaseURL        string `json:"openai_base_url"`
	OpenAIAPIKey         string `json:"openai_api_key"`
	OpenAIModel          string `json:"openai_model"`
	OpenAITimeoutSeconds int    `json:"openai_timeout_seconds"`
	FfmpegPath           string   `json:"ffmpeg_path"`        // ffmpeg 全路径，默认 C:\ffmpeg\bin\ffmpeg.exe
	FfprobePath          string   `json:"ffprobe_path"`       // ffprobe 全路径，默认 C:\ffmpeg\bin\ffprobe.exe
	MumuDBPath           string   `json:"mumu_db_path"`       // 木木记账电脑版 SQLite 路径（留空则自动探测本机 AppData）
	HiddenModules        []string `json:"hidden_modules"`     // 本机隐藏的模块名称（支持中文菜单大模块名、子模块名、「大模块/子模块」或路由 key）
	ConfigPath           string   `json:"-"`                  // 实际加载的 config.json 路径（用于热读取 hidden_modules）
}

func loadConfig() Config {
	// 相对路径统一以 config.json 所在目录为基准（找不到配置文件时用 exe 所在目录），
	// 避免启动时工作目录不同（如快捷方式“起始位置”失效）把 storage 写到别的地方。
	baseDir, fileCfg, hasFile := findConfigFile()
	if hasFile {
		log.Printf("  ⚙️  配置文件 → %s", filepath.Join(baseDir, "config.json"))
	}

	cfg := Config{
		Port:                 envOr("PORT", "8080"),
		StorageRoot:          resolvePath(baseDir, envOr("STORAGE_ROOT", "storage")),
		TennisVideoRoot:      resolvePath(baseDir, envOr("TENNIS_VIDEO_ROOT", "")),
		AuthToken:            envOr("AUTH_TOKEN", ""),
		WeatherKey:           envOr("WEATHER_KEY", ""),
		WeatherLocation:      envOr("WEATHER_LOCATION", "101020100"),
		OpenAIBaseURL:        envOr("OPENAI_BASE_URL", "https://api.openai.com/v1"),
		OpenAIAPIKey:         envOr("OPENAI_API_KEY", ""),
		OpenAIModel:          envOr("OPENAI_MODEL", ""),
		OpenAITimeoutSeconds: envIntOr("OPENAI_TIMEOUT_SECONDS", 120),
		FfmpegPath:           envOr("FFMPEG_PATH", `C:\ffmpeg\bin\ffmpeg.exe`),
		FfprobePath:          envOr("FFPROBE_PATH", `C:\ffmpeg\bin\ffprobe.exe`),
		MumuDBPath:           envOr("MUMU_DB_PATH", ""),
		HiddenModules:        parseCSVEnv("HIDDEN_MODULES"),
	}

	if hasFile {
		cfg.ConfigPath = filepath.Join(baseDir, "config.json")
		if fileCfg.Port != "" {
			cfg.Port = fileCfg.Port
		}
		if fileCfg.StorageRoot != "" {
			cfg.StorageRoot = resolvePath(baseDir, fileCfg.StorageRoot)
		}
		if fileCfg.TennisVideoRoot != "" {
			cfg.TennisVideoRoot = resolvePath(baseDir, fileCfg.TennisVideoRoot)
		}
		if fileCfg.AuthToken != "" {
			cfg.AuthToken = fileCfg.AuthToken
		}
		if fileCfg.WeatherKey != "" {
			cfg.WeatherKey = fileCfg.WeatherKey
		}
		if fileCfg.WeatherLocation != "" {
			cfg.WeatherLocation = fileCfg.WeatherLocation
		}
		if fileCfg.OpenAIBaseURL != "" {
			cfg.OpenAIBaseURL = fileCfg.OpenAIBaseURL
		}
		if fileCfg.OpenAIAPIKey != "" {
			cfg.OpenAIAPIKey = fileCfg.OpenAIAPIKey
		}
		if fileCfg.OpenAIModel != "" {
			cfg.OpenAIModel = fileCfg.OpenAIModel
		}
		if fileCfg.OpenAITimeoutSeconds > 0 {
			cfg.OpenAITimeoutSeconds = fileCfg.OpenAITimeoutSeconds
		}
		if fileCfg.FfmpegPath != "" {
			cfg.FfmpegPath = fileCfg.FfmpegPath
		}
		if fileCfg.FfprobePath != "" {
			cfg.FfprobePath = fileCfg.FfprobePath
		}
		if fileCfg.MumuDBPath != "" {
			cfg.MumuDBPath = fileCfg.MumuDBPath
		}
		if len(fileCfg.HiddenModules) > 0 {
			cfg.HiddenModules = cleanStringList(fileCfg.HiddenModules)
		}
	}

	return cfg
}

func parseCSVEnv(key string) []string {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return nil
	}
	return cleanStringList(strings.Split(raw, ","))
}

func cleanStringList(items []string) []string {
	out := make([]string, 0, len(items))
	seen := map[string]bool{}
	for _, s := range items {
		s = strings.TrimSpace(s)
		if s != "" && !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out
}

// findConfigFile 依次在当前工作目录、exe 所在目录查找 config.json。
// 返回相对路径的基准目录、解析结果、是否找到配置文件。
func findConfigFile() (string, Config, bool) {
	exeDir := executableDir()
	var candidates []string
	if cwd, err := os.Getwd(); err == nil {
		candidates = append(candidates, cwd)
	}
	candidates = append(candidates, exeDir)
	for _, dir := range candidates {
		data, err := os.ReadFile(filepath.Join(dir, "config.json"))
		if err != nil {
			continue
		}
		data = decodeConfigBytes(data)
		var fc Config
		if err := json.Unmarshal(data, &fc); err != nil {
			continue
		}
		return dir, fc, true
	}
	return exeDir, Config{}, false
}

// decodeConfigBytes 自动兼容 UTF-8、UTF-8 BOM 以及 Windows 记事本常见的 GBK/GB18030 编码。
func decodeConfigBytes(data []byte) []byte {
	data = bytes.TrimPrefix(data, []byte{0xEF, 0xBB, 0xBF})
	if utf8.Valid(data) {
		return data
	}
	if decoded, err := simplifiedchinese.GB18030.NewDecoder().Bytes(data); err == nil {
		return decoded
	}
	return data
}

// executableDir 当前可执行文件所在目录；取不到时退回当前工作目录。
func executableDir() string {
	if p, err := os.Executable(); err == nil {
		return filepath.Dir(p)
	}
	if cwd, err := os.Getwd(); err == nil {
		return cwd
	}
	return "."
}

// resolvePath 把相对路径按 baseDir 解析成绝对路径，绝对路径原样返回。
func resolvePath(baseDir, p string) string {
	if p == "" {
		return ""
	}
	if filepath.IsAbs(p) {
		return filepath.Clean(p)
	}
	return filepath.Join(baseDir, p)
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func envIntOr(key string, def int) int {
	if v, err := strconv.Atoi(os.Getenv(key)); err == nil && v > 0 {
		return v
	}
	return def
}
