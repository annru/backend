package tennis

import (
	"bufio"
	"bytes"
	"crypto/rand"
	"database/sql"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"log"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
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

// ============ 智能剪辑 Phase 4 ============

// TimeRange [startSec, endSec)
type TimeRange struct {
	Start, End float64
}

func handleSmartCut(w http.ResponseWriter, r *http.Request, db *sql.DB, videoID int64, mediaRoot string) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", 405)
		return
	}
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

	go runSmartCutJob(db, mediaRoot, jobID, videoID, title, originalPath,
		int(minKeepSec), int(silenceDB), int(silenceMinSec), useMotion)

	util.WriteJSON(w, 200, map[string]string{"job_id": jobID, "status": "pending"})
}

func runSmartCutJob(db *sql.DB, mediaRoot, jobID string, videoID int64, title, originalPath string,
	minKeepSec, silenceDB, silenceMinSec int, useMotion bool) {
	started := time.Now().UnixMilli()
	db.Exec("UPDATE video_jobs SET state='processing', step='初始化...', started_at=? WHERE id=?", started, jobID)

	outPath := filepath.Join(mediaRoot, "videos", strconv.FormatInt(videoID, 10)+"_cut.mp4")
	os.MkdirAll(filepath.Dir(outPath), 0755)

	// 取视频总时长
	durMs, err := ffprobeDuration(originalPath)
	if err != nil {
		db.Exec("UPDATE video_jobs SET state='error', step='ffprobe 获取时长失败', error=? WHERE id=?", err.Error(), jobID)
		return
	}
	totalDur := float64(durMs) / 1000.0

	// 临时目录
	tmpDir := filepath.Join(os.TempDir(), fmt.Sprintf("smartcut_%d_%d", videoID, time.Now().Unix()))
	os.MkdirAll(tmpDir, 0755)
	defer os.RemoveAll(tmpDir)

	if _, err := os.Stat(ffmpegPath); err != nil {
		db.Exec("UPDATE video_jobs SET state='error', step='ffmpeg not found', error=? WHERE id=?",
			ffmpegPath+": "+err.Error(), jobID)
		return
	}
	if _, err := os.Stat(ffprobePath); err != nil {
		db.Exec("UPDATE video_jobs SET state='error', step='ffprobe not found', error=? WHERE id=?",
			ffprobePath+": "+err.Error(), jobID)
		return
	}

	// ========= Step 1: 提取音频 =========
	db.Exec("UPDATE video_jobs SET step='提取音频...', progress=10 WHERE id=?", jobID)
	pcmFile := filepath.Join(tmpDir, "audio.pcm")
	if err := extractPCM(originalPath, pcmFile); err != nil {
		db.Exec("UPDATE video_jobs SET state='error', step='音频提取失败', error=? WHERE id=?", err.Error(), jobID)
		return
	}

	// ========= Step 2: 分析静音 =========
	db.Exec("UPDATE video_jobs SET step='分析音频静音...', progress=25 WHERE id=?", jobID)
	silenceRanges, err := analyzeSilence(pcmFile, totalDur, silenceDB, silenceMinSec)
	if err != nil {
		db.Exec("UPDATE video_jobs SET state='error', step='音频分析失败', error=? WHERE id=?", err.Error(), jobID)
		return
	}

	// ========= Step 3: 分析运动（可选）=========
	var stillRanges []TimeRange
	if useMotion {
		db.Exec("UPDATE video_jobs SET step='抽帧分析运动...', progress=45 WHERE id=?", jobID)
		stillRanges, err = analyzeMotion(originalPath, tmpDir, totalDur)
		if err != nil {
			log.Printf("[smartcut] motion analysis failed, will use audio-only: %v", err)
			stillRanges = nil
		}
	}

	// ========= Step 4: 计算保留时间段 =========
	db.Exec("UPDATE video_jobs SET step='计算保留片段...', progress=65 WHERE id=?", jobID)

	// 剪掉区间 = 静音 AND (不做运动 OR 静止)
	var cutRanges []TimeRange
	if useMotion && len(stillRanges) > 0 {
		// 静音区间 ∩ 静止区间 → 剪掉
		cutRanges = intersectRanges(silenceRanges, stillRanges)
	} else {
		cutRanges = silenceRanges
	}

	// 保留区间 = 剪掉区间的补集
	keepRanges := invertRanges(cutRanges, 0, totalDur)
	// 前后各加 1s 缓冲，再过滤太短的
	keepRanges = bufferAndFilterKeepRanges(keepRanges, 1.0, float64(minKeepSec))

	log.Printf("[smartcut] video=%d total=%.1fs silence=%v still=%v cut=%v keep=%v",
		videoID, totalDur, len(silenceRanges), len(stillRanges), len(cutRanges), len(keepRanges))

	if len(keepRanges) == 0 {
		// 没有可保留的片段，输出全片（安全兜底）
		log.Printf("[smartcut] no keep ranges, fallback to full copy")
		keepRanges = []TimeRange{{0, totalDur}}
	}

	// ========= Step 5: 切片 + concat =========
	db.Exec("UPDATE video_jobs SET step='切片合并视频...', progress=80 WHERE id=?", jobID)
	if err := cutAndConcat(originalPath, outPath, keepRanges, tmpDir); err != nil {
		db.Exec("UPDATE video_jobs SET state='error', step='切片合并失败', error=? WHERE id=?", err.Error(), jobID)
		return
	}

	// ========= Step 6: 回写 DB =========
	db.Exec("UPDATE video_jobs SET step='完成', progress=100 WHERE id=?", jobID)

	var outSize, outDur int64
	if info, err := os.Stat(outPath); err == nil {
		outSize = info.Size()
	}
	if dur, err := ffprobeDuration(outPath); err == nil {
		outDur = dur
	} else {
		outDur = durMs // 兜底
	}
	relPath, _ := filepath.Rel(filepath.Dir(mediaRoot), outPath)
	_, err = db.Exec(`UPDATE tennis_videos SET cut_path=?, cut_size=?, cut_duration=? WHERE id=?`,
		filepath.ToSlash(relPath), outSize, outDur, videoID)
	if err != nil {
		db.Exec("UPDATE video_jobs SET state='error', step='update video', error=? WHERE id=?", err.Error(), jobID)
		return
	}
	now := time.Now().UnixMilli()
	db.Exec("UPDATE video_jobs SET state='done', step='完成', finished_at=? WHERE id=?", now, jobID)
}

