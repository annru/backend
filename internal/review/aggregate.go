// Package review 提供网页端「其他 -> 年度复盘」功能模块：
// 聚合人生系统全部 8 大模块（收支统计、网球日志、健康饮食、健康档案、我的旅行、我的日记、人际关系、专题管理）
// 的年度数据，自动生成结构化年度复盘报告，并支持随着本年数据持续新增随时「更新复盘」、
// 记录每次复盘版本与增量变化，同时完整保留用户手写的年度感悟与明年目标。
package review

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Sources 汇聚各子模块的只读数据库连接。任一 DB 可为 nil（单元测试或未启用时自动跳过）。
type Sources struct {
	DietDB     *sql.DB // diet_records, shops, diet_recipes, patients, medical_records
	TennisDB   *sql.DB // tennis_records, courts, partners, match_watching_records, tennis_videos, tickets
	TopicDB    *sql.DB // topics, topic_items
	DiaryDB    *sql.DB // diaries
	RelationDB *sql.DB // relation_people, relation_interactions
	FinanceDB  *sql.DB // finance_monthly
}

// NameCount 通用 Top 榜项。
type NameCount struct {
	Name  string  `json:"name"`
	Count int     `json:"count"`
	Value float64 `json:"value,omitempty"`
}

// YearSnapshot 某一年全模块聚合指标快照（落库保存以便后续对比增量变化）。
type YearSnapshot struct {
	Year            string           `json:"year"`
	ComputedAt      int64            `json:"computed_at"`
	ActiveModules   int              `json:"active_modules"`
	TotalDataPoints int              `json:"total_data_points"`
	Keywords        []string         `json:"keywords"`
	Highlights      []string         `json:"highlights"`
	MonthlyActivity []MonthlyPulse   `json:"monthly_activity"`
	Finance         FinanceStats     `json:"finance"`
	Tennis          TennisStats      `json:"tennis"`
	Diet            DietStats        `json:"diet"`
	Health          HealthStats      `json:"health"`
	Trip            TripStats        `json:"trip"`
	Diary           DiaryStats       `json:"diary"`
	Relation        RelationStats    `json:"relation"`
	Topic           TopicStats       `json:"topic"`
}

// MonthlyPulse 单月跨模块活跃度统计（1..12月）。
type MonthlyPulse struct {
	Month        string  `json:"month"` // YYYY-MM
	DietCount    int     `json:"diet_count"`
	TennisCount  int     `json:"tennis_count"`
	TripCount    int     `json:"trip_count"`
	DiaryCount   int     `json:"diary_count"`
	RelCount     int     `json:"relation_count"`
	TopicCount   int     `json:"topic_count"`
	FinanceNet   float64 `json:"finance_net"`
	HasFinance   bool    `json:"has_finance"`
	TotalActions int     `json:"total_actions"`
}

type FinanceStats struct {
	RecordedMonths  int     `json:"recorded_months"`
	Salary          float64 `json:"salary"`
	InvestTiantian  float64 `json:"invest_tiantian"`
	InvestEastmoney float64 `json:"invest_eastmoney"`
	InvestTotal     float64 `json:"invest_total"`
	TennisCoach     float64 `json:"tennis_coach"`
	TotalIncome     float64 `json:"total_income"`
	LivingExpense   float64 `json:"living_expense"`
	LoanSPDB        float64 `json:"loan_spdb"`
	LoanCMB         float64 `json:"loan_cmb"`
	LoanInterest    float64 `json:"loan_interest"`
	TotalExpense    float64 `json:"total_expense"`
	NetSavings      float64 `json:"net_savings"`
	SavingsRate     float64 `json:"savings_rate"`
	BestNetMonth    string  `json:"best_net_month"`
	BestNetValue    float64 `json:"best_net_value"`
	MaxSpendMonth   string  `json:"max_spend_month"`
	MaxSpendValue   float64 `json:"max_spend_value"`
}

type TennisStats struct {
	TotalSessions   int         `json:"total_sessions"`
	NormalSessions  int         `json:"normal_sessions"`
	CoachSessions   int         `json:"coach_sessions"`
	CancelledCount  int         `json:"cancelled_count"`
	TotalHours      float64     `json:"total_hours"`
	CoachIncome     float64     `json:"coach_income"`
	UniquePartners  int         `json:"unique_partners"`
	UniqueCourts    int         `json:"unique_courts"`
	TopPartners     []NameCount `json:"top_partners"`
	TopCourts       []NameCount `json:"top_courts"`
	PeakMonth       string      `json:"peak_month"`
	PeakMonthCount  int         `json:"peak_month_count"`
	MatchWins       int         `json:"match_wins"`
	MatchLosses     int         `json:"match_losses"`
	WatchCount      int         `json:"watch_count"`
	WatchSpend      float64     `json:"watch_spend"`
	VideoCount      int         `json:"video_count"`
}

type DietStats struct {
	TotalRecords   int         `json:"total_records"`
	ActiveDays     int         `json:"active_days"`
	PhotoCount     int         `json:"photo_count"`
	NewRecipes     int         `json:"new_recipes"`
	HomeCookCount  int         `json:"home_cook_count"`
	DineInCount    int         `json:"dine_in_count"`
	TakeoutCount   int         `json:"takeout_count"`
	ByMealType     []NameCount `json:"by_meal_type"`
	ByScene        []NameCount `json:"by_scene"`
	TopShops       []NameCount `json:"top_shops"`
	TopTags        []NameCount `json:"top_tags"`
}

