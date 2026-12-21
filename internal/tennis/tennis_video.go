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
	"sync"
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
					       cut_path, cut_size, cut_duration, created_at, highlights_count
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
				HighlightsCount  int    `json:"highlights_count"`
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
					&v.CutPath, &v.CutSize, &v.CutDuration, &v.CreatedAt, &v.HighlightsCount); err != nil {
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

			// 解析路径：支持单个视频文件，也支持文件夹（自动导入里面所有视频）
			files, err := expandVideoPaths(originalPath)
			if err != nil {
				http.Error(w, err.Error(), 400)
				return
			}
			ids := make([]int64, 0, len(files))
			for _, fp := range files {
				var size int64
				var durMs int64
				if info, err := os.Stat(fp); err == nil {
					size = info.Size()
				} else {
					log.Printf("[video-library] stat %s: %v", fp, err)
				}
				if dur, err := ffprobeDuration(fp); err == nil {
					durMs = dur
				} else {
					log.Printf("[video-library] ffprobe %s: %v", fp, err)
				}
				t := title
				if len(files) > 1 {
					t = title + " - " + strings.TrimSuffix(filepath.Base(fp), filepath.Ext(fp))
				}
				res, err := db.Exec(`INSERT INTO tennis_videos
				(title, match_date, partner, court, notes,
				 original_path, original_size, original_duration)
				VALUES(?,?,?,?,?,?,?,?)`,
					t, matchDate, partner, court, notes,
					fp, size, durMs)
				if err != nil {
					http.Error(w, "insert: "+err.Error(), 500)
					return
				}
				id, _ := res.LastInsertId()
				ids = append(ids, id)
			}
			util.WriteJSON(w, 200, map[string]any{"id": ids[0], "ids": ids, "count": len(ids), "status": "ok"})

		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

// tennisVideoExts 网球视频支持的扩展名
var tennisVideoExts = map[string]bool{
	".mp4": true, ".mov": true, ".m4v": true, ".webm": true, ".mkv": true,
	".avi": true, ".wmv": true, ".ts": true, ".mpg": true, ".mpeg": true, ".3gp": true,
}

// expandVideoPaths 把用户填写的路径解析成视频文件列表：
// 填文件夹时取该目录下所有视频（不递归子目录）；填文件时要求是支持的视频格式。
func expandVideoPaths(p string) ([]string, error) {
	p = strings.Trim(strings.TrimSpace(p), `"`)
	if p == "" {
		return nil, fmt.Errorf("视频路径不能为空")
	}
	st, err := os.Stat(p)
	if err != nil {
		return nil, fmt.Errorf("路径不存在或无法访问: %s", p)
	}
	if !st.IsDir() {
		if !tennisVideoExts[strings.ToLower(filepath.Ext(p))] {
			return nil, fmt.Errorf("不是支持的视频文件: %s", filepath.Base(p))
		}
		return []string{p}, nil
	}
	ents, err := os.ReadDir(p)
	if err != nil {
		return nil, fmt.Errorf("读取文件夹失败: %v", err)
	}
	var files []string
	for _, e := range ents {
		if e.IsDir() {
			continue
		}
		if tennisVideoExts[strings.ToLower(filepath.Ext(e.Name()))] {
			files = append(files, filepath.Join(p, e.Name()))
		}
	}
	if len(files) == 0 {
		return nil, fmt.Errorf("该文件夹下没有找到视频文件: %s", p)
	}
	sort.Strings(files)
	return files, nil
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
		subPath := ""
		if len(parts) > 1 {
			subPath = parts[1]
		}

		switch {
		case subPath == "highlights/custom":
			handleCustomHighlight(w, r, db, id, mediaRoot)

		case strings.HasPrefix(subPath, "highlights/"):
			handleHighlightSubRoute(w, r, db, id, mediaRoot, strings.TrimPrefix(subPath, "highlights/"))

		case subPath == "highlights":
			handleHighlights(w, r, db, id, mediaRoot)

		case subPath == "smart-cut":
			handleSmartCut(w, r, db, id, mediaRoot)

		case subPath == "proxy-status":
			handleProxyStatus(w, r, id, mediaRoot)

		case subPath == "proxy":
			handleProxy(w, r, db, id, mediaRoot)

		case subPath == "open-local":
			handleOpenLocal(w, r, db, mediaRoot, id)

		case subPath == "play":
			streamVideo(w, r, db, id)

		case subPath == "" && r.Method == http.MethodGet:
			// 详情
			row := db.QueryRow(`SELECT id, title, match_date, partner, court, notes,
					original_path, original_size, original_duration,
					cut_path, cut_size, cut_duration, created_at,
					highlights_path, highlights_size, highlights_duration, highlights_count, highlights_ranges,
					analysis_json, cut_ranges
					FROM tennis_videos WHERE id = ?`, id)
			type V struct {
				ID                 int64   `json:"id"`
				Title              string  `json:"title"`
				MatchDate          int64   `json:"match_date"`
				Partner            string  `json:"partner"`
				Court              string  `json:"court"`
				Notes              string  `json:"notes"`
				OriginalPath       string  `json:"original_path"`
				OriginalSize       int64   `json:"original_size"`
				OriginalDuration   int64   `json:"original_duration"`
				CutPath            string  `json:"cut_path"`
				CutSize            int64   `json:"cut_size"`
				CutDuration        int64   `json:"cut_duration"`
				CreatedAt          int64   `json:"created_at"`
				HighlightsPath     string  `json:"highlights_path"`
				HighlightsSize     int64   `json:"highlights_size"`
				HighlightsDuration int64   `json:"highlights_duration"`
				HighlightsCount    int     `json:"highlights_count"`
				HighlightsRanges   string  `json:"highlights_ranges"`
				AnalysisJSON       string  `json:"analysis_json"`
				CutRanges          string  `json:"cut_ranges"`
				Codec              string  `json:"codec,omitempty"`
				FPS                float64 `json:"fps,omitempty"`
				CutCodec           string  `json:"cut_codec,omitempty"`
				CutAbsPath         string  `json:"cut_abs_path,omitempty"`
				HighlightsCodec    string  `json:"highlights_codec,omitempty"`
				HighlightsAbsPath  string  `json:"highlights_abs_path,omitempty"`
				AIConfigured       bool    `json:"ai_configured"`
				AIModel            string  `json:"ai_model,omitempty"`
				AIGeminiNative     bool    `json:"ai_gemini_native"`
			}
			var v V
			err := row.Scan(&v.ID, &v.Title, &v.MatchDate, &v.Partner, &v.Court, &v.Notes,
				&v.OriginalPath, &v.OriginalSize, &v.OriginalDuration,
				&v.CutPath, &v.CutSize, &v.CutDuration, &v.CreatedAt,
				&v.HighlightsPath, &v.HighlightsSize, &v.HighlightsDuration, &v.HighlightsCount, &v.HighlightsRanges,
				&v.AnalysisJSON, &v.CutRanges)
			if err == sql.ErrNoRows {
				http.Error(w, "not found", 404)
				return
			}
			if err != nil {
				http.Error(w, "scan: "+err.Error(), 500)
				return
			}
			v.Codec = probeVideoCodec(v.OriginalPath)
			v.FPS = probeVideoFPS(v.OriginalPath)
			aiCfg := getAIConfig()
			v.AIConfigured = aiCfg.Enabled()
			v.AIGeminiNative = isGeminiNativeEndpoint(aiCfg)
			if v.AIConfigured {
				v.AIModel = aiCfg.Model
			}
			if v.CutPath != "" {
				absCut := resolveCutPath(mediaRoot, v.CutPath)
				v.CutCodec = probeVideoCodec(absCut)
				v.CutAbsPath = absCut
			}
			if v.HighlightsPath != "" {
				absHighlights := resolveCutPath(mediaRoot, v.HighlightsPath)
				v.HighlightsCodec = probeVideoCodec(absHighlights)
				v.HighlightsAbsPath = absHighlights
			}
			// 查所有 jobs
			rows, _ := db.Query(`SELECT id, state, progress, step, error, params,
				created_at, started_at, finished_at FROM video_jobs
				WHERE video_id = ? ORDER BY created_at DESC LIMIT 12`, id)
			type J struct {
				ID         string `json:"id"`
				State      string `json:"state"`
				Step       string `json:"step"`
				Error      string `json:"error"`
				Params     string `json:"params"`
				Progress   int    `json:"progress"`
				CreatedAt  int64  `json:"created_at"`
				StartedAt  int64  `json:"started_at"`
				FinishedAt int64  `json:"finished_at"`
			}
			var jobs []J
			for rows.Next() {
				var j J
				rows.Scan(&j.ID, &j.State, &j.Progress, &j.Step, &j.Error, &j.Params,
					&j.CreatedAt, &j.StartedAt, &j.FinishedAt)
				jobs = append(jobs, j)
			}
			rows.Close()

			highlights, _ := listHighlightsByVideo(db, id, false)
			util.WriteJSON(w, 200, map[string]any{
				"video":      v,
				"jobs":       jobs,
				"highlights": highlights,
			})

		case r.Method == http.MethodPut:
			body := map[string]any{}
			raw, _ := io.ReadAll(r.Body)
			json.Unmarshal(raw, &body)
			// 修改路径时校验并重新计算大小/时长
			if v, ok := body["original_path"]; ok {
				p, _ := v.(string)
				st, statErr := os.Stat(strings.Trim(strings.TrimSpace(p), `"`))
				if statErr != nil || st.IsDir() {
					http.Error(w, "视频路径无效：请填写视频文件路径", 400)
					return
				}
				if !tennisVideoExts[strings.ToLower(filepath.Ext(p))] {
					http.Error(w, "不是支持的视频文件: "+filepath.Base(p), 400)
					return
				}
				body["original_path"] = strings.Trim(strings.TrimSpace(p), `"`)
				body["original_size"] = st.Size()
				if dur, err := ffprobeDuration(strings.Trim(strings.TrimSpace(p), `"`)); err == nil {
					body["original_duration"] = dur
				}
			}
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

		case subPath == "" && r.Method == http.MethodDelete:
			// 只删 DB 记录，不删原始视频文件
			_, _ = db.Exec("DELETE FROM tennis_video_highlights WHERE video_id = ?", id)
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

// ============ 本地播放器打开 ============

// isLocalRequest 判断请求是否来自本机（本机才允许启动桌面程序）
func isLocalRequest(r *http.Request) bool {
	host := r.RemoteAddr
	if i := strings.LastIndex(host, ":"); i > 0 {
		host = host[:i]
	}
	host = strings.Trim(host, "[]")
	return host == "127.0.0.1" || host == "::1" || host == "localhost"
}

// handleOpenLocal 让服务器本机的默认播放器打开视频文件
func handleOpenLocal(w http.ResponseWriter, r *http.Request, db *sql.DB, mediaRoot string, id int64) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", 405)
		return
	}
	if !isLocalRequest(r) {
		http.Error(w, "仅支持在服务器本机操作", 403)
		return
	}
	kind := normalizeVideoFileKind(r.URL.Query().Get("kind"))
	path, err := proxySource(db, mediaRoot, id, kind)
	if err != nil {
		http.Error(w, "记录不存在", 404)
		return
	}
	if _, err := os.Stat(path); err != nil {
		http.Error(w, "文件不存在或无法访问", 400)
		return
	}
	if err := exec.Command("cmd", "/c", "start", "", path).Start(); err != nil {
		http.Error(w, "启动播放器失败: "+err.Error(), 500)
		return
	}
	util.WriteJSON(w, 200, map[string]string{"status": "ok"})
}

// ============ 浏览器预览代理（HEVC 等浏览器不支持的编码转 H.264） ============

type proxyJob struct {
	State    string
	Step     string
	Progress int
}

var proxyJobs = struct {
	sync.Mutex
	m map[string]*proxyJob
}{m: map[string]*proxyJob{}}

func proxyJobKey(id int64, kind string) string {
	return strconv.FormatInt(id, 10) + ":" + kind
}

func normalizeVideoFileKind(kind string) string {
	switch kind {
	case "cut", "highlights":
		return kind
	default:
		return "original"
	}
}

// proxyFilePath 返回预览文件路径；kind=cut 时对应剪辑后视频的预览版
func proxyFilePath(mediaRoot string, id int64, kind string) string {
	name := strconv.FormatInt(id, 10) + "_proxy.mp4"
	switch kind {
	case "cut":
		name = strconv.FormatInt(id, 10) + "_cut_proxy.mp4"
	case "highlights":
		name = strconv.FormatInt(id, 10) + "_highlights_proxy.mp4"
	}
	return filepath.Join(mediaRoot, "videos", name)
}

// resolveCutPath 把 DB 里的 cut_path（相对 storage 根）解析为绝对路径
func resolveCutPath(mediaRoot, cutPath string) string {
	if cutPath == "" {
		return ""
	}
	if filepath.IsAbs(cutPath) {
		return cutPath
	}
	return filepath.Join(filepath.Dir(mediaRoot), filepath.FromSlash(cutPath))
}

// probeVideoCodec 取第一条视频流编码名（如 h264 / hevc）
func probeVideoCodec(path string) string {
	if path == "" {
		return ""
	}
	cmd := exec.Command(ffprobePath, "-v", "error", "-select_streams", "v:0",
		"-show_entries", "stream=codec_name", "-of", "default=nw=1:nk=1", path)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// browserPlayableCodec 常见浏览器可直接解码的编码
func browserPlayableCodec(codec string) bool {
	switch strings.ToLower(codec) {
	case "h264", "vp8", "vp9", "av1", "theora":
		return true
	}
	return false
}

// proxySource 取要转码的源文件路径
func proxySource(db *sql.DB, mediaRoot string, id int64, kind string) (string, error) {
	var originalPath, cutPath, highlightsPath string
	if err := db.QueryRow("SELECT original_path, cut_path, highlights_path FROM tennis_videos WHERE id = ?", id).
		Scan(&originalPath, &cutPath, &highlightsPath); err != nil {
		return "", err
	}
	if kind == "cut" {
		p := resolveCutPath(mediaRoot, cutPath)
		if p == "" {
			return "", fmt.Errorf("尚未生成剪辑后视频")
		}
		return p, nil
	}
	if kind == "highlights" {
		p := resolveCutPath(mediaRoot, highlightsPath)
		if p == "" {
			return "", fmt.Errorf("尚未生成精彩集锦")
		}
		return p, nil
	}
	return originalPath, nil
}

func handleProxyStatus(w http.ResponseWriter, r *http.Request, id int64, mediaRoot string) {
	kind := normalizeVideoFileKind(r.URL.Query().Get("kind"))
	state, step, progress := "none", "", 0
	if st, err := os.Stat(proxyFilePath(mediaRoot, id, kind)); err == nil && st.Size() > 0 {
		state, progress = "done", 100
	}
	proxyJobs.Lock()
	if j, ok := proxyJobs.m[proxyJobKey(id, kind)]; ok {
		state, step, progress = j.State, j.Step, j.Progress
		if state == "done" {
			progress = 100
		}
	}
	proxyJobs.Unlock()
	util.WriteJSON(w, 200, map[string]any{"state": state, "step": step, "progress": progress})
}

func handleProxy(w http.ResponseWriter, r *http.Request, db *sql.DB, id int64, mediaRoot string) {
	kind := normalizeVideoFileKind(r.URL.Query().Get("kind"))
	out := proxyFilePath(mediaRoot, id, kind)

	if r.Method == http.MethodPost {
		src, err := proxySource(db, mediaRoot, id, kind)
		if err != nil {
			http.Error(w, "记录不存在: "+err.Error(), 404)
			return
		}
		if _, err := os.Stat(src); err != nil {
			http.Error(w, "源文件不可访问: "+err.Error(), 400)
			return
		}
		proxyJobs.Lock()
		if j, ok := proxyJobs.m[proxyJobKey(id, kind)]; ok && j.State == "processing" {
			proxyJobs.Unlock()
			util.WriteJSON(w, 200, map[string]string{"status": "processing"})
			return
		}
		proxyJobs.m[proxyJobKey(id, kind)] = &proxyJob{State: "processing", Step: "准备转码..."}
		proxyJobs.Unlock()
		go runProxyJob(id, kind, src, out)
		util.WriteJSON(w, 200, map[string]string{"status": "processing"})
		return
	}

	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", 405)
		return
	}
	if _, err := os.Stat(out); err != nil {
		http.Error(w, "预览文件尚未生成", 404)
		return
	}
	http.ServeFile(w, r, out)
}

// runProxyJob 生成 540p H.264 预览版（体积小、浏览器可播、支持进度）
func runProxyJob(id int64, kind, src, out string) {
	key := proxyJobKey(id, kind)
	setState := func(state, step string, progress int) {
		proxyJobs.Lock()
		if j, ok := proxyJobs.m[key]; ok {
			j.State, j.Step, j.Progress = state, step, progress
		}
		proxyJobs.Unlock()
	}
	if err := os.MkdirAll(filepath.Dir(out), 0o755); err != nil {
		setState("error", "创建输出目录失败", 0)
		return
	}
	tmp := out + ".tmp.mp4"
	defer os.Remove(tmp)

	durSec := ffprobeDurSec(src, 0)
	cmd := exec.Command(ffmpegPath,
		"-y", "-i", src,
		"-vf", "scale=-2:540,fps=30",
		"-c:v", "libx264", "-preset", "veryfast", "-crf", "28",
		"-c:a", "aac", "-b:a", "96k",
		"-movflags", "+faststart",
		"-progress", "pipe:1", "-nostats",
		tmp,
	)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		setState("error", "启动转码失败", 0)
		return
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		setState("error", "启动转码失败: "+err.Error(), 0)
		return
	}
	sc := bufio.NewScanner(stdout)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "out_time=") {
			continue
		}
		// out_time=00:12:34.567890
		ts := strings.TrimPrefix(line, "out_time=")
		var h, m int
		var s float64
		if _, err := fmt.Sscanf(ts, "%d:%d:%f", &h, &m, &s); err != nil {
			continue
		}
		elapsed := float64(h*3600+m*60) + s
		if durSec > 0 {
			p := int(elapsed / durSec * 100)
			if p > 99 {
				p = 99
			}
			setState("processing", fmt.Sprintf("转码中 %d%%", p), p)
		}
	}
	if err := cmd.Wait(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if len(msg) > 300 {
			msg = msg[len(msg)-300:]
		}
		setState("error", "转码失败: "+msg, 0)
		return
	}
	if err := os.Rename(tmp, out); err != nil {
		setState("error", "保存预览文件失败", 0)
		return
	}
	_ = kind
	setState("done", "完成", 100)
}

