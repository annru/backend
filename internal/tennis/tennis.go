// Package tennis 实现网球日志快照 API + 视频元信息 API。
//
// 快照：和 diet 相同——zip 上传/下载/列表/删除，落到 snapshotsDir/
// 视频：视频文件指向用户 TENNIS_VIDEO_ROOT 下的相对路径，不拷贝。
//   手机端只同步元数据（match_id + video 相对路径），播放时走
//   /api/media/external/tennis/{match_id} 流式 Range。
package tennis

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"hash/crc32"
	"io"
	"log"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"runtime/debug"
	"sort"
	"strconv"
	"strings"
	"time"

	"homeserver/internal/util"
)

const MAX_BACKUPS = 10

// ffmpeg/ffprobe 全路径（由 main.go 通过 Register 注入，避免走 PATH）
var (
	ffmpegPath  = "ffmpeg"
	ffprobePath = "ffprobe"
)

// Register 注册 /api/tennis/* 路由。
func Register(mux *http.ServeMux, db *sql.DB, snapshotsDir string, mediaRoot string, ffmpegExe, ffprobeExe string) {
	ffmpegPath = ffmpegExe
	ffprobePath = ffprobeExe
	initTables(db)
	InitSchema(db)

	// 启动时自修正：把 DB 里历史脏数据（短路径、非标准格式）的 avatar 统一规范化为 tennislog/tennis/partners/xxx.jpg
	fixPartnerAvatarPaths(db, mediaRoot)

	// 服务启动：恢复中断的剪辑任务（断点续传，异步不阻塞路由注册）
	go ResumePendingJobs(db, mediaRoot)

	// === 统计信息（同步前对比用） ===
	mux.HandleFunc("/api/tennis/stats", tennisStats(db))

	// === 快照 ===
	mux.HandleFunc("/api/tennis/snapshot", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			uploadSnapshotAndImport(w, r, db, snapshotsDir, mediaRoot)
		} else {
			http.Error(w, "method not allowed", 405)
		}
	})
	mux.HandleFunc("/api/tennis/snapshot/latest", func(w http.ResponseWriter, r *http.Request) {
		log.Printf("[tennis] snapshot/latest GET from %s", r.RemoteAddr)
		if r.Method == http.MethodGet {
			downloadLatest(w, r, db, snapshotsDir, mediaRoot)
		} else {
			http.Error(w, "method not allowed", 405)
		}
	})

	// === 实时导出：从当前 DB 打包成手机端兼容的 zip（含头像等全部媒体文件） ===
	mux.HandleFunc("/api/tennis/export", func(w http.ResponseWriter, r *http.Request) {
		log.Printf("[tennis] export GET from %s", r.RemoteAddr)
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", 405)
			return
		}
		liveExport(w, r, db, mediaRoot)
	})
	mux.HandleFunc("/api/tennis/snapshots", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			listAllSnapshots(w, r, db)
		} else {
			http.Error(w, "method not allowed", 405)
		}
	})
	mux.HandleFunc("/api/tennis/snapshot/", func(w http.ResponseWriter, r *http.Request) {
		idStr := strings.TrimPrefix(r.URL.Path, "/api/tennis/snapshot/")
		idStr = strings.TrimSuffix(idStr, "/")
		id, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil {
			http.Error(w, "invalid id", 400)
			return
		}
		switch r.Method {
		case http.MethodGet:
			downloadSnapshot(w, r, db, snapshotsDir, id)
		case http.MethodDelete:
			deleteSnapshot(w, r, db, snapshotsDir, id)
		default:
			http.Error(w, "method not allowed", 405)
		}
	})

	// === 比赛记录 CRUD ===
	mux.HandleFunc("/api/tennis/records", tennisRecordsList(db))
	mux.HandleFunc("/api/tennis/records/", tennisRecordOne(db))

	// === 场地 CRUD ===
	mux.HandleFunc("/api/tennis/courts", tennisCourtsList(db))
	mux.HandleFunc("/api/tennis/courts/", tennisCourtOne(db))

	// === 球友 CRUD ===
	mux.HandleFunc("/api/tennis/partners", tennisPartnersList(db))
	mux.HandleFunc("/api/tennis/partners/", tennisPartnerOne(db))
	mux.HandleFunc("/api/tennis/partners/stats", tennisPartnersStats(db))
	mux.HandleFunc("/api/tennis/partners/avatar/", partnerAvatarUpload(db, mediaRoot))

	// === 视频元信息 ===
	mux.HandleFunc("/api/tennis/video/", func(w http.ResponseWriter, r *http.Request) {
		matchID := strings.TrimPrefix(r.URL.Path, "/api/tennis/video/")
		matchID = strings.TrimSuffix(matchID, "/")
		if matchID == "" {
			http.Error(w, "match_id required", 400)
			return
		}
		switch r.Method {
		case http.MethodGet:
			videoMeta(w, r, db, matchID)
		case http.MethodPut, http.MethodPost:
			upsertVideoMeta(w, r, db, matchID)
		case http.MethodDelete:
			deleteVideoMeta(w, r, db, matchID)
		default:
			http.Error(w, "method not allowed", 405)
		}
	})
	mux.HandleFunc("/api/tennis/videos", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			listVideos(w, r, db)
		} else {
			http.Error(w, "method not allowed", 405)
		}
	})

	// === 标签（独立 tags 表 + CRUD） ===
	mux.HandleFunc("/api/tennis/tags", tennisTagsHandler(db))
	mux.HandleFunc("/api/tennis/tags/", tennisTagsItemHandler(db))

	// === 比赛观看 ===
	mux.HandleFunc("/api/tennis/match-watching", tennisMatchWatchingList(db))

	// === AI 问答报告 ===
	mux.HandleFunc("/api/tennis/ai-reports", tennisAIReportsList(db))

	// === 穿线记录 & 网球耗材购买（来自手机端同步的 mobile_passthrough，支持网页端增删改并回传手机） ===
	mux.HandleFunc("/api/tennis/gear", tennisGearHandler(db, mediaRoot))
	mux.HandleFunc("/api/tennis/gear/stringing", tennisGearCollectionHandler(db, "stringingRecords"))
	mux.HandleFunc("/api/tennis/gear/stringing/", tennisGearItemHandler(db, "stringingRecords", "/api/tennis/gear/stringing/"))
	mux.HandleFunc("/api/tennis/gear/consumables", tennisGearCollectionHandler(db, "ballPurchaseRecords"))
	mux.HandleFunc("/api/tennis/gear/consumables/", tennisGearItemHandler(db, "ballPurchaseRecords", "/api/tennis/gear/consumables/"))

	// === 照片聚合（从各表的 image_paths 收集） ===
	mux.HandleFunc("/api/tennis/photos", tennisPhotosList(db))
	// 网页端约球记录图片上传
	mux.HandleFunc("/api/tennis/photos/upload", tennisPhotoUploadHandler(mediaRoot))

	// === 网球视频专题（列表 + CRUD + 智能剪辑 + 高光与动作分析） ===
	mux.HandleFunc("/api/tennis/video-library", videoLibraryList(db))
	mux.HandleFunc("/api/tennis/video-library/", videoLibraryItem(db, mediaRoot))
	mux.HandleFunc("/api/tennis/pose-assets/", poseAssetHandler(filepath.Dir(mediaRoot)))
}

// tennisPhotoUploadHandler POST /api/tennis/photos/upload — 网页端约球记录图片上传。
// 存到 mediaRoot/tennis/photos/，返回相对 mediaRoot 的路径（前端直接写入 image_paths，换行分隔）。
func tennisPhotoUploadHandler(mediaRoot string) http.HandlerFunc {
	exts := map[string]bool{".jpg": true, ".jpeg": true, ".png": true, ".gif": true, ".webp": true}
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", 405)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 100<<20)
		if err := r.ParseMultipartForm(32 << 20); err != nil {
			util.WriteJSON(w, 400, map[string]string{"error": "invalid multipart: " + err.Error()})
			return
		}
		files := r.MultipartForm.File["files"]
		if len(files) == 0 {
			files = r.MultipartForm.File["file"]
		}
		if len(files) == 0 {
			util.WriteJSON(w, 400, map[string]string{"error": "no files"})
			return
		}
		dir := filepath.Join(mediaRoot, "tennis", "photos")
		os.MkdirAll(dir, 0o755)
		now := time.Now().UnixMilli()
		paths := []string{}
		for i, fh := range files {
			ext := strings.ToLower(filepath.Ext(fh.Filename))
			if !exts[ext] {
				continue
			}
			name := fmt.Sprintf("web_%d_%d%s", now, i, ext)
			src, err := fh.Open()
			if err != nil {
				continue
			}
			dst, err := os.Create(filepath.Join(dir, name))
			if err != nil {
				src.Close()
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			_, err = io.Copy(dst, src)
			dst.Close()
			src.Close()
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			paths = append(paths, "tennis/photos/"+name)
		}
		util.WriteJSON(w, 200, map[string]any{"photos": paths})
	}
}

