package tennis

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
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

// AIConfig 复用主程序 OpenAI 兼容多模态模型配置，用于网球高光动作深度教练点评。
type AIConfig struct {
	BaseURL        string
	APIKey         string
	Model          string
	TimeoutSeconds int
}

func (c AIConfig) Enabled() bool {
	return strings.TrimSpace(c.BaseURL) != "" && strings.TrimSpace(c.Model) != ""
}

var (
	tennisAIMu  sync.RWMutex
	tennisAICfg AIConfig
)

// SetAIConfig 注入 AI 多模态配置（由 main.go 启动时调用）。
func SetAIConfig(cfg AIConfig) {
	tennisAIMu.Lock()
	tennisAICfg = cfg
	tennisAIMu.Unlock()
}

func getAIConfig() AIConfig {
	tennisAIMu.RLock()
	defer tennisAIMu.RUnlock()
	return tennisAICfg
}

// ============ 网球声学击球 + 自适应运动回合分析引擎 ============

// HitEvent 一次网球击球声瞬态事件
type HitEvent struct {
	Time     float64 `json:"time"`
	Strength float64 `json:"strength"` // 归一化强度 (0~100)
	SNR      float64 `json:"snr"`      // 信噪比倍数
}

// MotionPoint 每秒运动强度采样
type MotionPoint struct {
	Time  float64 `json:"t"`
	Score float64 `json:"s"` // 局部活跃块帧差均值
}

// TimelineBin 用于前端时间轴热力图渲染的聚合桶
type TimelineBin struct {
	Start  float64 `json:"s"`
	End    float64 `json:"e"`
	Audio  float64 `json:"a"` // 0~1
	Motion float64 `json:"m"` // 0~1
	Hits   int     `json:"h"`
	Active bool    `json:"act"`
}

// RallySegment 识别出的单个有效网球回合
type RallySegment struct {
	Index      int       `json:"index"`
	Start      float64   `json:"start"`
	End        float64   `json:"end"`
	Duration   float64   `json:"duration"`
	HitCount   int       `json:"hit_count"`
	HitTimes   []float64 `json:"hit_times"`
	AvgTempo   float64   `json:"avg_tempo"`
	PeakHitSec float64   `json:"peak_hit_sec"`
	PeakEnergy float64   `json:"peak_energy"`
	MotionAvg  float64   `json:"motion_avg"`
	Score      float64   `json:"score"`
	Tag        string    `json:"tag"`
}

// VideoAnalysis 单个视频的完整声学+运动分析结果（缓存复用）
type VideoAnalysis struct {
	Version        int            `json:"version"`
	DurationSec    float64        `json:"duration_sec"`
	NoiseFloorDB   float64        `json:"noise_floor_db"`
	MotionBaseline float64        `json:"motion_baseline"`
	TotalHits      int            `json:"total_hits"`
	TotalRallies   int            `json:"total_rallies"`
	ActiveRatio    float64        `json:"active_ratio"`
	Hits           []HitEvent     `json:"hits,omitempty"`
	Rallies        []RallySegment `json:"rallies"`
	TimelineBins   []TimelineBin  `json:"timeline_bins"`
}

// HighlightRecord 高光片段实体（对应 tennis_video_highlights 表）
type HighlightRecord struct {
	ID             int64     `json:"id"`
	VideoID        int64     `json:"video_id"`
	Rank           int       `json:"rank"`
	Title          string    `json:"title"`
	StartSec       float64   `json:"start_sec"`
	EndSec         float64   `json:"end_sec"`
	DurationSec    float64   `json:"duration_sec"`
	Score          float64   `json:"score"`
	HitCount       int       `json:"hit_count"`
	AvgTempo       float64   `json:"avg_tempo"`
	PeakHitSec     float64   `json:"peak_hit_sec"`
	HitTimes       []float64 `json:"hit_times"`
	ClipPath       string    `json:"clip_path"`
	ClipAbsPath    string    `json:"clip_abs_path,omitempty"`
	ThumbPath      string    `json:"thumb_path"`
	ShotType       string    `json:"shot_type"`
	Handedness     string    `json:"handedness"`
	Source         string    `json:"source"`
	HasPose        bool      `json:"has_pose"`
	HasMetrics     bool      `json:"has_metrics"`
	HasAIAnalysis  bool      `json:"has_ai_analysis"`
	AIModel        string    `json:"ai_model"`
	PoseDataJSON   string    `json:"pose_data_json,omitempty"`
	MetricsJSON    string    `json:"metrics_json,omitempty"`
	AIAnalysisJSON string    `json:"ai_analysis_json,omitempty"`
	CreatedAt      int64     `json:"created_at"`
	UpdatedAt      int64     `json:"updated_at"`
}

const currentAnalysisVersion = 2

// analysisWorkDir 共享分析缓存目录：智能剪辑和高光提取复用同一份 audio.pcm / motion / analysis.json
func analysisWorkDir(mediaRoot string, videoID int64) string {
	return filepath.Join(filepath.Dir(mediaRoot), "analysis_work", strconv.FormatInt(videoID, 10))
}

// ensureVideoAnalysis 提取/复用声学击球与自适应运动特征，返回完整的网球回合分析结果。
func ensureVideoAnalysis(
	mediaRoot string,
	videoID int64,
	originalPath string,
	totalDur float64,
	useMotion bool,
	forceReanalyze bool,
	onStep func(step string, progress int),
) (*VideoAnalysis, error) {
	workDir := analysisWorkDir(mediaRoot, videoID)
	if err := os.MkdirAll(workDir, 0o755); err != nil {
		return nil, err
	}

	cachePath := filepath.Join(workDir, "analysis_v2.json")
	if !forceReanalyze {
		var cached VideoAnalysis
		if loadJSON(cachePath, &cached) == nil && cached.Version == currentAnalysisVersion && cached.DurationSec > 0 {
			if onStep != nil {
				onStep("复用已有声学与运动分析缓存...", 55)
			}
			return &cached, nil
		}
	}

	// Step 1: 提取 16kHz 单声道 PCM（如已存在则复用）
	pcmFile := filepath.Join(workDir, "audio.pcm")
	if !fileNonEmpty(pcmFile) {
		// 兼容旧版 smartcut_work / highlights_work 缓存
		for _, legacy := range []string{
			filepath.Join(smartcutWorkDir(mediaRoot, videoID), "audio.pcm"),
			filepath.Join(highlightsWorkDir(mediaRoot, videoID), "audio.pcm"),
		} {
			if fileNonEmpty(legacy) && copyFile(legacy, pcmFile) == nil {
				break
			}
		}
	}
	if !fileNonEmpty(pcmFile) {
		if onStep != nil {
			onStep("提取视频音轨用于击球声识别...", 10)
		}
		if err := extractPCM(originalPath, pcmFile, totalDur, func(p float64) {
			if onStep != nil {
				onStep(fmt.Sprintf("提取音轨 %d%%", int(p*100)), 10+int(p*15))
			}
		}); err != nil {
			// 无音轨视频降级为纯视觉运动分析
			log.Printf("[tennis-analysis] video=%d extractPCM failed (fallback motion-only): %v", videoID, err)
		}
	}

	// Step 2: 声学击球瞬态峰值检测（20ms 窗口 + 高频瞬态差分能量 + 自适应底噪）
	if onStep != nil {
		onStep("识别网球击球声与回合节奏...", 28)
	}
	hits, audio1s, noiseFloorDB := detectTennisHits(pcmFile, totalDur)

	// Step 3: 空间分块自适应运动检测（2fps 160x90，取 Top-3 活跃块，放大球员跑动/挥拍信号）
	var motionSeries []MotionPoint
	var motionBaseline float64
	if useMotion {
		motionCache := filepath.Join(workDir, "motion_v2.json")
		type motionCached struct {
			Baseline float64       `json:"baseline"`
			Series   []MotionPoint `json:"series"`
		}
		var mc motionCached
		if !forceReanalyze && loadJSON(motionCache, &mc) == nil && len(mc.Series) > 0 {
			motionSeries = mc.Series
			motionBaseline = mc.Baseline
			if onStep != nil {
				onStep("复用画面运动分析缓存...", 55)
			}
		} else {
			if onStep != nil {
				onStep("抽帧分析球员运动轨迹...", 34)
			}
			var err error
			motionSeries, motionBaseline, err = analyzeTennisMotion(originalPath, workDir, totalDur, func(p float64) {
				if onStep != nil {
					onStep(fmt.Sprintf("分析球员画面运动 %d%%", int(p*100)), 34+int(p*24))
				}
			})
			if err != nil {
				log.Printf("[tennis-analysis] video=%d motion analysis failed: %v", videoID, err)
			} else {
				_ = saveJSON(motionCache, motionCached{Baseline: motionBaseline, Series: motionSeries})
			}
		}
	}

	if onStep != nil {
		onStep("聚类有效回合与精彩度评分...", 62)
	}
	rallies := clusterTennisRallies(hits, motionSeries, motionBaseline, totalDur, 4.5)
	bins := buildTimelineBins(totalDur, audio1s, motionSeries, motionBaseline, hits, rallies, 120)

	var activeDur float64
	for _, rl := range rallies {
		activeDur += rl.Duration
	}
	activeRatio := 0.0
	if totalDur > 0 {
		activeRatio = math.Min(1.0, activeDur/totalDur)
	}

	res := &VideoAnalysis{
		Version:        currentAnalysisVersion,
		DurationSec:    round2(totalDur),
		NoiseFloorDB:   round2(noiseFloorDB),
		MotionBaseline: round2(motionBaseline),
		TotalHits:      len(hits),
		TotalRallies:   len(rallies),
		ActiveRatio:    round2(activeRatio),
		Hits:           hits,
		Rallies:        rallies,
		TimelineBins:   bins,
	}
	_ = saveJSON(cachePath, res)
	// 分析缓存已落盘为轻量 JSON，立即清理大体积临时裸文件（audio.pcm / frames_v2.y，每条视频立省 ~200MB）
	_ = os.Remove(pcmFile)
	_ = os.Remove(filepath.Join(workDir, "frames_v2.y"))
	return res, nil
}

