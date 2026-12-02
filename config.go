package main

import (
	"os"
	"path/filepath"
)

type Config struct {
	Port             string // 监听端口，默认 8080
	StorageRoot       string // 快照存储根目录（zip 文件落这里）
	TennisVideoRoot  string // TennisLog 视频根目录（绝对路径，不拷贝，直接 ServeFile）
	AuthToken        string // 简单鉴权 token，空则不鉴权
}

func loadConfig() Config {
	storage := envOr("STORAGE_ROOT", filepath.Join("storage"))
	tennisRoot := envOr("TENNIS_VIDEO_ROOT", "") // 留空，用户按需填
	return Config{
		Port:            envOr("PORT", "8080"),
		StorageRoot:      mustAbs(storage),
		TennisVideoRoot:  mustAbs(tennisRoot),
		AuthToken:        envOr("AUTH_TOKEN", ""),
	}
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