func initTables(db *sql.DB) {
	schema := `
	CREATE TABLE IF NOT EXISTS snapshots (
		id         INTEGER PRIMARY KEY AUTOINCREMENT,
		project    TEXT    NOT NULL DEFAULT 'tennis',
		file_name  TEXT    NOT NULL,
		size_bytes INTEGER NOT NULL,
		created_at INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS idx_tennis_snapshots_project ON snapshots(project, created_at DESC);

	CREATE TABLE IF NOT EXISTS videos (
		id          INTEGER PRIMARY KEY AUTOINCREMENT,
		match_id    TEXT    NOT NULL UNIQUE,
		video_path  TEXT    NOT NULL,
		file_size   INTEGER DEFAULT 0,
		duration_ms INTEGER DEFAULT 0,
		created_at  INTEGER DEFAULT (strftime('%s','now'))
	);
	CREATE INDEX IF NOT EXISTS idx_tennis_videos_match_id ON videos(match_id);

	-- 网球视频条目（列表页用，只存路径不复制文件）
	CREATE TABLE IF NOT EXISTS tennis_videos (
		id              INTEGER PRIMARY KEY AUTOINCREMENT,
		title           TEXT NOT NULL,
		match_date      INTEGER NOT NULL DEFAULT 0,
		partner         TEXT NOT NULL DEFAULT '',
		court           TEXT NOT NULL DEFAULT '',
		notes           TEXT NOT NULL DEFAULT '',
		original_path   TEXT NOT NULL,
		original_size   INTEGER DEFAULT 0,
		original_duration INTEGER DEFAULT 0,
		cut_path        TEXT NOT NULL DEFAULT '',
		cut_size        INTEGER DEFAULT 0,
		cut_duration    INTEGER DEFAULT 0,
		highlights_path     TEXT NOT NULL DEFAULT '',
		highlights_size     INTEGER DEFAULT 0,
		highlights_duration INTEGER DEFAULT 0,
		highlights_count    INTEGER DEFAULT 0,
		highlights_ranges   TEXT NOT NULL DEFAULT '[]',
		created_at      INTEGER DEFAULT (strftime('%s','now') * 1000)
	);
	CREATE INDEX IF NOT EXISTS idx_tennis_videos_date ON tennis_videos(match_date DESC);

	-- 智能剪辑任务
	CREATE TABLE IF NOT EXISTS video_jobs (
		id              TEXT PRIMARY KEY,
		video_id        INTEGER NOT NULL,
		state           TEXT NOT NULL,
		progress        INTEGER DEFAULT 0,
		step            TEXT DEFAULT '',
		error           TEXT DEFAULT '',
		params          TEXT NOT NULL DEFAULT '{}',
		created_at      INTEGER,
		started_at      INTEGER,
		finished_at     INTEGER,
		FOREIGN KEY (video_id) REFERENCES tennis_videos(id) ON DELETE CASCADE
	);
	CREATE INDEX IF NOT EXISTS idx_video_jobs_video ON video_jobs(video_id, created_at DESC);

	-- 网球视频高光片段与动作分析
	CREATE TABLE IF NOT EXISTS tennis_video_highlights (
		id                INTEGER PRIMARY KEY AUTOINCREMENT,
		video_id          INTEGER NOT NULL,
		rank              INTEGER NOT NULL DEFAULT 1,
		title             TEXT    NOT NULL DEFAULT '',
		start_sec         REAL    NOT NULL DEFAULT 0,
		end_sec           REAL    NOT NULL DEFAULT 0,
		duration_sec      REAL    NOT NULL DEFAULT 0,
		score             REAL    NOT NULL DEFAULT 0,
		hit_count         INTEGER NOT NULL DEFAULT 0,
		avg_tempo         REAL    NOT NULL DEFAULT 0,
		peak_hit_sec      REAL    NOT NULL DEFAULT 0,
		hit_times_json    TEXT    NOT NULL DEFAULT '[]',
		clip_path         TEXT    NOT NULL DEFAULT '',
		thumb_path        TEXT    NOT NULL DEFAULT '',
		shot_type         TEXT    NOT NULL DEFAULT 'auto',
		handedness        TEXT    NOT NULL DEFAULT 'right',
		source            TEXT    NOT NULL DEFAULT 'auto',
		pose_data_json    TEXT    NOT NULL DEFAULT '',
		metrics_json      TEXT    NOT NULL DEFAULT '',
		ai_analysis_json  TEXT    NOT NULL DEFAULT '',
		ai_model          TEXT    NOT NULL DEFAULT '',
		created_at        INTEGER NOT NULL DEFAULT 0,
		updated_at        INTEGER NOT NULL DEFAULT 0,
		FOREIGN KEY (video_id) REFERENCES tennis_videos(id) ON DELETE CASCADE
	);
	CREATE INDEX IF NOT EXISTS idx_tvh_video ON tennis_video_highlights(video_id, rank ASC, id ASC);
	`
	if _, err := db.Exec(schema); err != nil {
		log.Printf("[tennis] initTables: %v", err)
	}
	for _, m := range []struct{ col, def string }{
		{"highlights_path", "TEXT NOT NULL DEFAULT ''"},
		{"highlights_size", "INTEGER DEFAULT 0"},
		{"highlights_duration", "INTEGER DEFAULT 0"},
		{"highlights_count", "INTEGER DEFAULT 0"},
		{"highlights_ranges", "TEXT NOT NULL DEFAULT '[]'"},
		{"analysis_json", "TEXT NOT NULL DEFAULT ''"},
		{"cut_ranges", "TEXT NOT NULL DEFAULT '[]'"},
	} {
		if !columnExists(db, "tennis_videos", m.col) {
			if _, err := db.Exec(fmt.Sprintf("ALTER TABLE tennis_videos ADD COLUMN %s %s", m.col, m.def)); err != nil {
				log.Printf("[tennis] migrate tennis_videos.%s: %v", m.col, err)
			}
		}
	}
}

// ---- 快照 ----