// detectTennisHits 从 16kHz 16-bit mono PCM 中识别网球击球瞬态事件。
// 使用一阶差分高频能量（有效抑制低频风噪与远处环境声）+ 全局/局部自适应底噪。
func detectTennisHits(pcmPath string, totalDur float64) (hits []HitEvent, audio1s []float64, noiseFloorDB float64) {
	noiseFloorDB = -45
	f, err := os.Open(pcmPath)
	if err != nil {
		return nil, nil, noiseFloorDB
	}
	defer f.Close()

	const sampleRate = 16000
	const winMs = 20
	const winSamples = sampleRate * winMs / 1000 // 320
	const winBytes = winSamples * 2

	type frameFeat struct {
		t   float64
		rms float64
		hf  float64
	}
	var feats []frameFeat
	buf := make([]byte, winBytes)
	var prevSample float64

	for idx := 0; ; idx++ {
		n, err := io.ReadFull(f, buf)
		if n < winBytes {
			break
		}
		if err != nil && err != io.ErrUnexpectedEOF {
			break
		}
		var sumSq, sumHF float64
		for i := 0; i < winSamples; i++ {
			s := float64(int16(binary.LittleEndian.Uint16(buf[i*2:i*2+2]))) / 32768.0
			sumSq += s * s
			d := s - prevSample
			sumHF += d * d
			prevSample = s
		}
		rms := math.Sqrt(sumSq / float64(winSamples))
		hf := math.Sqrt(sumHF / float64(winSamples))
		feats = append(feats, frameFeat{
			t:   float64(idx) * float64(winMs) / 1000.0,
			rms: rms,
			hf:  hf,
		})
	}
	if len(feats) == 0 {
		return nil, nil, noiseFloorDB
	}

	// 计算全局自适应底噪（25分位数）
	rmsVals := make([]float64, len(feats))
	hfVals := make([]float64, len(feats))
	for i, ft := range feats {
		rmsVals[i] = ft.rms
		hfVals[i] = ft.hf
	}
	globalRmsFloor := percentile(rmsVals, 0.25)
	globalHFFloor := percentile(hfVals, 0.25)
	globalHF95 := percentile(hfVals, 0.95)
	if globalRmsFloor > 1e-6 {
		noiseFloorDB = 20 * math.Log10(globalRmsFloor)
	}
	if globalHFFloor < 0.0012 {
		globalHFFloor = 0.0012
	}
	if globalRmsFloor < 0.0015 {
		globalRmsFloor = 0.0015
	}

	// 1秒聚合音频活跃度（给时间轴热力图用）
	secCount := int(math.Ceil(totalDur))
	if secCount < 1 {
		secCount = len(feats)/50 + 1
	}
	audio1s = make([]float64, secCount)
	for _, ft := range feats {
		sec := int(ft.t)
		if sec >= 0 && sec < len(audio1s) && ft.hf > audio1s[sec] {
			audio1s[sec] = ft.hf
		}
	}

	// 滑动窗口局部背景（±2.0秒 = ±100 帧）用前缀和 O(N) 计算
	prefixHF := make([]float64, len(feats)+1)
	for i, ft := range feats {
		prefixHF[i+1] = prefixHF[i] + ft.hf
	}
	const halfLocal = 100 // 2.0s

	// 候选峰值
	type cand struct {
		idx int
		t   float64
		hf  float64
		snr float64
	}
	var cands []cand
	for i, ft := range feats {
		lo := i - halfLocal
		if lo < 0 {
			lo = 0
		}
		hi := i + halfLocal + 1
		if hi > len(feats) {
			hi = len(feats)
		}
		localMean := (prefixHF[hi] - prefixHF[lo]) / float64(hi-lo)
		thr := math.Max(globalHFFloor*3.2, localMean*2.35)
		if ft.hf > thr && ft.hf > 0.0045 && ft.rms > globalRmsFloor*1.6 {
			// 确认是局部极大值（±3帧 = ±60ms）
			isPeak := true
			for k := i - 3; k <= i+3; k++ {
				if k >= 0 && k < len(feats) && feats[k].hf > ft.hf {
					isPeak = false
					break
				}
			}
			if isPeak {
				snr := ft.hf / math.Max(localMean, globalHFFloor)
				cands = append(cands, cand{idx: i, t: ft.t, hf: ft.hf, snr: snr})
			}
		}
	}

	// 抑制间隔：0.32 秒内只保留最强峰值（正常网球回合击球间隔 >= 0.4s）
	const minGap = 0.32
	for _, c := range cands {
		strength := 100.0
		if globalHF95 > globalHFFloor {
			strength = math.Min(100, math.Max(15, (c.hf-globalHFFloor)/(globalHF95*2.2-globalHFFloor)*100))
		}
		ev := HitEvent{
			Time:     round2(c.t),
			Strength: round2(strength),
			SNR:      round2(c.snr),
		}
		if len(hits) > 0 && ev.Time-hits[len(hits)-1].Time < minGap {
			if ev.Strength > hits[len(hits)-1].Strength {
				hits[len(hits)-1] = ev
			}
			continue
		}
		hits = append(hits, ev)
	}
	return hits, audio1s, noiseFloorDB
}

// analyzeTennisMotion 空间分块运动检测：将 160x90 画面划分为 4x3 网格，
// 取最活跃的 Top-3 区块的平均帧差，大幅放大网球场中远景球员跑动与挥拍的信噪比。
func analyzeTennisMotion(videoPath, workDir string, totalDur float64, onProg func(float64)) ([]MotionPoint, float64, error) {
	const fps = 2.0
	const w, h = 160, 90
	const gridX, gridY = 4, 3
	cellW, cellH := w/gridX, h/gridY

	frameFile := filepath.Join(workDir, "frames_v2.y")
	if !fileNonEmpty(frameFile) {
		err := runFFmpegProgress([]string{
			"-y", "-i", videoPath,
			"-vf", fmt.Sprintf("fps=%f,scale=%d:%d,format=gray", fps, w, h),
			"-pix_fmt", "gray",
			"-f", "rawvideo",
			frameFile,
		}, totalDur, onProg)
		if err != nil {
			return nil, 0, err
		}
	}

	f, err := os.Open(frameFile)
	if err != nil {
		return nil, 0, err
	}
	defer f.Close()

	frameBytes := w * h
	frame := make([]byte, frameBytes)
	prev := make([]byte, frameBytes)
	hasPrev := false

	var points []MotionPoint
	var scores []float64
	cellDiffs := make([]float64, gridX*gridY)
	cellPixels := float64(cellW * cellH)

	for idx := 0; ; idx++ {
		n, err := io.ReadFull(f, frame)
		if n < frameBytes {
			break
		}
		if err != nil && err != io.ErrUnexpectedEOF {
			break
		}
		t := float64(idx) / fps
		if !hasPrev {
			copy(prev, frame)
			hasPrev = true
			points = append(points, MotionPoint{Time: round2(t), Score: 0})
			continue
		}
		for i := range cellDiffs {
			cellDiffs[i] = 0
		}
		for y := 0; y < h; y++ {
			gy := y / cellH
			if gy >= gridY {
				gy = gridY - 1
			}
			rowOff := y * w
			for x := 0; x < w; x++ {
				gx := x / cellW
				if gx >= gridX {
					gx = gridX - 1
				}
				d := int(frame[rowOff+x]) - int(prev[rowOff+x])
				if d < 0 {
					d = -d
				}
				cellDiffs[gy*gridX+gx] += float64(d)
			}
		}
		for i := range cellDiffs {
			cellDiffs[i] /= cellPixels
		}
		sort.Float64s(cellDiffs)
		// 取 Top-3 最活跃区块的均值（剔除最高 1 块极端闪烁的干扰，取倒数第 2~4 块均值更稳）
		topScore := (cellDiffs[len(cellDiffs)-1] + cellDiffs[len(cellDiffs)-2] + cellDiffs[len(cellDiffs)-3]) / 3.0
		points = append(points, MotionPoint{Time: round2(t), Score: round2(topScore)})
		scores = append(scores, topScore)
		copy(prev, frame)
	}
	_ = os.Remove(frameFile) // 分析完立即清理原始 raw 帧，节省磁盘

	baseline := percentile(scores, 0.25)
	if baseline < 1.5 {
		baseline = 1.5
	}
	return points, baseline, nil
}

