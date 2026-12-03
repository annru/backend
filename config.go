package main

import (
	"encoding/json"
	"os"
	"path/filepath"
)

type Config struct {
	Port             string `json:"port"`             // 监听端口，默认 8080
	StorageRoot       string `json:"storage_root"`     // 快照存储根目录（zip 文件落这里）
	TennisVideoRoot  string `json:"tennis_video_root"` // TennisLog 视频根目录（绝对路径，不拷贝，直接 ServeFile）
	AuthToken        string `json:"auth_token"`       // 简单鉴权 token，空则不鉴权
	WeatherKey       string `json:"weather_key"`      // 和风天气 API key（网球日志手机端同款）
	WeatherLocation  string `json:"weather_location"` // 和风天气 location id，默认上海 101020100
}

func loadConfig() Config {
	cfg := Config{
		Port:            envOr("PORT", "8080"),
		StorageRoot:      mustAbs(envOr("STORAGE_ROOT", "storage")),
		TennisVideoRoot:  mustAbs(envOr("TENNIS_VIDEO_ROOT", "")),
		AuthToken:        envOr("AUTH_TOKEN", ""),
		WeatherKey:       envOr("WEATHER_KEY", ""),
		WeatherLocation:  envOr("WEATHER_LOCATION", "101020100"),
	}

	// 优先读 config.json（允许用户把 key 写在文件里，不硬编码进源码）
	if data, err := os.ReadFile("config.json"); err == nil {
		var fileCfg Config
		if err := json.Unmarshal(data, &fileCfg); err == nil {
			if fileCfg.Port != "" {
				cfg.Port = fileCfg.Port
			}
			if fileCfg.StorageRoot != "" {
				cfg.StorageRoot = mustAbs(fileCfg.StorageRoot)
			}
			if fileCfg.TennisVideoRoot != "" {
				cfg.TennisVideoRoot = mustAbs(fileCfg.TennisVideoRoot)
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
		}
	}

	return cfg
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func mustAbs(p string) string {
	if p == "" {
		return ""
	}
	abs, err := filepath.Abs(p)
	if err != nil {
		return p
	}
	return abs
}