func uploadSnapshotAndImport(w http.ResponseWriter, r *http.Request, db *sql.DB, storageDir string, mediaRoot string) {
	if err := os.MkdirAll(storageDir, 0755); err != nil {
		http.Error(w, "mkdir: "+err.Error(), 500)
		return
	}
	r.ParseMultipartForm(10 << 20)
	file, header, err := r.FormFile("file")
	if err != nil {
		http.Error(w, "missing 'file': "+err.Error(), 400)
		return
	}
	defer file.Close()

	rawFN := header.Filename
	fileName := sanitizeName(rawFN)
	log.Printf("[tennis] upload rawFN=%s fileName=%s", rawFN, fileName)
	if !strings.HasSuffix(strings.ToLower(fileName), ".zip") {
		http.Error(w, "only .zip", 400)
		return
	}
	// 手机端固定上传文件名 tennis_backup_temp.zip（或已存在同名文件）时，加上时间戳防止覆盖及被 cleanupOldSnapshots 误删
	if strings.EqualFold(fileName, "tennis_backup_temp.zip") {
		fileName = fmt.Sprintf("tennis_snapshot_%s.zip", time.Now().Format("20060102_150405"))
	} else if _, err := os.Stat(filepath.Join(storageDir, fileName)); err == nil {
		ext := filepath.Ext(fileName)
		base := strings.TrimSuffix(fileName, ext)
		fileName = fmt.Sprintf("%s_%s%s", base, time.Now().Format("20060102_150405"), ext)
	}
	tmpPath := filepath.Join(storageDir, fileName+".part")
	dst, err := os.Create(tmpPath)
	if err != nil {
		http.Error(w, "create: "+err.Error(), 500)
		return
	}
	n, err := io.Copy(dst, file)
	dst.Close()
	if err != nil {
		os.Remove(tmpPath)
		http.Error(w, "save: "+err.Error(), 500)
		return
	}
	finalPath := filepath.Join(storageDir, fileName)
	if err := os.Rename(tmpPath, finalPath); err != nil {
		os.Remove(tmpPath)
		http.Error(w, "rename: "+err.Error(), 500)
		return
	}
	if _, err := os.Stat(finalPath); err != nil {
		log.Printf("[tennis] ERROR: file missing after rename finalPath=%s err=%v", finalPath, err)
		http.Error(w, "file missing after save: "+err.Error(), 500)
		return
	}
	log.Printf("[tennis] saved %d bytes to %s", n, finalPath)

	now := time.Now().Unix()
	res, err := db.Exec(
		"INSERT INTO snapshots(project, file_name, size_bytes, created_at) VALUES(?,?,?,?)",
		"tennis", fileName, n, now,
	)
	if err != nil {
		http.Error(w, "db: "+err.Error(), 500)
		return
	}
	id, _ := res.LastInsertId()

	// 同步导入，把统计结果返回给客户端
	log.Printf("[tennis] about to import zip finalPath=%s size=%d", finalPath, n)
	stats, importErr := ImportSnapshotZip(db, finalPath, mediaRoot)
	if importErr != nil {
		log.Printf("[tennis] import fail: %v", importErr)
		util.WriteJSON(w, 200, map[string]any{
			"id": id, "fileName": fileName, "sizeBytes": n, "createdAt": now,
			"importing": false, "error": importErr.Error(),
		})
		return
	}
	log.Printf("[tennis] import ok: %s, new=%d update=%d courts=%d partners=%d",
		fileName, stats.RecordsNew, stats.RecordsUpdate, stats.CourtsTotal, stats.PartnersTotal)

	// cleanup 放到 import 之后，避免刚写进去的新 zip 被清理掉（tennis_backup_temp.zip 这种固定文件名每次都占最新位置，刚好被 MAX_BACKUPS 清掉）
	cleanupOldSnapshots(db, storageDir, "tennis", MAX_BACKUPS)

	util.WriteJSON(w, 200, map[string]any{
		"id": id, "fileName": fileName, "sizeBytes": n, "createdAt": now,
		"importing":     false,
		"recordsNew":    stats.RecordsNew,
		"recordsUpdate": stats.RecordsUpdate,
		"courtsTotal":   stats.CourtsTotal,
		"partnersTotal": stats.PartnersTotal,
	})
}

func downloadLatest(w http.ResponseWriter, r *http.Request, db *sql.DB, storageDir string, mediaRoot string) {
	row := db.QueryRow(
		"SELECT file_name FROM snapshots WHERE project='tennis' ORDER BY created_at DESC LIMIT 1",
	)
	var name string
	if err := row.Scan(&name); err != nil {
		// DB 里没有快照记录 → 直接实时打包
		log.Printf("[tennis] snapshot/latest: no snapshots in DB, fallback to live export")
		liveExport(w, r, db, mediaRoot)
		return
	}
	fullPath := filepath.Join(storageDir, name)
	if _, err := os.Stat(fullPath); os.IsNotExist(err) {
		// cleanup 把磁盘文件删了，DB 记录还在 → 实时打包兜底
		log.Printf("[tennis] snapshot/latest: disk file missing (%s), fallback to live export", name)
		liveExport(w, r, db, mediaRoot)
		return
	}
	log.Printf("[tennis] snapshot/latest: serving %s", name)
	sendFile(w, r, fullPath, name)
}

// liveExport 从当前 DB + mediaRoot 实时打包 zip 返回（供 snapshot/latest 兜底，也被 /api/tennis/export 直接调用）
func liveExport(w http.ResponseWriter, r *http.Request, db *sql.DB, mediaRoot string) {
	start := time.Now()
	tmp, err := os.CreateTemp("", "tennis_export_*.zip")
	if err != nil {
		log.Printf("[tennis] liveExport create temp fail: %v", err)
		http.Error(w, "create temp: "+err.Error(), 500)
		return
	}
	tmpPath := tmp.Name()
	tmp.Close()
	defer os.Remove(tmpPath)

	if err := ExportZipFromDB(db, mediaRoot, tmpPath); err != nil {
		log.Printf("[tennis] liveExport zip fail: %v", err)
		http.Error(w, "export: "+err.Error(), 500)
		return
	}
	info, _ := os.Stat(tmpPath)
	log.Printf("[tennis] liveExport ok: %d MB, took %v", info.Size()/1024/1024, time.Since(start))
	fileName := fmt.Sprintf("tennis_export_%d.zip", time.Now().Unix())
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, fileName))
	w.Header().Set("Content-Type", "application/zip")
	sendFile(w, r, tmpPath, fileName)
}

func downloadSnapshot(w http.ResponseWriter, r *http.Request, db *sql.DB, storageDir string, id int64) {
	var name string
	if err := db.QueryRow(
		"SELECT file_name FROM snapshots WHERE id=? AND project='tennis'", id,
	).Scan(&name); err != nil {
		http.Error(w, "not found", 404)
		return
	}
	sendFile(w, r, filepath.Join(storageDir, name), name)
}

func deleteSnapshot(w http.ResponseWriter, r *http.Request, db *sql.DB, storageDir string, id int64) {
	var name string
	if err := db.QueryRow(
		"SELECT file_name FROM snapshots WHERE id=? AND project='tennis'", id,
	).Scan(&name); err != nil {
		http.Error(w, "not found", 404)
		return
	}
	db.Exec("DELETE FROM snapshots WHERE id=?", id)
	os.Remove(filepath.Join(storageDir, name))
	util.WriteJSON(w, 200, map[string]string{"status": "deleted"})
}

func listAllSnapshots(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	rows, err := db.Query(
		"SELECT id, file_name, size_bytes, created_at FROM snapshots WHERE project='tennis' ORDER BY created_at DESC",
	)
	if err != nil {
		http.Error(w, "db error", 500)
		return
	}
	defer rows.Close()
	list := []map[string]any{}
	for rows.Next() {
		var id, size, createdAt int64
		var fn string
		if err := rows.Scan(&id, &fn, &size, &createdAt); err != nil {
			http.Error(w, "scan error", 500)
			return
		}
		list = append(list, map[string]any{
			"id": id, "fileName": fn, "sizeBytes": size, "createdAt": createdAt,
		})
	}
	util.WriteJSON(w, 200, list)
}

func cleanupOldSnapshots(db *sql.DB, storageDir, project string, keep int) {
	rows, err := db.Query(
		"SELECT id, file_name FROM snapshots WHERE project=? ORDER BY created_at DESC", project,
	)
	if err != nil {
		return
	}
	type rec struct {
		id       int64
		fileName string
	}
	var all []rec
	for rows.Next() {
		var r rec
		rows.Scan(&r.id, &r.fileName)
		all = append(all, r)
	}
	rows.Close()
	if len(all) <= keep {
		return
	}
	keptFiles := map[string]bool{}
	for _, r := range all[:keep] {
		keptFiles[r.fileName] = true
	}
	for _, r := range all[keep:] {
		db.Exec("DELETE FROM snapshots WHERE id=?", r.id)
		// 仅当该文件名不再被保留的快照引用时才删磁盘文件，避免历史同名记录误删最新快照
		if !keptFiles[r.fileName] {
			os.Remove(filepath.Join(storageDir, r.fileName))
		}
	}
}

// ---- 视频元信息 ----

type VideoMeta struct {
	ID         int64  `json:"id"`
	MatchID    string `json:"matchId"`
	VideoPath  string `json:"videoPath"`
	FileSize   int64  `json:"fileSize"`
	DurationMS int64  `json:"durationMs"`
	CreatedAt  int64  `json:"createdAt"`
}

func videoMeta(w http.ResponseWriter, r *http.Request, db *sql.DB, matchID string) {
	var v VideoMeta
	err := db.QueryRow(
		"SELECT id, match_id, video_path, file_size, duration_ms, created_at FROM videos WHERE match_id=?",
		matchID,
	).Scan(&v.ID, &v.MatchID, &v.VideoPath, &v.FileSize, &v.DurationMS, &v.CreatedAt)
	if err != nil {
		if err == sql.ErrNoRows {
			http.Error(w, "not found", 404)
			return
		}
		http.Error(w, "db error", 500)
		return
	}
	util.WriteJSON(w, 200, v)
}