// ============ 智能剪辑 Phase 4 ============

// TimeRange [startSec, endSec)
type TimeRange struct {
	Start float64 `json:"start"`
	End   float64 `json:"end"`
}

func hasActiveVideoJob(db *sql.DB, videoID int64) (bool, error) {
	var count int
	err := db.QueryRow(`SELECT COUNT(*) FROM video_jobs
		WHERE video_id = ? AND state IN ('pending', 'processing')`, videoID).Scan(&count)
	return count > 0, err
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
	active, err := hasActiveVideoJob(db, videoID)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	if active {
		http.Error(w, "该视频已有剪辑任务正在处理", http.StatusConflict)
		return
	}

	body := map[string]any{}
	raw, _ := io.ReadAll(r.Body)
	json.Unmarshal(raw, &body)

	minKeepSec := toInt64(body["min_keep_sec"])
	if minKeepSec <= 0 {
		minKeepSec = 4
	}
	silenceDB := toInt64(body["silence_threshold_db"])
	if silenceDB == 0 {
		silenceDB = -30
	}
	silenceMinSec := toInt64(body["silence_min_sec"])
	if silenceMinSec <= 0 {
		silenceMinSec = 10
	}
	useMotion := true
	if body["use_motion"] != nil {
		if b, ok := body["use_motion"].(bool); ok {
			useMotion = b
		}
	}
	mergeGapSec := 3.5
	if f, ok := body["merge_gap_sec"].(float64); ok && f > 0 {
		mergeGapSec = f
	}
	minHits := int(toInt64(body["min_hits"]))
	reencodeH264 := false
	if b, ok := body["reencode_h264"].(bool); ok {
		reencodeH264 = b
	}
	forceReanalyze := false
	if b, ok := body["force_reanalyze"].(bool); ok {
		forceReanalyze = b
	}
	var customRanges []TimeRange
	if rawRanges, ok := body["custom_ranges"]; ok && rawRanges != nil {
		rb, _ := json.Marshal(rawRanges)
		_ = json.Unmarshal(rb, &customRanges)
	}

	paramsJSON, _ := json.Marshal(map[string]any{
		"job_type":             "smart-cut",
		"min_keep_sec":         minKeepSec,
		"silence_threshold_db": silenceDB,
		"silence_min_sec":      silenceMinSec,
		"use_motion":           useMotion,
		"merge_gap_sec":        mergeGapSec,
		"min_hits":             minHits,
		"reencode_h264":        reencodeH264,
		"force_reanalyze":      forceReanalyze,
		"custom_ranges":        customRanges,
	})

	b := make([]byte, 8)
	rand.Read(b)
	jobID := hex.EncodeToString(b)

	_, err = db.Exec(`INSERT INTO video_jobs (id, video_id, state, step, params, created_at)
		VALUES (?, ?, ?, ?, ?, ?)`,
		jobID, videoID, "pending", "等待智能分析与剪辑", string(paramsJSON), time.Now().UnixMilli())
	if err != nil {
		http.Error(w, "insert job: "+err.Error(), 500)
		return
	}

	go runSmartCutJob(db, mediaRoot, jobID, videoID, title, originalPath,
		smartCutOpts{
			MinKeepSec:     int(minKeepSec),
			SilenceDB:      int(silenceDB),
			SilenceMinSec:  int(silenceMinSec),
			UseMotion:      useMotion,
			MergeGapSec:    mergeGapSec,
			MinHits:        minHits,
			ReencodeH264:   reencodeH264,
			ForceReanalyze: forceReanalyze,
			CustomRanges:   customRanges,
		})

	util.WriteJSON(w, 200, map[string]string{"job_id": jobID, "status": "pending"})
}

