package main

import (
	"database/sql"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

type briefingInput struct {
	Kind      string         `json:"kind"`
	PeriodKey string         `json:"period_key"`
	Title     string         `json:"title"`
	StartDate string         `json:"start_date"`
	EndDate   string         `json:"end_date"`
	Summary   string         `json:"summary"`
	ContentMD string         `json:"content_md"`
	Metrics   map[string]any `json:"metrics"`
	Source    string         `json:"source"`
}

func resolveStorageRoot(flagVal string) string {
	if s := strings.TrimSpace(flagVal); s != "" {
		if abs, err := filepath.Abs(s); err == nil {
			return abs
		}
		return s
	}
	if exe, err := os.Executable(); err == nil {
		cand := filepath.Join(filepath.Dir(exe), "storage")
		if info, err := os.Stat(cand); err == nil && info.IsDir() {
			return cand
		}
	}
	if cwd, err := os.Getwd(); err == nil {
		cand := filepath.Join(cwd, "storage")
		if info, err := os.Stat(cand); err == nil && info.IsDir() {
			return cand
		}
	}
	return "storage"
}

func main() {
	storageFlag := flag.String("storage", "", "Path to HomeServer storage directory")
	fileFlag := flag.String("file", "", "Optional JSON file path (reads stdin if empty)")
	flag.Parse()

	var raw []byte
	var err error
	if strings.TrimSpace(*fileFlag) != "" {
		raw, err = os.ReadFile(*fileFlag)
	} else {
		raw, err = io.ReadAll(os.Stdin)
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "read input error: %v\n", err)
		os.Exit(1)
	}

	var req briefingInput
	if err := json.Unmarshal(raw, &req); err != nil {
		fmt.Fprintf(os.Stderr, "invalid json: %v\n", err)
		os.Exit(1)
	}
	req.Kind = strings.ToLower(strings.TrimSpace(req.Kind))
	if req.Kind != "weekly" && req.Kind != "monthly" && req.Kind != "custom" {
		req.Kind = "weekly"
	}
	req.Title = strings.TrimSpace(req.Title)
	req.ContentMD = strings.TrimSpace(req.ContentMD)
	if req.Title == "" || req.ContentMD == "" {
		fmt.Fprintln(os.Stderr, "title and content_md are required")
		os.Exit(1)
	}

	now := time.Now()
	if strings.TrimSpace(req.EndDate) == "" {
		req.EndDate = now.Format("2006-01-02")
	}
	if strings.TrimSpace(req.StartDate) == "" {
		req.StartDate = now.AddDate(0, 0, -6).Format("2006-01-02")
	}
	req.PeriodKey = strings.TrimSpace(req.PeriodKey)
	if req.PeriodKey == "" {
		y, wk := now.ISOWeek()
		req.PeriodKey = fmt.Sprintf("%d-W%02d", y, wk)
	}
	if strings.TrimSpace(req.Source) == "" {
		req.Source = "antigravity-schedule"
	}
	if req.Metrics == nil {
		req.Metrics = map[string]any{}
	}
	metricsBytes, _ := json.Marshal(req.Metrics)

	storageRoot := resolveStorageRoot(*storageFlag)
	if err := os.MkdirAll(storageRoot, 0o755); err != nil {
		fmt.Fprintf(os.Stderr, "mkdir storage: %v\n", err)
		os.Exit(1)
	}
	dbPath := filepath.Join(storageRoot, "review.db")
	db, err := sql.Open("sqlite", dbPath+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)")
	if err != nil {
		fmt.Fprintf(os.Stderr, "open review.db: %v\n", err)
		os.Exit(1)
	}
	defer db.Close()

	_, err = db.Exec(`
		CREATE TABLE IF NOT EXISTS periodic_briefings (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			kind TEXT NOT NULL DEFAULT 'weekly',
			period_key TEXT NOT NULL UNIQUE,
			title TEXT NOT NULL DEFAULT '',
			start_date TEXT NOT NULL DEFAULT '',
			end_date TEXT NOT NULL DEFAULT '',
			summary TEXT NOT NULL DEFAULT '',
			content_md TEXT NOT NULL DEFAULT '',
			metrics_json TEXT NOT NULL DEFAULT '{}',
			source TEXT NOT NULL DEFAULT 'antigravity',
			created_at INTEGER NOT NULL DEFAULT 0,
			updated_at INTEGER NOT NULL DEFAULT 0
		);
		CREATE INDEX IF NOT EXISTS idx_briefings_end_date ON periodic_briefings(end_date DESC, updated_at DESC);
	`)
	if err != nil {
		fmt.Fprintf(os.Stderr, "init table: %v\n", err)
		os.Exit(1)
	}

	nowMs := now.UnixMilli()
	_, err = db.Exec(`
		INSERT INTO periodic_briefings (
			kind, period_key, title, start_date, end_date,
			summary, content_md, metrics_json, source, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(period_key) DO UPDATE SET
			kind = excluded.kind,
			title = excluded.title,
			start_date = excluded.start_date,
			end_date = excluded.end_date,
			summary = excluded.summary,
			content_md = excluded.content_md,
			metrics_json = excluded.metrics_json,
			source = excluded.source,
			updated_at = excluded.updated_at
	`, req.Kind, req.PeriodKey, req.Title, req.StartDate, req.EndDate,
		strings.TrimSpace(req.Summary), req.ContentMD, string(metricsBytes),
		req.Source, nowMs, nowMs)
	if err != nil {
		fmt.Fprintf(os.Stderr, "save briefing: %v\n", err)
		os.Exit(1)
	}

	var id int64
	_ = db.QueryRow(`SELECT id FROM periodic_briefings WHERE period_key = ?`, req.PeriodKey).Scan(&id)
	out, _ := json.Marshal(map[string]any{
		"ok":         true,
		"id":         id,
		"period_key": req.PeriodKey,
		"title":      req.Title,
		"db_path":    dbPath,
		"saved_at":   strconv.FormatInt(nowMs, 10),
	})
	fmt.Println(string(out))
}