// upsertVideoMeta 手机端/PC 在视频落盘后调这个注册元信息。
func upsertVideoMeta(w http.ResponseWriter, r *http.Request, db *sql.DB, matchID string) {
	var body struct {
		VideoPath  string `json:"videoPath"`
		FileSize   int64  `json:"fileSize"`
		DurationMS int64  `json:"durationMs"`
	}
	if err := util.DecodeJSON(r, &body); err != nil {
		http.Error(w, "bad json: "+err.Error(), 400)
		return
	}
	if body.VideoPath == "" {
		http.Error(w, "videoPath required", 400)
		return
	}
	_, err := db.Exec(`
		INSERT INTO videos(match_id, video_path, file_size, duration_ms) VALUES(?,?,?,?)
		ON CONFLICT(match_id) DO UPDATE SET
			video_path=excluded.video_path,
			file_size=excluded.file_size,
			duration_ms=excluded.duration_ms
	`, matchID, body.VideoPath, body.FileSize, body.DurationMS)
	if err != nil {
		http.Error(w, "db error: "+err.Error(), 500)
		return
	}
	util.WriteJSON(w, 200, map[string]string{"status": "ok"})
}

func deleteVideoMeta(w http.ResponseWriter, r *http.Request, db *sql.DB, matchID string) {
	db.Exec("DELETE FROM videos WHERE match_id=?", matchID)
	util.WriteJSON(w, 200, map[string]string{"status": "deleted"})
}

func listVideos(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	rows, err := db.Query(
		"SELECT id, match_id, video_path, file_size, duration_ms, created_at FROM videos ORDER BY created_at DESC",
	)
	if err != nil {
		http.Error(w, "db error", 500)
		return
	}
	defer rows.Close()
	list := []VideoMeta{}
	for rows.Next() {
		var v VideoMeta
		if err := rows.Scan(&v.ID, &v.MatchID, &v.VideoPath, &v.FileSize, &v.DurationMS, &v.CreatedAt); err != nil {
			http.Error(w, "scan error", 500)
			return
		}
		list = append(list, v)
	}
	util.WriteJSON(w, 200, list)
}

// ---- 比赛记录 CRUD ----

func tennisRecordsList(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			rows, err := db.Query("SELECT * FROM tennis_records ORDER BY timestamp DESC")
			if err != nil {
				http.Error(w, "db error", 500)
				return
			}
			defer rows.Close()
			list := scanRows(rows)
			util.WriteJSON(w, 200, list)
		case http.MethodPost:
			// 新增：走 tennisGenericOne 但 id 为空字符串 → ParseInt → 0 → buildUpsert 跳过 id 列 → SQLite 自增
			tennisGenericOne(db, "tennis_records", "/api/tennis/records")(w, r)
		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

func tennisRecordOne(db *sql.DB) http.HandlerFunc {
	return tennisGenericOne(db, "tennis_records", "/api/tennis/records/")
}

// ---- 场地 CRUD ----

func tennisCourtsList(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			rows, err := db.Query("SELECT * FROM courts ORDER BY id DESC")
			if err != nil {
				http.Error(w, "db error", 500)
				return
			}
			defer rows.Close()
			list := scanRows(rows)
			util.WriteJSON(w, 200, list)
		case http.MethodPost:
			// 新增 court：复用 tennisGenericOne 的 upsert 逻辑（id=0，不传 id 列让 SQLite 自增）
			tennisGenericOne(db, "courts", "/api/tennis/courts/")(w, r)
		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

func tennisCourtOne(db *sql.DB) http.HandlerFunc {
	return tennisGenericOne(db, "courts", "/api/tennis/courts/")
}

// ---- 球友 CRUD ----

func tennisPartnersList(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			// 新增（不指定 id，SQLite 自动分配）
			raw, _ := io.ReadAll(r.Body)
			// 去掉 UTF-8 BOM（Windows 客户端常带）
			raw = bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})
			body := map[string]any{}
			if len(raw) > 0 {
				json.Unmarshal(raw, &body)
			}
			// 去掉 id，让 SQLite 自动分配（POST 永远新增）
			delete(body, "id")
			// 默认 created_date = 当天
			cd := ""
			if v, ok := body["created_date"]; ok {
				cd = fmt.Sprintf("%v", v)
			} else if v, ok := body["createdDate"]; ok {
				cd = fmt.Sprintf("%v", v)
			}
			if cd == "" {
				cd = time.Now().Format("2006-01-02")
			}
			body["created_date"] = cd
			// avatar 也兼容 camelCase → snake_case
			if _, ok := body["avatar"]; !ok {
				if av2, ok2 := body["avatarUrl"]; ok2 {
					body["avatar"] = av2
				}
			}
			cols, args := buildUpsert("partners", body, 0)
			// id<=0 时不要让 buildUpsert 强行带上 id 列，让 SQLite 自增
			if len(cols) > 0 && cols[0] == "id" {
				if v, ok := args[0].(int64); ok && v <= 0 {
					cols = cols[1:]
					args = args[1:]
				}
			}
			if len(cols) == 0 {
				http.Error(w, "empty body", 400)
				return
			}
			qmarks := make([]string, len(cols))
			for i := range qmarks {
				qmarks[i] = "?"
			}
			q := fmt.Sprintf("INSERT INTO partners (%s) VALUES(%s)", strings.Join(cols, ","), strings.Join(qmarks, ","))
			res, err := db.Exec(q, args...)
			if err != nil {
				http.Error(w, "db: "+err.Error(), 500)
				return
			}
			newId, _ := res.LastInsertId()
			util.WriteJSON(w, 200, map[string]int64{"id": newId})
			return
		}
		rows, err := db.Query("SELECT * FROM partners ORDER BY partner_type, gender, name COLLATE NOCASE")
		if err != nil {
			http.Error(w, "db error", 500)
			return
		}
		defer rows.Close()
		list := scanRows(rows)
		util.WriteJSON(w, 200, list)
	}
}

func tennisPartnerOne(db *sql.DB) http.HandlerFunc {
	return tennisGenericOne(db, "partners", "/api/tennis/partners/")
}

// partnerAvatarUpload POST multipart file → 存 storage/tennis/partners/，更新 partners.avatar
// URL: /api/tennis/partners/avatar/{id}
func partnerAvatarUpload(db *sql.DB, mediaRoot string) http.HandlerFunc {
	exts := map[string]bool{".jpg": true, ".jpeg": true, ".png": true, ".gif": true, ".webp": true}
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", 405)
			return
		}
		path := strings.TrimPrefix(r.URL.Path, "/api/tennis/partners/avatar/")
		path = strings.TrimSuffix(path, "/")
		id, err := strconv.ParseInt(path, 10, 64)
		if err != nil {
			http.Error(w, "invalid id", 400)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 10<<20)
		if err := r.ParseMultipartForm(8 << 20); err != nil {
			util.WriteJSON(w, 400, map[string]string{"error": "invalid multipart: " + err.Error()})
			return
		}
		var fh *multipart.FileHeader
		if files := r.MultipartForm.File["file"]; len(files) > 0 {
			fh = files[0]
		} else if files := r.MultipartForm.File["files"]; len(files) > 0 {
			fh = files[0]
		}
		if fh == nil {
			util.WriteJSON(w, 400, map[string]string{"error": "no file"})
			return
		}
		ext := strings.ToLower(filepath.Ext(fh.Filename))
		if !exts[ext] {
			util.WriteJSON(w, 400, map[string]string{"error": "unsupported type"})
			return
		}
		dir := filepath.Join(mediaRoot, "tennis", "partners")
		os.MkdirAll(dir, 0o755)
		name := fmt.Sprintf("partner_%d_%d%s", id, time.Now().UnixMilli(), ext)
		src, err := fh.Open()
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		dst, err := os.Create(filepath.Join(dir, name))
		if err != nil {
			src.Close()
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		_, err = io.Copy(dst, src)
		dst.Close()
		src.Close()
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		// relPath 必须以 storageRoot 为根（media.Handler 用 storageRoot 做 http.Dir 根）
		// 统一用 buildPartnerAvatarPath（定义在 data.go，同包）输出标准格式 tennislog/tennis/partners/xxx.jpg
		relPath := buildPartnerAvatarPath(name)
		if _, err := db.Exec(`UPDATE partners SET avatar=? WHERE id=?`, relPath, id); err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		util.WriteJSON(w, 200, map[string]string{"avatar": relPath})
	}
}

