package tennis

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"homeserver/internal/util"
)

// ============ 网球视频专题 CRUD ============

func videoLibraryList(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			rows, err := db.Query(`
				SELECT id, title, match_date, partner, court, notes,
				       original_path, original_size, original_duration,
				       cut_path, cut_size, cut_duration, created_at
				FROM tennis_videos ORDER BY match_date DESC, id DESC
			`)
			if err != nil {
				http.Error(w, "db error: "+err.Error(), 500)
				return
			}
			defer rows.Close()
			type V struct {
				ID               int64  `json:"id"`
				Title            string `json:"title"`
				MatchDate        int64  `json:"match_date"`
				Partner          string `json:"partner"`
				Court            string `json:"court"`
				Notes            string `json:"notes"`
				OriginalPath     string `json:"original_path"`
				OriginalSize     int64  `json:"original_size"`
				OriginalDuration int64  `json:"original_duration"`
				CutPath          string `json:"cut_path"`
				CutSize          int64  `json:"cut_size"`
				CutDuration      int64  `json:"cut_duration"`
				CreatedAt        int64  `json:"created_at"`
				// 计算字段
				LatestJobState    string `json:"latest_job_state,omitempty"`
				LatestJobProgress int    `json:"latest_job_progress,omitempty"`
				LatestJobStep     string `json:"latest_job_step,omitempty"`
			}
			var list []V
			for rows.Next() {
				var v V
				if err := rows.Scan(&v.ID, &v.Title, &v.MatchDate, &v.Partner, &v.Court, &v.Notes,
					&v.OriginalPath, &v.OriginalSize, &v.OriginalDuration,
					&v.CutPath, &v.CutSize, &v.CutDuration, &v.CreatedAt); err != nil {
					http.Error(w, "scan: "+err.Error(), 500)
					return
				}
				// 查最新 job
				var jState, jStep sql.NullString
				var jProgress sql.NullInt64
				db.QueryRow(`SELECT state, progress, step FROM video_jobs
					WHERE video_id = ? ORDER BY created_at DESC LIMIT 1`, v.ID).Scan(&jState, &jProgress, &jStep)
				if jState.Valid {
					v.LatestJobState = jState.String
					if jProgress.Valid {
						v.LatestJobProgress = int(jProgress.Int64)
					}
					if jStep.Valid {
						v.LatestJobStep = jStep.String
					}
				}
				list = append(list, v)
			}
			if list == nil {
				list = []V{}
			}
			util.WriteJSON(w, 200, list)

		case http.MethodPost:
			// 新建
			body := map[string]any{}
			raw, _ := io.ReadAll(r.Body)
			json.Unmarshal(raw, &body)

			title, _ := body["title"].(string)
			originalPath, _ := body["original_path"].(string)
			if title == "" || originalPath == "" {
				http.Error(w, "title and original_path required", 400)
				return
			}

			matchDate := toInt64(body["match_date"])
			partner, _ := body["partner"].(string)
			court, _ := body["court"].(string)
			notes, _ := body["notes"].(string)

			// stat 文件拿到大小（ffprobe 可选）
			var size int64
			var durMs int64
			if info, err := os.Stat(originalPath); err == nil {
				size = info.Size()
			} else {
				log.Printf("[video-library] stat %s: %v", originalPath, err)
			}
			if dur, err := ffprobeDuration(originalPath); err == nil {
				durMs = dur
			} else {
				log.Printf("[video-library] ffprobe %s: %v", originalPath, err)
			}

			res, err := db.Exec(`INSERT INTO tennis_videos
				(title, match_date, partner, court, notes,
				 original_path, original_size, original_duration)
				VALUES(?,?,?,?,?,?,?,?)`,
				title, matchDate, partner, court, notes,
				originalPath, size, durMs)
			if err != nil {
				http.Error(w, "insert: "+err.Error(), 500)
				return
			}
			id, _ := res.LastInsertId()
			util.WriteJSON(w, 200, map[string]any{"id": id, "status": "ok"})

		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

func videoLibraryItem(db *sql.DB, mediaRoot string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		// 提取第一段作为 id，后面可能是 /smart-cut /play 等子路径
		idStr := strings.TrimPrefix(r.URL.Path, "/api/tennis/video-library/")
		parts := strings.SplitN(idStr, "/", 2)
		idStr = parts[0]
		id, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil {
			http.Error(w, "bad id", 400)
			return
		}
		_ = parts // 后续子路径通过 HasSuffix 判断

		switch {
		case strings.HasSuffix(r.URL.Path, "/smart-cut"):
			handleSmartCut(w, r, db, id, mediaRoot)

		case strings.HasSuffix(r.URL.Path, "/play"):
			streamVideo(w, r, db, id)

		case r.Method == http.MethodGet:
			// 详情
			row := db.QueryRow(`SELECT id, title, match_date, partner, court, notes,
				original_path, original_size, original_duration,
				cut_path, cut_size, cut_duration, created_at
				FROM tennis_videos WHERE id = ?`, id)
			type V struct {
				ID, MatchDate, OriginalSize, OriginalDuration, CutSize, CutDuration, CreatedAt int64
				Title, Partner, Court, Notes, OriginalPath, CutPath                            string
			}
			var v V
			err := row.Scan(&v.ID, &v.Title, &v.MatchDate, &v.Partner, &v.Court, &v.Notes,
				&v.OriginalPath, &v.OriginalSize, &v.OriginalDuration,
				&v.CutPath, &v.CutSize, &v.CutDuration, &v.CreatedAt)
			if err == sql.ErrNoRows {
				http.Error(w, "not found", 404)
				return
			}
			if err != nil {
				http.Error(w, "scan: "+err.Error(), 500)
				return
			}
			// 查所有 jobs
			rows, _ := db.Query(`SELECT id, state, progress, step, error, params,
				created_at, started_at, finished_at FROM video_jobs
				WHERE video_id = ? ORDER BY created_at DESC`, id)
			type J struct {
				ID, State, Step, Error, Params                    string
				Progress                                           int
				CreatedAt, StartedAt, FinishedAt                   int64
			}
			var jobs []J
			for rows.Next() {
				var j J
				rows.Scan(&j.ID, &j.State, &j.Progress, &j.Step, &j.Error, &j.Params,
					&j.CreatedAt, &j.StartedAt, &j.FinishedAt)
				jobs = append(jobs, j)
			}
			rows.Close()

			util.WriteJSON(w, 200, map[string]any{"video": v, "jobs": jobs})

		case r.Method == http.MethodPut:
			body := map[string]any{}
			raw, _ := io.ReadAll(r.Body)
			json.Unmarshal(raw, &body)
			// 动态构建 SET 子句
			var sets []string
			var args []any
			for col, val := range body {
				switch col {
				case "title", "partner", "court", "notes", "original_path":
					sets = append(sets, col+" = ?")
					args = append(args, val)
				case "match_date", "original_size", "original_duration":
					sets = append(sets, col+" = ?")
					args = append(args, toInt64(val))
				}
			}
			if len(sets) == 0 {
				http.Error(w, "no fields to update", 400)
				return
			}
			args = append(args, id)
			_, err := db.Exec("UPDATE tennis_videos SET "+strings.Join(sets, ", ")+" WHERE id = ?", args...)
			if err != nil {
				http.Error(w, "update: "+err.Error(), 500)
				return
			}
			util.WriteJSON(w, 200, map[string]string{"status": "ok"})

		case r.Method == http.MethodDelete:
			// 只删 DB 记录，不删视频文件（原视频和剪辑后都保留）
			_, err := db.Exec("DELETE FROM video_jobs WHERE video_id = ?", id)
			if err != nil {
				log.Printf("[video-library] delete jobs: %v", err)
			}
			_, err = db.Exec("DELETE FROM tennis_videos WHERE id = ?", id)
			if err != nil {
				http.Error(w, "delete: "+err.Error(), 500)
				return
			}
			util.WriteJSON(w, 200, map[string]string{"status": "ok"})

		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

// streamVideo GET /api/tennis/video-library/{id}/play
// 流式播放 tennis_videos 里那条记录的 original_path（HTTP Range 支持）
func streamVideo(w http.ResponseWriter, r *http.Request, db *sql.DB, id int64) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", 405)
		return
	}
	var originalPath string
	err := db.QueryRow("SELECT original_path FROM tennis_videos WHERE id = ?", id).Scan(&originalPath)
	if err == sql.ErrNoRows {
		http.Error(w, "not found", 404)
		return
	}
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	f, err := os.Open(originalPath)
	if err != nil {
		http.Error(w, "file not accessible: "+err.Error(), 404)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}

	// content type by ext
	ext := strings.ToLower(filepath.Ext(originalPath))
	ct := "video/mp4"
	switch ext {
	case ".mov":
		ct = "video/quicktime"
	case ".avi":
		ct = "video/x-msvideo"
	case ".mkv":
		ct = "video/x-matroska"
	case ".wmv":
		ct = "video/x-ms-wmv"
	case ".webm":
		ct = "video/webm"
	case ".m4v":
		ct = "video/x-m4v"
	case ".ts":
		ct = "video/mp2t"
	}

	w.Header().Set("Content-Type", ct)
	w.Header().Set("Accept-Ranges", "bytes")
	w.Header().Set("Cache-Control", "no-cache")

	// Range 解析
	rangeHdr := r.Header.Get("Range")
	if rangeHdr == "" {
		w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
		w.WriteHeader(200)
		if r.Method == http.MethodGet {
			io.Copy(w, f)
		}
		return
	}

	// 格式: "bytes=start-" 或 "bytes=start-end"
	rng := strings.TrimPrefix(rangeHdr, "bytes=")
	parts := strings.Split(rng, "-")
	var start, end int64
	if parts[0] == "" {
		// suffix range: "-500"
		length, _ := strconv.ParseInt(parts[1], 10, 64)
		start = info.Size() - length
		end = info.Size() - 1
	} else {
		start, _ = strconv.ParseInt(parts[0], 10, 64)
		if len(parts) > 1 && parts[1] != "" {
			end, _ = strconv.ParseInt(parts[1], 10, 64)
		} else {
			end = info.Size() - 1
		}
	}
	if start >= info.Size() {
		w.WriteHeader(416)
		return
	}
	if end >= info.Size() {
		end = info.Size() - 1
	}
	length := end - start + 1

	f.Seek(start, 0)
	w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, info.Size()))
	w.Header().Set("Content-Length", strconv.FormatInt(length, 10))
	w.WriteHeader(206)
	if r.Method == http.MethodGet {
		io.CopyN(w, f, length)
	}
}

