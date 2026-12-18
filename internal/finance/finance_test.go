package finance

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"homeserver/internal/db"
	"homeserver/internal/tennis"
)

func setupTestMux(t *testing.T) (*http.ServeMux, *sql.DB, *sql.DB) {
	t.Helper()
	dir := t.TempDir()
	finDB, err := db.Open(filepath.Join(dir, "finance.db"))
	if err != nil {
		t.Fatalf("open finance db: %v", err)
	}
	t.Cleanup(func() { finDB.Close() })

	tenDB, err := db.Open(filepath.Join(dir, "tennis.db"))
	if err != nil {
		t.Fatalf("open tennis db: %v", err)
	}
	t.Cleanup(func() { tenDB.Close() })
	tennis.InitSchema(tenDB)

	mux := http.NewServeMux()
	Register(mux, finDB, tenDB)
	return mux, finDB, tenDB
}

func TestFinanceCRUDAndNegativeInvestment(t *testing.T) {
	mux, _, _ := setupTestMux(t)

	// 1. 新增包含亏损投资（负数）和补发前面月份工资的记录
	body := `{
		"month": "2026-11",
		"salary": 25000,
		"salary_for_month": "2026-08",
		"salary_pay_day": 28,
		"salary_tags": ["#deayea", "deayea"],
		"invest_tiantian": 1200.5,
		"invest_eastmoney": -3500.25,
		"tennis_coach": 1800,
		"tennis_coach_override": true,
		"living_expense": 5200,
		"loan_items": [
			{"bank": "浦发银行", "balance": 10000, "principal": 500, "interest": 1000.25, "repay_day": 15, "is_prepay": false},
			{"bank": "浦发银行", "balance": 20000, "principal": 1000, "interest": 1200, "repay_day": 20, "is_prepay": true},
			{"bank": "招商银行", "balance": 15000, "principal": 800, "interest": 600.25, "repay_day": 10},
			{"bank": "招商银行", "balance": 25000, "principal": 1200, "interest": 1000, "repay_day": 25}
		],
		"note": "东财回撤"
	}`
	req := httptest.NewRequest(http.MethodPost, "/api/finance/records", strings.NewReader(body))
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatalf("POST status = %d, body = %s", w.Code, w.Body.String())
	}

	var rec MonthlyRecord
	if err := json.Unmarshal(w.Body.Bytes(), &rec); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if rec.InvestTotal != -2299.75 {
		t.Errorf("InvestTotal = %v, want -2299.75", rec.InvestTotal)
	}
	if rec.TotalIncome != 24500.25 {
		t.Errorf("TotalIncome = %v, want 24500.25", rec.TotalIncome)
	}
	if rec.TotalExpense != 9000.5 || rec.LoanSPDB != 2200.25 || rec.LoanCMB != 1600.25 || rec.LoanInterest != 3800.5 {
		t.Errorf("unexpected expense breakdown: total=%v spdb=%v cmb=%v loan=%v", rec.TotalExpense, rec.LoanSPDB, rec.LoanCMB, rec.LoanInterest)
	}
	if rec.NetSavings != 15499.75 {
		t.Errorf("NetSavings = %v, want 15499.75", rec.NetSavings)
	}
	if !rec.TennisCoachOverride {
		t.Errorf("expected TennisCoachOverride = true")
	}
	if rec.SalaryForMonth != "2026-08" {
		t.Errorf("SalaryForMonth = %q, want 2026-08", rec.SalaryForMonth)
	}
	if rec.SalaryPayDay != 28 {
		t.Errorf("SalaryPayDay = %d, want 28", rec.SalaryPayDay)
	}
	if len(rec.SalaryTags) != 1 || rec.SalaryTags[0] != "deayea" {
		t.Errorf("SalaryTags = %v, want [deayea]", rec.SalaryTags)
	}
	if len(rec.LoanItems) != 4 || rec.LoanItems[0].Balance != 10000 || rec.LoanItems[0].Principal != 500 || rec.LoanItems[0].RepayDay != 15 || !rec.LoanItems[1].IsPrepay {
		t.Errorf("unexpected LoanItems: %+v", rec.LoanItems)
	}

	// 2. 更新同一个月
	putBody := `{
		"salary": 26000,
		"invest_tiantian": -500,
		"invest_eastmoney": -500,
		"tennis_coach": 2000,
		"tennis_coach_override": false,
		"living_expense": 4000,
		"loan_spdb": 2000,
		"loan_cmb": 1500,
		"note": "修正后"
	}`
	req = httptest.NewRequest(http.MethodPut, "/api/finance/records/2026-11", strings.NewReader(putBody))
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatalf("PUT status = %d, body = %s", w.Code, w.Body.String())
	}
	if err := json.Unmarshal(w.Body.Bytes(), &rec); err != nil {
		t.Fatalf("unmarshal PUT: %v", err)
	}
	if rec.TotalIncome != 27000 || rec.NetSavings != 19500 {
		t.Errorf("unexpected updated totals: income=%v net=%v", rec.TotalIncome, rec.NetSavings)
	}

	// 3. 删除记录
	req = httptest.NewRequest(http.MethodDelete, "/api/finance/records/2026-11", nil)
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatalf("DELETE status = %d, body = %s", w.Code, w.Body.String())
	}

	// 4. 再次查询应返回 404
	req = httptest.NewRequest(http.MethodGet, "/api/finance/records/2026-11", nil)
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != 404 {
		t.Fatalf("GET deleted status = %d, want 404", w.Code)
	}
}