// tennisPartnersStats 返回每个球友在 tennis_records 中的统计：总场次 + 最近一场时间
// tennis_records.partner 字段分隔符混乱：中文顿号、英文逗号、中文逗号
// 名字可以含空格（英文名 Hui Liu），所以空格不当分隔符
func tennisPartnersStats(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		rows, err := db.Query(`
			SELECT partner, timestamp FROM tennis_records
			WHERE is_cancelled = 0 AND partner != '' AND partner IS NOT NULL
			  AND timestamp <= ?
		`, time.Now().UnixMilli())
		if err != nil {
			http.Error(w, "db error", 500)
			return
		}
		defer rows.Close()

		type stat struct {
			Total  int   `json:"total"`
			LastAt int64 `json:"last_at"`
		}
		// key = 小写名字，value = 统计
		m := map[string]*stat{}
		// key = 小写名字，value = 原始名字（优先取 partners 表里的）
		canonicalName := map[string]string{}

		// 先加载 partners 表建立 canonical 映射
		prows, _ := db.Query("SELECT id, name FROM partners")
		if prows != nil {
			for prows.Next() {
				var id int64
				var name string
				if prows.Scan(&id, &name) == nil {
					// partners 表的名字也做完整清理（手机端可能带引号/空格）
					cleaned := strings.Trim(strings.TrimSpace(name), "'\"` ")
					if cleaned == "" {
						continue
					}
					canonicalName[strings.ToLower(cleaned)] = cleaned
				}
			}
			prows.Close()
		}

		for rows.Next() {
			var partnerStr string
			var ts int64
			if err := rows.Scan(&partnerStr, &ts); err != nil {
				continue
			}
			// 只按顿号和逗号分，空格不当分隔符
			for _, name := range strings.FieldsFunc(partnerStr, func(r rune) bool {
				return r == '、' || r == ',' || r == '，'
			}) {
				name = strings.TrimSpace(name)
				// 清理尾部多余的引号
				name = strings.Trim(name, "'\"` ")
				if name == "" {
					continue
				}
				key := strings.ToLower(name)
				s, ok := m[key]
				if !ok {
					s = &stat{}
					m[key] = s
				}
				s.Total++
				if ts > s.LastAt {
					s.LastAt = ts
				}
				// 如果 partners 表里有这个名字，用 partners 的版本
				if orig, exists := canonicalName[key]; exists {
					name = orig
				} else {
					canonicalName[key] = name
				}
			}
		}

		type out struct {
			Name   string `json:"name"`
			Total  int    `json:"total"`
			LastAt int64  `json:"last_at"`
		}
		result := make([]out, 0, len(m))
		for key, s := range m {
			result = append(result, out{canonicalName[key], s.Total, s.LastAt})
		}
		// 按 total 倒序
		sort.Slice(result, func(i, j int) bool { return result[i].Total > result[j].Total })
		util.WriteJSON(w, 200, result)
	}
}

// tennisGenericOne 通用 upsert/delete handler。Body JSON 必须带 id 字段。
// routePrefix 是实际注册的路由前缀（如 "/api/tennis/records/"），
// table 是真实的数据库表名（如 "tennis_records"），两者不一定一致。
func tennisGenericOne(db *sql.DB, table string, routePrefix string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				log.Printf("[PANIC] tennisGenericOne table=%s routePrefix=%s: %v\n%s", table, routePrefix, rec, string(debug.Stack()))
				http.Error(w, "server panic", 500)
			}
		}()
		idStr := strings.TrimPrefix(r.URL.Path, routePrefix)
		idStr = strings.TrimSuffix(idStr, "/")
		id, _ := strconv.ParseInt(idStr, 10, 64)
		switch r.Method {
		case http.MethodPut, http.MethodPost:
			raw, _ := io.ReadAll(r.Body)
			raw = bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})
			body := map[string]any{}
			if len(raw) > 0 {
				json.Unmarshal(raw, &body)
			}
			cols, args := buildUpsert(table, body, id)
			if len(cols) == 0 {
				http.Error(w, "empty body", 400)
				return
			}
			qmarks := make([]string, len(cols))
			for i := range qmarks {
				qmarks[i] = "?"
			}
			q := fmt.Sprintf("INSERT OR REPLACE INTO %s (%s) VALUES(%s)",
				table, strings.Join(cols, ","), strings.Join(qmarks, ","))
			res, err := db.Exec(q, args...)
			if err != nil {
				http.Error(w, "db: "+err.Error(), 500)
				return
			}
			// 返回新插入的 id（POST 新增场景有用）
			resp := map[string]any{"status": "ok"}
			if newID, e := res.LastInsertId(); e == nil {
				resp["id"] = newID
			}
			util.WriteJSON(w, 200, resp)
		case http.MethodDelete:
			db.Exec(fmt.Sprintf("DELETE FROM %s WHERE id=?", table), id)
			util.WriteJSON(w, 200, map[string]string{"status": "deleted"})
		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

// ---- 通用 DB helpers ----

func scanRows(rows *sql.Rows) []map[string]any {
	cols, _ := rows.Columns()
	list := []map[string]any{}
	for rows.Next() {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			continue
		}
		row := map[string]any{}
		for i, c := range cols {
			row[c] = vals[i]
		}
		list = append(list, row)
	}
	return list
}

func buildUpsert(table string, body map[string]any, id int64) ([]string, []any) {
	colMap := map[string]string{
		// tennis_records
		"id":                    "id",
		"timestamp":             "timestamp",
		"durationMinutes":       "duration_minutes",
		"courtId":               "court_id",
		"partner":               "partner",
		"type":                  "type",
		"appointType":           "appoint_type",
		"fee":                   "fee",
		"notes":                 "notes",
		"tags":                  "tags",
		"matchMode":             "match_mode",
		"score":                 "score",
		"isCancelled":           "is_cancelled",
		"courtNameCustom":       "court_name_custom",
		"imagePaths":            "image_paths",
		"opponentName":          "opponent_name",
		"transportationMode":    "transportation_mode",
		"transportationFee":     "transportation_fee",
		"matchParticipantCount": "match_participant_count",
		"matchResult":           "match_result",
		"discountPercentage":    "discount_percentage",
		"usedStringingRecordId": "used_stringing_record_id",
		"trainingIntensity":     "training_intensity",
		"travelMinutes":         "travel_minutes",
		// courts
		"name":       "name",
		"location":   "location",
		"courtType":  "type", // court 的 type 字段避免和通用 type 冲突？其实不冲突，每个表独立
		"rating":     "rating",
		"facilities": "facilities",
		"otherTags":  "other_tags",
		"distance":   "distance",
		// partners
		"skillLevel": "skill_level",
		"totalPlays": "total_plays",
		"lastPlayAt": "last_play_at",
		"createdAt":  "created_at",
	}
	var cols []string
	var args []any
	// id 处理：body 显式传了，或 URL path 解析出来非 0 → 用它；否则跳过 id 列让 SQLite 自增
	bodyHasID := body["id"] != nil
	useExplicitID := bodyHasID || id != 0
	if useExplicitID {
		cols = append(cols, "id")
		if bodyHasID {
			switch x := body["id"].(type) {
			case float64:
				args = append(args, int64(x))
			default:
				args = append(args, id)
			}
		} else {
			args = append(args, id)
		}
	}
	// 其他字段
	for k, v := range body {
		if k == "id" {
			continue
		}
		dbCol, ok := colMap[k]
		if !ok {
			// 简单 fallback：snake_case 转换
			dbCol = toSnake(k)
		}
		cols = append(cols, dbCol)
		args = append(args, v)
	}
	return cols, args
}

func toSnake(s string) string {
	var out []rune
	for i, r := range s {
		if i > 0 && r >= 'A' && r <= 'Z' {
			out = append(out, '_')
		}
		out = append(out, toLowerRune(r))
	}
	return string(out)
}

func toLowerRune(r rune) rune {
	if r >= 'A' && r <= 'Z' {
		return r + 32
	}
	return r
}

// ---- helpers ----