const maxHighlightClips = 5

func handleHighlights(w http.ResponseWriter, r *http.Request, db *sql.DB, videoID int64, mediaRoot string) {
	if r.Method == http.MethodGet {
		list, err := listHighlightsByVideo(db, videoID, false)
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		util.WriteJSON(w, 200, list)
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", 405)
		return
	}
	var originalPath string
	if err := db.QueryRow("SELECT original_path FROM tennis_videos WHERE id = ?", videoID).Scan(&originalPath); err != nil {
		if err == sql.ErrNoRows {
			http.Error(w, "video not found", 404)
		} else {
			http.Error(w, err.Error(), 500)
		}
		return
	}
	if _, err := os.Stat(originalPath); err != nil {
		http.Error(w, "original file not accessible: "+err.Error(), 400)
		return
	}
	active, err := hasActiveVideoJob(db, videoID)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	if active {
		http.Error(w, "该视频已有剪辑任务正在处理", http.StatusConflict)
		return
	}

	body := map[string]any{}
	raw, _ := io.ReadAll(r.Body)
	_ = json.Unmarshal(raw, &body)
	maxClips := int(toInt64(body["max_clips"]))
	if maxClips <= 0 || maxClips > 10 {
		maxClips = maxHighlightClips
	}
	minHits := int(toInt64(body["min_hits"]))
	forceReanalyze := false
	if b, ok := body["force_reanalyze"].(bool); ok {
		forceReanalyze = b
	}

	paramsJSON, _ := json.Marshal(map[string]any{
		"job_type":        "highlights",
		"max_clips":       maxClips,
		"min_hits":        minHits,
		"force_reanalyze": forceReanalyze,
	})
	b := make([]byte, 8)
	rand.Read(b)
	jobID := hex.EncodeToString(b)
	_, err = db.Exec(`INSERT INTO video_jobs (id, video_id, state, step, params, created_at)
		VALUES (?, ?, ?, ?, ?, ?)`,
		jobID, videoID, "pending", "等待提炼精华高光片段", string(paramsJSON), time.Now().UnixMilli())
	if err != nil {
		http.Error(w, "insert job: "+err.Error(), 500)
		return
	}
	go runHighlightsJob(db, mediaRoot, jobID, videoID, originalPath, maxClips, minHits, forceReanalyze)
	util.WriteJSON(w, 200, map[string]string{"job_id": jobID, "status": "pending"})
}