func TestTennisCoachAutoFill(t *testing.T) {
	mux, _, tenDB := setupTestMux(t)

	ts1 := time.Date(2026, 12, 3, 19, 0, 0, 0, time.Local).UnixMilli()
	ts2 := time.Date(2026, 12, 10, 20, 0, 0, 0, time.Local).UnixMilli()
	tsCancelled := time.Date(2026, 12, 12, 18, 0, 0, 0, time.Local).UnixMilli()
	tsNormal := time.Date(2026, 12, 15, 18, 0, 0, 0, time.Local).UnixMilli()

	_, err := tenDB.Exec(`
		INSERT INTO tennis_records (id, timestamp, duration_minutes, partner, appoint_type, fee, is_cancelled, notes)
		VALUES
			(1, ?, 120, '小明', '陪练', 300, 0, '底线多球'),
			(2, ?, 90,  '小红', '陪练', 250, 0, '发球练习'),
			(3, ?, 60,  '小刚', '陪练', 200, 1, '下雨取消'),
			(4, ?, 120, '老王', '约球', 100, 0, '正常约球')
	`, ts1, ts2, tsCancelled, tsNormal)
	if err != nil {
		t.Fatalf("seed tennis_records: %v", err)
	}

	req := httptest.NewRequest(http.MethodGet, "/api/finance/tennis-coach?month=2026-12", nil)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	var sum TennisCoachMonthSummary
	if err := json.Unmarshal(w.Body.Bytes(), &sum); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if sum.TotalFee != 550 || sum.Count != 2 || len(sum.Items) != 2 {
		t.Fatalf("got total=%v count=%d items=%d, want 550 / 2 / 2", sum.TotalFee, sum.Count, len(sum.Items))
	}
}