type HealthStats struct {
	VisitCount    int         `json:"visit_count"`
	TotalCost     float64     `json:"total_cost"`
	InsurancePaid float64     `json:"insurance_paid"`
	SelfPaid      float64     `json:"self_paid"`
	Hospitals     []NameCount `json:"hospitals"`
	Departments   []NameCount `json:"departments"`
	RecentTitles  []string    `json:"recent_titles"`
}

type TripStats struct {
	TotalTickets    int         `json:"total_tickets"`
	CompletedTrips  int         `json:"completed_trips"`
	TotalDistanceKm float64     `json:"total_distance_km"`
	TotalSpending   float64     `json:"total_spending"`
	HotelNights     int         `json:"hotel_nights"`
	EventTickets    int         `json:"event_tickets"`
	RefundCount     int         `json:"refund_count"`
	ByType          []NameCount `json:"by_type"`
	TopDestinations []NameCount `json:"top_destinations"`
	LongestTrip     string      `json:"longest_trip"`
	LongestKm       float64     `json:"longest_km"`
}

type DiaryStats struct {
	TotalCount     int         `json:"total_count"`
	ActiveDays     int         `json:"active_days"`
	TotalWords     int         `json:"total_words"`
	AvgWords       int         `json:"avg_words"`
	FavoriteCount  int         `json:"favorite_count"`
	PeakMonth      string      `json:"peak_month"`
	PeakMonthCount int         `json:"peak_month_count"`
	TopMoods       []NameCount `json:"top_moods"`
	TopTags        []NameCount `json:"top_tags"`
	StarredTitles  []string    `json:"starred_titles"`
}

type RelationStats struct {
	InteractionCount int         `json:"interaction_count"`
	ContactedPeople  int         `json:"contacted_people"`
	NewPeopleMet     int         `json:"new_people_met"`
	TotalPeople      int         `json:"total_people"`
	NetIntimacyDelta int         `json:"net_intimacy_delta"`
	TopPeople        []NameCount `json:"top_people"`
	ByKind           []NameCount `json:"by_kind"`
}

type TopicStats struct {
	TotalItems   int         `json:"total_items"`
	ImageCount   int         `json:"image_count"`
	VideoCount   int         `json:"video_count"`
	ActiveTopics int         `json:"active_topics"`
	TopTopics    []NameCount `json:"top_topics"`
}

// DiffItem 单项数据变动描述（用于提示用户“距上次复盘有新数据”以及版本历史）。
type DiffItem struct {
	Module string `json:"module"`
	Label  string `json:"label"`
	Before string `json:"before"`
	After  string `json:"after"`
	Delta  string `json:"delta"`
}

func round2(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return math.Round(v*100) / 100
}

func parseUnixTime(ts int64) time.Time {
	if ts > 1_000_000_000_000 {
		return time.UnixMilli(ts).In(time.Local)
	}
	return time.Unix(ts, 0).In(time.Local)
}

func yearBounds(year string) (time.Time, time.Time, error) {
	y, err := strconv.Atoi(year)
	if err != nil || y < 1970 || y > 2100 {
		return time.Time{}, time.Time{}, fmt.Errorf("无效年份: %s", year)
	}
	start := time.Date(y, 1, 1, 0, 0, 0, 0, time.Local)
	end := time.Date(y+1, 1, 1, 0, 0, 0, 0, time.Local)
	return start, end, nil
}

func topMapCounts(m map[string]int, limit int) []NameCount {
	arr := make([]NameCount, 0, len(m))
	for k, v := range m {
		if strings.TrimSpace(k) == "" || v <= 0 {
			continue
		}
		arr = append(arr, NameCount{Name: k, Count: v})
	}
	sort.Slice(arr, func(i, j int) bool {
		if arr[i].Count != arr[j].Count {
			return arr[i].Count > arr[j].Count
		}
		return arr[i].Name < arr[j].Name
	})
	if limit > 0 && len(arr) > limit {
		arr = arr[:limit]
	}
	return arr
}

func monthIdxFromDate(dateStr, year string) int {
	if len(dateStr) < 7 || dateStr[:4] != year {
		return -1
	}
	m, err := strconv.Atoi(dateStr[5:7])
	if err != nil || m < 1 || m > 12 {
		return -1
	}
	return m - 1
}