// clusterTennisRallies 将击球事件与画面运动融合聚类为完整的网球回合，并计算综合精彩度分数。
func clusterTennisRallies(hits []HitEvent, motion []MotionPoint, motionBaseline, totalDur, maxGapSec float64) []RallySegment {
	if maxGapSec <= 0 {
		maxGapSec = 4.5
	}
	motionAt := func(s, e float64) float64 {
		if len(motion) == 0 {
			return motionBaseline * 1.5
		}
		var sum float64
		var cnt int
		for _, p := range motion {
			if p.Time >= s && p.Time <= e {
				sum += p.Score
				cnt++
			}
		}
		if cnt == 0 {
			return motionBaseline
		}
		return sum / float64(cnt)
	}

	var rallies []RallySegment

	// 路径 A：基于击球瞬态聚类（最精准匹配网球拍数与节奏）
	if len(hits) >= 2 {
		type cluster struct {
			events []HitEvent
		}
		var clusters []cluster
		cur := cluster{events: []HitEvent{hits[0]}}
		for i := 1; i < len(hits); i++ {
			if hits[i].Time-hits[i-1].Time <= maxGapSec {
				cur.events = append(cur.events, hits[i])
			} else {
				clusters = append(clusters, cur)
				cur = cluster{events: []HitEvent{hits[i]}}
			}
		}
		clusters = append(clusters, cur)

		for _, cl := range clusters {
			firstT := cl.events[0].Time
			lastT := cl.events[len(cl.events)-1].Time
			mAvg := motionAt(math.Max(0, firstT-1.5), math.Min(totalDur, lastT+1.5))

			// 过滤明显孤立杂音（仅 1 次敲击且运动低于基线 1.25 倍）
			if len(cl.events) == 1 && len(motion) > 0 && mAvg < motionBaseline*1.35 {
				continue
			}

			// 回合前后留出准备与随挥缓冲
			padBefore := 2.0
			padAfter := 1.8
			if len(cl.events) == 1 {
				padBefore = 1.6
				padAfter = 1.6
			}
			start := math.Max(0, firstT-padBefore)
			end := math.Min(totalDur, lastT+padAfter)
			dur := end - start
			if dur < 2.5 {
				continue
			}

			hitTimes := make([]float64, 0, len(cl.events))
			peakSec := firstT
			peakEnergy := 0.0
			for _, ev := range cl.events {
				hitTimes = append(hitTimes, ev.Time)
				if ev.Strength > peakEnergy {
					peakEnergy = ev.Strength
					peakSec = ev.Time
				}
			}

			activeSpan := math.Max(1.0, lastT-firstT)
			tempo := float64(len(cl.events)) / activeSpan
			if len(cl.events) == 1 {
				tempo = 0.5
			}

			score, tag := scoreRally(len(cl.events), dur, tempo, peakEnergy, mAvg, motionBaseline)
			rallies = append(rallies, RallySegment{
				Start:      round2(start),
				End:        round2(end),
				Duration:   round2(dur),
				HitCount:   len(cl.events),
				HitTimes:   hitTimes,
				AvgTempo:   round2(tempo),
				PeakHitSec: round2(peakSec),
				PeakEnergy: round2(peakEnergy),
				MotionAvg:  round2(mAvg),
				Score:      round2(score),
				Tag:        tag,
			})
		}
	}

	// 路径 B：补充高运动但漏检击球声的回合（如静音录像、风大、远处发球）
	if len(motion) > 0 && (len(rallies) == 0 || len(hits) < 4) {
		activeThr := math.Max(motionBaseline*1.85, 4.0)
		var inAct bool
		var actStart float64
		for i, p := range motion {
			if p.Score >= activeThr && !inAct {
				actStart = p.Time
				inAct = true
			} else if (p.Score < activeThr || i == len(motion)-1) && inAct {
				actEnd := p.Time
				inAct = false
				if actEnd-actStart >= 3.0 {
					s := math.Max(0, actStart-1.5)
					e := math.Min(totalDur, actEnd+1.5)
					// 避免与已有声学回合重叠
					overlapped := false
					for _, rl := range rallies {
						if math.Min(rl.End, e) > math.Max(rl.Start, s) {
							overlapped = true
							break
						}
					}
					if !overlapped {
						mAvg := motionAt(s, e)
						peakT := (s + e) / 2
						peakM := 0.0
						for _, mp := range motion {
							if mp.Time >= s && mp.Time <= e && mp.Score > peakM {
								peakM = mp.Score
								peakT = mp.Time
							}
						}
						dur := e - s
						score, tag := scoreRally(2, dur, 0.7, 55, mAvg, motionBaseline)
						rallies = append(rallies, RallySegment{
							Start:      round2(s),
							End:        round2(e),
							Duration:   round2(dur),
							HitCount:   0,
							HitTimes:   []float64{},
							AvgTempo:   0,
							PeakHitSec: round2(peakT),
							PeakEnergy: round2(math.Min(100, peakM*6)),
							MotionAvg:  round2(mAvg),
							Score:      round2(score * 0.85),
							Tag:        tag,
						})
					}
				}
			}
		}
	}

	// 按时间排序、合并过近重叠并编号
	sort.Slice(rallies, func(i, j int) bool { return rallies[i].Start < rallies[j].Start })
	for i := range rallies {
		rallies[i].Index = i + 1
	}
	return rallies
}

func scoreRally(hitCount int, dur, tempo, peakEnergy, motionAvg, motionBaseline float64) (float64, string) {
	// 1. 多拍拉锯分（0~40）：6~14 拍拉满
	shotScore := math.Min(40, float64(hitCount)*4.8)
	if hitCount >= 4 {
		shotScore = math.Min(40, shotScore+6)
	}
	// 2. 击球爆发力分（0~25）
	powerScore := math.Min(25, (peakEnergy/100.0)*25.0)
	// 3. 节奏分（0~18）：网球正常对抗 0.55~1.6 拍/秒为黄金节奏
	tempoScore := 8.0
	if tempo >= 0.45 && tempo <= 1.8 {
		tempoScore = 18.0 - math.Abs(tempo-0.95)*8.0
		if tempoScore < 8 {
			tempoScore = 8
		}
	}
	// 4. 画面运动分（0~17）
	motionRatio := motionAvg / math.Max(motionBaseline, 1.5)
	motionScore := math.Min(17, math.Max(0, (motionRatio-0.9)*8.5))

	// 5. 时长合理性系数（太短 <4s 或超长 >45s 略降权）
	durMult := 1.0
	if dur < 4.5 {
		durMult = 0.72
	} else if dur > 45 {
		durMult = 0.82
	}

	total := math.Min(99, math.Max(15, (shotScore+powerScore+tempoScore+motionScore)*durMult))

	tag := "有效回合"
	switch {
	case hitCount >= 7:
		tag = fmt.Sprintf("🔥 多拍拉锯 (%d拍)", hitCount)
	case peakEnergy >= 82 && hitCount >= 2:
		tag = "⚡ 强势制胜"
	case tempo >= 0.9 && hitCount >= 4:
		tag = "🏃 高速对攻"
	case hitCount >= 3:
		tag = fmt.Sprintf("🎾 完整回合 (%d拍)", hitCount)
	case hitCount == 0:
		tag = "🏃 活跃跑动"
	default:
		tag = "🎯 发接回合"
	}
	return total, tag
}

func buildTimelineBins(totalDur float64, audio1s []float64, motion []MotionPoint, motionBaseline float64, hits []HitEvent, rallies []RallySegment, numBins int) []TimelineBin {
	if totalDur <= 0 || numBins <= 0 {
		return nil
	}
	if totalDur < float64(numBins) {
		numBins = int(math.Max(10, math.Ceil(totalDur)))
	}
	binW := totalDur / float64(numBins)
	bins := make([]TimelineBin, numBins)
	for i := 0; i < numBins; i++ {
		bins[i].Start = round2(float64(i) * binW)
		bins[i].End = round2(math.Min(totalDur, float64(i+1)*binW))
	}

	maxA := 0.001
	for _, a := range audio1s {
		if a > maxA {
			maxA = a
		}
	}
	for sec, a := range audio1s {
		idx := int(float64(sec) / binW)
		if idx >= 0 && idx < numBins {
			v := a / maxA
			if v > bins[idx].Audio {
				bins[idx].Audio = round2(v)
			}
		}
	}

	maxM := math.Max(motionBaseline*4.0, 6.0)
	for _, p := range motion {
		idx := int(p.Time / binW)
		if idx >= 0 && idx < numBins {
			v := math.Min(1.0, p.Score/maxM)
			if v > bins[idx].Motion {
				bins[idx].Motion = round2(v)
			}
		}
	}

	for _, h := range hits {
		idx := int(h.Time / binW)
		if idx >= 0 && idx < numBins {
			bins[idx].Hits++
		}
	}

	for _, rl := range rallies {
		i0 := int(rl.Start / binW)
		i1 := int(rl.End / binW)
		if i0 < 0 {
			i0 = 0
		}
		if i1 >= numBins {
			i1 = numBins - 1
		}
		for i := i0; i <= i1; i++ {
			bins[i].Active = true
		}
	}
	return bins
}