// ============ 音频提取与分析 ============

// extractPCM 从视频提取 16kHz 单声道 16-bit little-endian PCM raw
func extractPCM(videoPath, outPath string) error {
	cmd := exec.Command(ffmpegPath,
		"-y", "-i", videoPath,
		"-vn", "-ac", "1", "-ar", "16000", "-f", "s16le",
		"-acodec", "pcm_s16le",
		outPath,
	)
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("ffmpeg extract pcm: %v\n%s", err, string(out))
	}
	return nil
}

// analyzeSilence 扫 PCM 文件，返回静音区间
// 16kHz, 每 100ms 一个窗口 = 1600 采样点
func analyzeSilence(pcmPath string, totalDur float64, silenceDB, silenceMinSec int) ([]TimeRange, error) {
	f, err := os.Open(pcmPath)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	const sampleRate = 16000
	const windowMs = 100
	const winSize = sampleRate * windowMs / 1000 // 1600
	const winBytes = winSize * 2                  // 2 bytes/sample (int16)

	buf := make([]byte, winBytes)
	ampThreshold := math.Pow(10, float64(silenceDB)/20.0) // dB → amplitude ratio

	// 标记每个窗口是否静音
	type win struct {
		startSec float64
		silent   bool
	}
	var windows []win
	for {
		n, err := io.ReadFull(f, buf)
		if n < winBytes {
			break // EOF
		}
		if err != nil && err != io.ErrUnexpectedEOF {
			// 允许短包（文件结尾）
			break
		}
		// 计算 RMS
		var sum float64
		for i := 0; i < winSize; i++ {
			sample := int16(binary.LittleEndian.Uint16(buf[i*2 : i*2+2]))
			v := float64(sample) / 32768.0
			sum += v * v
		}
		rms := math.Sqrt(sum / float64(winSize))
		silent := rms < ampThreshold
		windows = append(windows, win{
			startSec: float64(len(windows)) * windowMs / 1000.0,
			silent:   silent,
		})
	}

	// 合并相邻静音窗口 → 静音区间
	var ranges []TimeRange
	var curStart float64
	inSilence := false
	for i, w := range windows {
		if w.silent && !inSilence {
			curStart = w.startSec
			inSilence = true
		} else if !w.silent && inSilence {
			end := w.startSec + float64(windowMs)/1000.0
			ranges = append(ranges, TimeRange{Start: curStart, End: end})
			inSilence = false
		}
		if i == len(windows)-1 && inSilence {
			ranges = append(ranges, TimeRange{Start: curStart, End: w.startSec + float64(windowMs)/1000.0})
		}
	}

	// 过滤太短的静音
	minSilence := float64(silenceMinSec)
	var filtered []TimeRange
	for _, r := range ranges {
		if r.End-r.Start >= minSilence {
			filtered = append(filtered, r)
		}
	}
	return filtered, nil
}