func sanitizeName(name string) string {
	name = filepath.Base(name)
	name = strings.ReplaceAll(name, "..", "")
	name = strings.TrimSpace(name)
	if name == "" {
		name = fmt.Sprintf("backup_%d.zip", time.Now().Unix())
	}
	return name
}

func sendFile(w http.ResponseWriter, r *http.Request, absPath, fileName string) {
	if _, err := os.Stat(absPath); err != nil {
		http.Error(w, "file missing", 404)
		return
	}
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, fileName))
	http.ServeFile(w, r, absPath)
}

// tennisTagsHandler GET=列表, POST=新增
func tennisTagsHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodPost:
			var body struct {
				Name  string `json:"name"`
				Color string `json:"color"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				http.Error(w, "bad json", 400)
				return
			}
			body.Name = strings.TrimSpace(body.Name)
			if body.Name == "" {
				http.Error(w, "name required", 400)
				return
			}
			if body.Color == "" {
				body.Color = "#FF9800"
			}
			res, err := db.Exec(`INSERT OR IGNORE INTO tags (name, color) VALUES (?, ?)`, body.Name, body.Color)
			if err != nil {
				http.Error(w, err.Error(), 500)
				return
			}
			id, _ := res.LastInsertId()
			util.WriteJSON(w, 200, map[string]any{"id": id, "name": body.Name, "color": body.Color})
		case http.MethodGet:
			// 复用原来的聚合逻辑
			tennisTagsList(db)(w, r)
		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

// tennisTagsItemHandler PUT=更新, DELETE=删除
func tennisTagsItemHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/api/tennis/tags/")
		path = strings.TrimSuffix(path, "/")
		id, err := strconv.ParseInt(path, 10, 64)
		if err != nil {
			http.Error(w, "invalid id", 400)
			return
		}
		switch r.Method {
		case http.MethodPut:
			var body struct {
				Name  string `json:"name"`
				Color string `json:"color"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				http.Error(w, "bad json", 400)
				return
			}
			if _, err := db.Exec(`UPDATE tags SET name=?, color=? WHERE id=?`,
				strings.TrimSpace(body.Name), body.Color, id); err != nil {
				http.Error(w, err.Error(), 500)
				return
			}
			util.WriteJSON(w, 200, map[string]string{"status": "ok"})
		case http.MethodDelete:
			if _, err := db.Exec(`DELETE FROM tags WHERE id=?`, id); err != nil {
				http.Error(w, err.Error(), 500)
				return
			}
			util.WriteJSON(w, 200, map[string]string{"status": "ok"})
		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

func tennisTagsList(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		// 1. 先查独立 tags 表（手机端同步过来的）
		type tagBase struct {
			ID    int    `json:"id"`
			Name  string `json:"name"`
			Color string `json:"color"`
		}
		tagMap := map[string]*tagBase{}
		if rows, err := db.Query(`SELECT id, name, color FROM tags`); err == nil {
			for rows.Next() {
				var id int
				var name, color string
				if rows.Scan(&id, &name, &color) == nil {
					tagMap[name] = &tagBase{ID: id, Name: name, Color: color}
				}
			}
			rows.Close()
		}

		// 1.5 加载球友性别映射，用于关联「男」「女」标签统计
		partnerGender := map[string]string{}
		if pRows, pErr := db.Query(`SELECT name, gender FROM partners WHERE gender IN ('男', '女')`); pErr == nil {
			for pRows.Next() {
				var pName, pGen string
				if pRows.Scan(&pName, &pGen) == nil {
					pName = strings.TrimSpace(pName)
					if pName != "" {
						partnerGender[pName] = pGen
					}
				}
			}
			pRows.Close()
		}

		// 2. 从 tennis_records 动态聚合 count
		rows, err := db.Query(`SELECT partner, type, tags, is_cancelled FROM tennis_records`)
		if err != nil {
			http.Error(w, "db error", 500)
			return
		}
		defer rows.Close()

		counts := map[string]int{}
		for rows.Next() {
			var prt, tp, tgs sql.NullString
			var cancelled int
			if rows.Scan(&prt, &tp, &tgs, &cancelled) != nil {
				continue
			}
			if cancelled == 1 {
				continue
			}
			seen := map[string]bool{}
			if prt.Valid && strings.TrimSpace(prt.String) != "" {
				rawP := strings.TrimSpace(prt.String)
				if g := partnerGender[rawP]; g != "" && !seen[g] {
					seen[g] = true
					counts[g]++
				}
				for _, pPart := range strings.FieldsFunc(rawP, func(r rune) bool {
					return r == '、' || r == ',' || r == '，' || r == ' ' || r == '\t'
				}) {
					pPart = strings.TrimSpace(pPart)
					if g := partnerGender[pPart]; g != "" && !seen[g] {
						seen[g] = true
						counts[g]++
					}
				}
			}
			sources := []string{}
			if tp.Valid && strings.TrimSpace(tp.String) != "" {
				sources = append(sources, tp.String)
			}
			if tgs.Valid && strings.TrimSpace(tgs.String) != "" {
				sources = append(sources, tgs.String)
			}
			for _, src := range sources {
				for _, tag := range splitTags(src) {
					tag = strings.TrimSpace(tag)
					if tag == "" || seen[tag] {
						continue
					}
					seen[tag] = true
					counts[tag]++
				}
			}
		}

		// 3. 合并：tags 表里的全部返回 + 动态聚合里但 tags 表没有的也返回
		type row struct {
			ID    int    `json:"id"`
			Name  string `json:"name"`
			Color string `json:"color"`
			Count int    `json:"count"`
		}
		list := []row{}
		for name, base := range tagMap {
			list = append(list, row{ID: base.ID, Name: name, Color: base.Color, Count: counts[name]})
		}
		for name, cnt := range counts {
			if _, ok := tagMap[name]; !ok {
				list = append(list, row{ID: 0, Name: name, Color: "#FF9800", Count: cnt})
			}
		}
		sort.Slice(list, func(i, j int) bool {
			if list[i].Count != list[j].Count {
				return list[i].Count > list[j].Count
			}
			return list[i].Name < list[j].Name
		})

		util.WriteJSON(w, 200, list)
	}
}

// tennisMatchWatchingList GET /api/tennis/match-watching
func tennisMatchWatchingList(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", 405)
			return
		}
		rows, err := db.Query(`SELECT id,timestamp,title,location,price,description,image_paths,cover_image_path,notes
			FROM match_watching_records ORDER BY timestamp DESC`)
		if err != nil {
			http.Error(w, "db error", 500)
			return
		}
		defer rows.Close()
		type rec struct {
			ID             int64   `json:"id"`
			Timestamp      int64   `json:"timestamp"`
			Title          string  `json:"title"`
			Location       string  `json:"location"`
			Price          float64 `json:"price"`
			Description    string  `json:"description"`
			ImagePaths     string  `json:"image_paths"`
			CoverImagePath string  `json:"cover_image_path"`
			Notes          string  `json:"notes"`
		}
		var out []rec
		for rows.Next() {
			var o rec
			if rows.Scan(&o.ID, &o.Timestamp, &o.Title, &o.Location, &o.Price,
				&o.Description, &o.ImagePaths, &o.CoverImagePath, &o.Notes) != nil {
				continue
			}
			out = append(out, o)
		}
		util.WriteJSON(w, 200, out)
	}
}

// tennisAIReportsList GET /api/tennis/ai-reports
func tennisAIReportsList(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", 405)
			return
		}
		rows, err := db.Query(`SELECT id,timestamp,content,summary FROM ai_reports ORDER BY timestamp DESC`)
		if err != nil {
			http.Error(w, "db error", 500)
			return
		}
		defer rows.Close()
		type rec struct {
			ID        int64  `json:"id"`
			Timestamp int64  `json:"timestamp"`
			Content   string `json:"content"`
			Summary   string `json:"summary"`
		}
		var out []rec
		for rows.Next() {
			var o rec
			if rows.Scan(&o.ID, &o.Timestamp, &o.Content, &o.Summary) != nil {
				continue
			}
			out = append(out, o)
		}
		util.WriteJSON(w, 200, out)
	}
}