// ============ 断点续传 ============

// smartcutWorkDir 返回某个视频剪辑任务的稳定工作目录（项目存储下，关机不丢、可跨重启定位）
func smartcutWorkDir(mediaRoot string, videoID int64) string {
	return filepath.Join(filepath.Dir(mediaRoot), "smartcut_work", strconv.FormatInt(videoID, 10))
}

func fileNonEmpty(path string) bool {
	st, err := os.Stat(path)
	return err == nil && st.Size() > 0
}

func saveJSON(path string, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return os.WriteFile(path, b, 0644)
}

// loadJSON 读取 JSON；文件不存在或解析失败返回 error
func loadJSON(path string, v any) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, v)
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer out.Close()
	_, err = io.Copy(out, in)
	return err
}

// parseSmartCutParams 解析 video_jobs.params 里的 JSON 参数
func parseSmartCutParams(paramsJSON string) (minKeepSec, silenceDB, silenceMinSec int, useMotion bool) {
	minKeepSec, silenceDB, silenceMinSec, useMotion = 5, -30, 15, true
	var body map[string]any
	if json.Unmarshal([]byte(paramsJSON), &body) != nil {
		return
	}
	if v := toInt64F(body["min_keep_sec"]); v > 0 {
		minKeepSec = int(v)
	}
	if v := toInt64F(body["silence_threshold_db"]); v != 0 {
		silenceDB = int(v)
	}
	if v := toInt64F(body["silence_min_sec"]); v > 0 {
		silenceMinSec = int(v)
	}
	if body["use_motion"] != nil {
		useMotion, _ = body["use_motion"].(bool)
	}
	return
}