// ============ 智能剪辑（Phase 4 实现，MVP 版本 ffmpeg 直接流复制切 clip）============

func handleSmartCut(w http.ResponseWriter, r *http.Request, db *sql.DB, videoID int64, mediaRoot string) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", 405)
		return
	}
	// 确认视频存在
	var title, originalPath string
	err := db.QueryRow("SELECT title, original_path FROM tennis_videos WHERE id = ?", videoID).Scan(&title, &originalPath)
	if err == sql.ErrNoRows {
		http.Error(w, "video not found", 404)
		return
	}
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	if _, err := os.Stat(originalPath); err != nil {
		http.Error(w, "original file not accessible: "+err.Error(), 400)
		return
	}

	body := map[string]any{}
	raw, _ := io.ReadAll(r.Body)
	json.Unmarshal(raw, &body)

	// 默认参数（Phase 4 里用，MVP 先存着）
	minKeepSec := toInt64(body["min_keep_sec"])
	if minKeepSec <= 0 {
		minKeepSec = 5
	}
	silenceDB := toInt64(body["silence_threshold_db"])
	if silenceDB == 0 {
		silenceDB = -30
	}
	silenceMinSec := toInt64(body["silence_min_sec"])
	if silenceMinSec <= 0 {
		silenceMinSec = 15
	}
	useMotion := true
	if body["use_motion"] != nil {
		useMotion = body["use_motion"].(bool)
	}

	paramsJSON, _ := json.Marshal(map[string]any{
		"min_keep_sec":        minKeepSec,
		"silence_threshold_db": silenceDB,
		"silence_min_sec":     silenceMinSec,
		"use_motion":          useMotion,
	})

	// 生成 job ID
	b := make([]byte, 8)
	rand.Read(b)
	jobID := hex.EncodeToString(b)

	_, err = db.Exec(`INSERT INTO video_jobs (id, video_id, state, step, params, created_at)
		VALUES (?, ?, ?, ?, ?, ?)`,
		jobID, videoID, "pending", "等待处理", string(paramsJSON), time.Now().UnixMilli())
	if err != nil {
		http.Error(w, "insert job: "+err.Error(), 500)
		return
	}

	// 启动 goroutine 处理
	go runSmartCutJob(db, mediaRoot, jobID, videoID, title, originalPath,
		int(minKeepSec), int(silenceDB), int(silenceMinSec), useMotion)

	util.WriteJSON(w, 200, map[string]string{"job_id": jobID, "status": "pending"})
}