// ============ 视频帧差分析 ============

// analyzeMotion 抽低分辨率帧 → 帧差法 → 静止区间
func analyzeMotion(videoPath, tmpDir string, totalDur float64) ([]TimeRange, error) {
	const fps = 2.0
	const w, h = 160, 90
	frameFile := filepath.Join(tmpDir, "frames.y")

	// ffmpeg: 抽灰度 Y 平面
	cmd := exec.Command(ffmpegPath,
		"-y", "-i", videoPath,
		"-vf", fmt.Sprintf("fps=%f,scale=%d:%d,format=gray", fps, w, h),
		"-pix_fmt", "gray",
		"-f", "rawvideo",
		frameFile,
	)
	if out, err := cmd.CombinedOutput(); err != nil {
		return nil, fmt.Errorf("ffmpeg extract frames: %v\n%s", err, string(out))
	}

	f, err := os.Open(frameFile)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	frameBytes := w * h
	frame := make([]byte, frameBytes)
	var prevFrame []byte
	frameInterval := 1.0 / fps

	var stillFrames []bool
	for {
		n, err := io.ReadFull(f, frame)
		if n < frameBytes {
			break
		}
		if err != nil && err != io.ErrUnexpectedEOF {
			break
		}

		if prevFrame == nil {
			stillFrames = append(stillFrames, false) // 第一帧不算
		} else {
			// 计算帧差：平均像素差异
			var diff float64
			for i := 0; i < frameBytes; i++ {
				diff += math.Abs(float64(frame[i]) - float64(prevFrame[i]))
			}
			avgDiff := diff / float64(frameBytes)
			// 阈值：平均差 < 3 → 算静止
			stillFrames = append(stillFrames, avgDiff < 3.0)
		}
		prevFrame = make([]byte, frameBytes)
		copy(prevFrame, frame)
	}

	// 合并相邻静止帧 → 静止区间
	var ranges []TimeRange
	inStill := false
	var curStart float64
	for i, still := range stillFrames {
		t := float64(i) * frameInterval
		if still && !inStill {
			curStart = t
			inStill = true
		} else if !still && inStill {
			ranges = append(ranges, TimeRange{Start: curStart, End: t})
			inStill = false
		}
		if i == len(stillFrames)-1 && inStill {
			ranges = append(ranges, TimeRange{Start: curStart, End: t + frameInterval})
		}
	}
	return ranges, nil
}

// ============ 时间段运算 ============

// intersectRanges 两组区间取交集
func intersectRanges(a, b []TimeRange) []TimeRange {
	sort.Slice(a, func(i, j int) bool { return a[i].Start < a[j].Start })
	sort.Slice(b, func(i, j int) bool { return b[i].Start < b[j].Start })
	var result []TimeRange
	i, j := 0, 0
	for i < len(a) && j < len(b) {
		s := math.Max(a[i].Start, b[j].Start)
		e := math.Min(a[i].End, b[j].End)
		if s < e {
			result = append(result, TimeRange{s, e})
		}
		if a[i].End <= b[j].End {
			i++
		} else {
			j++
		}
	}
	return mergeRanges(result)
}

// invertRanges 把"剪掉区间"反转为"保留区间" [0,totalDur] 上
func invertRanges(cutRanges []TimeRange, start, end float64) []TimeRange {
	sort.Slice(cutRanges, func(i, j int) bool { return cutRanges[i].Start < cutRanges[j].Start })
	var result []TimeRange
	cur := start
	for _, r := range cutRanges {
		if r.Start > cur {
			result = append(result, TimeRange{cur, r.Start})
		}
		if r.End > cur {
			cur = r.End
		}
	}
	if cur < end {
		result = append(result, TimeRange{cur, end})
	}
	return result
}

