package cinema

import (
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

// handleStream 提供本地电影与剧集的流式播放接口：
//   - GET /api/cinema/stream?type=movie&id=1&mode=direct   （原生 Range 直连，极速拖拽零 CPU）
//   - GET /api/cinema/stream?type=movie&id=1&mode=transcode&start=120 （FFmpeg 实时转码/封装为 fragmented MP4）
func (s *service) handleStream(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	kind := strings.TrimSpace(r.URL.Query().Get("type"))
	if kind == "" {
		kind = "movie"
	}
	id, err := strconv.ParseInt(strings.TrimSpace(r.URL.Query().Get("id")), 10, 64)
	if err != nil || id <= 0 {
		http.Error(w, "invalid id", http.StatusBadRequest)
		return
	}

	var filePath, vCodec, aCodec string
	if kind == "episode" {
		err = s.db.QueryRow(`SELECT file_path, video_codec, audio_codec FROM cinema_episodes WHERE id = ?`, id).
			Scan(&filePath, &vCodec, &aCodec)
	} else {
		err = s.db.QueryRow(`SELECT file_path, video_codec, audio_codec FROM cinema_items WHERE id = ?`, id).
			Scan(&filePath, &vCodec, &aCodec)
	}
	if err != nil || filePath == "" {
		http.NotFound(w, r)
		return
	}

	fi, err := os.Stat(filePath)
	if err != nil || fi.IsDir() {
		http.Error(w, "media file not found on disk", http.StatusNotFound)
		return
	}

	mode := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("mode")))
	if mode == "" {
		mode = recommendPlayMode(filePath, vCodec, aCodec)
	}

	if mode == "direct" {
		s.serveDirectFile(w, r, filePath, fi)
		return
	}

	startSec, _ := strconv.ParseFloat(strings.TrimSpace(r.URL.Query().Get("start")), 64)
	if startSec < 0 {
		startSec = 0
	}
	s.serveFFmpegTranscode(w, r, filePath, vCodec, startSec)
}

func (s *service) serveDirectFile(w http.ResponseWriter, r *http.Request, filePath string, fi os.FileInfo) {
	f, err := os.Open(filePath)
	if err != nil {
		http.Error(w, "open file failed", http.StatusInternalServerError)
		return
	}
	defer f.Close()

	ext := strings.ToLower(filepath.Ext(filePath))
	switch ext {
	case ".mp4", ".m4v":
		w.Header().Set("Content-Type", "video/mp4")
	case ".webm":
		w.Header().Set("Content-Type", "video/webm")
	case ".mkv":
		w.Header().Set("Content-Type", "video/x-matroska")
	}
	w.Header().Set("Accept-Ranges", "bytes")
	http.ServeContent(w, r, filepath.Base(filePath), fi.ModTime(), f)
}

func (s *service) serveFFmpegTranscode(w http.ResponseWriter, r *http.Request, filePath, vCodec string, startSec float64) {
	cfg := s.loadSettings()
	ffExe := detectExecutable(cfg.FfmpegPath, s.defaultFF)
	if ffExe == "" {
		http.Error(w, "未找到 ffmpeg，无法转码播放此格式", http.StatusServiceUnavailable)
		return
	}

	args := []string{"-hide_banner", "-loglevel", "error"}
	if startSec > 0.5 {
		args = append(args, "-ss", fmt.Sprintf("%.2f", startSec))
	}
	args = append(args, "-i", filePath)
	// 只选第一路视频 + 第一路音频，避免外挂/异常流导致封装失败
	args = append(args, "-map", "0:v:0", "-map", "0:a:0?")

	vc := strings.ToLower(strings.TrimSpace(vCodec))
	ext := strings.ToLower(filepath.Ext(filePath))
	// H.264 的 MKV/MP4 直接视频流 copy + 仅转码音频为 AAC，画质无损且极低 CPU
	if (vc == "h264" || vc == "avc") && ext != ".rmvb" && ext != ".avi" {
		args = append(args, "-c:v", "copy")
	} else {
		args = append(args,
			"-c:v", "libx264",
			"-preset", "veryfast",
			"-crf", "22",
			"-pix_fmt", "yuv420p",
		)
	}
	args = append(args,
		"-c:a", "aac",
		"-ac", "2",
		"-b:a", "192k",
		"-movflags", "frag_keyframe+empty_moov+default_base_moof",
		"-f", "mp4",
		"pipe:1",
	)

	cmd := exec.CommandContext(r.Context(), ffExe, args...)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		http.Error(w, "ffmpeg pipe failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if err := cmd.Start(); err != nil {
		http.Error(w, "ffmpeg start failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	defer func() {
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		_ = cmd.Wait()
	}()

	w.Header().Set("Content-Type", "video/mp4")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)

	_, _ = io.Copy(w, stdout)
}