// buildKeepRangesFromRallies 根据检测到的回合生成智能剪辑保留区间
func buildKeepRangesFromRallies(rallies []RallySegment, totalDur, mergeGapSec, minKeepSec float64, minHits int) []TimeRange {
	if mergeGapSec <= 0 {
		mergeGapSec = 3.5
	}
	var raw []TimeRange
	for _, rl := range rallies {
		if minHits > 0 && rl.HitCount > 0 && rl.HitCount < minHits {
			continue
		}
		raw = append(raw, TimeRange{Start: rl.Start, End: rl.End})
	}
	if len(raw) == 0 {
		return nil
	}
	sort.Slice(raw, func(i, j int) bool { return raw[i].Start < raw[j].Start })
	var merged []TimeRange
	cur := raw[0]
	for i := 1; i < len(raw); i++ {
		if raw[i].Start <= cur.End+mergeGapSec {
			cur.End = math.Max(cur.End, raw[i].End)
		} else {
			merged = append(merged, cur)
			cur = raw[i]
		}
	}
	merged = append(merged, cur)

	var out []TimeRange
	for _, r := range merged {
		if r.Start < 0 {
			r.Start = 0
		}
		if r.End > totalDur {
			r.End = totalDur
		}
		if r.End-r.Start >= minKeepSec {
			out = append(out, TimeRange{Start: round2(r.Start), End: round2(r.End)})
		}
	}
	return out
}

// selectTopHighlights 从回合中按综合精彩度 + 时间分散度挑选 Top N 高光回合
func selectTopHighlights(rallies []RallySegment, maxClips int, minHits int) []RallySegment {
	if maxClips <= 0 {
		maxClips = 5
	}
	if maxClips > 10 {
		maxClips = 10
	}
	var pool []RallySegment
	for _, rl := range rallies {
		if rl.Duration < 3.0 || rl.Duration > 75.0 {
			continue
		}
		if minHits > 0 && rl.HitCount > 0 && rl.HitCount < minHits {
			continue
		}
		pool = append(pool, rl)
	}
	// 如果按 minHits 过滤后太少，放宽条件兜底
	if len(pool) < 2 && len(rallies) > len(pool) {
		pool = append([]RallySegment{}, rallies...)
	}
	sort.SliceStable(pool, func(i, j int) bool {
		if pool[i].Score == pool[j].Score {
			return pool[i].HitCount > pool[j].HitCount
		}
		return pool[i].Score > pool[j].Score
	})

	// 贪心选 Top N，优先避免时间重叠，并尽量兼顾全场分布
	var picked []RallySegment
	for _, cand := range pool {
		if len(picked) >= maxClips {
			break
		}
		overlap := false
		for _, p := range picked {
			if math.Min(p.End, cand.End) > math.Max(p.Start, cand.Start)-2.0 {
				overlap = true
				break
			}
		}
		if !overlap {
			picked = append(picked, cand)
		}
	}
	sort.Slice(picked, func(i, j int) bool { return picked[i].Start < picked[j].Start })
	return picked
}

// ============ 高精度浏览器兼容剪辑工具（H.264 CFR + 缩略图 + 关键帧） ============

// renderHighlightClip 将原片指定区间精确剪辑为 720p H.264 CFR 浏览器可逐帧慢放的高光短片。
func renderHighlightClip(srcPath, dstPath string, startSec, endSec float64) error {
	if err := os.MkdirAll(filepath.Dir(dstPath), 0o755); err != nil {
		return err
	}
	dur := endSec - startSec
	if dur <= 0.2 {
		return fmt.Errorf("片段时长过短")
	}
	tmp := dstPath + ".tmp.mp4"
	defer os.Remove(tmp)

	// 输入侧快速 seek 到前 2 秒再输出侧精确 seek，兼顾速度和帧精度
	fastSeek := math.Max(0, startSec-2.0)
	fineSeek := startSec - fastSeek

	err := runFFmpeg(ffmpegPath,
		"-y",
		"-ss", fmt.Sprintf("%.3f", fastSeek),
		"-i", srcPath,
		"-ss", fmt.Sprintf("%.3f", fineSeek),
		"-t", fmt.Sprintf("%.3f", dur),
		"-vf", "scale=-2:'min(720,ih)',format=yuv420p",
		"-c:v", "libx264", "-preset", "fast", "-crf", "21",
		"-g", "15", "-keyint_min", "15", // 密集关键帧：浏览器逐帧回退/前进丝滑无卡顿！
		"-c:a", "aac", "-b:a", "128k",
		"-movflags", "+faststart",
		tmp,
	)
	if err != nil {
		return err
	}
	return os.Rename(tmp, dstPath)
}

// extractClipThumb 提取单张封面缩略图（默认取 peakSec 附近）。
func extractClipThumb(srcPath, dstPath string, atSec float64) error {
	if err := os.MkdirAll(filepath.Dir(dstPath), 0o755); err != nil {
		return err
	}
	if atSec < 0 {
		atSec = 0
	}
	return runFFmpeg(ffmpegPath,
		"-y",
		"-ss", fmt.Sprintf("%.3f", atSec),
		"-i", srcPath,
		"-frames:v", "1",
		"-vf", "scale=480:-2",
		"-q:v", "4",
		dstPath,
	)
}

// concatClipsFast 将已统一编码的多个 H.264 高光片段秒级合并成完整集锦。
func concatClipsFast(clipPaths []string, outPath, workDir string) error {
	if len(clipPaths) == 0 {
		return fmt.Errorf("no clips")
	}
	if len(clipPaths) == 1 {
		return copyFile(clipPaths[0], outPath)
	}
	listPath := filepath.Join(workDir, "hl_concat.txt")
	var buf bytes.Buffer
	for _, p := range clipPaths {
		safe := strings.ReplaceAll(p, "'", "'\\''")
		fmt.Fprintf(&buf, "file '%s'\n", safe)
	}
	if err := os.WriteFile(listPath, buf.Bytes(), 0o644); err != nil {
		return err
	}
	return runFFmpeg(ffmpegPath,
		"-y",
		"-f", "concat", "-safe", "0",
		"-i", listPath,
		"-c", "copy",
		"-movflags", "+faststart",
		outPath,
	)
}

// ============ 高光片段 CRUD + 关键帧提取 + AI 视觉教练 API ============