// migrateLegacyTemp 把旧版 %TEMP%\smartcut_{id}_* 里已完成的 audio.pcm 迁到新工作目录（一次性）
func migrateLegacyTemp(videoID int64, workDir string) {
	dst := filepath.Join(workDir, "audio.pcm")
	if fileNonEmpty(dst) {
		return
	}
	matches, _ := filepath.Glob(filepath.Join(os.TempDir(), fmt.Sprintf("smartcut_%d_*", videoID)))
	for _, dir := range matches {
		src := filepath.Join(dir, "audio.pcm")
		if fileNonEmpty(src) {
			if copyFile(src, dst) == nil {
				log.Printf("[smartcut] migrated legacy audio.pcm from %s for video %d", dir, videoID)
			}
			return
		}
	}
}

type smartCutOpts struct {
	MinKeepSec     int         `json:"min_keep_sec"`
	SilenceDB      int         `json:"silence_threshold_db"`
	SilenceMinSec  int         `json:"silence_min_sec"`
	UseMotion      bool        `json:"use_motion"`
	MergeGapSec    float64     `json:"merge_gap_sec"`
	MinHits        int         `json:"min_hits"`
	ReencodeH264   bool        `json:"reencode_h264"`
	ForceReanalyze bool        `json:"force_reanalyze"`
	CustomRanges   []TimeRange `json:"custom_ranges"`
}

func parseSmartCutOpts(paramsJSON string) smartCutOpts {
	minKeep, silenceDB, silenceMin, useMotion := parseSmartCutParams(paramsJSON)
	opts := smartCutOpts{
		MinKeepSec:    minKeep,
		SilenceDB:     silenceDB,
		SilenceMinSec: silenceMin,
		UseMotion:     useMotion,
		MergeGapSec:   3.5,
	}
	var raw smartCutOpts
	if json.Unmarshal([]byte(paramsJSON), &raw) == nil {
		if raw.MergeGapSec > 0 {
			opts.MergeGapSec = raw.MergeGapSec
		}
		if raw.MinHits > 0 {
			opts.MinHits = raw.MinHits
		}
		opts.ReencodeH264 = raw.ReencodeH264
		opts.ForceReanalyze = raw.ForceReanalyze
		if len(raw.CustomRanges) > 0 {
			opts.CustomRanges = raw.CustomRanges
		}
	}
	return opts
}

// ResumePendingJobs 服务启动时恢复所有未完成（processing/pending）的剪辑任务，从断点续跑
func ResumePendingJobs(db *sql.DB, mediaRoot string) {
	rows, err := db.Query(`SELECT id, video_id, params FROM video_jobs
		WHERE state IN ('processing','pending') ORDER BY created_at ASC`)
	if err != nil {
		log.Printf("[smartcut] resume query failed: %v", err)
		return
	}
	defer rows.Close()

	type job struct {
		id      string
		videoID int64
		params  string
	}
	var jobs []job
	for rows.Next() {
		var j job
		if err := rows.Scan(&j.id, &j.videoID, &j.params); err != nil {
			continue
		}
		jobs = append(jobs, j)
	}

	// 同一 video 只恢复最新一个，其余标记 error 避免重复跑
	seen := map[int64]bool{}
	for i := len(jobs) - 1; i >= 0; i-- {
		j := jobs[i]
		if seen[j.videoID] {
			db.Exec("UPDATE video_jobs SET state='error', step='被新任务取代', error='superseded' WHERE id=?", j.id)
			continue
		}
		seen[j.videoID] = true

		var title, originalPath string
		if err := db.QueryRow("SELECT title, original_path FROM tennis_videos WHERE id=?", j.videoID).Scan(&title, &originalPath); err != nil {
			db.Exec("UPDATE video_jobs SET state='error', step='video not found', error=? WHERE id=?", err.Error(), j.id)
			continue
		}
		workDir := smartcutWorkDir(mediaRoot, j.videoID)
		os.MkdirAll(workDir, 0755)
		migrateLegacyTemp(j.videoID, workDir)

		var jobMeta struct {
			JobType        string `json:"job_type"`
			MaxClips       int    `json:"max_clips"`
			MinHits        int    `json:"min_hits"`
			ForceReanalyze bool   `json:"force_reanalyze"`
		}
		_ = json.Unmarshal([]byte(j.params), &jobMeta)
		if jobMeta.JobType == "highlights" {
			if jobMeta.MaxClips <= 0 {
				jobMeta.MaxClips = maxHighlightClips
			}
			log.Printf("[highlights] resuming job %s for video %d", j.id, j.videoID)
			go runHighlightsJob(db, mediaRoot, j.id, j.videoID, originalPath, jobMeta.MaxClips, jobMeta.MinHits, jobMeta.ForceReanalyze)
			continue
		}

		opts := parseSmartCutOpts(j.params)
		log.Printf("[smartcut] resuming job %s for video %d", j.id, j.videoID)
		go runSmartCutJob(db, mediaRoot, j.id, j.videoID, title, originalPath, opts)
	}
}

