package review

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"homeserver/internal/db"
	"homeserver/internal/diary"
	"homeserver/internal/diet"
	"homeserver/internal/emr"
	"homeserver/internal/finance"
	"homeserver/internal/relation"
	"homeserver/internal/tennis"
	"homeserver/internal/topic"
	"homeserver/internal/trip"
)

func openTestDB(t *testing.T, dir, name string) *sql.DB {
	t.Helper()
	d, err := db.Open(filepath.Join(dir, name))
	if err != nil {
		t.Fatalf("open %s: %v", name, err)
	}
	t.Cleanup(func() { d.Close() })
	return d
}

func TestAnnualReviewFullLifecycleAndUpdate(t *testing.T) {
	dir := t.TempDir()
	reviewDB := openTestDB(t, dir, "review.db")
	dietDB := openTestDB(t, dir, "diet.db")
	tennisDB := openTestDB(t, dir, "tennis.db")
	topicDB := openTestDB(t, dir, "topic.db")
	diaryDB := openTestDB(t, dir, "diary.db")
	relationDB := openTestDB(t, dir, "relation.db")
	financeDB := openTestDB(t, dir, "finance.db")

	diet.InitSchema(dietDB)
	emr.InitSchema(dietDB)
	tennis.InitSchema(tennisDB)
	_ = trip.InitSchema(tennisDB)
	topic.InitSchema(topicDB)
	diary.InitSchema(diaryDB)
	relation.InitSchema(relationDB)
	finance.InitSchema(financeDB)

	tsMay := time.Date(2026, 5, 10, 12, 0, 0, 0, time.Local).UnixMilli()
	tsAug := time.Date(2026, 8, 15, 19, 0, 0, 0, time.Local).UnixMilli()

	// Seed across all 8 modules for 2026
	_, _ = financeDB.Exec(`INSERT INTO finance_monthly (month, salary, invest_tiantian, invest_eastmoney, tennis_coach, living_expense, loan_spdb, loan_cmb, loan_interest) VALUES ('2026-05', 20000, 1000, -500, 600, 5000, 100, 200, 300)`)
	_, _ = tennisDB.Exec(`INSERT INTO courts (id, name) VALUES (1, '旗忠网球中心')`)
	_, _ = tennisDB.Exec(`INSERT INTO tennis_records (id, timestamp, duration_minutes, court_id, partner, appoint_type, fee, is_cancelled) VALUES (1, ?, 120, 1, '小明', '陪练', 600, 0), (2, ?, 90, 1, '小红', '约球', 0, 0)`, tsMay, tsAug)
	_, _ = tennisDB.Exec(`INSERT INTO tickets (id, type, travel_date, from_name, to_name, price, distance_km) VALUES (1, 'TRAIN', '2026-05-01', '上海虹桥', '杭州东', 73, 159)`)
	_, _ = dietDB.Exec(`INSERT INTO diet_records (id, timestamp, title, meal_type, meal_scene, shop_name, tags) VALUES (1, ?, '牛肉面', '午餐', '堂食', '马记永', '面食')`, tsMay)
	_, _ = dietDB.Exec(`INSERT INTO patients (id, name, is_hidden) VALUES (1, '本人', 0)`)
	_, _ = dietDB.Exec(`INSERT INTO medical_records (id, patient_id, date, title, hospital_name, department, total_cost, self_paid) VALUES (1, 1, ?, '年度体检', '瑞金医院', '体检科', 800, 200)`, tsMay)
	_, _ = diaryDB.Exec(`INSERT INTO diaries (diary_date, title, content, mood, word_count, is_favorite) VALUES ('2026-05-10', '五月晴天', '打球很开心', '开心', 120, 1)`)
	_, _ = relationDB.Exec(`INSERT INTO relation_people (id, name, met_date) VALUES (1, '老友', '2026-02-01')`)
	_, _ = relationDB.Exec(`INSERT INTO relation_interactions (person_id, event_date, kind, intimacy_delta) VALUES (1, '2026-05-12', '聚餐吃饭', 5)`)
	_, _ = topicDB.Exec(`INSERT INTO topics (id, name) VALUES (1, '2026生活碎片')`)
	_, _ = topicDB.Exec(`INSERT INTO topic_items (topic_id, file_path, kind, taken_at) VALUES (1, 'a.jpg', 'image', ?)`, tsMay)

	mux := http.NewServeMux()
	Register(mux, reviewDB, Sources{
		DietDB:     dietDB,
		TennisDB:   tennisDB,
		TopicDB:    topicDB,
		DiaryDB:    diaryDB,
		RelationDB: relationDB,
		FinanceDB:  financeDB,
	}, AIConfig{})

	// 1. 首次生成 2026 年度复盘
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/review/2026/generate", nil))
	if w.Code != 200 {
		t.Fatalf("first generate status=%d body=%s", w.Code, w.Body.String())
	}
	var gen1 struct {
		Review AnnualReview `json:"review"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &gen1); err != nil {
		t.Fatalf("unmarshal gen1: %v", err)
	}
	if gen1.Review.Version != 1 || gen1.Review.Snapshot.ActiveModules != 8 {
		t.Fatalf("got version=%d active=%d, want 1 and 8", gen1.Review.Version, gen1.Review.Snapshot.ActiveModules)
	}

	// 2. 保存用户手写感悟
	noteBody := `{"user_summary":"稳步成长的一年","user_highlights":"网球坚持下来了","user_lessons":"投资要控制回撤","user_next_goals":"健康与储蓄双提升","user_score":8,"user_keywords":["自律","网球"]}`
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(http.MethodPut, "/api/review/2026/notes", strings.NewReader(noteBody)))
	if w.Code != 200 {
		t.Fatalf("save notes status=%d body=%s", w.Code, w.Body.String())
	}

	// 3. 模拟本年继续产生新数据（新增 6 月收支 & 1 场网球）
	_, _ = financeDB.Exec(`INSERT INTO finance_monthly (month, salary, living_expense) VALUES ('2026-06', 20000, 4000)`)
	_, _ = tennisDB.Exec(`INSERT INTO tennis_records (id, timestamp, duration_minutes, court_id, partner, appoint_type, fee, is_cancelled) VALUES (3, ?, 120, 1, '小明', '陪练', 300, 0)`, tsAug)

	// 4. GET 应检测到 has_updates = true 且列出 pending_diffs
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/review/2026", nil))
	if w.Code != 200 {
		t.Fatalf("GET review status=%d", w.Code)
	}
	var getRes struct {
		HasUpdates   bool       `json:"has_updates"`
		PendingDiffs []DiffItem `json:"pending_diffs"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &getRes)
	if !getRes.HasUpdates || len(getRes.PendingDiffs) < 2 {
		t.Fatalf("expected has_updates=true with diffs, got %+v", getRes)
	}

	// 5. 再次点击「更新复盘」：版本递增到 v2、快照刷新，但用户手写感悟完整保留！
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/review/2026/generate", nil))
	if w.Code != 200 {
		t.Fatalf("second generate status=%d body=%s", w.Code, w.Body.String())
	}
	var gen2 struct {
		Review  AnnualReview        `json:"review"`
		History []ReviewHistoryItem `json:"history"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &gen2)
	if gen2.Review.Version != 2 {
		t.Errorf("version = %d, want 2", gen2.Review.Version)
	}
	if gen2.Review.Snapshot.Finance.RecordedMonths != 2 || gen2.Review.Snapshot.Tennis.TotalSessions != 3 {
		t.Errorf("updated snapshot mismatch: finMonths=%d tennis=%d", gen2.Review.Snapshot.Finance.RecordedMonths, gen2.Review.Snapshot.Tennis.TotalSessions)
	}
	if gen2.Review.UserSummary != "稳步成长的一年" || gen2.Review.UserScore != 8 {
		t.Errorf("user notes were lost after update: %+v", gen2.Review)
	}
	if len(gen2.History) != 2 {
		t.Errorf("expected 2 history items, got %d", len(gen2.History))
	}

	// 6. 导出 Markdown 应包含自动报告与手写复盘
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/review/2026/export", nil))
	if w.Code != 200 || !strings.Contains(w.Body.String(), "稳步成长的一年") || !strings.Contains(w.Body.String(), "旗忠网球中心") {
		t.Fatalf("export markdown missing expected content: code=%d", w.Code)
	}
}

func TestSplitMultiNamesKeepsSpacesInsideName(t *testing.T) {
	cases := []struct {
		raw  string
		want []string
	}{
		{"Hui Liu", []string{"Hui Liu"}},
		{"Perry Ho", []string{"Perry Ho"}},
		{"hérmy '", []string{"hérmy '"}},
		{"王伟成、星星、cherry", []string{"王伟成", "星星", "cherry"}},
		{"黄冈老乡，白桦林，兵人", []string{"黄冈老乡", "白桦林", "兵人"}},
		{"Hui Liu, Perry Ho", []string{"Hui Liu", "Perry Ho"}},
		{"我身边有风、Annie.", []string{"我身边有风", "Annie."}},
		{"  Hui Liu 、 Hui Liu  ", []string{"Hui Liu"}},
	}
	for _, tc := range cases {
		got := splitMultiNames(tc.raw)
		if len(got) != len(tc.want) {
			t.Fatalf("splitMultiNames(%q) = %#v, want %#v", tc.raw, got, tc.want)
		}
		for i := range tc.want {
			if got[i] != tc.want[i] {
				t.Fatalf("splitMultiNames(%q)[%d] = %q, want %q", tc.raw, i, got[i], tc.want[i])
			}
		}
	}
}