func listHighlightsByVideo(db *sql.DB, videoID int64, includeHeavy bool) ([]HighlightRecord, error) {
	rows, err := db.Query(`
		SELECT id, video_id, rank, title, start_sec, end_sec, duration_sec,
		       score, hit_count, avg_tempo, peak_hit_sec, hit_times_json,
		       clip_path, thumb_path, shot_type, handedness, source,
		       pose_data_json, metrics_json, ai_analysis_json, ai_model,
		       created_at, updated_at
		FROM tennis_video_highlights
		WHERE video_id = ?
		ORDER BY rank ASC, start_sec ASC, id ASC
	`, videoID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := []HighlightRecord{}
	for rows.Next() {
		var h HighlightRecord
		var hitJSON, poseJSON, metricsJSON, aiJSON string
		if err := rows.Scan(
			&h.ID, &h.VideoID, &h.Rank, &h.Title, &h.StartSec, &h.EndSec, &h.DurationSec,
			&h.Score, &h.HitCount, &h.AvgTempo, &h.PeakHitSec, &hitJSON,
			&h.ClipPath, &h.ThumbPath, &h.ShotType, &h.Handedness, &h.Source,
			&poseJSON, &metricsJSON, &aiJSON, &h.AIModel,
			&h.CreatedAt, &h.UpdatedAt,
		); err != nil {
			continue
		}
		_ = json.Unmarshal([]byte(hitJSON), &h.HitTimes)
		if h.HitTimes == nil {
			h.HitTimes = []float64{}
		}
		h.HasPose = len(strings.TrimSpace(poseJSON)) > 2
		h.HasMetrics = len(strings.TrimSpace(metricsJSON)) > 2
		h.HasAIAnalysis = len(strings.TrimSpace(aiJSON)) > 2
		if includeHeavy {
			h.PoseDataJSON = poseJSON
			h.MetricsJSON = metricsJSON
			h.AIAnalysisJSON = aiJSON
		}
		list = append(list, h)
	}
	return list, nil
}

func getHighlightOne(db *sql.DB, videoID, hlID int64) (*HighlightRecord, error) {
	var h HighlightRecord
	var hitJSON string
	err := db.QueryRow(`
		SELECT id, video_id, rank, title, start_sec, end_sec, duration_sec,
		       score, hit_count, avg_tempo, peak_hit_sec, hit_times_json,
		       clip_path, thumb_path, shot_type, handedness, source,
		       pose_data_json, metrics_json, ai_analysis_json, ai_model,
		       created_at, updated_at
		FROM tennis_video_highlights
		WHERE id = ? AND video_id = ?
	`, hlID, videoID).Scan(
		&h.ID, &h.VideoID, &h.Rank, &h.Title, &h.StartSec, &h.EndSec, &h.DurationSec,
		&h.Score, &h.HitCount, &h.AvgTempo, &h.PeakHitSec, &hitJSON,
		&h.ClipPath, &h.ThumbPath, &h.ShotType, &h.Handedness, &h.Source,
		&h.PoseDataJSON, &h.MetricsJSON, &h.AIAnalysisJSON, &h.AIModel,
		&h.CreatedAt, &h.UpdatedAt,
	)
	if err != nil {
		return nil, err
	}
	_ = json.Unmarshal([]byte(hitJSON), &h.HitTimes)
	if h.HitTimes == nil {
		h.HitTimes = []float64{}
	}
	h.HasPose = len(strings.TrimSpace(h.PoseDataJSON)) > 2
	h.HasMetrics = len(strings.TrimSpace(h.MetricsJSON)) > 2
	h.HasAIAnalysis = len(strings.TrimSpace(h.AIAnalysisJSON)) > 2
	return &h, nil
}

// handleCustomHighlight POST /api/tennis/video-library/{id}/highlights/custom
// 允许用户手动指定原片任意区间（如某记正手/发球），即时切出高光短片进入动作分析。
func handleCustomHighlight(w http.ResponseWriter, r *http.Request, db *sql.DB, videoID int64, mediaRoot string) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", 405)
		return
	}
	var originalPath string
	if err := db.QueryRow("SELECT original_path FROM tennis_videos WHERE id = ?", videoID).Scan(&originalPath); err != nil {
		http.Error(w, "video not found", 404)
		return
	}
	if _, err := os.Stat(originalPath); err != nil {
		http.Error(w, "原视频文件不可访问: "+err.Error(), 400)
		return
	}
	var req struct {
		Title      string  `json:"title"`
		StartSec   float64 `json:"start_sec"`
		EndSec     float64 `json:"end_sec"`
		PeakHitSec float64 `json:"peak_hit_sec"`
		ShotType   string  `json:"shot_type"`
		Handedness string  `json:"handedness"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		http.Error(w, "请求格式错误", 400)
		return
	}
	if req.EndSec <= req.StartSec+0.4 || req.EndSec-req.StartSec > 90 {
		http.Error(w, "片段时长需在 0.5 ~ 90 秒之间", 400)
		return
	}
	if req.ShotType == "" {
		req.ShotType = "auto"
	}
	if req.Handedness != "left" {
		req.Handedness = "right"
	}
	if req.Title == "" {
		req.Title = fmt.Sprintf("自定义高光 %s-%s", fmtClock(req.StartSec), fmtClock(req.EndSec))
	}
	peakLocal := req.PeakHitSec
	if peakLocal <= 0 || peakLocal >= req.EndSec-req.StartSec {
		peakLocal = (req.EndSec - req.StartSec) * 0.55
	}

	now := time.Now().UnixMilli()
	var maxRank int
	_ = db.QueryRow("SELECT COALESCE(MAX(rank), 0) FROM tennis_video_highlights WHERE video_id = ?", videoID).Scan(&maxRank)

	res, err := db.Exec(`
		INSERT INTO tennis_video_highlights
		(video_id, rank, title, start_sec, end_sec, duration_sec, score, hit_count, avg_tempo, peak_hit_sec,
		 hit_times_json, shot_type, handedness, source, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, 'manual', ?, ?)
	`, videoID, maxRank+1, req.Title, round2(req.StartSec), round2(req.EndSec), round2(req.EndSec-req.StartSec),
		90, 1, 0, round2(req.StartSec+peakLocal), req.ShotType, req.Handedness, now, now)
	if err != nil {
		http.Error(w, "insert highlight: "+err.Error(), 500)
		return
	}
	hlID, _ := res.LastInsertId()

	clipAbs := filepath.Join(mediaRoot, "videos", fmt.Sprintf("%d_hl_%d.mp4", videoID, hlID))
	thumbAbs := filepath.Join(mediaRoot, "videos", fmt.Sprintf("%d_hl_%d_thumb.jpg", videoID, hlID))
	if err := renderHighlightClip(originalPath, clipAbs, req.StartSec, req.EndSec); err != nil {
		db.Exec("DELETE FROM tennis_video_highlights WHERE id = ?", hlID)
		http.Error(w, "剪辑高光片段失败: "+err.Error(), 500)
		return
	}
	_ = extractClipThumb(clipAbs, thumbAbs, peakLocal)

	clipRel, _ := filepath.Rel(filepath.Dir(mediaRoot), clipAbs)
	thumbRel, _ := filepath.Rel(filepath.Dir(mediaRoot), thumbAbs)
	_, _ = db.Exec(`UPDATE tennis_video_highlights SET clip_path=?, thumb_path=? WHERE id=?`,
		filepath.ToSlash(clipRel), filepath.ToSlash(thumbRel), hlID)

	// 同步刷新父视频 highlights_count
	var cnt int
	_ = db.QueryRow("SELECT COUNT(*) FROM tennis_video_highlights WHERE video_id = ?", videoID).Scan(&cnt)
	_, _ = db.Exec("UPDATE tennis_videos SET highlights_count = ? WHERE id = ?", cnt, videoID)

	hl, err := getHighlightOne(db, videoID, hlID)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	util.WriteJSON(w, 200, hl)
}

// handleHighlightSubRoute 处理 /api/tennis/video-library/{videoID}/highlights/{hlID}[/frames|/ai-coach]
func handleHighlightSubRoute(w http.ResponseWriter, r *http.Request, db *sql.DB, videoID int64, mediaRoot string, rest string) {
	// rest 形如 "12" 或 "12/frames" 或 "12/ai-coach"
	parts := strings.SplitN(rest, "/", 2)
	hlID, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil {
		http.Error(w, "bad highlight id", 400)
		return
	}
	sub := ""
	if len(parts) > 1 {
		sub = parts[1]
	}

	switch sub {
	case "":
		switch r.Method {
		case http.MethodGet:
			hl, err := getHighlightOne(db, videoID, hlID)
			if err == sql.ErrNoRows {
				http.Error(w, "highlight not found", 404)
				return
			}
			if err != nil {
				http.Error(w, err.Error(), 500)
				return
			}
			if hl.ClipPath != "" {
				hl.ClipAbsPath = resolveCutPath(mediaRoot, hl.ClipPath)
			}
			util.WriteJSON(w, 200, hl)

		case http.MethodPut:
			var body map[string]any
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 24<<20)).Decode(&body); err != nil {
				http.Error(w, "bad json: "+err.Error(), 400)
				return
			}
			var sets []string
			var args []any
			for k, v := range body {
				switch k {
				case "title", "shot_type", "handedness", "ai_model":
					if s, ok := v.(string); ok {
						sets = append(sets, k+" = ?")
						args = append(args, s)
					}
				case "peak_hit_sec":
					if f, ok := v.(float64); ok {
						sets = append(sets, "peak_hit_sec = ?")
						args = append(args, f)
					}
				case "pose_data_json", "metrics_json", "ai_analysis_json":
					switch x := v.(type) {
					case string:
						sets = append(sets, k+" = ?")
						args = append(args, x)
					default:
						b, _ := json.Marshal(x)
						sets = append(sets, k+" = ?")
						args = append(args, string(b))
					}
				}
			}
			if len(sets) == 0 {
				http.Error(w, "no fields to update", 400)
				return
			}
			sets = append(sets, "updated_at = ?")
			args = append(args, time.Now().UnixMilli(), hlID, videoID)
			_, err := db.Exec("UPDATE tennis_video_highlights SET "+strings.Join(sets, ", ")+" WHERE id = ? AND video_id = ?", args...)
			if err != nil {
				http.Error(w, "update highlight: "+err.Error(), 500)
				return
			}
			util.WriteJSON(w, 200, map[string]string{"status": "ok"})

		case http.MethodDelete:
			hl, err := getHighlightOne(db, videoID, hlID)
			if err == nil {
				if hl.ClipPath != "" {
					_ = os.Remove(resolveCutPath(mediaRoot, hl.ClipPath))
				}
				if hl.ThumbPath != "" {
					_ = os.Remove(resolveCutPath(mediaRoot, hl.ThumbPath))
				}
				_ = os.RemoveAll(filepath.Join(mediaRoot, "videos", fmt.Sprintf("%d_hl_%d_frames", videoID, hlID)))
			}
			_, _ = db.Exec("DELETE FROM tennis_video_highlights WHERE id = ? AND video_id = ?", hlID, videoID)
			var cnt int
			_ = db.QueryRow("SELECT COUNT(*) FROM tennis_video_highlights WHERE video_id = ?", videoID).Scan(&cnt)
			_, _ = db.Exec("UPDATE tennis_videos SET highlights_count = ? WHERE id = ?", cnt, videoID)
			util.WriteJSON(w, 200, map[string]string{"status": "ok"})

		default:
			http.Error(w, "method not allowed", 405)
		}

	case "frames":
		handleHighlightFrames(w, r, db, videoID, hlID, mediaRoot)

	case "ai-coach":
		handleHighlightAICoach(w, r, db, videoID, hlID, mediaRoot)

	case "reveal":
		handleHighlightReveal(w, r, db, videoID, hlID, mediaRoot)

	default:
		http.Error(w, "not found", 404)
	}
}

// handleHighlightReveal POST /api/tennis/video-library/{id}/highlights/{hlId}/reveal
// 在本机资源管理器中定位并选中高光 MP4 文件，方便直接拖进 Gemini AI Pro 网页版分析。
func handleHighlightReveal(w http.ResponseWriter, r *http.Request, db *sql.DB, videoID, hlID int64, mediaRoot string) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", 405)
		return
	}
	if !isLocalRequest(r) {
		http.Error(w, "仅支持在服务器本机打开资源管理器", 403)
		return
	}
	hl, err := getHighlightOne(db, videoID, hlID)
	if err != nil {
		http.Error(w, "高光片段不存在", 404)
		return
	}
	clipAbs := resolveCutPath(mediaRoot, hl.ClipPath)
	if clipAbs == "" || !fileNonEmpty(clipAbs) {
		http.Error(w, "高光视频文件不存在", 404)
		return
	}
	absWin := filepath.Clean(clipAbs)
	_ = exec.Command("explorer", "/select,"+absWin).Start()
	util.WriteJSON(w, 200, map[string]string{"status": "ok", "path": absWin})
}

type keyFrameInfo struct {
	Index      int     `json:"index"`
	Label      string  `json:"label"`
	TimeSec    float64 `json:"time_sec"`
	RelMs      int     `json:"rel_ms"`
	URL        string  `json:"url"`
	AbsPath    string  `json:"-"`
}

// extractHighlightKeyFrames 围绕触球中心抽取 6 张关键动作分解帧（准备/引拍/转体/前挥/触球/随挥）。
func extractHighlightKeyFrames(mediaRoot string, hl *HighlightRecord, focusLocalSec float64) ([]keyFrameInfo, error) {
	clipAbs := resolveCutPath(mediaRoot, hl.ClipPath)
	if clipAbs == "" || !fileNonEmpty(clipAbs) {
		return nil, fmt.Errorf("高光片段文件不存在")
	}
	dur := ffprobeDurSec(clipAbs, hl.DurationSec)
	if dur <= 0.3 {
		dur = math.Max(1.0, hl.DurationSec)
	}
	if focusLocalSec <= 0 || focusLocalSec >= dur {
		if hl.PeakHitSec >= hl.StartSec && hl.PeakHitSec <= hl.EndSec {
			focusLocalSec = hl.PeakHitSec - hl.StartSec
		} else {
			focusLocalSec = dur * 0.55
		}
	}

	// 围绕触球时刻的 6 个典型网球生物力学阶段偏移（秒）
	offsets := []struct {
		label string
		delta float64
	}{
		{"01 屈膝准备", -0.85},
		{"02 引拍蓄力", -0.45},
		{"03 蹬伸转体", -0.18},
		{"04 触球定格", 0.00},
		{"05 随挥延伸", +0.22},
		{"06 收拍平衡", +0.55},
	}

	framesDir := filepath.Join(mediaRoot, "videos", fmt.Sprintf("%d_hl_%d_frames", hl.VideoID, hl.ID))
	_ = os.MkdirAll(framesDir, 0o755)

	out := make([]keyFrameInfo, 0, len(offsets))
	for i, off := range offsets {
		t := focusLocalSec + off.delta
		if t < 0.05 {
			t = 0.05
		}
		if t > dur-0.05 {
			t = math.Max(0.05, dur-0.05)
		}
		fn := fmt.Sprintf("kf_%02d_%.0f.jpg", i+1, focusLocalSec*100)
		abs := filepath.Join(framesDir, fn)
		if !fileNonEmpty(abs) {
			if err := runFFmpeg(ffmpegPath,
				"-y",
				"-ss", fmt.Sprintf("%.3f", t),
				"-i", clipAbs,
				"-frames:v", "1",
				"-vf", "scale='min(960,iw)':-2",
				"-q:v", "3",
				abs,
			); err != nil {
				return nil, fmt.Errorf("抽帧 %s 失败: %w", off.label, err)
			}
		}
		rel, _ := filepath.Rel(filepath.Dir(mediaRoot), abs)
		out = append(out, keyFrameInfo{
			Index:   i + 1,
			Label:   off.label,
			TimeSec: round2(t),
			RelMs:   int(math.Round((t - focusLocalSec) * 1000)),
			URL:     "/api/media/stored/" + filepath.ToSlash(rel),
			AbsPath: abs,
		})
	}
	return out, nil
}

func handleHighlightFrames(w http.ResponseWriter, r *http.Request, db *sql.DB, videoID, hlID int64, mediaRoot string) {
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		http.Error(w, "method not allowed", 405)
		return
	}
	hl, err := getHighlightOne(db, videoID, hlID)
	if err != nil {
		http.Error(w, "highlight not found", 404)
		return
	}
	focusSec := 0.0
	if q := r.URL.Query().Get("focus_sec"); q != "" {
		focusSec, _ = strconv.ParseFloat(q, 64)
	}
	frames, err := extractHighlightKeyFrames(mediaRoot, hl, focusSec)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	util.WriteJSON(w, 200, map[string]any{"frames": frames})
}

// isGeminiNativeEndpoint 判断当前 AI 配置是否指向 Google Gemini 官方接口，
// 若是则走 Gemini 原生整段视频直传通道（直接传 MP4 + 音轨，比 6 张静态截图精准得多）。
func isGeminiNativeEndpoint(cfg AIConfig) bool {
	base := strings.ToLower(strings.TrimSpace(cfg.BaseURL))
	return strings.Contains(base, "generativelanguage.googleapis.com") && strings.TrimSpace(cfg.APIKey) != ""
}

// buildGeminiGenerateURL 从配置构造 Gemini 原生 generateContent 端点
func buildGeminiGenerateURL(cfg AIConfig) string {
	base := strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	base = strings.TrimSuffix(base, "/openai")
	base = strings.TrimRight(base, "/")
	if !strings.HasSuffix(base, "/v1beta") && !strings.HasSuffix(base, "/v1") {
		base += "/v1beta"
	}
	model := strings.TrimSpace(cfg.Model)
	model = strings.TrimPrefix(model, "models/")
	return fmt.Sprintf("%s/models/%s:generateContent", base, model)
}

// prepareVideoBytesForGemini 读取适合 Gemini inline_data 直传的高光 MP4（<=16MB 直传原高光，超长片段自动压缩为 480p 分析副本）。
func prepareVideoBytesForGemini(clipAbs string) ([]byte, error) {
	const maxInlineBytes = 16 << 20
	st, err := os.Stat(clipAbs)
	if err != nil {
		return nil, err
	}
	if st.Size() <= maxInlineBytes {
		return os.ReadFile(clipAbs)
	}
	tmp := filepath.Join(os.TempDir(), fmt.Sprintf("gemini_vid_%d.mp4", time.Now().UnixNano()))
	defer os.Remove(tmp)
	if err := runFFmpeg(ffmpegPath,
		"-y", "-i", clipAbs,
		"-vf", "scale=-2:'min(480,ih)',fps=15,format=yuv420p",
		"-c:v", "libx264", "-preset", "veryfast", "-crf", "27",
		"-c:a", "aac", "-b:a", "64k",
		"-movflags", "+faststart",
		tmp,
	); err != nil {
		return nil, fmt.Errorf("压缩分析视频失败: %w", err)
	}
	data, err := os.ReadFile(tmp)
	if err != nil {
		return nil, err
	}
	if len(data) > 19<<20 {
		return nil, fmt.Errorf("高光片段过长（压缩后仍超过 19MB），建议手动切取 5~15 秒核心动作再分析")
	}
	return data, nil
}

// callGeminiNativeVideo 调用 Gemini 原生 generateContent 接口，直接传入整段高光 MP4（含音轨）与骨架数据。
func callGeminiNativeVideo(ctx context.Context, cfg AIConfig, clipAbs, prompt string) (string, error) {
	vidBytes, err := prepareVideoBytesForGemini(clipAbs)
	if err != nil {
		return "", err
	}
	payload := map[string]any{
		"system_instruction": map[string]any{
			"parts": []map[string]any{
				{"text": "你是 ATP/WTA 级别的资深网球生物力学与技术动作分析教练，请直接观看完整视频（含击球声音）并严格输出合法 JSON。"},
			},
		},
		"contents": []map[string]any{
			{
				"role": "user",
				"parts": []map[string]any{
					{
						"inline_data": map[string]any{
							"mime_type": "video/mp4",
							"data":      base64.StdEncoding.EncodeToString(vidBytes),
						},
					},
					{"text": prompt},
				},
			},
		},
		"generationConfig": map[string]any{
			"temperature":      0.25,
			"responseMimeType": "application/json",
		},
	}
	reqBytes, _ := json.Marshal(payload)
	endpoint := buildGeminiGenerateURL(cfg)

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(reqBytes))
	if err != nil {
		return "", err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("x-goog-api-key", strings.TrimSpace(cfg.APIKey))

	timeout := time.Duration(cfg.TimeoutSeconds) * time.Second
	if timeout <= 0 {
		timeout = 180 * time.Second
	}
	client := &http.Client{
		Timeout:   timeout,
		Transport: &http.Transport{Proxy: http.ProxyFromEnvironment},
	}
	resp, err := client.Do(httpReq)
	if err != nil {
		return "", fmt.Errorf("请求 Gemini 原生视频接口失败: %w", err)
	}
	defer resp.Body.Close()
	respBody, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg := strings.TrimSpace(string(respBody))
		if len(msg) > 320 {
			msg = msg[:320]
		}
		return "", fmt.Errorf("Gemini 原生接口返回 HTTP %d: %s", resp.StatusCode, msg)
	}

	var gResp struct {
		Candidates []struct {
			Content struct {
				Parts []struct {
					Text string `json:"text"`
				} `json:"parts"`
			} `json:"content"`
		} `json:"candidates"`
	}
	if err := json.Unmarshal(respBody, &gResp); err != nil || len(gResp.Candidates) == 0 || len(gResp.Candidates[0].Content.Parts) == 0 {
		return "", fmt.Errorf("解析 Gemini 原生视频响应失败")
	}
	var sb strings.Builder
	for _, p := range gResp.Candidates[0].Content.Parts {
		sb.WriteString(p.Text)
	}
	return sb.String(), nil
}

// handleHighlightAICoach POST /api/tennis/video-library/{id}/highlights/{hlId}/ai-coach
// 若配置的是 Gemini 官方端点，自动走「Gemini 原生整段 MP4 直传」；
// 其他 OpenAI 兼容模型自动抽取 6 张高清关键帧 + 实测骨架角度数据生成职业网球教练报告。
func handleHighlightAICoach(w http.ResponseWriter, r *http.Request, db *sql.DB, videoID, hlID int64, mediaRoot string) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", 405)
		return
	}
	cfg := getAIConfig()
	if !cfg.Enabled() {
		util.WriteJSON(w, 503, map[string]string{
			"error": "尚未在 config.json 中配置 openai_base_url 与 openai_model（如 Gemini 官方接口 https://generativelanguage.googleapis.com/v1beta/openai + gemini-2.5-pro）。你现在就可以直接点击「✨ AI Pro 网页版协作」白嫖你的 Google AI Pro 会员看完整视频，或使用内置本地骨架引擎！",
		})
		return
	}

	hl, err := getHighlightOne(db, videoID, hlID)
	if err != nil {
		util.WriteJSON(w, 404, map[string]string{"error": "高光片段不存在"})
		return
	}

	var req struct {
		ShotType    string         `json:"shot_type"`
		Handedness  string         `json:"handedness"`
		FocusSec    float64        `json:"focus_sec"`
		Metrics     map[string]any `json:"metrics"`
		PlayerNotes string         `json:"player_notes"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&req)
	if req.ShotType != "" {
		hl.ShotType = req.ShotType
	}
	if req.Handedness != "" {
		hl.Handedness = req.Handedness
	}

	shotLabelMap := map[string]string{
		"auto":        "请根据画面自动判断击球类型（如正手抽球/双反/单反/发球/网前截击/高压等）",
		"forehand":    "正手击球 (Forehand)",
		"backhand_2h": "双手反拍 (Two-Handed Backhand)",
		"backhand_1h": "单手反拍 (One-Handed Backhand)",
		"serve":       "发球 (Serve)",
		"volley":      "网前截击 (Volley)",
		"smash":       "高压扣杀 (Overhead Smash)",
	}
	shotDesc := shotLabelMap[hl.ShotType]
	if shotDesc == "" {
		shotDesc = hl.ShotType
	}
	handDesc := "右手持拍"
	if hl.Handedness == "left" {
		handDesc = "左手持拍"
	}

	metricsText := ""
	if len(req.Metrics) > 0 {
		b, _ := json.MarshalIndent(req.Metrics, "", "  ")
		metricsText = "\n前端 MediaPipe 骨架测得的二维投影生物力学参考数据：\n" + string(b)
	} else if hl.MetricsJSON != "" {
		metricsText = "\n前端 MediaPipe 骨架测得的二维投影生物力学参考数据：\n" + hl.MetricsJSON
	}

	useGeminiVideo := isGeminiNativeEndpoint(cfg)
	inputDesc := "按时间顺序排列的 6 张网球击球分解帧（涵盖准备 → 引拍 → 蹬转 → 触球 → 随挥 → 收拍）"
	if useGeminiVideo {
		inputDesc = "完整连续的网球高光视频（含完整动作节奏、步法移动、引拍挥拍连贯性、拍面角度、球路飞行及击球声音）"
	}

	prompt := fmt.Sprintf(`你是一位 ATP/WTA 级别的资深网球生物力学与技术教练。
请仔细观察这段%s，并结合提供的实测骨架角度数据，输出一份极其专业、精准、可执行、不空泛的中文技术分析报告。

【基本信息】
- 击球类型：%s
- 持拍手：%s
- 片段时长：%.1f 秒，回合拍数：%d 拍
%s
%s

【严格输出要求】
请只输出一个合法 JSON 对象（不要包含多余解释文字），结构如下：
{
  "engine": "%s",
  "shot_type_detected": "具体识别出的技术动作，如：开放式站位正手上旋击球",
  "overall_score": 78,
  "level_estimate": "NTRP 3.5~4.0 进阶水平",
  "summary": "2~3 句总评，一针见血指出这记击球最大的技术特征、球质/甜区表现与最值得优先改的 1 个核心瓶颈",
  "radar": {
    "lower_body": 75,
    "kinetic_chain": 72,
    "preparation": 82,
    "contact": 78,
    "follow_through": 80
  },
  "phases": [
    {
      "stage": "01",
      "name": "屈膝准备",
      "frame_index": 1,
      "time_sec": 0.8,
      "status": "good|warn|issue",
      "observation": "结合视频具体描述腿部蓄力、分腿步、重心和站位",
      "detail": "具体问题或发力亮点"
    }
  ],
  "strengths": [
    { "title": "亮点标题", "detail": "结合具体画面、声音或生物力学原理说明做得好的地方" }
  ],
  "weaknesses": [
    {
      "priority": "P0",
      "title": "核心不足标题",
      "frame_index": 4,
      "time_sec": 2.4,
      "detail": "具体指出哪一时刻/身体部位出了问题、为什么会导致失误或泄力",
      "impact": "对球速、旋转、稳定性或关节伤病的具体影响"
    }
  ],
  "suggestions": [
    {
      "title": "针对性改进建议标题",
      "cue": "一句话场上自我检查口诀（如：先转髋再出手，非持拍手拉向胸侧）",
      "steps": "具体动作调整要点",
      "drill": "配套专项训练方法（含组数/次数，如：底线抛球停顿击球 3组×15球）"
    }
  ]
}
注意：
1. phases 必须覆盖 01~05 所有关键阶段（01 屈膝准备、02 引拍转肩、03 蹬伸转髋、04 挥拍触球、05 随挥收拍），尽量给出该片段内准确的 time_sec（秒）；
2. weaknesses 给出 3~4 条，按 P0/P1/P2 排优先级，并给出准确的 time_sec（片段内第几秒，方便点击跳转定格画面）；
3. suggestions 给出 3~4 条与 weaknesses 一一对应的实操建议与训练处方；
4. 实事求是，画面看不清的细节不要胡编，标注为单机位二维观察参考。`,
		inputDesc, shotDesc, handDesc, hl.DurationSec, hl.HitCount, metricsText,
		func() string {
			if strings.TrimSpace(req.PlayerNotes) != "" {
				return "- 球友自述困惑：" + strings.TrimSpace(req.PlayerNotes)
			}
			return ""
		}(),
		func() string {
			if useGeminiVideo {
				return "gemini-native-video"
			}
			return "ai-vision"
		}(),
	)

	timeout := time.Duration(cfg.TimeoutSeconds) * time.Second
	if timeout <= 0 {
		timeout = 150 * time.Second
	}
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()

	var rawContent string
	var frames []keyFrameInfo
	engineTag := "ai-vision"

	if useGeminiVideo {
		engineTag = "gemini-native-video"
		clipAbs := resolveCutPath(mediaRoot, hl.ClipPath)
		if clipAbs == "" || !fileNonEmpty(clipAbs) {
			util.WriteJSON(w, 404, map[string]string{"error": "高光片段 MP4 文件不存在"})
			return
		}
		rawContent, err = callGeminiNativeVideo(ctx, cfg, clipAbs, prompt)
		if err != nil {
			util.WriteJSON(w, 502, map[string]string{"error": err.Error()})
			return
		}
	} else {
		frames, err = extractHighlightKeyFrames(mediaRoot, hl, req.FocusSec)
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": "提取动作关键帧失败: " + err.Error()})
			return
		}

		type imgURL struct {
			URL    string `json:"url"`
			Detail string `json:"detail,omitempty"`
		}
		type part struct {
			Type     string  `json:"type"`
			Text     string  `json:"text,omitempty"`
			ImageURL *imgURL `json:"image_url,omitempty"`
		}
		parts := []part{{Type: "text", Text: prompt}}
		for _, fr := range frames {
			data, err := os.ReadFile(fr.AbsPath)
			if err != nil {
				continue
			}
			parts = append(parts, part{
				Type: "text",
				Text: fmt.Sprintf("图 %d：%s（相对触球 %+d ms，时间 %.2fs）", fr.Index, fr.Label, fr.RelMs, fr.TimeSec),
			})
			parts = append(parts, part{
				Type: "image_url",
				ImageURL: &imgURL{
					URL:    "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(data),
					Detail: "high",
				},
			})
		}

		payload := map[string]any{
			"model":       cfg.Model,
			"temperature": 0.3,
			"messages": []map[string]any{
				{"role": "system", "content": "你是专业网球生物力学与技术动作分析教练，只输出严格合法的 JSON。"},
				{"role": "user", "content": parts},
			},
		}
		reqBytes, _ := json.Marshal(payload)

		endpoint := strings.TrimRight(cfg.BaseURL, "/") + "/chat/completions"
		httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(reqBytes))
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		httpReq.Header.Set("Content-Type", "application/json")
		if strings.TrimSpace(cfg.APIKey) != "" {
			httpReq.Header.Set("Authorization", "Bearer "+strings.TrimSpace(cfg.APIKey))
		}

		client := &http.Client{
			Timeout:   timeout,
			Transport: &http.Transport{Proxy: http.ProxyFromEnvironment},
		}
		resp, err := client.Do(httpReq)
		if err != nil {
			util.WriteJSON(w, 502, map[string]string{"error": "请求 AI 模型失败: " + err.Error()})
			return
		}
		defer resp.Body.Close()
		respBody, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			msg := strings.TrimSpace(string(respBody))
			if len(msg) > 300 {
				msg = msg[:300]
			}
			util.WriteJSON(w, 502, map[string]string{"error": fmt.Sprintf("AI 接口返回 HTTP %d: %s", resp.StatusCode, msg)})
			return
		}

		var aiResp struct {
			Choices []struct {
				Message struct {
					Content string `json:"content"`
				} `json:"message"`
			} `json:"choices"`
		}
		if err := json.Unmarshal(respBody, &aiResp); err != nil || len(aiResp.Choices) == 0 {
			util.WriteJSON(w, 502, map[string]string{"error": "解析 AI 响应失败"})
			return
		}
		rawContent = aiResp.Choices[0].Message.Content
	}

	rawText := extractJSONBlock(rawContent)
	var parsed map[string]any
	if err := json.Unmarshal([]byte(rawText), &parsed); err != nil {
		parsed = map[string]any{
			"engine":             engineTag,
			"shot_type_detected": shotDesc,
			"overall_score":      76,
			"level_estimate":     "AI 视觉点评",
			"summary":            strings.TrimSpace(rawContent),
			"phases":             []any{},
			"strengths":          []any{},
			"weaknesses":         []any{},
			"suggestions":        []any{},
		}
	}
	parsed["engine"] = engineTag
	parsed["model"] = cfg.Model
	parsed["analyzed_at"] = time.Now().UnixMilli()
	finalBytes, _ := json.Marshal(parsed)

	_, _ = db.Exec(`UPDATE tennis_video_highlights SET shot_type=?, handedness=?, ai_analysis_json=?, ai_model=?, updated_at=? WHERE id=? AND video_id=?`,
		hl.ShotType, hl.Handedness, string(finalBytes), cfg.Model, time.Now().UnixMilli(), hlID, videoID)

	util.WriteJSON(w, 200, map[string]any{
		"analysis": parsed,
		"model":    cfg.Model,
		"mode":     engineTag,
		"frames":   frames,
	})
}