func TestSummaryAndImportExportRoundTrip(t *testing.T) {
	mux, _, _ := setupTestMux(t)

	// 写入跨年数据
	seed := []upsertPayload{
		{Month: "2025-12", Salary: 20000, SalaryForMonth: "2025-10", InvestTiantian: 1000, InvestEastmoney: 500, TennisCoach: 600, LivingExpense: 4000, LoanSPDB: 1800, LoanCMB: 1200, Note: "2025年底"},
		{Month: "2026-01", Salary: 22000, SalaryForMonth: "2025-11", InvestTiantian: -800, InvestEastmoney: 200, TennisCoach: 900, LivingExpense: 4500, LoanSPDB: 1700, LoanCMB: 1200, Note: "春节前"},
		{Month: "2026-02", Salary: 22000, SalaryForMonth: "2025-12", SalaryPayDay: 15, InvestTiantian: 1500, InvestEastmoney: -300, TennisCoach: 400, LivingExpense: 5000, LoanItems: []LoanItem{{Bank: "浦发银行", Balance: 10000, Principal: 500, Interest: 650, RepayDay: 12, IsPrepay: true}, {Bank: "浦发银行", Balance: 20000, Principal: 1000, Interest: 1000, RepayDay: 20}, {Bank: "招商银行", Balance: 10000, Principal: 400, Interest: 500, RepayDay: 18}, {Bank: "招商银行", Balance: 15000, Principal: 600, Interest: 700, RepayDay: 22}}, Note: "春节"},
	}
	for _, s := range seed {
		b, _ := json.Marshal(s)
		req := httptest.NewRequest(http.MethodPost, "/api/finance/records", bytes.NewReader(b))
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != 200 {
			t.Fatalf("seed %s failed: %d %s", s.Month, w.Code, w.Body.String())
		}
	}

	// 检查年度汇总接口
	req := httptest.NewRequest(http.MethodGet, "/api/finance/summary?year=2026", nil)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatalf("summary status = %d", w.Code)
	}
	var resp struct {
		SelectedYear  string            `json:"selected_year"`
		YearTotals    AggregateTotals   `json:"year_totals"`
		MonthsInYear  []MonthSlot       `json:"months_in_year"`
		YearlySummary []AggregateTotals `json:"yearly_summary"`
		AllTimeTotals AggregateTotals   `json:"all_time_totals"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal summary: %v", err)
	}
	if resp.SelectedYear != "2026" || len(resp.MonthsInYear) != 12 {
		t.Fatalf("unexpected summary shape: year=%s slots=%d", resp.SelectedYear, len(resp.MonthsInYear))
	}
	if resp.YearTotals.RecordedMonths != 2 || resp.YearTotals.Salary != 44000 || resp.YearTotals.InvestTotal != 600 {
		t.Errorf("unexpected 2026 totals: %+v", resp.YearTotals)
	}
	if len(resp.YearlySummary) != 2 || resp.AllTimeTotals.RecordedMonths != 3 {
		t.Errorf("unexpected multi-year rollup: years=%d allTimeMonths=%d", len(resp.YearlySummary), resp.AllTimeTotals.RecordedMonths)
	}

	// 导出 JSON
	req = httptest.NewRequest(http.MethodGet, "/api/finance/export?format=json", nil)
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatalf("export json status = %d", w.Code)
	}
	exportedBytes := w.Body.Bytes()
	var exported ExportPayload
	if err := json.Unmarshal(exportedBytes, &exported); err != nil {
		t.Fatalf("unmarshal export: %v", err)
	}
	if exported.Schema != "homeserver-finance" || exported.Count != 3 {
		t.Fatalf("unexpected export header: %+v", exported)
	}

	// 导出 CSV
	req = httptest.NewRequest(http.MethodGet, "/api/finance/export?format=csv", nil)
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "2026-01") {
		t.Fatalf("export csv failed: code=%d", w.Code)
	}

	// 导入到全新数据库（模拟另一台电脑）
	mux2, _, _ := setupTestMux(t)
	// 先在电脑 2 本地建一条 2026-03
	b3, _ := json.Marshal(upsertPayload{Month: "2026-03", Salary: 23000, LivingExpense: 3000})
	w = httptest.NewRecorder()
	mux2.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/finance/records", bytes.NewReader(b3)))
	if w.Code != 200 {
		t.Fatalf("seed pc2 failed")
	}

	// 1) merge 模式：应保留 2026-03，新增 3 条 -> 共 4 条
	mergeReq := map[string]any{
		"mode":    "merge",
		"schema":  exported.Schema,
		"records": exported.Records,
	}
	mb, _ := json.Marshal(mergeReq)
	w = httptest.NewRecorder()
	mux2.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/finance/import", bytes.NewReader(mb)))
	if w.Code != 200 {
		t.Fatalf("merge import failed: %d %s", w.Code, w.Body.String())
	}
	var impRes map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &impRes)
	if impRes["inserted"] != float64(3) || impRes["updated"] != float64(0) {
		t.Errorf("unexpected merge result: %+v", impRes)
	}

	// 2) replace 模式：应清空 2026-03，仅保留导入的 3 条
	replaceReq := map[string]any{
		"mode":    "replace",
		"schema":  exported.Schema,
		"records": exported.Records,
	}
	rb, _ := json.Marshal(replaceReq)
	w = httptest.NewRecorder()
	mux2.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/finance/import", bytes.NewReader(rb)))
	if w.Code != 200 {
		t.Fatalf("replace import failed: %d %s", w.Code, w.Body.String())
	}
	w = httptest.NewRecorder()
	mux2.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/finance/records", nil))
	var listRes struct {
		Records []MonthlyRecord `json:"records"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &listRes)
	if len(listRes.Records) != 3 {
		t.Errorf("after replace expected 3 records, got %d", len(listRes.Records))
	}
	if len(listRes.Records) > 0 && (listRes.Records[0].SalaryForMonth != "2025-12" || listRes.Records[0].SalaryPayDay != 15 || listRes.Records[0].LoanSPDB != 1650 || listRes.Records[0].LoanCMB != 1200 || len(listRes.Records[0].LoanItems) != 4 || listRes.Records[0].LoanItems[0].Balance != 10000 || listRes.Records[0].LoanItems[0].RepayDay != 12 || !listRes.Records[0].LoanItems[0].IsPrepay) {
		t.Errorf("round-trip mismatch: %+v", listRes.Records[0])
	}
}

