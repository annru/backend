package topic

import (
	"context"
	"encoding/json"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// AudioMeta 保存音频文件的真实编码、码率、采样率、位深与时长信息。
type AudioMeta struct {
	Codec       string `json:"codec"`        // flac / pcm_s16le / mp3 / aac ...
	SampleRate  int    `json:"sample_rate"`  // Hz，例如 44100, 48000, 96000
	BitDepth    int    `json:"bit_depth"`    // bit，例如 16, 24（有损格式为 0）
	BitrateKbps int    `json:"bitrate_kbps"` // kbps，例如 320, 853, 1411
	DurationSec int    `json:"duration_sec"` // 秒
	Channels    int    `json:"channels"`     // 声道数，例如 2
	Lossless    bool   `json:"lossless"`     // 是否无损编码
}

func resolveFfprobePath(configured string) string {
	if p := strings.TrimSpace(configured); p != "" {
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	if cwd, err := os.Getwd(); err == nil {
		cand := filepath.Join(cwd, "tools", "ffmpeg", "bin", "ffprobe.exe")
		if _, err := os.Stat(cand); err == nil {
			return cand
		}
	}
	if p, err := exec.LookPath("ffprobe"); err == nil {
		return p
	}
	return ""
}

func isLosslessCodec(codec string) bool {
	c := strings.ToLower(strings.TrimSpace(codec))
	if strings.HasPrefix(c, "pcm_") {
		return true
	}
	switch c {
	case "flac", "alac", "wavpack", "ape", "tta", "mlp", "truehd", "dsd_lsbf", "dsd_msbf", "dsd_lsbf_planar", "dsd_msbf_planar":
		return true
	}
	return false
}

// probeAudioMeta 调用 ffprobe 提取音频真实采样率、位深、码率与时长。
func probeAudioMeta(ffprobePath, filePath string) *AudioMeta {
	bin := resolveFfprobePath(ffprobePath)
	if bin == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, bin,
		"-v", "error",
		"-select_streams", "a:0",
		"-show_entries", "stream=codec_name,sample_rate,bits_per_raw_sample,bits_per_sample,bit_rate,channels:format=bit_rate,duration",
		"-of", "json",
		filePath,
	)
	out, err := cmd.Output()
	if err != nil || len(out) == 0 {
		return nil
	}

	var parsed struct {
		Streams []struct {
			CodecName        string `json:"codec_name"`
			SampleRate       string `json:"sample_rate"`
			Channels         int    `json:"channels"`
			BitsPerSample    int    `json:"bits_per_sample"`
			BitsPerRawSample string `json:"bits_per_raw_sample"`
			BitRate          string `json:"bit_rate"`
		} `json:"streams"`
		Format struct {
			Duration string `json:"duration"`
			BitRate  string `json:"bit_rate"`
		} `json:"format"`
	}
	if err := json.Unmarshal(out, &parsed); err != nil || len(parsed.Streams) == 0 {
		return nil
	}

	st := parsed.Streams[0]
	sr, _ := strconv.Atoi(strings.TrimSpace(st.SampleRate))
	bitDepth, _ := strconv.Atoi(strings.TrimSpace(st.BitsPerRawSample))
	if bitDepth <= 0 {
		bitDepth = st.BitsPerSample
	}
	brBps, _ := strconv.ParseInt(strings.TrimSpace(st.BitRate), 10, 64)
	if brBps <= 0 {
		brBps, _ = strconv.ParseInt(strings.TrimSpace(parsed.Format.BitRate), 10, 64)
	}
	brKbps := 0
	if brBps > 0 {
		brKbps = int(math.Round(float64(brBps) / 1000.0))
	}
	durFloat, _ := strconv.ParseFloat(strings.TrimSpace(parsed.Format.Duration), 64)
	durSec := 0
	if durFloat > 0 {
		durSec = int(math.Round(durFloat))
	}

	if sr == 0 && brKbps == 0 && bitDepth == 0 && durSec == 0 {
		return nil
	}
	return &AudioMeta{
		Codec:       strings.ToLower(strings.TrimSpace(st.CodecName)),
		SampleRate:  sr,
		BitDepth:    bitDepth,
		BitrateKbps: brKbps,
		DurationSec: durSec,
		Channels:    st.Channels,
		Lossless:    isLosslessCodec(st.CodecName),
	}
}
