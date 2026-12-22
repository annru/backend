package mumu

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"homeserver/internal/db"
	_ "modernc.org/sqlite"
)

func createSyntheticMumuDB(t *testing.T, path string) {
	t.Helper()
	con, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer con.Close()

	stmts := []string{
		`CREATE TABLE bill_book (bid INTEGER PRIMARY KEY, name TEXT, del INTEGER)`,
		`CREATE TABLE bill_type (tid INTEGER PRIMARY KEY, fatherTid INTEGER, name TEXT, income INTEGER)`,
		`CREATE TABLE cash (cid INTEGER PRIMARY KEY, name TEXT, amount REAL, isCredit INTEGER, reckon INTEGER, sort INTEGER)`,
		`CREATE TABLE tag (tagId INTEGER PRIMARY KEY, name TEXT, del INTEGER)`,
		`CREATE TABLE bill_tag_rel (billId INTEGER, tagId INTEGER)`,
		`CREATE TABLE bill_record (
			rid INTEGER PRIMARY KEY, bid INTEGER, income INTEGER, billTime INTEGER,
			amount REAL, refundAmount REAL, tid INTEGER, cid INTEGER, toCid INTEGER,
			remark TEXT, noStatistics INTEGER, excludeBudget INTEGER
		)`,
		`CREATE TABLE assets (
			aid INTEGER PRIMARY KEY, bid INTEGER, type INTEGER, subcategory TEXT, name TEXT,
			totalCost REAL, adjustCost REAL, date INTEGER, del INTEGER, channel TEXT, remark TEXT, extra TEXT
		)`,
		`INSERT INTO bill_book VALUES (1, '日常生活', 0), (2, '啊啊啊', 0)`,
		`INSERT INTO bill_type VALUES
			(10, 0, '餐饮', 2),
			(11, 10, '外卖', 2),
			(20, 0, '网球', 2),
			(21, 20, '场地费', 2),
			(204, 0, '工资', 1),
			(506, 0, '退款', 1)`,
		`INSERT INTO cash VALUES (1, '活期账户', 10000.0, 0, 1, 1)`,
		`INSERT INTO tag VALUES (1, '周末聚餐', 0), (2, '约球', 0)`,
		`INSERT INTO bill_tag_rel VALUES (101, 1), (102, 2)`,
	}
	for _, s := range stmts {
		if _, err := con.Exec(s); err != nil {
			t.Fatalf("exec %s: %v", s, err)
		}
	}

	ts1 := time.Date(2026, 6, 10, 12, 30, 0, 0, time.Local).UnixMilli()
	ts2 := time.Date(2026, 6, 12, 19, 0, 0, 0, time.Local).UnixMilli()
	ts3 := time.Date(2026, 6, 15, 9, 0, 0, 0, time.Local).UnixMilli()
	tsAsset := time.Date(2026, 1, 1, 0, 0, 0, 0, time.Local).UnixMilli()
	endSub := time.Date(2027, 1, 1, 0, 0, 0, 0, time.Local).UnixMilli()

	// 101: 支出 100 退款 20 -> 净支出 80
	// 102: 支出 120 无退款 -> 净支出 120
	// 103: 不计统计支出 999 -> 不应计入统计
	// 104: 伴生退款收入 20 (tid=506) -> 不应计入净收入
	// 105: 工资收入 5000 -> 计入净收入
	// 201: bid=2 (啊啊啊隐私账本) 支出 8888 -> 绝不能同步
	_, err = con.Exec(`INSERT INTO bill_record VALUES
		(101, 1, 2, ?, 100.0, 20.0, 11, 1, 0, '瑞幸午餐', 0, 0),
		(102, 1, 2, ?, 120.0, 0.0, 21, 1, 0, '球场订场', 0, 0),
		(103, 1, 2, ?, 999.0, 0.0, 11, 1, 0, '代付不计统计', 1, 0),
		(104, 1, 1, ?, 20.0, 100.0, 506, 1, 0, '', 0, 0),
		(105, 1, 1, ?, 5000.0, 0.0, 204, 1, 0, '发薪', 0, 0),
		(201, 2, 2, ?, 8888.0, 0.0, 11, 1, 0, '隐私账单', 0, 0)`,
		ts1, ts2, ts2, ts1, ts3, ts3)
	if err != nil {
		t.Fatal(err)
	}

	_, err = con.Exec(`INSERT INTO assets VALUES
		(1, 1, 2, '', '三星S24', 5000.0, 200.0, ?, 0, '京东', '', '{"custom_fields":{"品牌":"三星"}}'),
		(2, 1, 3, '', '88VIP', 88.0, 0.0, ?, 0, '淘宝', '', '{"category":"购物","endDate":`+jsonNum(endSub)+`}'),
		(3, 2, 4, '', '隐私物品', 9999.0, 0.0, ?, 0, '', '', '')`,
		tsAsset, tsAsset, tsAsset)
	if err != nil {
		t.Fatal(err)
	}
}