func TestSalaryByTagAggregate(t *testing.T) {
	recs := []MonthlyRecord{
		{
			Month:      "2025-01",
			Salary:     20000,
			SalaryTags: []string{"deayea"},
		},
		{
			Month:      "2025-02",
			Salary:     25000,
			SalaryTags: []string{"deayea", "证大爱特"},
			SalaryItems: []SalaryItem{
				{Amount: 15000, Tag: "deayea"},
				{Amount: 10000, Tag: "证大爱特"},
			},
		},
		{
			Month:  "2025-03",
			Salary: 5000,
		},
	}
	agg := computeAggregate("", recs)
	if len(agg.SalaryByTag) != 3 {
		t.Fatalf("SalaryByTag len = %d, want 3: %+v", len(agg.SalaryByTag), agg.SalaryByTag)
	}
	// 按时间倒序（最后年月越晚越靠上）：未标记(2025-03) -> 证大爱特(2025-02~02) -> deayea(2025-01~02)
	if agg.SalaryByTag[0].Tag != "" || agg.SalaryByTag[0].Amount != 5000 || agg.SalaryByTag[0].FirstMonth != "2025-03" || agg.SalaryByTag[0].LastMonth != "2025-03" {
		t.Errorf("first (latest) tag mismatch: %+v", agg.SalaryByTag[0])
	}
	if agg.SalaryByTag[1].Tag != "证大爱特" || agg.SalaryByTag[1].Amount != 10000 || agg.SalaryByTag[1].FirstMonth != "2025-02" || agg.SalaryByTag[1].LastMonth != "2025-02" {
		t.Errorf("second tag mismatch: %+v", agg.SalaryByTag[1])
	}
	if agg.SalaryByTag[2].Tag != "deayea" || agg.SalaryByTag[2].Amount != 35000 || agg.SalaryByTag[2].Count != 2 || agg.SalaryByTag[2].MonthCount != 2 || agg.SalaryByTag[2].FirstMonth != "2025-01" || agg.SalaryByTag[2].LastMonth != "2025-02" {
		t.Errorf("third tag mismatch: %+v", agg.SalaryByTag[2])
	}
}