func extractJSONBlock(s string) string {
	s = strings.TrimSpace(s)
	if idx := strings.Index(s, "```json"); idx >= 0 {
		s = s[idx+7:]
		if end := strings.Index(s, "```"); end >= 0 {
			s = s[:end]
		}
	} else if idx := strings.Index(s, "```"); idx >= 0 {
		s = s[idx+3:]
		if end := strings.Index(s, "```"); end >= 0 {
			s = s[:end]
		}
	}
	start := strings.Index(s, "{")
	end := strings.LastIndex(s, "}")
	if start >= 0 && end > start {
		return strings.TrimSpace(s[start : end+1])
	}
	return strings.TrimSpace(s)
}

// ============ 本地缓存的 MediaPipe Pose 模型与 WASM 代理 ============
// 首次加载时自动拉取并缓存到 storage/models/mediapipe/，之后永久离线可用，不污染 git 与 exe 体积。

type poseAssetSpec struct {
	ContentType string
	URLs        []string
}

var allowedPoseAssets = map[string]poseAssetSpec{
	"vision_bundle.mjs": {
		ContentType: "application/javascript; charset=utf-8",
		URLs: []string{
			"https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs",
			"https://unpkg.com/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs",
		},
	},
	"vision_wasm_internal.js": {
		ContentType: "application/javascript; charset=utf-8",
		URLs: []string{
			"https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm/vision_wasm_internal.js",
			"https://unpkg.com/@mediapipe/tasks-vision@0.10.14/wasm/vision_wasm_internal.js",
		},
	},
	"vision_wasm_internal.wasm": {
		ContentType: "application/wasm",
		URLs: []string{
			"https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm/vision_wasm_internal.wasm",
			"https://unpkg.com/@mediapipe/tasks-vision@0.10.14/wasm/vision_wasm_internal.wasm",
		},
	},
	"vision_wasm_nosimd_internal.js": {
		ContentType: "application/javascript; charset=utf-8",
		URLs: []string{
			"https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm/vision_wasm_nosimd_internal.js",
			"https://unpkg.com/@mediapipe/tasks-vision@0.10.14/wasm/vision_wasm_nosimd_internal.js",
		},
	},
	"vision_wasm_nosimd_internal.wasm": {
		ContentType: "application/wasm",
		URLs: []string{
			"https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm/vision_wasm_nosimd_internal.wasm",
			"https://unpkg.com/@mediapipe/tasks-vision@0.10.14/wasm/vision_wasm_nosimd_internal.wasm",
		},
	},
	"pose_landmarker_full.task": {
		ContentType: "application/octet-stream",
		URLs: []string{
			"https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task",
			"https://cdn.jsdelivr.net/gh/google-ai-edge/mediapipe-samples@main/examples/pose_landmarker/web/pose_landmarker_full.task",
		},
	},
	"pose_landmarker_lite.task": {
		ContentType: "application/octet-stream",
		URLs: []string{
			"https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
		},
	},
}

