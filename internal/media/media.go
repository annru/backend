// Package media 提供静态文件流式服务，带路径穿越防护。
package media

import (
	"database/sql"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// Handler 返回一个 http.Handler，从 root 目录下提供文件。
// URL 格式：/api/media/stored/{相对路径}
// 可选参数 ?w=240|400|640 返回磁盘缓存的压缩缩略图（用于照片墙极速渲染），不带参数则流式返回原文件。
// 自动支持 HTTP Range，浏览器/ExoPlayer 可边下边播。
func Handler(root string) http.Handler {
	cleanRoot := filepath.Clean(root)
	fsHandler := http.StripPrefix("/api/media/stored/", http.FileServer(http.Dir(cleanRoot+string(os.PathSeparator))))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rel := strings.TrimPrefix(r.URL.Path, "/api/media/stored/")
		cleanRel := strings.TrimPrefix(filepath.ToSlash(filepath.Clean("/"+rel)), "/")
		if cleanRel == "aaa" || strings.HasPrefix(cleanRel, "aaa/") {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		if tw := parseThumbWidth(r.URL.Query().Get("w")); tw > 0 {
			serveThumbnail(w, r, cleanRoot, rel, tw)
			return
		}
		fsHandler.ServeHTTP(w, r)
	})
}

// ExternalHandler 返回 TennisLog 外部视频的流式服务。
// URL 格式：/api/media/external/tennis/{match_id}
// 不走 URL 传文件路径，而是用 match_id 查 tennisLog DB 的 videos 表拿到相对路径，
// 再拼接 TENNIS_VIDEO_ROOT 得到绝对路径 → http.ServeFile。
// 这样不存在 URL 路径穿越风险。
func ExternalHandler(videoRoot string, tennisDB *sql.DB) http.Handler {
	if videoRoot == "" {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Error(w, "TENNIS_VIDEO_ROOT not configured on server", 503)
		})
	}
	videoRoot = filepath.Clean(videoRoot)

	// 确保 videos 表存在（每次启动时建，幂等）
	initVideoTable(tennisDB)

	mux := http.NewServeMux()
	// /api/media/external/tennis/{match_id}
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" {
			http.NotFound(w, r)
			return
		}
		// path = /{match_id}
		matchID := strings.TrimPrefix(r.URL.Path, "/")
		matchID = strings.TrimSuffix(matchID, "/")
		if matchID == "" {
			http.NotFound(w, r)
			return
		}

		// 1. 查 DB 拿到相对路径
		var relPath string
		err := tennisDB.QueryRow(
			"SELECT video_path FROM videos WHERE match_id = ? LIMIT 1",
			matchID,
		).Scan(&relPath)
		if err != nil {
			if err == sql.ErrNoRows {
				http.Error(w, "video not found for match_id="+matchID, 404)
				return
			}
			log.Printf("media external query: %v", err)
			http.Error(w, "db error", 500)
			return
		}

		// 2. 拼接 + 路径穿越防护
		abs := filepath.Join(videoRoot, relPath)
		abs = filepath.Clean(abs)
		if !strings.HasPrefix(abs, videoRoot) {
			http.Error(w, "forbidden", 403)
			return
		}

		// 3. 文件存在性
		if _, err := os.Stat(abs); err != nil {
			if os.IsNotExist(err) {
				http.Error(w, "file missing on server disk", 404)
				return
			}
			log.Printf("media stat: %v", err)
			http.Error(w, "stat error", 500)
			return
		}

		// 4. 流式服务（自动 Range）
		http.ServeFile(w, r, abs)
	})

	return http.StripPrefix("/api/media/external/tennis", mux)
}

// initVideoTable 幂等创建 videos 表。
// 相对路径存 rel_path，实际播放时拼 TENNIS_VIDEO_ROOT。
func initVideoTable(db *sql.DB) {
	schema := `
	CREATE TABLE IF NOT EXISTS videos (
		id          INTEGER PRIMARY KEY AUTOINCREMENT,
		match_id    TEXT    NOT NULL UNIQUE,
		video_path  TEXT    NOT NULL,   -- 相对于 TENNIS_VIDEO_ROOT
		file_size   INTEGER DEFAULT 0,
		duration_ms INTEGER DEFAULT 0,
		created_at  INTEGER DEFAULT (strftime('%s','now'))
	);
	CREATE INDEX IF NOT EXISTS idx_videos_match_id ON videos(match_id);
	`
	if _, err := db.Exec(schema); err != nil {
		log.Printf("initVideoTable: %v", err)
	}
}
