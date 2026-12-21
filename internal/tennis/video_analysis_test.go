package tennis

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"homeserver/internal/db"
)

func TestDetectTennisHitsAndRallyClustering(t *testing.T) {
	tmp := t.TempDir()
	pcmPath := filepath.Join(tmp, "test.pcm")

	// 生成 40 秒 16kHz 16-bit mono PCM：
	// - 低频背景嗡嗡声（模拟室外风噪 80Hz）
	// - 回合 1：4.0s, 5.1s, 6.2s, 7.3s, 8.4s（5拍多拍拉锯）
	// - 中间 9s~24s 为捡球休息（无击球）
	// - 回合 2：25.0s, 26.2s, 27.3s（3拍回合，第3拍高爆发）
	const sr = 16000
	const totalSec = 40
	totalSamples := sr * totalSec
	buf := make([]byte, totalSamples*2)

	hitSpecs := []struct {
		sec float64
		amp float64
	}{
		{4.0, 0.55}, {5.1, 0.50}, {6.2, 0.58}, {7.3, 0.52}, {8.4, 0.65},
		{25.0, 0.50}, {26.2, 0.55}, {27.3, 0.85},
	}

	for i := 0; i < totalSamples; i++ {
		ts := float64(i) / float64(sr)
		// 低频底噪
		v := 0.015 * math.Sin(2*math.Pi*80*ts)
		// 注入短促高频击球瞬态（20ms 衰减高频脉冲）
		for _, hs := range hitSpecs {
			dt := ts - hs.sec
			if dt >= 0 && dt < 0.025 {
				env := math.Exp(-dt * 120)
				v += hs.amp * env * math.Sin(2*math.Pi*2600*dt)
			}
		}
		if v > 0.99 {
			v = 0.99
		}
		if v < -0.99 {
			v = -0.99
		}
		binary.LittleEndian.PutUint16(buf[i*2:i*2+2], uint16(int16(v*32767)))
	}
	if err := os.WriteFile(pcmPath, buf, 0o644); err != nil {
		t.Fatalf("write pcm: %v", err)
	}

	hits, audio1s, noiseDB := detectTennisHits(pcmPath, totalSec)
	if len(hits) != len(hitSpecs) {
		t.Fatalf("expected %d hits, got %d (%+v)", len(hitSpecs), len(hits), hits)
	}
	if len(audio1s) != totalSec {
		t.Fatalf("expected %d audio1s bins, got %d", totalSec, len(audio1s))
	}
	if noiseDB >= -15 || noiseDB <= -60 {
		t.Fatalf("unexpected noiseFloorDB: %.2f", noiseDB)
	}

	// 构造配套运动曲线：回合段活跃、中间捡球段静止
	motion := make([]MotionPoint, totalSec*2)
	for i := range motion {
		ts := float64(i) * 0.5
		score := 1.8
		if (ts >= 3.5 && ts <= 9.5) || (ts >= 24.5 && ts <= 28.5) {
			score = 12.5
		}
		motion[i] = MotionPoint{Time: ts, Score: score}
	}

	rallies := clusterTennisRallies(hits, motion, 2.0, totalSec, 4.5)
	if len(rallies) != 2 {
		t.Fatalf("expected 2 rallies, got %d (%+v)", len(rallies), rallies)
	}
	if rallies[0].HitCount != 5 || rallies[1].HitCount != 3 {
		t.Fatalf("unexpected hit counts: %d, %d", rallies[0].HitCount, rallies[1].HitCount)
	}

	keep := buildKeepRangesFromRallies(rallies, totalSec, 3.0, 3.0, 2)
	if len(keep) != 2 {
		t.Fatalf("expected 2 keep ranges, got %d (%+v)", len(keep), keep)
	}

	picked := selectTopHighlights(rallies, 5, 2)
	if len(picked) != 2 {
		t.Fatalf("expected 2 highlights, got %d", len(picked))
	}
}