func runSmartCutJob(db *sql.DB, mediaRoot, jobID string, videoID int64, title, originalPath string, opts smartCutOpts) {
	started := time.Now().UnixMilli()
	db.Exec("UPDATE video_jobs SET state='processing', step='初始化分析引擎...', started_at=? WHERE id=?", started, jobID)

	outPath := filepath.Join(mediaRoot, "videos", strconv.FormatInt(videoID, 10)+"_cut.mp4")
	os.MkdirAll(filepath.Dir(outPath), 0755)

	durMs, err := ffprobeDuration(originalPath)
	if err != nil {
		db.Exec("UPDATE video_jobs SET state='error', step='ffprobe 获取时长失败', error=? WHERE id=?", err.Error(), jobID)
		return
	}
	totalDur := float64(durMs) / 1000.0

	workDir := smartcutWorkDir(mediaRoot, videoID)
	os.MkdirAll(workDir, 0755)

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

	// ========= Step 1~3: 共享声学击球 + 空间分块运动回合分析 =========
	var analysis *VideoAnalysis
	var keepRanges []TimeRange

	if len(opts.CustomRanges) > 0 {
		keepRanges = mergeRanges(opts.CustomRanges)
		db.Exec("UPDATE video_jobs SET step='使用自定义保留区间剪辑...', progress=68 WHERE id=?", jobID)
	} else {
		analysis, err = ensureVideoAnalysis(mediaRoot, videoID, originalPath, totalDur, opts.UseMotion, opts.ForceReanalyze, func(step string, progress int) {
			db.Exec("UPDATE video_jobs SET step=?, progress=? WHERE id=?", step, progress, jobID)
		})
		if err != nil {
			db.Exec("UPDATE video_jobs SET state='error', step='视频声学与运动分析失败', error=? WHERE id=?", err.Error(), jobID)
			return
		}
		keepRanges = buildKeepRangesFromRallies(analysis.Rallies, totalDur, opts.MergeGapSec, float64(opts.MinKeepSec), opts.MinHits)

		// 若声学+运动回合聚类未识别到有效片段，降级到传统静音区间兜底
		if len(keepRanges) == 0 {
			pcmFile := filepath.Join(analysisWorkDir(mediaRoot, videoID), "audio.pcm")
			if fileNonEmpty(pcmFile) {
				if silenceRanges, sErr := analyzeSilence(pcmFile, totalDur, opts.SilenceDB, opts.SilenceMinSec); sErr == nil && len(silenceRanges) > 0 {
					keepRanges = bufferAndFilterKeepRanges(invertRanges(silenceRanges, 0, totalDur), 1.0, float64(opts.MinKeepSec))
				}
			}
		}
	}

	if len(keepRanges) == 0 {
		log.Printf("[smartcut] video=%d no keep ranges, fallback to full copy", videoID)
		keepRanges = []TimeRange{{0, totalDur}}
	}

	// 持久化分析结果（即使后面剪辑失败，前端也能立即看到回合热力图）
	if analysis != nil {
		// 存 DB 时不存全量 raw hits 数组（仅存 rallies 与 timeline_bins），保持 DB 轻量
		dbSummary := *analysis
		dbSummary.Hits = nil
		if ab, err := json.Marshal(dbSummary); err == nil {
			_, _ = db.Exec("UPDATE tennis_videos SET analysis_json=? WHERE id=?", string(ab), videoID)
		}
	}

	// ========= Step 4: 切片 + 合并 =========
	srcCodec := probeVideoCodec(originalPath)
	needReencode := opts.ReencodeH264 || !browserPlayableCodec(srcCodec)
	if needReencode {
		db.Exec("UPDATE video_jobs SET step=?, progress=72 WHERE id=?",
			fmt.Sprintf("精确帧剪辑并输出 H.264（共 %d 段有效回合）...", len(keepRanges)), jobID)
		if err := cutAndConcatH264(originalPath, outPath, keepRanges, workDir, func(done, total int) {
			p := 72 + int(float64(done)/float64(total)*24)
			db.Exec("UPDATE video_jobs SET step=?, progress=? WHERE id=?",
				fmt.Sprintf("精确剪辑有效回合 %d/%d...", done, total), p, jobID)
		}); err != nil {
			db.Exec("UPDATE video_jobs SET state='error', step='切片合并失败', error=? WHERE id=?", err.Error(), jobID)
			return
		}
	} else {
		db.Exec("UPDATE video_jobs SET step=?, progress=76 WHERE id=?",
			fmt.Sprintf("无损高速切片合并（共 %d 段有效回合）...", len(keepRanges)), jobID)
		if err := cutAndConcat(originalPath, outPath, keepRanges, workDir); err != nil {
			db.Exec("UPDATE video_jobs SET state='error', step='切片合并失败', error=? WHERE id=?", err.Error(), jobID)
			return
		}
	}

	// ========= Step 5: 回写 DB =========
	var outSize, outDur int64
	if info, err := os.Stat(outPath); err == nil {
		outSize = info.Size()
	}
	if dur, err := ffprobeDuration(outPath); err == nil {
		outDur = dur
	} else {
		outDur = durMs
	}
	relPath, _ := filepath.Rel(filepath.Dir(mediaRoot), outPath)
	cutRangesJSON, _ := json.Marshal(keepRanges)
	_, err = db.Exec(`UPDATE tennis_videos SET cut_path=?, cut_size=?, cut_duration=?, cut_ranges=? WHERE id=?`,
		filepath.ToSlash(relPath), outSize, outDur, string(cutRangesJSON), videoID)
	if err != nil {
		db.Exec("UPDATE video_jobs SET state='error', step='update video', error=? WHERE id=?", err.Error(), jobID)
		return
	}
	now := time.Now().UnixMilli()
	db.Exec("UPDATE video_jobs SET state='done', step=?, progress=100, finished_at=? WHERE id=?",
		fmt.Sprintf("完成，保留 %d 段有效回合", len(keepRanges)), now, jobID)
	_ = os.RemoveAll(workDir)
}

func cutAndConcatH264(videoPath, outPath string, ranges []TimeRange, tmpDir string, onPiece func(done, total int)) error {
	if len(ranges) == 0 {
		return fmt.Errorf("no ranges to keep")
	}
	piecePaths := make([]string, 0, len(ranges))
	for i, r := range ranges {
		piecePath := filepath.Join(tmpDir, fmt.Sprintf("piece_h264_%03d.mp4", i))
		if err := renderHighlightClip(videoPath, piecePath, r.Start, r.End); err != nil {
			return fmt.Errorf("piece %d failed: %w", i, err)
		}
		piecePaths = append(piecePaths, piecePath)
		if onPiece != nil {
			onPiece(i+1, len(ranges))
		}
	}
	return concatClipsFast(piecePaths, outPath, tmpDir)
}