// tennisPhotosList GET /api/tennis/photos — 从各表聚合所有 image_paths + cover_image_path
func tennisPhotosList(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", 405)
			return
		}
		type photoItem struct {
			Path      string `json:"path"`
			Source    string `json:"source"` // 来源表
			SourceID  int64  `json:"source_id"`
			Timestamp int64  `json:"timestamp"`
			Caption   string `json:"caption"`
		}
		var all []photoItem

		// 1. tennis_records.image_paths
		if rows, err := db.Query(`SELECT id,timestamp,court_name_custom,court_id,image_paths FROM tennis_records WHERE image_paths<>'' AND image_paths IS NOT NULL`); err == nil {
			defer rows.Close()
			for rows.Next() {
				var id, ts, courtID int64
				var paths, courtNameCustom sql.NullString
				if rows.Scan(&id, &ts, &courtNameCustom, &courtID, &paths) != nil {
					continue
				}
				for _, p := range splitPaths(paths.String) {
					if p == "" {
						continue
					}
					all = append(all, photoItem{Path: p, Source: "records", SourceID: id, Timestamp: ts,
						Caption: courtNameCustom.String})
				}
			}
		}
		// 2. courts.image_paths
		if rows, err := db.Query(`SELECT id,name,image_paths FROM courts WHERE image_paths<>'' AND image_paths IS NOT NULL`); err == nil {
			defer rows.Close()
			for rows.Next() {
				var id int64
				var name, paths sql.NullString
				if rows.Scan(&id, &name, &paths) != nil {
					continue
				}
				for _, p := range splitPaths(paths.String) {
					if p == "" {
						continue
					}
					all = append(all, photoItem{Path: p, Source: "courts", SourceID: id, Caption: name.String})
				}
			}
		}
		// 3. match_watching_records (image_paths + cover_image_path)
		if rows, err := db.Query(`SELECT id,timestamp,title,image_paths,cover_image_path FROM match_watching_records`); err == nil {
			defer rows.Close()
			for rows.Next() {
				var id, ts int64
				var title, paths, cover sql.NullString
				if rows.Scan(&id, &ts, &title, &paths, &cover) != nil {
					continue
				}
				for _, p := range splitPaths(paths.String) {
					if p == "" {
						continue
					}
					all = append(all, photoItem{Path: p, Source: "match_watching", SourceID: id, Timestamp: ts, Caption: title.String})
				}
				if cover.String != "" {
					all = append(all, photoItem{Path: cover.String, Source: "match_watching", SourceID: id, Timestamp: ts, Caption: title.String + " (封面)"})
				}
			}
		}

		// 按 timestamp 降序（无时间戳的排后面）
		sort.Slice(all, func(i, j int) bool { return all[i].Timestamp > all[j].Timestamp })
		util.WriteJSON(w, 200, all)
	}
}

// splitPaths 按常见分隔符拆分图片路径字符串
func splitPaths(raw string) []string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	// TennisLog 里 imagePaths 有时用逗号、有时用换行、有时 JSON 数组
	var parts []string
	for _, seg := range strings.Split(raw, "\n") {
		for _, s := range strings.Split(seg, ",") {
			s = strings.TrimSpace(s)
			s = strings.Trim(s, "\"[]") // 去掉 JSON 痕迹
			if s != "" {
				parts = append(parts, s)
			}
		}
	}
	return parts
}

// tennisStats 轻量统计，给手机端同步前对比用。一秒出结果。
func tennisStats(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", 405)
			return
		}
		type counts struct {
			Records     int64 `json:"records"`
			Partners    int64 `json:"partners"`
			Courts      int64 `json:"courts"`
			Videos      int64 `json:"videos"`
			Snapshots   int64 `json:"snapshots"`
			LatestAt    int64 `json:"latest_at"`
			ContentHash int64 `json:"content_hash"`
		}
		var c counts
		db.QueryRow(`SELECT COUNT(*) FROM tennis_records`).Scan(&c.Records)
		db.QueryRow(`SELECT COUNT(*) FROM partners`).Scan(&c.Partners)
		db.QueryRow(`SELECT COUNT(*) FROM courts`).Scan(&c.Courts)
		db.QueryRow(`SELECT COUNT(*) FROM videos`).Scan(&c.Videos)
		db.QueryRow(`SELECT COUNT(*) FROM snapshots WHERE project='tennis'`).Scan(&c.Snapshots)
		db.QueryRow(`SELECT COALESCE(MAX(timestamp),0) FROM tennis_records WHERE is_cancelled=0`).Scan(&c.LatestAt)
		// 内容指纹：Go 侧算 CRC32（modernc sqlite 没内置函数）
		c.ContentHash = computeRecordsHash(db)
		util.WriteJSON(w, 200, c)
	}
}

// computeRecordsHash 拉所有有效记录的关键字段拼接后算 CRC32。
func computeRecordsHash(db *sql.DB) int64 {
	rows, err := db.Query(`SELECT id, timestamp, court_id, partner, appoint_type,
		COALESCE(fee,0), COALESCE(duration_minutes,0), COALESCE(score,''), COALESCE(notes,'')
		FROM tennis_records ORDER BY id`)
	if err != nil {
		return 0
	}
	defer rows.Close()
	h := crc32.NewIEEE()
	buf := make([]byte, 0, 256)
	for rows.Next() {
		var id, ts, courtID, fee, dur sql.NullInt64
		var partner, atype, score, notes sql.NullString
		if rows.Scan(&id, &ts, &courtID, &partner, &atype, &fee, &dur, &score, &notes) != nil {
			continue
		}
		buf = buf[:0]
		buf = strconv.AppendInt(buf, id.Int64, 10)
		buf = append(buf, ':')
		buf = strconv.AppendInt(buf, ts.Int64, 10)
		buf = append(buf, ':')
		buf = strconv.AppendInt(buf, courtID.Int64, 10)
		buf = append(buf, ':')
		buf = append(buf, partner.String...)
		buf = append(buf, ':')
		buf = append(buf, atype.String...)
		buf = append(buf, ':')
		buf = strconv.AppendInt(buf, fee.Int64, 10)
		buf = append(buf, ':')
		buf = strconv.AppendInt(buf, dur.Int64, 10)
		buf = append(buf, ':')
		buf = append(buf, score.String...)
		buf = append(buf, ':')
		buf = append(buf, notes.String...)
		buf = append(buf, '\n')
		h.Write(buf)
	}
	return int64(h.Sum32())
}

// splitTags 按逗号、顿号、分号拆分标签字符串。
func splitTags(s string) []string {
	replacer := strings.NewReplacer("，", ",", "、", ",", "；", ";", "；", ";", "\n", ",")
	normalized := replacer.Replace(s)
	raw := strings.FieldsFunc(normalized, func(r rune) bool {
		return r == ',' || r == ';' || r == '|'
	})
	return raw
}