func runSmartCutJob(db *sql.DB, mediaRoot, jobID string, videoID int64, title, originalPath string,
	minKeepSec, silenceDB, silenceMinSec int, useMotion bool) {
	started := time.Now().UnixMilli()
	db.Exec("UPDATE video_jobs SET state='processing', step='初始化...', started_at=? WHERE id=?",
		started, jobID)

	outPath := filepath.Join(mediaRoot, "videos", strconv.FormatInt(videoID, 10)+"_cut.mp4")
	os.MkdirAll(filepath.Dir(outPath), 0755)

	// MVP：直接 ffmpeg copy 全片。Phase 4 再上智能分析 pipeline
	// 先简单验证 ffmpeg 能用
	db.Exec("UPDATE video_jobs SET step='复制原始视频（MVP 占位，Phase 4 上智能剪辑）...', progress=10 WHERE id=?", jobID)

	if _, err := os.Stat(ffmpegPath); err != nil {
		db.Exec("UPDATE video_jobs SET state='error', step='ffmpeg not found', error=? WHERE id=?",
			ffmpegPath+": "+err.Error(), jobID)
		return
	}

	cmd := exec.Command(ffmpegPath, "-y", "-i", originalPath, "-c", "copy", outPath)
	if out, err := cmd.CombinedOutput(); err != nil {
		db.Exec("UPDATE video_jobs SET state='error', step='ffmpeg failed', error=? WHERE id=?",
			string(out), jobID)
		return
	}
	db.Exec("UPDATE video_jobs SET step='完成', progress=100 WHERE id=?", jobID)

	// 回写 tennis_videos
	var outSize, outDur int64
	if info, err := os.Stat(outPath); err == nil {
		outSize = info.Size()
	}
	if dur, err := ffprobeDuration(outPath); err == nil {
		outDur = dur
	}
	// relPath 存相对 storage 根的路径：mediaRoot=storage/tennislog → relPath=tennislog/videos/xxx.mp4
	relPath, _ := filepath.Rel(filepath.Dir(mediaRoot), outPath)
	_, err := db.Exec(`UPDATE tennis_videos SET cut_path=?, cut_size=?, cut_duration=? WHERE id=?`,
		filepath.ToSlash(relPath), outSize, outDur, videoID)
	if err != nil {
		db.Exec("UPDATE video_jobs SET state='error', step='update video', error=? WHERE id=?",
			err.Error(), jobID)
		return
	}
	now := time.Now().UnixMilli()
	db.Exec("UPDATE video_jobs SET state='done', step='完成', finished_at=? WHERE id=?", now, jobID)
}

// ============ 辅助函数 ============

func ffprobeDuration(path string) (int64, error) {
	cmd := exec.Command(ffprobePath,
		"-v", "error",
		"-show_entries", "format=duration",
		"-of", "default=noprint_wrappers=1:nokey=1",
		path)
	out, err := cmd.Output()
	if err != nil {
		return 0, err
	}
	durSec, err := strconv.ParseFloat(strings.TrimSpace(string(out)), 64)
	if err != nil {
		return 0, err
	}
	return int64(durSec * 1000), nil
}

func toInt64F(v any) int64 {
	switch x := v.(type) {
	case float64:
		return int64(x)
	case int:
		return int64(x)
	case int64:
		return x
	case string:
		n, _ := strconv.ParseInt(x, 10, 64)
		return n
	default:
		return 0
	}
}