func TestHighlightEndpointsAndPoseAssetSecurity(t *testing.T) {
	tmp := t.TempDir()
	dbPath := filepath.Join(tmp, "tennis.db")
	sqlDB, err := db.Open(dbPath)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer sqlDB.Close()

	mux := http.NewServeMux()
	mediaRoot := filepath.Join(tmp, "tennislog")
	Register(mux, sqlDB, filepath.Join(mediaRoot, "snapshots"), mediaRoot, "ffmpeg", "ffprobe")

	// 插入一条测试视频与一条高光
	res, err := sqlDB.Exec(`INSERT INTO tennis_videos (title, original_path) VALUES ('test match', 'C:\nonexist.mp4')`)
	if err != nil {
		t.Fatalf("insert video: %v", err)
	}
	vid, _ := res.LastInsertId()
	resH, err := sqlDB.Exec(`INSERT INTO tennis_video_highlights (video_id, rank, title, start_sec, end_sec, duration_sec, score, hit_count) VALUES (?, 1, '高光 #1', 10, 18, 8, 88, 5)`, vid)
	if err != nil {
		t.Fatalf("insert hl: %v", err)
	}
	hlID, _ := resH.LastInsertId()

	// 1. GET 视频详情应包含 highlights 列表和 ai_configured 字段
	req := httptest.NewRequest(http.MethodGet, "/api/tennis/video-library/"+strconvFormat(vid), nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("GET detail code=%d body=%s", rec.Code, rec.Body.String())
	}
	var detailResp struct {
		Highlights []HighlightRecord `json:"highlights"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &detailResp); err != nil {
		t.Fatalf("decode detail: %v", err)
	}
	if len(detailResp.Highlights) != 1 || detailResp.Highlights[0].ID != hlID {
		t.Fatalf("unexpected highlights: %+v", detailResp.Highlights)
	}

	// 2. PUT 保存骨架数据与本地生物力学报告
	putBody := bytes.NewBufferString(`{"shot_type":"forehand","handedness":"right","pose_data_json":"[{\"t\":1.2}]","metrics_json":"{\"knee_min_deg\":132}","ai_analysis_json":"{\"overall_score\":84}"}`)
	reqPut := httptest.NewRequest(http.MethodPut, "/api/tennis/video-library/"+strconvFormat(vid)+"/highlights/"+strconvFormat(hlID), putBody)
	recPut := httptest.NewRecorder()
	mux.ServeHTTP(recPut, reqPut)
	if recPut.Code != 200 {
		t.Fatalf("PUT hl code=%d body=%s", recPut.Code, recPut.Body.String())
	}

	// 3. GET 单个高光应完整回显 pose/metrics/ai_analysis
	reqGet := httptest.NewRequest(http.MethodGet, "/api/tennis/video-library/"+strconvFormat(vid)+"/highlights/"+strconvFormat(hlID), nil)
	recGet := httptest.NewRecorder()
	mux.ServeHTTP(recGet, reqGet)
	if recGet.Code != 200 {
		t.Fatalf("GET hl code=%d body=%s", recGet.Code, recGet.Body.String())
	}
	var hlOut HighlightRecord
	if err := json.Unmarshal(recGet.Body.Bytes(), &hlOut); err != nil {
		t.Fatalf("decode hl: %v", err)
	}
	if !hlOut.HasPose || !hlOut.HasMetrics || !hlOut.HasAIAnalysis || hlOut.ShotType != "forehand" {
		t.Fatalf("unexpected hl state: %+v", hlOut)
	}

	// 4. Pose asset 白名单安全校验（拒绝未知文件和路径穿越）
	reqUnknown := httptest.NewRequest(http.MethodGet, "/api/tennis/pose-assets/config.json", nil)
	recUnknown := httptest.NewRecorder()
	mux.ServeHTTP(recUnknown, reqUnknown)
	if recUnknown.Code != 404 {
		t.Fatalf("expected 404 for unknown pose asset, got %d", recUnknown.Code)
	}
	reqBad := httptest.NewRequest(http.MethodGet, "/api/tennis/pose-assets/../../config.json", nil)
	recBad := httptest.NewRecorder()
	mux.ServeHTTP(recBad, reqBad)
	if recBad.Code == 200 {
		t.Fatalf("expected non-200 for path traversal, got 200")
	}

	// 5. extractJSONBlock 容错提取
	got := extractJSONBlock("```json\n{\"overall_score\": 88}\n```")
	if got != `{"overall_score": 88}` {
		t.Fatalf("unexpected extractJSONBlock: %q", got)
	}

	// 6. Gemini 原生端点识别与 URL 构造
	gCfg := AIConfig{
		BaseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
		APIKey:  "AIzaTestKey",
		Model:   "gemini-2.5-pro",
	}
	if !isGeminiNativeEndpoint(gCfg) {
		t.Fatalf("expected Gemini native endpoint detected")
	}
	wantURL := "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent"
	if u := buildGeminiGenerateURL(gCfg); u != wantURL {
		t.Fatalf("unexpected gemini url: got %q want %q", u, wantURL)
	}
	otherCfg := AIConfig{
		BaseURL: "https://api.openai.com/v1",
		APIKey:  "sk-test",
		Model:   "gpt-4o",
	}
	if isGeminiNativeEndpoint(otherCfg) {
		t.Fatalf("expected non-Gemini endpoint to return false")
	}
}

func strconvFormat(n int64) string {
	b, _ := json.Marshal(n)
	return string(b)
}