func highlightsWorkDir(mediaRoot string, videoID int64) string {
	return filepath.Join(filepath.Dir(mediaRoot), "highlights_work", strconv.FormatInt(videoID, 10))
}

func runHighlightsJob(db *sql.DB, mediaRoot, jobID string, videoID int64, originalPath string, maxClips, minHits int, forceReanalyze bool) {
	started := time.Now().UnixMilli()
	db.Exec("UPDATE video_jobs SET state='processing', step='初始化高光提炼引擎...', started_at=? WHERE id=?", started, jobID)

	durMs, err := ffprobeDuration(originalPath)
	if err != nil {
		db.Exec("UPDATE video_jobs SET state='error', step='ffprobe 获取时长失败', error=? WHERE id=?", err.Error(), jobID)
		return
	}
	totalDur := float64(durMs) / 1000.0
	workDir := highlightsWorkDir(mediaRoot, videoID)
	if err := os.MkdirAll(workDir, 0755); err != nil {
		db.Exec("UPDATE video_jobs SET state='error', step='创建工作目录失败', error=? WHERE id=?", err.Error(), jobID)
		return
	}

	// 复用共享的声学击球+运动回合分析（如果之前跑过智能剪辑，这里直接秒过！）
	analysis, err := ensureVideoAnalysis(mediaRoot, videoID, originalPath, totalDur, true, forceReanalyze, func(step string, progress int) {
		db.Exec("UPDATE video_jobs SET step=?, progress=? WHERE id=?", step, progress, jobID)
	})
	if err != nil {
		db.Exec("UPDATE video_jobs SET state='error', step='视频分析失败', error=? WHERE id=?", err.Error(), jobID)
		return
	}
	dbSummary := *analysis
	dbSummary.Hits = nil
	if ab, err := json.Marshal(dbSummary); err == nil {
		_, _ = db.Exec("UPDATE tennis_videos SET analysis_json=? WHERE id=?", string(ab), videoID)
	}

	db.Exec("UPDATE video_jobs SET step='按拍数、节奏与爆发度精选高光回合...', progress=66 WHERE id=?", jobID)
	picked := selectTopHighlights(analysis.Rallies, maxClips, minHits)
	if len(picked) == 0 {
		db.Exec("UPDATE video_jobs SET state='error', step='未识别到合适的精彩回合', error='no highlights found' WHERE id=?", jobID)
		return
	}

	// 清理旧的自动高光（保留用户手动添加的 source='manual' 高光）
	oldRows, _ := db.Query("SELECT id, clip_path, thumb_path FROM tennis_video_highlights WHERE video_id=? AND source='auto'", videoID)
	if oldRows != nil {
		for oldRows.Next() {
			var oid int64
			var cp, tp string
			if oldRows.Scan(&oid, &cp, &tp) == nil {
				if cp != "" {
					_ = os.Remove(resolveCutPath(mediaRoot, cp))
				}
				if tp != "" {
					_ = os.Remove(resolveCutPath(mediaRoot, tp))
				}
				_ = os.RemoveAll(filepath.Join(mediaRoot, "videos", fmt.Sprintf("%d_hl_%d_frames", videoID, oid)))
			}
		}
		oldRows.Close()
	}
	_, _ = db.Exec("DELETE FROM tennis_video_highlights WHERE video_id=? AND source='auto'", videoID)

	// 逐段渲染独立的 H.264 帧精准高光片段 + 封面缩略图
	clipAbsPaths := make([]string, 0, len(picked))
	selectedRanges := make([]TimeRange, 0, len(picked))
	now := time.Now().UnixMilli()

	for i, rl := range picked {
		p := 68 + int(float64(i)/float64(len(picked))*24)
		db.Exec("UPDATE video_jobs SET step=?, progress=? WHERE id=?",
			fmt.Sprintf("精准渲染高光片段 %d/%d（%s）...", i+1, len(picked), rl.Tag), p, jobID)

		hitTimesBytes, _ := json.Marshal(rl.HitTimes)
		hlTitle := fmt.Sprintf("高光 #%d · %s", i+1, rl.Tag)
		res, err := db.Exec(`
			INSERT INTO tennis_video_highlights
			(video_id, rank, title, start_sec, end_sec, duration_sec, score, hit_count, avg_tempo, peak_hit_sec,
			 hit_times_json, shot_type, handedness, source, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'auto', 'right', 'auto', ?, ?)
		`, videoID, i+1, hlTitle, rl.Start, rl.End, rl.Duration, rl.Score, rl.HitCount, rl.AvgTempo, rl.PeakHitSec,
			string(hitTimesBytes), now, now)
		if err != nil {
			log.Printf("[highlights] insert hl %d: %v", i+1, err)
			continue
		}
		hlID, _ := res.LastInsertId()

		clipAbs := filepath.Join(mediaRoot, "videos", fmt.Sprintf("%d_hl_%d.mp4", videoID, hlID))
		thumbAbs := filepath.Join(mediaRoot, "videos", fmt.Sprintf("%d_hl_%d_thumb.jpg", videoID, hlID))
		if err := renderHighlightClip(originalPath, clipAbs, rl.Start, rl.End); err != nil {
			db.Exec("DELETE FROM tennis_video_highlights WHERE id=?", hlID)
			db.Exec("UPDATE video_jobs SET state='error', step='渲染高光片段失败', error=? WHERE id=?", err.Error(), jobID)
			return
		}
		peakLocal := rl.PeakHitSec - rl.Start
		if peakLocal < 0.2 || peakLocal > rl.Duration-0.2 {
			peakLocal = rl.Duration * 0.5
		}
		_ = extractClipThumb(clipAbs, thumbAbs, peakLocal)

		clipRel, _ := filepath.Rel(filepath.Dir(mediaRoot), clipAbs)
		thumbRel, _ := filepath.Rel(filepath.Dir(mediaRoot), thumbAbs)
		_, _ = db.Exec(`UPDATE tennis_video_highlights SET clip_path=?, thumb_path=? WHERE id=?`,
			filepath.ToSlash(clipRel), filepath.ToSlash(thumbRel), hlID)

		clipAbsPaths = append(clipAbsPaths, clipAbs)
		selectedRanges = append(selectedRanges, TimeRange{Start: rl.Start, End: rl.End})
	}

	if len(clipAbsPaths) == 0 {
		db.Exec("UPDATE video_jobs SET state='error', step='未能生成高光片段', error='no clips rendered' WHERE id=?", jobID)
		return
	}

	// 合并全部自动高光为完整集锦合集
	outPath := filepath.Join(mediaRoot, "videos", strconv.FormatInt(videoID, 10)+"_highlights.mp4")
	db.Exec("UPDATE video_jobs SET step='合成完整精华集锦合集...', progress=94 WHERE id=?", jobID)
	if err := concatClipsFast(clipAbsPaths, outPath, workDir); err != nil {
		db.Exec("UPDATE video_jobs SET state='error', step='合成集锦合集失败', error=? WHERE id=?", err.Error(), jobID)
		return
	}

	var outSize, outDur int64
	if info, err := os.Stat(outPath); err == nil {
		outSize = info.Size()
	}
	if dur, err := ffprobeDuration(outPath); err == nil {
		outDur = dur
	}
	var totalHlCount int
	_ = db.QueryRow("SELECT COUNT(*) FROM tennis_video_highlights WHERE video_id=?", videoID).Scan(&totalHlCount)

	relPath, _ := filepath.Rel(filepath.Dir(mediaRoot), outPath)
	rangesJSON, _ := json.Marshal(selectedRanges)
	_, err = db.Exec(`UPDATE tennis_videos SET highlights_path=?, highlights_size=?,
		highlights_duration=?, highlights_count=?, highlights_ranges=? WHERE id=?`,
		filepath.ToSlash(relPath), outSize, outDur, totalHlCount, string(rangesJSON), videoID)
	if err != nil {
		db.Exec("UPDATE video_jobs SET state='error', step='保存集锦信息失败', error=? WHERE id=?", err.Error(), jobID)
		return
	}
	finishNow := time.Now().UnixMilli()
	db.Exec("UPDATE video_jobs SET state='done', step=?, progress=100, finished_at=? WHERE id=?",
		fmt.Sprintf("完成，提炼出 %d 个独立高光片段（支持逐帧动作分析）", len(clipAbsPaths)), finishNow, jobID)
	_ = os.RemoveAll(workDir)
}