var poseAssetMu sync.Mutex

func poseAssetHandler(storageRoot string) http.HandlerFunc {
	cacheDir := filepath.Join(storageRoot, "models", "mediapipe")
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method not allowed", 405)
			return
		}
		name := strings.TrimPrefix(r.URL.Path, "/api/tennis/pose-assets/")
		name = strings.TrimPrefix(name, "wasm/") // 允许 MediaPipe 内部请求 /wasm/vision_wasm_internal.*
		spec, ok := allowedPoseAssets[name]
		if !ok {
			http.Error(w, "unknown pose asset", 404)
			return
		}

		localPath := filepath.Join(cacheDir, name)
		if !fileNonEmpty(localPath) {
			poseAssetMu.Lock()
			if !fileNonEmpty(localPath) {
				_ = os.MkdirAll(cacheDir, 0o755)
				if err := downloadFirstOK(spec.URLs, localPath); err != nil {
					poseAssetMu.Unlock()
					http.Error(w, "下载骨架识别模型失败（请检查网络或代理，或手动将 "+name+" 放入 storage/models/mediapipe/）: "+err.Error(), 502)
					return
				}
			}
			poseAssetMu.Unlock()
		}

		w.Header().Set("Content-Type", spec.ContentType)
		w.Header().Set("Cache-Control", "public, max-age=31536000")
		http.ServeFile(w, r, localPath)
	}
}