// mergeRanges 合并重叠区间
func mergeRanges(ranges []TimeRange) []TimeRange {
	if len(ranges) <= 1 {
		return ranges
	}
	sort.Slice(ranges, func(i, j int) bool { return ranges[i].Start < ranges[j].Start })
	var merged []TimeRange
	cur := ranges[0]
	for i := 1; i < len(ranges); i++ {
		if ranges[i].Start <= cur.End {
			cur.End = math.Max(cur.End, ranges[i].End)
		} else {
			merged = append(merged, cur)
			cur = ranges[i]
		}
	}
	merged = append(merged, cur)
	return merged
}

// bufferAndFilterKeepRanges 前后加缓冲秒数，过滤太短的区间
func bufferAndFilterKeepRanges(ranges []TimeRange, buffer, minLen float64) []TimeRange {
	if len(ranges) == 0 {
		return nil
	}
	// 加缓冲
	for i := range ranges {
		ranges[i].Start -= buffer
		ranges[i].End += buffer
	}
	// 合并重叠（加缓冲后可能有重叠）
	ranges = mergeRanges(ranges)
	// 过滤太短 + 裁剪到正数
	var filtered []TimeRange
	for _, r := range ranges {
		if r.End-r.Start < minLen {
			continue
		}
		if r.Start < 0 {
			r.Start = 0
		}
		filtered = append(filtered, r)
	}
	return filtered
}

// ============ ffmpeg 切片 + concat ============

func cutAndConcat(videoPath, outPath string, ranges []TimeRange, tmpDir string) error {
	if len(ranges) == 0 {
		return fmt.Errorf("no ranges to keep")
	}

	if len(ranges) == 1 {
		r := ranges[0]
		totalSec := ffprobeDurSec(videoPath, 0)
		if r.Start <= 0.001 && r.End >= totalSec-0.5 {
			return runFFmpeg(ffmpegPath, "-y", "-i", videoPath, "-c", "copy", outPath)
		}
		return runFFmpeg(ffmpegPath, "-y",
			"-i", videoPath,
			"-ss", fmt.Sprintf("%.3f", r.Start),
			"-to", fmt.Sprintf("%.3f", r.End),
			"-c", "copy",
			outPath,
		)
	}

	// 多段：逐段切片 → concat demuxer
	// 注意：-ss 必须在 -i 后面才能精确 seek（fast seek 会 seek 到前一个关键帧）
	piecePaths := make([]string, 0, len(ranges))
	for i, r := range ranges {
		piecePath := filepath.Join(tmpDir, fmt.Sprintf("piece_%03d.mp4", i))
		err := runFFmpeg(ffmpegPath, "-y",
			"-i", videoPath,
			"-ss", fmt.Sprintf("%.3f", r.Start),
			"-to", fmt.Sprintf("%.3f", r.End),
			"-c", "copy",
			piecePath,
		)
		if err != nil {
			return fmt.Errorf("piece %d failed: %w", i, err)
		}
		piecePaths = append(piecePaths, piecePath)
	}

	// 写 concat list
	listPath := filepath.Join(tmpDir, "list.txt")
	var buf bytes.Buffer
	for _, p := range piecePaths {
		safe := strings.ReplaceAll(p, "'", "'\\''")
		fmt.Fprintf(&buf, "file '%s'\n", safe)
	}
	if err := os.WriteFile(listPath, buf.Bytes(), 0644); err != nil {
		return err
	}

	return runFFmpeg(ffmpegPath, "-y",
		"-f", "concat", "-safe", "0",
		"-i", listPath,
		"-c", "copy",
		outPath,
	)
}

func runFFmpeg(ffmpegExe string, args ...string) error {
	cmd := exec.Command(ffmpegExe, args...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("ffmpeg: %v\n%s", err, string(out))
	}
	return nil
}

// ffprobeDurSec 取视频总时长（秒），fallback 返回 fallback 秒
func ffprobeDurSec(path string, fallback float64) float64 {
	d, err := ffprobeDuration(path)
	if err != nil {
		return fallback
	}
	return float64(d) / 1000.0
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

// 导出 png 图片（备用，帧分析里没直接用）
func savePNG(path string, img image.Image) error {
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer f.Close()
	return png.Encode(bufio.NewWriter(f), img)
}

// 让 compiler 不抱怨 color 没用到
var _ = color.RGBA{}