func TestCurrentMonthTennisAutoSyncOnlyCurrentMonth(t *testing.T) {
	mux, finDB, tenDB := setupTestMux(t)

	now := time.Now().In(time.Local)
	curMonth := now.Format("2006-01")
	prevTime := time.Date(now.Year(), now.Month()-1, 10, 18, 0, 0, 0, time.Local)
	prevMonth := prevTime.Format("2006-01")

	// 1. 预先录入当月和上月收支记录（均未手动覆盖）
	for _, p := range []upsertPayload{
		{Month: prevMonth, Salary: 10000, TennisCoach: 200, TennisCoachOverride: false},
		{Month: curMonth, Salary: 10000, TennisCoach: 300, TennisCoachOverride: false},
	} {
		b, _ := json.Marshal(p)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/finance/records", bytes.NewReader(b)))
		if w.Code != 200 {
			t.Fatalf("seed %s failed: %d %s", p.Month, w.Code, w.Body.String())
		}
	}

	// 2. 网球日志中，当月变成 550，上月变成 999
	curTs1 := time.Date(now.Year(), now.Month(), 2, 19, 0, 0, 0, time.Local).UnixMilli()
	curTs2 := time.Date(now.Year(), now.Month(), 5, 19, 0, 0, 0, time.Local).UnixMilli()
	prevTs := prevTime.UnixMilli()
	_, err := tenDB.Exec(`
		INSERT INTO tennis_records (id, timestamp, duration_minutes, partner, appoint_type, fee, is_cancelled, notes)
		VALUES
			(1, ?, 120, '小明', '陪练', 300, 0, '第一场'),
			(2, ?, 90,  '小红', '陪练', 250, 0, '新增陪练'),
			(3, ?, 120, '老王', '陪练', 999, 0, '历史月份变动')
	`, curTs1, curTs2, prevTs)
	if err != nil {
		t.Fatalf("seed tennis_records: %v", err)
	}

	// 3. 请求 /api/finance/summary（模拟进入收支统计页面）
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/finance/summary?year="+now.Format("2006"), nil))
	if w.Code != 200 {
		t.Fatalf("summary status = %d, body = %s", w.Code, w.Body.String())
	}
	var resp struct {
		AutoSyncedTennis *AutoSyncedTennisInfo `json:"auto_synced_tennis"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if resp.AutoSyncedTennis == nil || resp.AutoSyncedTennis.Month != curMonth || resp.AutoSyncedTennis.OldFee != 300 || resp.AutoSyncedTennis.NewFee != 550 {
		t.Fatalf("unexpected auto_synced_tennis: %+v", resp.AutoSyncedTennis)
	}

	// 校验数据库：当月已更新为 550，上月保持 200 不变
	curRec, err := loadOneRecord(finDB, curMonth)
	if err != nil || curRec.TennisCoach != 550 || curRec.TotalIncome != 10550 {
		t.Fatalf("current month not synced: rec=%+v err=%v", curRec, err)
	}
	prevRec, err := loadOneRecord(finDB, prevMonth)
	if err != nil || prevRec.TennisCoach != 200 {
		t.Fatalf("past month should stay fixed at 200, got: rec=%+v err=%v", prevRec, err)
	}

	// 4. 若用户手动修改了当月陪练收入（tennis_coach_override = true），再次进入页面不应覆盖手动值
	putBody, _ := json.Marshal(upsertPayload{
		Month:               curMonth,
		Salary:              10000,
		TennisCoach:         600,
		TennisCoachOverride: true,
	})
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(http.MethodPut, "/api/finance/records/"+curMonth, bytes.NewReader(putBody)))
	if w.Code != 200 {
		t.Fatalf("PUT manual override failed: %d", w.Code)
	}
	_, _ = tenDB.Exec(`INSERT INTO tennis_records (id, timestamp, duration_minutes, partner, appoint_type, fee, is_cancelled, notes) VALUES (4, ?, 60, '小刚', '陪练', 250, 0, '又新增')`, curTs2)

	w = httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/finance/summary?year="+now.Format("2006"), nil))
	var resp2 struct {
		AutoSyncedTennis *AutoSyncedTennisInfo `json:"auto_synced_tennis"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &resp2)
	if resp2.AutoSyncedTennis != nil {
		t.Fatalf("manual override should suppress auto-sync, got: %+v", resp2.AutoSyncedTennis)
	}
	curRec2, _ := loadOneRecord(finDB, curMonth)
	if curRec2.TennisCoach != 600 {
		t.Fatalf("manual override overwritten: got %v, want 600", curRec2.TennisCoach)
	}
}