func downloadFirstOK(urls []string, dstPath string) error {
	client := &http.Client{
		Timeout:   90 * time.Second,
		Transport: &http.Transport{Proxy: http.ProxyFromEnvironment},
	}
	var lastErr error
	for _, u := range urls {
		resp, err := client.Get(u)
		if err != nil {
			lastErr = err
			continue
		}
		if resp.StatusCode != 200 {
			resp.Body.Close()
			lastErr = fmt.Errorf("HTTP %d from %s", resp.StatusCode, u)
			continue
		}
		tmp := dstPath + ".part"
		f, err := os.Create(tmp)
		if err != nil {
			resp.Body.Close()
			return err
		}
		_, copyErr := io.Copy(f, resp.Body)
		f.Close()
		resp.Body.Close()
		if copyErr != nil {
			_ = os.Remove(tmp)
			lastErr = copyErr
			continue
		}
		if err := os.Rename(tmp, dstPath); err != nil {
			_ = os.Remove(tmp)
			return err
		}
		log.Printf("[tennis-pose] cached %s from %s", filepath.Base(dstPath), u)
		return nil
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("no upstream urls")
	}
	return lastErr
}

// ============ 辅助数学与格式化 ============

func percentile(vals []float64, p float64) float64 {
	if len(vals) == 0 {
		return 0
	}
	cp := append([]float64(nil), vals...)
	sort.Float64s(cp)
	idx := int(math.Floor(p * float64(len(cp)-1)))
	if idx < 0 {
		idx = 0
	}
	if idx >= len(cp) {
		idx = len(cp) - 1
	}
	return cp[idx]
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}

func fmtClock(sec float64) string {
	if sec < 0 {
		sec = 0
	}
	s := int(math.Round(sec))
	m := s / 60
	r := s % 60
	return fmt.Sprintf("%02d:%02d", m, r)
}

// probeVideoFPS 探测视频实际帧率（默认 30）
func probeVideoFPS(path string) float64 {
	if path == "" {
		return 30
	}
	cmd := exec.Command(ffprobePath, "-v", "error", "-select_streams", "v:0",
		"-show_entries", "stream=avg_frame_rate", "-of", "default=nw=1:nk=1", path)
	out, err := cmd.Output()
	if err != nil {
		return 30
	}
	txt := strings.TrimSpace(string(out))
	if parts := strings.Split(txt, "/"); len(parts) == 2 {
		num, _ := strconv.ParseFloat(parts[0], 64)
		den, _ := strconv.ParseFloat(parts[1], 64)
		if den > 0 && num/den >= 10 && num/den <= 240 {
			return round2(num / den)
		}
	}
	if f, err := strconv.ParseFloat(txt, 64); err == nil && f >= 10 && f <= 240 {
		return round2(f)
	}
	return 30
}