// tennisGearHandler GET /api/tennis/gear — 返回手机端同步上来的穿线记录与网球耗材购买记录，
// 同时关联计算每条穿线记录在约球记录中的累计使用时长（总/高/中/低强度）并解析图片 URL。
func tennisGearHandler(db *sql.DB, mediaRoot string) http.HandlerFunc {
	type usageStat struct {
		TotalMinutes  int `json:"total_minutes"`
		HighMinutes   int `json:"high_minutes"`
		MediumMinutes int `json:"medium_minutes"`
		LowMinutes    int `json:"low_minutes"`
		Sessions      int `json:"sessions"`
	}

	resolveImages := func(raw string) []string {
		if strings.TrimSpace(raw) == "" {
			return []string{}
		}
		parts := strings.FieldsFunc(raw, func(r rune) bool { return r == '\n' || r == ',' })
		out := make([]string, 0, len(parts))
		seen := map[string]bool{}
		for _, p := range parts {
			p = strings.TrimSpace(p)
			if p == "" {
				continue
			}
			base := filepath.Base(strings.ReplaceAll(p, "\\", "/"))
			if base == "" || base == "." || base == "/" {
				continue
			}
			rel := "tennislog/media/" + base
			if _, err := os.Stat(filepath.Join(mediaRoot, "media", base)); err != nil {
				// 兜底检查 tennis/photos
				if _, err2 := os.Stat(filepath.Join(mediaRoot, "tennis", "photos", base)); err2 == nil {
					rel = "tennislog/tennis/photos/" + base
				}
			}
			u := "/api/media/stored/" + rel
			if !seen[u] {
				seen[u] = true
				out = append(out, u)
			}
		}
		return out
	}

	readPassthroughArray := func(key string) []map[string]any {
		var payload string
		if err := db.QueryRow(`SELECT payload FROM mobile_passthrough WHERE key = ?`, key).Scan(&payload); err != nil {
			return []map[string]any{}
		}
		var arr []map[string]any
		if err := json.Unmarshal([]byte(payload), &arr); err != nil || arr == nil {
			return []map[string]any{}
		}
		return arr
	}

	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", 405)
			return
		}

		// 1. 统计每条穿线记录在约球记录中的使用时长
		usageMap := map[int64]*usageStat{}
		if rows, err := db.Query(`SELECT used_stringing_record_id, duration_minutes, training_intensity FROM tennis_records WHERE used_stringing_record_id > 0 AND is_cancelled = 0`); err == nil {
			for rows.Next() {
				var sid int64
				var mins int
				var intensity string
				if rows.Scan(&sid, &mins, &intensity) != nil {
					continue
				}
				st := usageMap[sid]
				if st == nil {
					st = &usageStat{}
					usageMap[sid] = st
				}
				st.Sessions++
				st.TotalMinutes += mins
				switch strings.TrimSpace(intensity) {
				case "高":
					st.HighMinutes += mins
				case "中":
					st.MediumMinutes += mins
				case "低":
					st.LowMinutes += mins
				}
			}
			rows.Close()
		}

		// 2. 穿线记录：附带 image_urls、解析后的 feedbacks 和 usage
		stringing := readPassthroughArray("stringingRecords")
		for _, item := range stringing {
			item["image_urls"] = resolveImages(strd(item["imagePaths"]))
			id := int64d(item["id"])
			if st, ok := usageMap[id]; ok {
				item["usage"] = st
			} else {
				item["usage"] = &usageStat{}
			}
			// 解析 usageFeedbacks JSON 数组字符串
			var feedbacks []map[string]any
			if fbStr := strings.TrimSpace(strd(item["usageFeedbacks"])); fbStr != "" {
				_ = json.Unmarshal([]byte(fbStr), &feedbacks)
			}
			if feedbacks == nil {
				feedbacks = []map[string]any{}
			}
			item["feedbacks"] = feedbacks
		}
		// 排序与手机端一致：在役优先，其次按穿线日期倒序
		sort.Slice(stringing, func(i, j int) bool {
			ai, _ := stringing[i]["isArchived"].(bool)
			aj, _ := stringing[j]["isArchived"].(bool)
			if ai != aj {
				return !ai
			}
			di, dj := int64d(stringing[i]["date"]), int64d(stringing[j]["date"])
			if di != dj {
				return di > dj
			}
			return int64d(stringing[i]["id"]) > int64d(stringing[j]["id"])
		})

		// 3. 网球耗材购买记录
		consumables := readPassthroughArray("ballPurchaseRecords")
		for _, item := range consumables {
			item["image_urls"] = resolveImages(strd(item["imagePaths"]))
			if strings.TrimSpace(strd(item["category"])) == "" {
				item["category"] = "网球"
			}
		}
		sort.Slice(consumables, func(i, j int) bool {
			di, dj := int64d(consumables[i]["date"]), int64d(consumables[j]["date"])
			if di != dj {
				return di > dj
			}
			return int64d(consumables[i]["id"]) > int64d(consumables[j]["id"])
		})

		util.WriteJSON(w, 200, map[string]any{
			"stringing_records":     stringing,
			"ball_purchase_records": consumables,
		})
	}
}

func loadPassthroughSlice(db *sql.DB, key string) ([]map[string]any, error) {
	var payload string
	err := db.QueryRow(`SELECT payload FROM mobile_passthrough WHERE key = ?`, key).Scan(&payload)
	if err == sql.ErrNoRows {
		return []map[string]any{}, nil
	}
	if err != nil {
		return nil, err
	}
	var arr []map[string]any
	if err := json.Unmarshal([]byte(payload), &arr); err != nil {
		return nil, err
	}
	if arr == nil {
		arr = []map[string]any{}
	}
	return arr, nil
}

func savePassthroughSlice(db *sql.DB, key string, arr []map[string]any) error {
	if arr == nil {
		arr = []map[string]any{}
	}
	raw, err := json.Marshal(arr)
	if err != nil {
		return err
	}
	_, err = db.Exec(
		`INSERT OR REPLACE INTO mobile_passthrough (key, payload, updated_at) VALUES (?, ?, strftime('%s','now'))`,
		key, string(raw),
	)
	return err
}

func sanitizeGearItem(key string, incoming map[string]any, existing map[string]any, id int64) map[string]any {
	out := map[string]any{}
	for k, v := range existing {
		out[k] = v
	}
	for k, v := range incoming {
		// 忽略派生只读字段
		if k == "image_urls" || k == "usage" || k == "feedbacks" {
			continue
		}
		out[k] = v
	}
	out["id"] = id

	if key == "stringingRecords" {
		archived, _ := out["isArchived"].(bool)
		out["isArchived"] = archived
		if !archived {
			delete(out, "archiveReason")
			delete(out, "archiveDate")
		} else {
			if strings.TrimSpace(strd(out["archiveReason"])) == "" {
				out["archiveReason"] = "断线了"
			}
			if int64d(out["archiveDate"]) <= 0 {
				out["archiveDate"] = time.Now().UnixMilli()
			}
		}
		// 若前端直接传了 feedbacks 数组，序列化回 Android 的 usageFeedbacks JSON 字符串
		if fbRaw, ok := incoming["feedbacks"]; ok {
			if fbArr, ok := fbRaw.([]any); ok {
				if len(fbArr) == 0 {
					out["usageFeedbacks"] = ""
				} else if b, err := json.Marshal(fbArr); err == nil {
					out["usageFeedbacks"] = string(b)
				}
			}
		}
		if _, ok := out["imagePaths"]; !ok {
			out["imagePaths"] = ""
		}
		if _, ok := out["notes"]; !ok {
			out["notes"] = ""
		}
		if _, ok := out["usageFeedbacks"]; !ok {
			out["usageFeedbacks"] = ""
		}
	} else if key == "ballPurchaseRecords" {
		if strings.TrimSpace(strd(out["category"])) == "" {
			out["category"] = "网球"
		}
		if _, ok := out["imagePaths"]; !ok {
			out["imagePaths"] = ""
		}
		if _, ok := out["notes"]; !ok {
			out["notes"] = ""
		}
	}
	return out
}

func tennisGearCollectionHandler(db *sql.DB, key string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", 405)
			return
		}
		var req map[string]any
		if err := util.DecodeJSON(r, &req); err != nil {
			util.WriteJSON(w, 400, map[string]any{"error": "invalid json: " + err.Error()})
			return
		}
		arr, err := loadPassthroughSlice(db, key)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		var maxID int64
		for _, item := range arr {
			if id := int64d(item["id"]); id > maxID {
				maxID = id
			}
		}
		newID := maxID + 1
		created := sanitizeGearItem(key, req, nil, newID)
		arr = append(arr, created)
		if err := savePassthroughSlice(db, key, arr); err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		util.WriteJSON(w, 201, created)
	}
}

func tennisGearItemHandler(db *sql.DB, key string, prefix string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		idStr := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, prefix), "/")
		id, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil || id <= 0 {
			util.WriteJSON(w, 400, map[string]any{"error": "invalid id"})
			return
		}

		arr, err := loadPassthroughSlice(db, key)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		idx := -1
		for i, item := range arr {
			if int64d(item["id"]) == id {
				idx = i
				break
			}
		}
		if idx < 0 {
			util.WriteJSON(w, 404, map[string]any{"error": "记录不存在"})
			return
		}

		switch r.Method {
		case http.MethodPut:
			var req map[string]any
			if err := util.DecodeJSON(r, &req); err != nil {
				util.WriteJSON(w, 400, map[string]any{"error": "invalid json: " + err.Error()})
				return
			}
			updated := sanitizeGearItem(key, req, arr[idx], id)
			arr[idx] = updated
			if err := savePassthroughSlice(db, key, arr); err != nil {
				util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
				return
			}
			util.WriteJSON(w, 200, updated)

		case http.MethodDelete:
			arr = append(arr[:idx], arr[idx+1:]...)
			if err := savePassthroughSlice(db, key, arr); err != nil {
				util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
				return
			}
			util.WriteJSON(w, 200, map[string]any{"ok": true, "id": id})

		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}