// AggregateYear 聚合指定年份全部 8 个模块的年度统计快照。
func AggregateYear(src Sources, year string) (YearSnapshot, error) {
	start, end, err := yearBounds(year)
	if err != nil {
		return YearSnapshot{}, err
	}

	snap := YearSnapshot{
		Year:            year,
		ComputedAt:      time.Now().UnixMilli(),
		Keywords:        []string{},
		Highlights:      []string{},
		MonthlyActivity: make([]MonthlyPulse, 12),
	}
	for i := 0; i < 12; i++ {
		snap.MonthlyActivity[i] = MonthlyPulse{
			Month: fmt.Sprintf("%s-%02d", year, i+1),
		}
	}

	snap.Finance = aggFinance(src.FinanceDB, year, snap.MonthlyActivity)
	snap.Tennis = aggTennis(src.TennisDB, year, start, end, snap.MonthlyActivity)
	snap.Diet = aggDiet(src.DietDB, year, start, end, snap.MonthlyActivity)
	snap.Health = aggHealth(src.DietDB, start, end)
	snap.Trip = aggTrip(src.TennisDB, year, snap.MonthlyActivity)
	snap.Diary = aggDiary(src.DiaryDB, year, snap.MonthlyActivity)
	snap.Relation = aggRelation(src.RelationDB, year, snap.MonthlyActivity)
	snap.Topic = aggTopic(src.TopicDB, start, end, snap.MonthlyActivity)

	for i := range snap.MonthlyActivity {
		p := &snap.MonthlyActivity[i]
		p.TotalActions = p.DietCount + p.TennisCount + p.TripCount + p.DiaryCount + p.RelCount + p.TopicCount
	}

	active := 0
	if snap.Finance.RecordedMonths > 0 {
		active++
	}
	if snap.Tennis.TotalSessions > 0 || snap.Tennis.WatchCount > 0 || snap.Tennis.VideoCount > 0 {
		active++
	}
	if snap.Diet.TotalRecords > 0 {
		active++
	}
	if snap.Health.VisitCount > 0 {
		active++
	}
	if snap.Trip.TotalTickets > 0 {
		active++
	}
	if snap.Diary.TotalCount > 0 {
		active++
	}
	if snap.Relation.InteractionCount > 0 || snap.Relation.NewPeopleMet > 0 {
		active++
	}
	if snap.Topic.TotalItems > 0 {
		active++
	}
	snap.ActiveModules = active
	snap.TotalDataPoints = snap.Finance.RecordedMonths + snap.Tennis.TotalSessions + snap.Tennis.WatchCount +
		snap.Diet.TotalRecords + snap.Health.VisitCount + snap.Trip.TotalTickets +
		snap.Diary.TotalCount + snap.Relation.InteractionCount + snap.Topic.TotalItems

	snap.Keywords, snap.Highlights = deriveKeywordsAndHighlights(snap)
	return snap, nil
}

func aggFinance(db *sql.DB, year string, pulse []MonthlyPulse) FinanceStats {
	st := FinanceStats{}
	if db == nil {
		return st
	}
	rows, err := db.Query(`
		SELECT month, salary, invest_tiantian, invest_eastmoney, tennis_coach,
		       living_expense, COALESCE(loan_spdb, 0), COALESCE(loan_cmb, 0), loan_interest
		FROM finance_monthly
		WHERE substr(month, 1, 4) = ?
		ORDER BY month ASC
	`, year)
	if err != nil {
		return st
	}
	defer rows.Close()

	hasBestNet := false
	hasMaxSpend := false
	for rows.Next() {
		var m string
		var sal, tt, em, tc, liv, spdb, cmb, loan float64
		if rows.Scan(&m, &sal, &tt, &em, &tc, &liv, &spdb, &cmb, &loan) != nil {
			continue
		}
		if spdb != 0 || cmb != 0 {
			loan = round2(spdb + cmb)
		}
		inc := round2(sal + tt + em + tc)
		exp := round2(liv + loan)
		net := round2(inc - exp)

		st.RecordedMonths++
		st.Salary += sal
		st.InvestTiantian += tt
		st.InvestEastmoney += em
		st.TennisCoach += tc
		st.LivingExpense += liv
		st.LoanSPDB += spdb
		st.LoanCMB += cmb
		st.LoanInterest += loan

		if !hasBestNet || net > st.BestNetValue {
			hasBestNet = true
			st.BestNetMonth = m
			st.BestNetValue = net
		}
		if !hasMaxSpend || exp > st.MaxSpendValue {
			hasMaxSpend = true
			st.MaxSpendMonth = m
			st.MaxSpendValue = exp
		}
		if idx := monthIdxFromDate(m, year); idx >= 0 {
			pulse[idx].FinanceNet = net
			pulse[idx].HasFinance = true
		}
	}
	st.Salary = round2(st.Salary)
	st.InvestTiantian = round2(st.InvestTiantian)
	st.InvestEastmoney = round2(st.InvestEastmoney)
	st.InvestTotal = round2(st.InvestTiantian + st.InvestEastmoney)
	st.TennisCoach = round2(st.TennisCoach)
	st.TotalIncome = round2(st.Salary + st.InvestTotal + st.TennisCoach)
	st.LivingExpense = round2(st.LivingExpense)
	st.LoanSPDB = round2(st.LoanSPDB)
	st.LoanCMB = round2(st.LoanCMB)
	st.LoanInterest = round2(st.LoanInterest)
	st.TotalExpense = round2(st.LivingExpense + st.LoanInterest)
	st.NetSavings = round2(st.TotalIncome - st.TotalExpense)
	if st.TotalIncome > 0 {
		st.SavingsRate = round2((st.NetSavings / st.TotalIncome) * 100)
	}
	return st
}