func jsonNum(v int64) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func TestSyncAndAnalyticsIsolation(t *testing.T) {
	tmp := t.TempDir()
	srcPath := filepath.Join(tmp, "source.db")
	createSyntheticMumuDB(t, srcPath)

	dstDB, err := db.Open(filepath.Join(tmp, "mumu.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer dstDB.Close()
	InitSchema(dstDB)

	res, err := SyncFromSQLiteFile(dstDB, srcPath, "local")
	if err != nil {
		t.Fatalf("sync failed: %v", err)
	}
	// bid=1 共 5 条记录（bid=2 的 201 被严格排除）
	if res.RecordCount != 5 {
		t.Fatalf("expected 5 records from bid=1, got %d", res.RecordCount)
	}
	// bid=1 共 2 件资产（bid=2 的隐私物品被排除）
	if res.AssetCount != 2 {
		t.Fatalf("expected 2 assets, got %d", res.AssetCount)
	}

	// 验证月度净支出汇总（100-20 + 120 = 200，排除 999 与 8888）
	mMap, err := MonthlyExpenseMap(dstDB, "2026")
	if err != nil {
		t.Fatal(err)
	}
	if got := mMap["2026-06"].NetExpense; got != 200.0 {
		t.Fatalf("expected 2026-06 net expense 200, got %.2f", got)
	}

	// 验证 Analytics API
	mux := http.NewServeMux()
	Register(mux, dstDB, srcPath)

	req := httptest.NewRequest(http.MethodGet, "/api/mumu/analytics?scope=year&year=2026", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("analytics status %d: %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		KPIs       AnalyticsKPIs  `json:"kpis"`
		Categories []CategoryStat `json:"categories"`
		Tags       []TagStat      `json:"tags"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.KPIs.NetExpense != 200.0 || payload.KPIs.NetIncome != 5000.0 || payload.KPIs.RefundTotal != 20.0 {
		t.Fatalf("unexpected KPIs: %+v", payload.KPIs)
	}
	if len(payload.Categories) != 2 || payload.Categories[0].Name != "网球" || payload.Categories[0].Amount != 120.0 {
		t.Fatalf("unexpected categories: %+v", payload.Categories)
	}
	if len(payload.Tags) != 2 {
		t.Fatalf("expected 2 tags, got %+v", payload.Tags)
	}

	// 验证关键词搜索 API
	sReq := httptest.NewRequest(http.MethodGet, "/api/mumu/records?q=瑞幸", nil)
	sRec := httptest.NewRecorder()
	mux.ServeHTTP(sRec, sReq)
	var sRes struct {
		TotalCount   int     `json:"total_count"`
		TotalExpense float64 `json:"total_expense"`
	}
	_ = json.Unmarshal(sRec.Body.Bytes(), &sRes)
	if sRes.TotalCount != 1 || sRes.TotalExpense != 80.0 {
		t.Fatalf("keyword search expected 1/80.0, got %+v", sRes)
	}

	// 验证 Assets API
	aReq := httptest.NewRequest(http.MethodGet, "/api/mumu/assets", nil)
	aRec := httptest.NewRecorder()
	mux.ServeHTTP(aRec, aReq)
	var aRes struct {
		TotalValue float64     `json:"total_value"`
		SubCount   int         `json:"sub_count"`
		Items      []AssetItem `json:"items"`
	}
	_ = json.Unmarshal(aRec.Body.Bytes(), &aRes)
	if aRes.TotalValue != 5200.0 || aRes.SubCount != 1 || len(aRes.Items) != 2 {
		t.Fatalf("unexpected assets response: %+v", aRes)
	}
}