func selectHighlightRanges(pointRanges, silenceRanges, stillRanges []TimeRange, totalDur float64) []TimeRange {
	type candidate struct {
		r     TimeRange
		score float64
		dur   float64
	}
	var candidates []candidate
	for _, point := range pointRanges {
		r := TimeRange{Start: math.Max(0, point.Start-2), End: math.Min(totalDur, point.End+2)}
		dur := r.End - r.Start
		if dur < 4 || dur > 120 {
			continue
		}
		activeRatio := 1 - highlightOverlapDuration(stillRanges, r)/dur
		audibleRatio := 1 - highlightOverlapDuration(silenceRanges, r)/dur
		durationScore := math.Min(dur, 60) / 60
		score := activeRatio*0.5 + audibleRatio*0.3 + durationScore*0.2
		candidates = append(candidates, candidate{r: r, score: score, dur: dur})
	}
	sort.SliceStable(candidates, func(i, j int) bool {
		if candidates[i].score == candidates[j].score {
			return candidates[i].dur > candidates[j].dur
		}
		return candidates[i].score > candidates[j].score
	})
	if len(candidates) > maxHighlightClips {
		candidates = candidates[:maxHighlightClips]
	}
	selected := make([]TimeRange, 0, len(candidates))
	for _, c := range candidates {
		selected = append(selected, c.r)
	}
	sort.Slice(selected, func(i, j int) bool { return selected[i].Start < selected[j].Start })
	return selected
}

func highlightOverlapDuration(ranges []TimeRange, target TimeRange) float64 {
	var total float64
	for _, r := range ranges {
		start := math.Max(r.Start, target.Start)
		end := math.Min(r.End, target.End)
		if end > start {
			total += end - start
		}
	}
	return total
}

// ============ 音频提取与分析 ============

// extractPCM 从视频提取 16kHz 单声道 16-bit little-endian PCM raw
func extractPCM(videoPath, outPath string, durSec float64, onProg func(float64)) error {
	return runFFmpegProgress([]string{
		"-y", "-i", videoPath,
		"-vn", "-ac", "1", "-ar", "16000", "-f", "s16le",
		"-acodec", "pcm_s16le",
		outPath,
	}, durSec, onProg)
}

// runFFmpegProgress 运行 ffmpeg，按输出时间回调进度（0~1），参数最后一项必须是输出文件
func runFFmpegProgress(args []string, durSec float64, onProg func(float64)) error {
	if len(args) == 0 {
		return fmt.Errorf("ffmpeg 参数为空")
	}
	out := args[len(args)-1]
	full := append([]string{}, args[:len(args)-1]...)
	full = append(full, "-progress", "pipe:1", "-nostats", out)

	cmd := exec.Command(ffmpegPath, full...)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		return err
	}
	sc := bufio.NewScanner(stdout)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if onProg == nil || durSec <= 0 || !strings.HasPrefix(line, "out_time=") {
			continue
		}
		var h, m int
		var s float64
		if _, err := fmt.Sscanf(strings.TrimPrefix(line, "out_time="), "%d:%d:%f", &h, &m, &s); err != nil {
			continue
		}
		p := (float64(h*3600+m*60) + s) / durSec
		if p > 1 {
			p = 1
		}
		onProg(p)
	}
	if err := cmd.Wait(); err != nil {
		msg := stderr.String()
		if len(msg) > 400 {
			msg = msg[len(msg)-400:]
		}
		return fmt.Errorf("ffmpeg: %v\n%s", err, msg)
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
	const winBytes = winSize * 2                 // 2 bytes/sample (int16)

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
func analyzeMotion(videoPath, tmpDir string, totalDur float64, onProg func(float64)) ([]TimeRange, error) {
	const fps = 2.0
	const w, h = 160, 90
	frameFile := filepath.Join(tmpDir, "frames.y")

	// ffmpeg: 抽灰度 Y 平面
	err := runFFmpegProgress([]string{
		"-y", "-i", videoPath,
		"-vf", fmt.Sprintf("fps=%f,scale=%d:%d,format=gray", fps, w, h),
		"-pix_fmt", "gray",
		"-f", "rawvideo",
		frameFile,
	}, totalDur, onProg)
	if err != nil {
		return nil, err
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