func aggTennis(db *sql.DB, year string, start, end time.Time, pulse []MonthlyPulse) TennisStats {
	st := TennisStats{
		TopPartners: []NameCount{},
		TopCourts:   []NameCount{},
	}
	if db == nil {
		return st
	}

	// 场地 ID -> 名称映射
	courtNames := map[int64]string{}
	if crows, err := db.Query(`SELECT id, name FROM courts`); err == nil {
		for crows.Next() {
			var id int64
			var name string
			if crows.Scan(&id, &name) == nil && name != "" {
				courtNames[id] = name
			}
		}
		crows.Close()
	}

	rows, err := db.Query(`
		SELECT timestamp, duration_minutes, court_id, court_name_custom, partner,
		       appoint_type, fee, is_cancelled, match_result
		FROM tennis_records
	`)
	if err == nil {
		defer rows.Close()
		partnerCnt := map[string]int{}
		courtCnt := map[string]int{}
		monthCnt := map[string]int{}
		var totalMin int

		for rows.Next() {
			var ts, courtID int64
			var dur, cancelled int
			var courtCustom, partner, appointType, matchResult string
			var fee float64
			if rows.Scan(&ts, &dur, &courtID, &courtCustom, &partner, &appointType, &fee, &cancelled, &matchResult) != nil {
				continue
			}
			if ts <= 0 {
				continue
			}
			t := parseUnixTime(ts)
			if t.Before(start) || !t.Before(end) {
				continue
			}
			if cancelled != 0 {
				st.CancelledCount++
				continue
			}
			st.TotalSessions++
			totalMin += dur
			if appointType == "陪练" {
				st.CoachSessions++
				if fee > 0 {
					st.CoachIncome += fee
				}
			} else {
				st.NormalSessions++
			}
			if strings.Contains(matchResult, "胜") || strings.EqualFold(strings.TrimSpace(matchResult), "win") {
				st.MatchWins++
			} else if strings.Contains(matchResult, "负") || strings.EqualFold(strings.TrimSpace(matchResult), "loss") {
				st.MatchLosses++
			}

			cname := strings.TrimSpace(courtCustom)
			if cname == "" {
				cname = courtNames[courtID]
			}
			if cname != "" {
				courtCnt[cname]++
			}
			for _, p := range splitMultiNames(partner) {
				partnerCnt[p]++
			}
			mKey := t.Format("2006-01")
			monthCnt[mKey]++
			pulse[int(t.Month())-1].TennisCount++
		}
		st.TotalHours = round2(float64(totalMin) / 60.0)
		st.CoachIncome = round2(st.CoachIncome)
		st.UniquePartners = len(partnerCnt)
		st.UniqueCourts = len(courtCnt)
		st.TopPartners = topMapCounts(partnerCnt, 5)
		st.TopCourts = topMapCounts(courtCnt, 3)
		for mk, cnt := range monthCnt {
			if cnt > st.PeakMonthCount {
				st.PeakMonthCount = cnt
				st.PeakMonth = mk
			}
		}
	}

	// 现场观赛统计
	if wrows, err := db.Query(`SELECT timestamp, price FROM match_watching_records`); err == nil {
		for wrows.Next() {
			var ts int64
			var price float64
			if wrows.Scan(&ts, &price) == nil && ts > 0 {
				t := parseUnixTime(ts)
				if !t.Before(start) && t.Before(end) {
					st.WatchCount++
					st.WatchSpend += price
				}
			}
		}
		wrows.Close()
		st.WatchSpend = round2(st.WatchSpend)
	}

	// 网球视频专题数
	if vrows, err := db.Query(`SELECT match_date, created_at FROM tennis_videos`); err == nil {
		for vrows.Next() {
			var md, ca int64
			if vrows.Scan(&md, &ca) == nil {
				ts := md
				if ts <= 0 {
					ts = ca
				}
				if ts > 0 {
					t := parseUnixTime(ts)
					if !t.Before(start) && t.Before(end) {
						st.VideoCount++
					}
				}
			}
		}
		vrows.Close()
	}

	return st
}

// splitMultiNames 按顿号/逗号/分号拆分多名球友；保留名字内部空格，
// 避免将 "Hui Liu"、"Perry Ho" 等含空格的球友名误拆为多人。
func splitMultiNames(raw string) []string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	repl := strings.NewReplacer("、", ",", "，", ",", ";", ",", "；", ",")
	parts := strings.Split(repl.Replace(raw), ",")
	out := make([]string, 0, len(parts))
	seen := map[string]bool{}
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p == "" || seen[p] {
			continue
		}
		seen[p] = true
		out = append(out, p)
	}
	return out
}

func aggDiet(db *sql.DB, year string, start, end time.Time, pulse []MonthlyPulse) DietStats {
	st := DietStats{
		ByMealType: []NameCount{},
		ByScene:    []NameCount{},
		TopShops:   []NameCount{},
		TopTags:    []NameCount{},
	}
	if db == nil {
		return st
	}
	rows, err := db.Query(`SELECT timestamp, meal_type, meal_scene, shop_name, tags, image_uris FROM diet_records`)
	if err == nil {
		defer rows.Close()
		days := map[string]bool{}
		mealMap := map[string]int{}
		sceneMap := map[string]int{}
		shopMap := map[string]int{}
		tagMap := map[string]int{}

		for rows.Next() {
			var ts int64
			var mType, mScene, shop, tags, imgs string
			if rows.Scan(&ts, &mType, &mScene, &shop, &tags, &imgs) != nil || ts <= 0 {
				continue
			}
			t := parseUnixTime(ts)
			if t.Before(start) || !t.Before(end) {
				continue
			}
			st.TotalRecords++
			days[t.Format("2006-01-02")] = true
			pulse[int(t.Month())-1].DietCount++

			if mt := strings.TrimSpace(mType); mt != "" {
				mealMap[mt]++
			}
			if ms := strings.TrimSpace(mScene); ms != "" {
				sceneMap[ms]++
				switch ms {
				case "在家做":
					st.HomeCookCount++
				case "堂食":
					st.DineInCount++
				case "外卖":
					st.TakeoutCount++
				}
			}
			if sh := strings.TrimSpace(shop); sh != "" && mScene != "在家做" {
				shopMap[sh]++
			}
			for _, tg := range splitTagList(tags) {
				tagMap[tg]++
			}
			for _, line := range strings.Split(imgs, "\n") {
				if strings.TrimSpace(line) != "" {
					st.PhotoCount++
				}
			}
		}
		st.ActiveDays = len(days)
		st.ByMealType = topMapCounts(mealMap, 10)
		st.ByScene = topMapCounts(sceneMap, 10)
		st.TopShops = topMapCounts(shopMap, 5)
		st.TopTags = topMapCounts(tagMap, 8)
	}

	if rrows, err := db.Query(`SELECT created_at FROM diet_recipes`); err == nil {
		for rrows.Next() {
			var ts int64
			if rrows.Scan(&ts) == nil && ts > 0 {
				t := parseUnixTime(ts)
				if !t.Before(start) && t.Before(end) {
					st.NewRecipes++
				}
			}
		}
		rrows.Close()
	}

	return st
}

func splitTagList(raw string) []string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	if strings.HasPrefix(raw, "[") {
		var arr []string
		if json.Unmarshal([]byte(raw), &arr) == nil {
			out := make([]string, 0, len(arr))
			for _, s := range arr {
				if s = strings.TrimSpace(s); s != "" {
					out = append(out, s)
				}
			}
			return out
		}
	}
	repl := strings.NewReplacer("、", ",", "，", ",", ";", ",", "；", ",")
	parts := strings.Split(repl.Replace(raw), ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

func aggHealth(db *sql.DB, start, end time.Time) HealthStats {
	st := HealthStats{
		Hospitals:    []NameCount{},
		Departments:  []NameCount{},
		RecentTitles: []string{},
	}
	if db == nil {
		return st
	}
	rows, err := db.Query(`
		SELECT m.date, m.title, m.hospital_name, m.department, m.total_cost, m.insurance_paid, m.self_paid
		FROM medical_records m
		LEFT JOIN patients p ON p.id = m.patient_id
		WHERE COALESCE(p.is_hidden, 0) = 0
		ORDER BY m.date DESC
	`)
	if err != nil {
		return st
	}
	defer rows.Close()

	hospMap := map[string]int{}
	deptMap := map[string]int{}
	for rows.Next() {
		var ts int64
		var title, hosp, dept string
		var total, ins, self float64
		if rows.Scan(&ts, &title, &hosp, &dept, &total, &ins, &self) != nil || ts <= 0 {
			continue
		}
		t := parseUnixTime(ts)
		if t.Before(start) || !t.Before(end) {
			continue
		}
		st.VisitCount++
		st.TotalCost += total
		st.InsurancePaid += ins
		st.SelfPaid += self
		if h := strings.TrimSpace(hosp); h != "" {
			hospMap[h]++
		}
		if d := strings.TrimSpace(dept); d != "" {
			deptMap[d]++
		}
		if tt := strings.TrimSpace(title); tt != "" && len(st.RecentTitles) < 8 {
			st.RecentTitles = append(st.RecentTitles, fmt.Sprintf("%s %s", t.Format("01-02"), tt))
		}
	}
	st.TotalCost = round2(st.TotalCost)
	st.InsurancePaid = round2(st.InsurancePaid)
	st.SelfPaid = round2(st.SelfPaid)
	st.Hospitals = topMapCounts(hospMap, 5)
	st.Departments = topMapCounts(deptMap, 5)
	return st
}

func aggTrip(db *sql.DB, year string, pulse []MonthlyPulse) TripStats {
	st := TripStats{
		ByType:          []NameCount{},
		TopDestinations: []NameCount{},
	}
	if db == nil {
		return st
	}
	rows, err := db.Query(`
		SELECT type, travel_date, from_name, to_name, price, distance_km,
		       refund_fee_percent, rebook_fee_percent
		FROM tickets
		WHERE substr(travel_date, 1, 4) = ?
	`, year)
	if err != nil {
		return st
	}
	defer rows.Close()

	typeNames := map[string]string{
		"TRAIN":  "火车/高铁",
		"PLANE":  "飞机",
		"CAR":    "自驾/打车",
		"HOTEL":  "酒店住宿",
		"TICKET": "门票/演出",
	}
	typeMap := map[string]int{}
	destMap := map[string]int{}

	for rows.Next() {
		var tp, tDate, fromName, toName string
		var price, dist float64
		var refundPct, rebookPct sql.NullInt64
		if rows.Scan(&tp, &tDate, &fromName, &toName, &price, &dist, &refundPct, &rebookPct) != nil {
			continue
		}
		st.TotalTickets++
		if idx := monthIdxFromDate(tDate, year); idx >= 0 {
			pulse[idx].TripCount++
		}
		isRefund := (refundPct.Valid && refundPct.Int64 >= 0) || (rebookPct.Valid && rebookPct.Int64 >= 0)
		actualCost := price
		if refundPct.Valid && refundPct.Int64 >= 0 {
			actualCost = price * float64(refundPct.Int64) / 100.0
		} else if rebookPct.Valid && rebookPct.Int64 >= 0 {
			actualCost = price * float64(rebookPct.Int64) / 100.0
		}
		st.TotalSpending += actualCost
		if isRefund {
			st.RefundCount++
			continue
		}
		label := typeNames[tp]
		if label == "" {
			label = tp
		}
		typeMap[label]++
		switch tp {
		case "HOTEL":
			st.HotelNights++
		case "TICKET":
			st.EventTickets++
		default:
			st.CompletedTrips++
			st.TotalDistanceKm += dist
			if dist > st.LongestKm && fromName != "" && toName != "" {
				st.LongestKm = round2(dist)
				st.LongestTrip = fmt.Sprintf("%s → %s", fromName, toName)
			}
			if dest := strings.TrimSpace(toName); dest != "" {
				destMap[dest]++
			}
		}
	}
	st.TotalDistanceKm = round2(st.TotalDistanceKm)
	st.TotalSpending = round2(st.TotalSpending)
	st.ByType = topMapCounts(typeMap, 10)
	st.TopDestinations = topMapCounts(destMap, 6)
	return st
}

func aggDiary(db *sql.DB, year string, pulse []MonthlyPulse) DiaryStats {
	st := DiaryStats{
		TopMoods:      []NameCount{},
		TopTags:       []NameCount{},
		StarredTitles: []string{},
	}
	if db == nil {
		return st
	}
	rows, err := db.Query(`
		SELECT diary_date, title, mood, tags, is_favorite, word_count
		FROM diaries
		WHERE substr(diary_date, 1, 4) = ?
		ORDER BY diary_date DESC
	`, year)
	if err != nil {
		return st
	}
	defer rows.Close()

	days := map[string]bool{}
	moodMap := map[string]int{}
	tagMap := map[string]int{}
	monthCnt := map[string]int{}

	for rows.Next() {
		var dDate, title, mood, tags string
		var fav, words int
		if rows.Scan(&dDate, &title, &mood, &tags, &fav, &words) != nil {
			continue
		}
		st.TotalCount++
		st.TotalWords += words
		if len(dDate) >= 10 {
			days[dDate[:10]] = true
		}
		if idx := monthIdxFromDate(dDate, year); idx >= 0 {
			pulse[idx].DiaryCount++
			monthCnt[dDate[:7]]++
		}
		if m := strings.TrimSpace(mood); m != "" {
			moodMap[m]++
		}
		for _, tg := range splitTagList(tags) {
			tagMap[tg]++
		}
		if fav != 0 {
			st.FavoriteCount++
			if len(st.StarredTitles) < 6 {
				t := strings.TrimSpace(title)
				if t == "" {
					t = "无标题日记"
				}
				st.StarredTitles = append(st.StarredTitles, fmt.Sprintf("%s %s", dDate, t))
			}
		}
	}
	st.ActiveDays = len(days)
	if st.TotalCount > 0 {
		st.AvgWords = st.TotalWords / st.TotalCount
	}
	for mk, cnt := range monthCnt {
		if cnt > st.PeakMonthCount {
			st.PeakMonthCount = cnt
			st.PeakMonth = mk
		}
	}
	st.TopMoods = topMapCounts(moodMap, 6)
	st.TopTags = topMapCounts(tagMap, 8)
	return st
}

func aggRelation(db *sql.DB, year string, pulse []MonthlyPulse) RelationStats {
	st := RelationStats{
		TopPeople: []NameCount{},
		ByKind:    []NameCount{},
	}
	if db == nil {
		return st
	}
	personName := map[int64]string{}
	if prows, err := db.Query(`SELECT id, name, met_date FROM relation_people`); err == nil {
		for prows.Next() {
			var id int64
			var name, metDate string
			if prows.Scan(&id, &name, &metDate) == nil {
				st.TotalPeople++
				personName[id] = name
				if len(metDate) >= 4 && metDate[:4] == year {
					st.NewPeopleMet++
				}
			}
		}
		prows.Close()
	}

	rows, err := db.Query(`
		SELECT person_id, event_date, kind, intimacy_delta
		FROM relation_interactions
		WHERE substr(event_date, 1, 4) = ?
	`, year)
	if err != nil {
		return st
	}
	defer rows.Close()

	pMap := map[string]int{}
	kMap := map[string]int{}
	contacted := map[int64]bool{}
	for rows.Next() {
		var pid int64
		var eDate, kind string
		var delta int
		if rows.Scan(&pid, &eDate, &kind, &delta) != nil {
			continue
		}
		st.InteractionCount++
		st.NetIntimacyDelta += delta
		contacted[pid] = true
		if idx := monthIdxFromDate(eDate, year); idx >= 0 {
			pulse[idx].RelCount++
		}
		if nm := personName[pid]; nm != "" {
			pMap[nm]++
		}
		if k := strings.TrimSpace(kind); k != "" {
			kMap[k]++
		}
	}
	st.ContactedPeople = len(contacted)
	st.TopPeople = topMapCounts(pMap, 5)
	st.ByKind = topMapCounts(kMap, 6)
	return st
}

func aggTopic(db *sql.DB, start, end time.Time, pulse []MonthlyPulse) TopicStats {
	st := TopicStats{
		TopTopics: []NameCount{},
	}
	if db == nil {
		return st
	}
	topicNames := map[int64]string{}
	if trows, err := db.Query(`SELECT id, name FROM topics`); err == nil {
		for trows.Next() {
			var id int64
			var name string
			if trows.Scan(&id, &name) == nil {
				topicNames[id] = name
			}
		}
		trows.Close()
	}

	rows, err := db.Query(`SELECT topic_id, kind, taken_at, created_at FROM topic_items`)
	if err != nil {
		return st
	}
	defer rows.Close()

	tMap := map[string]int{}
	activeSet := map[int64]bool{}
	for rows.Next() {
		var tid, takenAt, createdAt int64
		var kind string
		if rows.Scan(&tid, &kind, &takenAt, &createdAt) != nil {
			continue
		}
		ts := takenAt
		if ts <= 0 {
			ts = createdAt
		}
		if ts <= 0 {
			continue
		}
		t := parseUnixTime(ts)
		if t.Before(start) || !t.Before(end) {
			continue
		}
		st.TotalItems++
		activeSet[tid] = true
		pulse[int(t.Month())-1].TopicCount++
		if kind == "video" {
			st.VideoCount++
		} else {
			st.ImageCount++
		}
		if nm := topicNames[tid]; nm != "" {
			tMap[nm]++
		}
	}
	st.ActiveTopics = len(activeSet)
	st.TopTopics = topMapCounts(tMap, 5)
	return st
}

// DiscoverAvailableYears 扫描全部模块数据库与已存复盘，列出所有有记录的年份（降序）。
func DiscoverAvailableYears(reviewDB *sql.DB, src Sources) []string {
	set := map[string]bool{
		time.Now().In(time.Local).Format("2006"): true,
	}
	addYear := func(y string) {
		if len(y) == 4 {
			if n, err := strconv.Atoi(y); err == nil && n >= 2000 && n <= 2100 {
				set[y] = true
			}
		}
	}
	scanStrYears := func(db *sql.DB, q string) {
		if db == nil {
			return
		}
		rows, err := db.Query(q)
		if err != nil {
			return
		}
		defer rows.Close()
		for rows.Next() {
			var y string
			if rows.Scan(&y) == nil {
				addYear(y)
			}
		}
	}
	scanTsYears := func(db *sql.DB, q string) {
		if db == nil {
			return
		}
		rows, err := db.Query(q)
		if err != nil {
			return
		}
		defer rows.Close()
		for rows.Next() {
			var ts int64
			if rows.Scan(&ts) == nil && ts > 0 {
				addYear(parseUnixTime(ts).Format("2006"))
			}
		}
	}

	scanStrYears(reviewDB, `SELECT DISTINCT year FROM annual_reviews`)
	scanStrYears(src.FinanceDB, `SELECT DISTINCT substr(month, 1, 4) FROM finance_monthly`)
	scanStrYears(src.TennisDB, `SELECT DISTINCT substr(travel_date, 1, 4) FROM tickets`)
	scanStrYears(src.DiaryDB, `SELECT DISTINCT substr(diary_date, 1, 4) FROM diaries`)
	scanStrYears(src.RelationDB, `SELECT DISTINCT substr(event_date, 1, 4) FROM relation_interactions`)
	scanTsYears(src.TennisDB, `SELECT timestamp FROM tennis_records`)
	scanTsYears(src.DietDB, `SELECT timestamp FROM diet_records`)
	scanTsYears(src.DietDB, `SELECT date FROM medical_records`)

	out := make([]string, 0, len(set))
	for y := range set {
		out = append(out, y)
	}
	sort.Sort(sort.Reverse(sort.StringSlice(out)))
	return out
}

// ComputeSnapshotDiff 比较旧快照与最新快照，输出有变化的维度清单。
func ComputeSnapshotDiff(oldSnap, newSnap YearSnapshot) []DiffItem {
	diffs := []DiffItem{}
	addInt := func(mod, label string, before, after int, unit string) {
		if before == after {
			return
		}
		d := after - before
		sign := "+"
		if d < 0 {
			sign = ""
		}
		diffs = append(diffs, DiffItem{
			Module: mod,
			Label:  label,
			Before: fmt.Sprintf("%d%s", before, unit),
			After:  fmt.Sprintf("%d%s", after, unit),
			Delta:  fmt.Sprintf("%s%d%s", sign, d, unit),
		})
	}
	addMoney := func(mod, label string, before, after float64) {
		if math.Abs(before-after) < 0.01 {
			return
		}
		d := round2(after - before)
		sign := "+"
		if d < 0 {
			sign = ""
		}
		diffs = append(diffs, DiffItem{
			Module: mod,
			Label:  label,
			Before: fmt.Sprintf("¥%.2f", before),
			After:  fmt.Sprintf("¥%.2f", after),
			Delta:  fmt.Sprintf("%s¥%.2f", sign, d),
		})
	}

	addInt("收支", "已录月份", oldSnap.Finance.RecordedMonths, newSnap.Finance.RecordedMonths, "月")
	addMoney("收支", "年度总收入", oldSnap.Finance.TotalIncome, newSnap.Finance.TotalIncome)
	addMoney("收支", "年度总支出", oldSnap.Finance.TotalExpense, newSnap.Finance.TotalExpense)
	addMoney("收支", "投资净盈亏", oldSnap.Finance.InvestTotal, newSnap.Finance.InvestTotal)
	addInt("网球", "打球场次", oldSnap.Tennis.TotalSessions, newSnap.Tennis.TotalSessions, "场")
	addMoney("网球", "陪练收入", oldSnap.Tennis.CoachIncome, newSnap.Tennis.CoachIncome)
	addInt("饮食", "饮食记录", oldSnap.Diet.TotalRecords, newSnap.Diet.TotalRecords, "条")
	addInt("健康", "就诊记录", oldSnap.Health.VisitCount, newSnap.Health.VisitCount, "次")
	addInt("旅行", "票务记录", oldSnap.Trip.TotalTickets, newSnap.Trip.TotalTickets, "张")
	addInt("日记", "日记篇数", oldSnap.Diary.TotalCount, newSnap.Diary.TotalCount, "篇")
	addInt("人际", "来往互动", oldSnap.Relation.InteractionCount, newSnap.Relation.InteractionCount, "次")
	addInt("专题", "影像收录", oldSnap.Topic.TotalItems, newSnap.Topic.TotalItems, "件")
	return diffs
}

func formatDiffSummary(diffs []DiffItem) string {
	if len(diffs) == 0 {
		return "数据与上次复盘一致"
	}
	parts := make([]string, 0, len(diffs))
	for _, d := range diffs {
		parts = append(parts, fmt.Sprintf("%s%s %s", d.Module, d.Label, d.Delta))
	}
	return strings.Join(parts, " · ")
}

func deriveKeywordsAndHighlights(s YearSnapshot) ([]string, []string) {
	kw := []string{}
	hl := []string{}

	if s.Finance.RecordedMonths > 0 {
		if s.Finance.SavingsRate >= 40 {
			kw = append(kw, "储蓄达人")
		} else if s.Finance.NetSavings > 0 {
			kw = append(kw, "收支稳健")
		}
		if s.Finance.InvestTotal > 5000 {
			kw = append(kw, "投资丰收")
		} else if s.Finance.InvestTotal < -5000 {
			kw = append(kw, "逆风坚守")
		}
		hl = append(hl, fmt.Sprintf("💰 收支：已录 %d 个月，总收入 ¥%.2f，总支出 ¥%.2f，净结余 ¥%.2f（储蓄率 %.1f%%）",
			s.Finance.RecordedMonths, s.Finance.TotalIncome, s.Finance.TotalExpense, s.Finance.NetSavings, s.Finance.SavingsRate))
	}

	if s.Tennis.TotalSessions > 0 {
		if s.Tennis.TotalSessions >= 50 {
			kw = append(kw, "网球狂热")
		} else if s.Tennis.TotalSessions >= 20 {
			kw = append(kw, "球场常客")
		}
		if s.Tennis.CoachIncome >= 2000 {
			kw = append(kw, "副业陪练")
		}
		line := fmt.Sprintf("🎾 网球：全年上场 %d 次（约 %.1f 小时），结伴 %d 位球友", s.Tennis.TotalSessions, s.Tennis.TotalHours, s.Tennis.UniquePartners)
		if s.Tennis.CoachIncome > 0 {
			line += fmt.Sprintf("，陪练收入 ¥%.0f", s.Tennis.CoachIncome)
		}
		hl = append(hl, line)
	}

	if s.Diet.TotalRecords > 0 {
		if s.Diet.HomeCookCount >= s.Diet.DineInCount && s.Diet.HomeCookCount >= 10 {
			kw = append(kw, "下厨达人")
		} else if s.Diet.TotalRecords >= 100 {
			kw = append(kw, "美食记录家")
		}
		line := fmt.Sprintf("🥗 饮食：记录 %d 顿饮食（覆盖 %d 天）", s.Diet.TotalRecords, s.Diet.ActiveDays)
		if len(s.Diet.TopShops) > 0 {
			line += fmt.Sprintf("，最常去「%s」（%d 次）", s.Diet.TopShops[0].Name, s.Diet.TopShops[0].Count)
		}
		hl = append(hl, line)
	}

	if s.Trip.TotalTickets > 0 {
		if s.Trip.TotalDistanceKm >= 3000 {
			kw = append(kw, "在路上")
		}
		line := fmt.Sprintf("✈️ 旅行：留下 %d 张票根，出行总里程 %.0f km", s.Trip.TotalTickets, s.Trip.TotalDistanceKm)
		if s.Trip.LongestTrip != "" {
			line += fmt.Sprintf("，最远一程 %s（%.0f km）", s.Trip.LongestTrip, s.Trip.LongestKm)
		}
		hl = append(hl, line)
	}

	if s.Diary.TotalCount > 0 {
		if s.Diary.TotalCount >= 30 || s.Diary.TotalWords >= 20000 {
			kw = append(kw, "勤于自省")
		}
		line := fmt.Sprintf("📔 日记：写下 %d 篇共 %d 字", s.Diary.TotalCount, s.Diary.TotalWords)
		if len(s.Diary.TopMoods) > 0 {
			line += fmt.Sprintf("，年度主旋律心情是「%s」", s.Diary.TopMoods[0].Name)
		}
		hl = append(hl, line)
	}

	if s.Relation.InteractionCount > 0 {
		if s.Relation.InteractionCount >= 30 {
			kw = append(kw, "重情重义")
		}
		line := fmt.Sprintf("🤝 人际：与 %d 位朋友互动 %d 次", s.Relation.ContactedPeople, s.Relation.InteractionCount)
		if len(s.Relation.TopPeople) > 0 {
			line += fmt.Sprintf("，最常联系「%s」（%d 次）", s.Relation.TopPeople[0].Name, s.Relation.TopPeople[0].Count)
		}
		hl = append(hl, line)
	}

	if s.Health.VisitCount > 0 {
		hl = append(hl, fmt.Sprintf("🏥 健康：全年记录 %d 次就诊/体检，医疗总支出 ¥%.2f", s.Health.VisitCount, s.Health.TotalCost))
	}

	if s.Topic.TotalItems > 0 {
		hl = append(hl, fmt.Sprintf("📁 影像：沉淀 %d 件照片与视频，分布在 %d 个专题", s.Topic.TotalItems, s.Topic.ActiveTopics))
	}

	if len(kw) == 0 && s.TotalDataPoints > 0 {
		kw = append(kw, "稳步前行")
	}
	return kw, hl
}
