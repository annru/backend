// Package mumu 提供「其他 -> 木木记账」消费深度分析模块：
// 从本机木木记账电脑版 SQLite（.mutongji.db）以只读方式抓取「日常生活」账本数据，
// 落盘到独立的 storage/mumu.db 快照库（绝不修改原库、不导入隐私账本「啊啊啊」），
// 同时支持手动上传 .mutongji.db 兜底导入，供跨电脑查看及与「收支统计」联动回填。
package mumu

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"homeserver/internal/util"
	_ "modernc.org/sqlite"
)

var syncMu sync.Mutex

// DefaultDBPath 返回 Windows 下木木记账电脑版默认数据库路径（未配置时自动探测）。
func DefaultDBPath() string {
	appData := os.Getenv("APPDATA")
	if appData == "" {
		return ""
	}
	return filepath.Join(appData, "mumu", "MumuDesktop", "floor_databases", ".mutongji.db")
}

// ResolveSourcePath 优先使用配置路径，为空时回退到本机默认路径。
func ResolveSourcePath(configured string) string {
	p := strings.TrimSpace(configured)
	if p != "" {
		return p
	}
	return DefaultDBPath()
}

// InitSchema 幂等初始化 mumu.db 数据表与索引。
func InitSchema(db *sql.DB) {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS mumu_meta (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL DEFAULT ''
		)`,
		`CREATE TABLE IF NOT EXISTS mumu_records (
			rid INTEGER PRIMARY KEY,
			bid INTEGER NOT NULL DEFAULT 1,
			income INTEGER NOT NULL DEFAULT 2,
			bill_time INTEGER NOT NULL DEFAULT 0,
			date_str TEXT NOT NULL DEFAULT '',
			month_str TEXT NOT NULL DEFAULT '',
			year_str TEXT NOT NULL DEFAULT '',
			weekday INTEGER NOT NULL DEFAULT 0,
			hour INTEGER NOT NULL DEFAULT 0,
			amount REAL NOT NULL DEFAULT 0,
			refund_amount REAL NOT NULL DEFAULT 0,
			net_amount REAL NOT NULL DEFAULT 0,
			tid INTEGER NOT NULL DEFAULT 0,
			cat_name TEXT NOT NULL DEFAULT '',
			sub_cat_name TEXT NOT NULL DEFAULT '',
			account_name TEXT NOT NULL DEFAULT '',
			to_account_name TEXT NOT NULL DEFAULT '',
			remark TEXT NOT NULL DEFAULT '',
			tags TEXT NOT NULL DEFAULT '',
			no_statistics INTEGER NOT NULL DEFAULT 0,
			exclude_budget INTEGER NOT NULL DEFAULT 0,
			is_refund_income INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE INDEX IF NOT EXISTS idx_mumu_rec_year_inc ON mumu_records(year_str, income)`,
		`CREATE INDEX IF NOT EXISTS idx_mumu_rec_month_inc ON mumu_records(month_str, income)`,
		`CREATE INDEX IF NOT EXISTS idx_mumu_rec_time ON mumu_records(bill_time DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_mumu_rec_cat ON mumu_records(cat_name)`,
		`CREATE TABLE IF NOT EXISTS mumu_assets (
			aid INTEGER PRIMARY KEY,
			type INTEGER NOT NULL DEFAULT 4,
			category TEXT NOT NULL DEFAULT '',
			subcategory TEXT NOT NULL DEFAULT '',
			name TEXT NOT NULL DEFAULT '',
			total_cost REAL NOT NULL DEFAULT 0,
			adjust_cost REAL NOT NULL DEFAULT 0,
			effective_cost REAL NOT NULL DEFAULT 0,
			purchase_date INTEGER NOT NULL DEFAULT 0,
			end_date INTEGER NOT NULL DEFAULT 0,
			channel TEXT NOT NULL DEFAULT '',
			remark TEXT NOT NULL DEFAULT '',
			extra_json TEXT NOT NULL DEFAULT ''
		)`,
		`CREATE TABLE IF NOT EXISTS mumu_accounts (
			cid INTEGER PRIMARY KEY,
			name TEXT NOT NULL DEFAULT '',
			amount REAL NOT NULL DEFAULT 0,
			is_credit INTEGER NOT NULL DEFAULT 0,
			reckon INTEGER NOT NULL DEFAULT 1
		)`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			panic("mumu init: " + err.Error())
		}
	}
}

// Register 注册所有 /api/mumu/* 路由。
func Register(mux *http.ServeMux, db *sql.DB, configuredSourcePath string) {
	InitSchema(db)
	log.Println("  📒 木木记账分析模块已注册")

	mux.HandleFunc("/api/mumu/status", statusHandler(db, configuredSourcePath))
	mux.HandleFunc("/api/mumu/sync", syncHandler(db, configuredSourcePath))
	mux.HandleFunc("/api/mumu/import", importHandler(db))
	mux.HandleFunc("/api/mumu/analytics", analyticsHandler(db, configuredSourcePath))
	mux.HandleFunc("/api/mumu/records", recordsHandler(db))
	mux.HandleFunc("/api/mumu/assets", assetsHandler(db))
	mux.HandleFunc("/api/mumu/monthly-expenses", monthlyExpensesHandler(db))
}

// SyncStatus 表示当前快照同步状态。
type SyncStatus struct {
	Synced              bool     `json:"synced"`
	LastSyncAt          int64    `json:"last_sync_at"`
	LastSyncMode        string   `json:"last_sync_mode"`
	SourcePath          string   `json:"source_path"`
	SourceExists        bool     `json:"source_exists"`
	SourceMTime         int64    `json:"source_mtime"`
	LastSourceMTime     int64    `json:"last_source_mtime"`
	HasNewLocalChanges  bool     `json:"has_new_local_changes"`
	BookName            string   `json:"book_name"`
	RecordCount         int      `json:"record_count"`
	AssetCount          int      `json:"asset_count"`
	AccountCount        int      `json:"account_count"`
	LastSyncAdded       int      `json:"last_sync_added"`
	LastSyncRemoved     int      `json:"last_sync_removed"`
	AvailableYears      []string `json:"available_years"`
	FirstDate           string   `json:"first_date"`
	LastDate            string   `json:"last_date"`
}

// SyncResult 返回单次同步结果摘要。
type SyncResult struct {
	OK           bool       `json:"ok"`
	RecordCount  int        `json:"record_count"`
	AddedCount   int        `json:"added_count"`
	RemovedCount int        `json:"removed_count"`
	AssetCount   int        `json:"asset_count"`
	AccountCount int        `json:"account_count"`
	BookName     string     `json:"book_name"`
	SyncedAt     int64      `json:"synced_at"`
	Status       SyncStatus `json:"status"`
}

// MonthlyExpenseStat 表示某个月的木木日常净支出统计（供收支统计联动使用）。
type MonthlyExpenseStat struct {
	Month        string  `json:"month"`
	NetExpense   float64 `json:"net_expense"`
	GrossExpense float64 `json:"gross_expense"`
	RefundTotal  float64 `json:"refund_total"`
	Count        int     `json:"count"`
}

// MonthlyExpenseMap 查询指定年份（year 为空则查全部）各月木木日常净支出。
func MonthlyExpenseMap(db *sql.DB, year string) (map[string]MonthlyExpenseStat, error) {
	out := map[string]MonthlyExpenseStat{}
	if db == nil {
		return out, nil
	}
	var rows *sql.Rows
	var err error
	if year != "" {
		rows, err = db.Query(`
			SELECT month_str, COUNT(*), COALESCE(SUM(amount),0), COALESCE(SUM(refund_amount),0), COALESCE(SUM(net_amount),0)
			FROM mumu_records
			WHERE income=2 AND no_statistics=0 AND year_str=?
			GROUP BY month_str ORDER BY month_str`, year)
	} else {
		rows, err = db.Query(`
			SELECT month_str, COUNT(*), COALESCE(SUM(amount),0), COALESCE(SUM(refund_amount),0), COALESCE(SUM(net_amount),0)
			FROM mumu_records
			WHERE income=2 AND no_statistics=0
			GROUP BY month_str ORDER BY month_str`)
	}
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var m string
		var cnt int
		var gross, ref, net float64
		if rows.Scan(&m, &cnt, &gross, &ref, &net) == nil && m != "" {
			out[m] = MonthlyExpenseStat{
				Month:        m,
				NetExpense:   round2(net),
				GrossExpense: round2(gross),
				RefundTotal:  round2(ref),
				Count:        cnt,
			}
		}
	}
	return out, nil
}

func getSyncStatus(db *sql.DB, configuredSourcePath string) SyncStatus {
	meta := map[string]string{}
	if rows, err := db.Query(`SELECT key, value FROM mumu_meta`); err == nil {
		for rows.Next() {
			var k, v string
			if rows.Scan(&k, &v) == nil {
				meta[k] = v
			}
		}
		rows.Close()
	}

	srcPath := ResolveSourcePath(configuredSourcePath)
	st := SyncStatus{
		SourcePath:      srcPath,
		LastSyncMode:    meta["last_sync_mode"],
		BookName:        meta["book_name"],
		LastSyncAt:      parseInt64(meta["last_sync_at"]),
		LastSourceMTime: parseInt64(meta["source_mtime"]),
		LastSyncAdded:   int(parseInt64(meta["last_sync_added"])),
		LastSyncRemoved: int(parseInt64(meta["last_sync_removed"])),
		AvailableYears:  []string{},
	}
	if st.BookName == "" {
		st.BookName = "日常生活"
	}
	if srcPath != "" {
		if fi, err := os.Stat(srcPath); err == nil && !fi.IsDir() && fi.Size() > 0 {
			st.SourceExists = true
			st.SourceMTime = fi.ModTime().UnixMilli()
			if st.LastSyncAt == 0 || (st.LastSourceMTime > 0 && st.SourceMTime > st.LastSourceMTime+1000) {
				st.HasNewLocalChanges = true
			}
		}
	}

	_ = db.QueryRow(`SELECT COUNT(*) FROM mumu_records`).Scan(&st.RecordCount)
	_ = db.QueryRow(`SELECT COUNT(*) FROM mumu_assets`).Scan(&st.AssetCount)
	_ = db.QueryRow(`SELECT COUNT(*) FROM mumu_accounts`).Scan(&st.AccountCount)
	_ = db.QueryRow(`SELECT COALESCE(MIN(date_str),''), COALESCE(MAX(date_str),'') FROM mumu_records WHERE date_str<>''`).Scan(&st.FirstDate, &st.LastDate)
	st.Synced = st.RecordCount > 0 || st.LastSyncAt > 0

	if rows, err := db.Query(`SELECT DISTINCT year_str FROM mumu_records WHERE year_str<>'' ORDER BY year_str DESC`); err == nil {
		for rows.Next() {
			var y string
			if rows.Scan(&y) == nil && y != "" {
				st.AvailableYears = append(st.AvailableYears, y)
			}
		}
		rows.Close()
	}
	return st
}

// SyncFromSQLiteFile 将指定木木 SQLite 文件中的「日常生活」账本同步到 dstDB。
// 为避免与运行中的木木电脑版产生锁冲突，先将源文件（及可选 WAL/SHM）复制到临时目录再只读解析。
func SyncFromSQLiteFile(dstDB *sql.DB, srcPath string, mode string) (*SyncResult, error) {
	syncMu.Lock()
	defer syncMu.Unlock()

	fi, err := os.Stat(srcPath)
	if err != nil {
		return nil, fmt.Errorf("未找到木木数据库文件: %w", err)
	}
	if fi.IsDir() || fi.Size() < 100 {
		return nil, fmt.Errorf("无效的木木数据库文件")
	}

	// 校验 SQLite 文件头
	hdr := make([]byte, 16)
	if f, err := os.Open(srcPath); err != nil {
		return nil, err
	} else {
		_, rErr := io.ReadFull(f, hdr)
		f.Close()
		if rErr != nil || !strings.HasPrefix(string(hdr), "SQLite format 3") {
			return nil, fmt.Errorf("文件不是有效的 SQLite 3 数据库")
		}
	}

	tmpDir, err := os.MkdirTemp("", "mumu_sync_*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(tmpDir)

	tmpDBPath := filepath.Join(tmpDir, "source.db")
	if err := copyFile(srcPath, tmpDBPath); err != nil {
		return nil, fmt.Errorf("复制木木数据库快照失败: %w", err)
	}
	for _, suf := range []string{"-wal", "-shm"} {
		if _, err := os.Stat(srcPath + suf); err == nil {
			_ = copyFile(srcPath+suf, tmpDBPath+suf)
		}
	}

	srcDB, err := sql.Open("sqlite", tmpDBPath+"?_pragma=query_only(1)&_pragma=busy_timeout(3000)")
	if err != nil {
		return nil, fmt.Errorf("打开木木数据库失败: %w", err)
	}
	defer srcDB.Close()

	// 1. 定位「日常生活」账本，绝不同步隐私账本「啊啊啊」
	targetBid := int64(1)
	bookName := "日常生活"
	var foundBid int64
	var foundName string
	if err := srcDB.QueryRow(`SELECT bid, COALESCE(name,'') FROM bill_book WHERE name='日常生活' LIMIT 1`).Scan(&foundBid, &foundName); err == nil && foundBid > 0 {
		targetBid = foundBid
		if foundName != "" {
			bookName = foundName
		}
	} else if err := srcDB.QueryRow(`SELECT bid, COALESCE(name,'') FROM bill_book WHERE COALESCE(del,0)=0 AND COALESCE(name,'')<>'啊啊啊' ORDER BY bid ASC LIMIT 1`).Scan(&foundBid, &foundName); err == nil && foundBid > 0 {
		targetBid = foundBid
		if foundName != "" {
			bookName = foundName
		}
	}

	// 2. 加载分类映射（一二级分类）
	type catNode struct {
		name      string
		fatherTid int64
	}
	catMap := map[int64]catNode{}
	if rows, err := srcDB.Query(`SELECT tid, COALESCE(fatherTid,0), COALESCE(name,'') FROM bill_type`); err == nil {
		for rows.Next() {
			var tid, father int64
			var name string
			if rows.Scan(&tid, &father, &name) == nil {
				catMap[tid] = catNode{name: strings.TrimSpace(name), fatherTid: father}
			}
		}
		rows.Close()
	}

	resolveCat := func(tid int64, income int) (string, string) {
		node, ok := catMap[tid]
		if !ok || node.name == "" {
			switch income {
			case 1:
				return "其他收入", ""
			case 3:
				return "转账", ""
			case 4:
				return "借贷/调整", ""
			default:
				return "未分类", ""
			}
		}
		if node.fatherTid > 0 {
			if parent, pok := catMap[node.fatherTid]; pok && parent.name != "" {
				return parent.name, node.name
			}
		}
		return node.name, ""
	}

	// 3. 加载账户映射
	type acctRow struct {
		cid      int64
		name     string
		amount   float64
		isCredit int
		reckon   int
	}
	acctMap := map[int64]string{}
	var accounts []acctRow
	if rows, err := srcDB.Query(`SELECT cid, COALESCE(name,''), COALESCE(amount,0), COALESCE(isCredit,0), COALESCE(reckon,1) FROM cash ORDER BY COALESCE(sort,0), cid`); err == nil {
		for rows.Next() {
			var a acctRow
			if rows.Scan(&a.cid, &a.name, &a.amount, &a.isCredit, &a.reckon) == nil {
				a.name = strings.TrimSpace(a.name)
				acctMap[a.cid] = a.name
				accounts = append(accounts, a)
			}
		}
		rows.Close()
	}

	// 4. 加载标签映射与账单-标签关联
	tagNames := map[int64]string{}
	if rows, err := srcDB.Query(`SELECT tagId, COALESCE(name,'') FROM tag WHERE COALESCE(del,0)=0`); err == nil {
		for rows.Next() {
			var id int64
			var name string
			if rows.Scan(&id, &name) == nil && strings.TrimSpace(name) != "" {
				tagNames[id] = strings.TrimSpace(name)
			}
		}
		rows.Close()
	}
	billTags := map[int64][]string{}
	if rows, err := srcDB.Query(`SELECT billId, tagId FROM bill_tag_rel`); err == nil {
		for rows.Next() {
			var bid, tid int64
			if rows.Scan(&bid, &tid) == nil {
				if tn, ok := tagNames[tid]; ok {
					billTags[bid] = append(billTags[bid], tn)
				}
			}
		}
		rows.Close()
	}

	// 5. 读取目标账本下的全部账单记录
	type recRow struct {
		rid            int64
		bid            int64
		income         int
		billTime       int64
		dateStr        string
		monthStr       string
		yearStr        string
		weekday        int
		hour           int
		amount         float64
		refundAmount   float64
		netAmount      float64
		tid            int64
		catName        string
		subCatName     string
		accountName    string
		toAccountName  string
		remark         string
		tags           string
		noStatistics   int
		excludeBudget  int
		isRefundIncome int
	}

	var recs []recRow
	rows, err := srcDB.Query(`
		SELECT rid, COALESCE(bid,1), COALESCE(income,2), COALESCE(billTime,0),
		       COALESCE(amount,0), COALESCE(refundAmount,0), COALESCE(tid,0),
		       COALESCE(cid,0), COALESCE(toCid,0), COALESCE(remark,''),
		       COALESCE(noStatistics,0), COALESCE(excludeBudget,0)
		FROM bill_record
		WHERE bid = ?
		ORDER BY billTime DESC`, targetBid)
	if err != nil {
		return nil, fmt.Errorf("读取 bill_record 失败: %w", err)
	}
	for rows.Next() {
		var (
			rid, bid, billTime, tid, cid, toCid int64
			income, noStats, exBudget           int
			amount, refund                      float64
			remark                              string
		)
		if err := rows.Scan(&rid, &bid, &income, &billTime, &amount, &refund, &tid, &cid, &toCid, &remark, &noStats, &exBudget); err != nil {
			continue
		}
		var t time.Time
		if billTime > 1e11 {
			t = time.UnixMilli(billTime).In(time.Local)
		} else if billTime > 0 {
			t = time.Unix(billTime, 0).In(time.Local)
			billTime = t.UnixMilli()
		}
		dateStr, monthStr, yearStr := "", "", ""
		weekday, hour := 0, 0
		if !t.IsZero() {
			dateStr = t.Format("2006-01-02")
			monthStr = t.Format("2006-01")
			yearStr = t.Format("2006")
			weekday = int(t.Weekday())
			hour = t.Hour()
		}
		catName, subCatName := resolveCat(tid, income)

		netAmt := round2(amount)
		if income == 2 {
			netAmt = round2(amount - refund)
			if netAmt < 0 {
				netAmt = 0
			}
		}
		isRefundInc := 0
		if income == 1 && (tid == 506 || (catName == "退款" && refund > 0)) {
			isRefundInc = 1
		}

		// 去重排序标签
		tList := billTags[rid]
		tagStr := ""
		if len(tList) > 0 {
			seen := map[string]bool{}
			uniq := make([]string, 0, len(tList))
			for _, tn := range tList {
				if !seen[tn] {
					seen[tn] = true
					uniq = append(uniq, tn)
				}
			}
			sort.Strings(uniq)
			tagStr = strings.Join(uniq, ",")
		}

		recs = append(recs, recRow{
			rid:            rid,
			bid:            bid,
			income:         income,
			billTime:       billTime,
			dateStr:        dateStr,
			monthStr:       monthStr,
			yearStr:        yearStr,
			weekday:        weekday,
			hour:           hour,
			amount:         round2(amount),
			refundAmount:   round2(refund),
			netAmount:      netAmt,
			tid:            tid,
			catName:        catName,
			subCatName:     subCatName,
			accountName:    acctMap[cid],
			toAccountName:  acctMap[toCid],
			remark:         strings.TrimSpace(remark),
			tags:           tagStr,
			noStatistics:   noStats,
			excludeBudget:  exBudget,
			isRefundIncome: isRefundInc,
		})
	}
	rows.Close()

	// 6. 读取物品资产表（过滤已删除与其他账本）
	type assetRow struct {
		aid           int64
		typ           int
		category      string
		subcategory   string
		name          string
		totalCost     float64
		adjustCost    float64
		effectiveCost float64
		purchaseDate  int64
		endDate       int64
		channel       string
		remark        string
		extraJSON     string
	}
	var assets []assetRow
	if aRows, err := srcDB.Query(`
		SELECT aid, COALESCE(type,4), COALESCE(subcategory,''), COALESCE(name,''),
		       COALESCE(totalCost,0), COALESCE(adjustCost,0), COALESCE(date,0),
		       COALESCE(channel,''), COALESCE(remark,''), COALESCE(extra,'')
		FROM assets
		WHERE COALESCE(del,0)=0 AND (bid IS NULL OR bid=0 OR bid=?)
		ORDER BY COALESCE(date,0) DESC, aid DESC`, targetBid); err == nil {
		for aRows.Next() {
			var a assetRow
			if aRows.Scan(&a.aid, &a.typ, &a.subcategory, &a.name, &a.totalCost, &a.adjustCost, &a.purchaseDate, &a.channel, &a.remark, &a.extraJSON) != nil {
				continue
			}
			a.name = strings.TrimSpace(a.name)
			a.subcategory = strings.TrimSpace(a.subcategory)
			a.channel = strings.TrimSpace(a.channel)
			a.remark = strings.TrimSpace(a.remark)
			a.totalCost = round2(a.totalCost)
			a.adjustCost = round2(a.adjustCost)
			a.effectiveCost = round2(a.totalCost + a.adjustCost)

			// 解析 extra 中的 assetType / category / endDate
			if a.extraJSON != "" {
				var ex map[string]any
				if json.Unmarshal([]byte(a.extraJSON), &ex) == nil {
					if v, ok := ex["assetType"].(string); ok && strings.TrimSpace(v) != "" {
						a.category = strings.TrimSpace(v)
					} else if v, ok := ex["category"].(string); ok && strings.TrimSpace(v) != "" {
						a.category = strings.TrimSpace(v)
					}
					if v, ok := ex["endDate"].(float64); ok && v > 0 {
						a.endDate = int64(v)
					}
				}
			}
			if a.category == "" {
				switch a.typ {
				case 2:
					a.category = "数码电子"
				case 3:
					a.category = "会员订阅"
				default:
					if a.subcategory != "" {
						a.category = a.subcategory
					} else {
						a.category = "实物物品"
					}
				}
			}
			assets = append(assets, a)
		}
		aRows.Close()
	}

	// 7. 统计本次新增与删除条数，然后原子写入 dstDB
	oldRids := map[int64]bool{}
	if rRows, err := dstDB.Query(`SELECT rid FROM mumu_records`); err == nil {
		for rRows.Next() {
			var id int64
			if rRows.Scan(&id) == nil {
				oldRids[id] = true
			}
		}
		rRows.Close()
	}
	newRids := make(map[int64]bool, len(recs))
	added := 0
	for _, r := range recs {
		newRids[r.rid] = true
		if !oldRids[r.rid] {
			added++
		}
	}
	removed := 0
	for id := range oldRids {
		if !newRids[id] {
			removed++
		}
	}

	tx, err := dstDB.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	if _, err := tx.Exec(`DELETE FROM mumu_records`); err != nil {
		return nil, err
	}
	stmt, err := tx.Prepare(`INSERT INTO mumu_records
		(rid,bid,income,bill_time,date_str,month_str,year_str,weekday,hour,
		 amount,refund_amount,net_amount,tid,cat_name,sub_cat_name,
		 account_name,to_account_name,remark,tags,no_statistics,exclude_budget,is_refund_income)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
	if err != nil {
		return nil, err
	}
	for _, r := range recs {
		if _, err := stmt.Exec(
			r.rid, r.bid, r.income, r.billTime, r.dateStr, r.monthStr, r.yearStr, r.weekday, r.hour,
			r.amount, r.refundAmount, r.netAmount, r.tid, r.catName, r.subCatName,
			r.accountName, r.toAccountName, r.remark, r.tags, r.noStatistics, r.excludeBudget, r.isRefundIncome,
		); err != nil {
			stmt.Close()
			return nil, err
		}
	}
	stmt.Close()

	if _, err := tx.Exec(`DELETE FROM mumu_assets`); err != nil {
		return nil, err
	}
	aStmt, err := tx.Prepare(`INSERT INTO mumu_assets
		(aid,type,category,subcategory,name,total_cost,adjust_cost,effective_cost,purchase_date,end_date,channel,remark,extra_json)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
	if err != nil {
		return nil, err
	}
	for _, a := range assets {
		if _, err := aStmt.Exec(
			a.aid, a.typ, a.category, a.subcategory, a.name, a.totalCost, a.adjustCost, a.effectiveCost,
			a.purchaseDate, a.endDate, a.channel, a.remark, a.extraJSON,
		); err != nil {
			aStmt.Close()
			return nil, err
		}
	}
	aStmt.Close()

	if _, err := tx.Exec(`DELETE FROM mumu_accounts`); err != nil {
		return nil, err
	}
	cStmt, err := tx.Prepare(`INSERT INTO mumu_accounts (cid,name,amount,is_credit,reckon) VALUES(?,?,?,?,?)`)
	if err != nil {
		return nil, err
	}
	for _, a := range accounts {
		if _, err := cStmt.Exec(a.cid, a.name, round2(a.amount), a.isCredit, a.reckon); err != nil {
			cStmt.Close()
			return nil, err
		}
	}
	cStmt.Close()

	now := time.Now().UnixMilli()
	metaPairs := map[string]string{
		"last_sync_at":      strconv.FormatInt(now, 10),
		"last_sync_mode":    mode,
		"source_path":       srcPath,
		"source_mtime":      strconv.FormatInt(fi.ModTime().UnixMilli(), 10),
		"book_name":         bookName,
		"record_count":      strconv.Itoa(len(recs)),
		"asset_count":       strconv.Itoa(len(assets)),
		"last_sync_added":   strconv.Itoa(added),
		"last_sync_removed": strconv.Itoa(removed),
	}
	for k, v := range metaPairs {
		if _, err := tx.Exec(`INSERT OR REPLACE INTO mumu_meta(key,value) VALUES(?,?)`, k, v); err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}

	status := getSyncStatus(dstDB, srcPath)
	return &SyncResult{
		OK:           true,
		RecordCount:  len(recs),
		AddedCount:   added,
		RemovedCount: removed,
		AssetCount:   len(assets),
		AccountCount: len(accounts),
		BookName:     bookName,
		SyncedAt:     now,
		Status:       status,
	}, nil
}

// ===================== HTTP Handlers (Status / Sync / Import) =====================

func statusHandler(db *sql.DB, configuredSourcePath string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		util.WriteJSON(w, 200, getSyncStatus(db, configuredSourcePath))
	}
}

func syncHandler(db *sql.DB, configuredSourcePath string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		srcPath := ResolveSourcePath(configuredSourcePath)
		if srcPath == "" {
			util.WriteJSON(w, 400, map[string]any{"error": "未配置木木记账数据库路径，请使用上传 .mutongji.db 方式导入"})
			return
		}
		res, err := SyncFromSQLiteFile(db, srcPath, "local")
		if err != nil {
			util.WriteJSON(w, 400, map[string]any{"error": err.Error()})
			return
		}
		log.Printf("[mumu] local sync ok: %d records (+%d/-%d), %d assets", res.RecordCount, res.AddedCount, res.RemovedCount, res.AssetCount)
		util.WriteJSON(w, 200, res)
	}
}

func importHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if err := r.ParseMultipartForm(64 << 20); err != nil {
			util.WriteJSON(w, 400, map[string]any{"error": "解析上传表单失败: " + err.Error()})
			return
		}
		file, _, err := r.FormFile("file")
		if err != nil {
			util.WriteJSON(w, 400, map[string]any{"error": "缺少上传文件字段 'file'"})
			return
		}
		defer file.Close()

		tmpDir, err := os.MkdirTemp("", "mumu_upload_*")
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		defer os.RemoveAll(tmpDir)

		tmpPath := filepath.Join(tmpDir, "upload.db")
		dst, err := os.Create(tmpPath)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		_, copyErr := io.Copy(dst, file)
		dst.Close()
		if copyErr != nil {
			util.WriteJSON(w, 500, map[string]any{"error": "保存临时文件失败: " + copyErr.Error()})
			return
		}

		res, err := SyncFromSQLiteFile(db, tmpPath, "upload")
		if err != nil {
			util.WriteJSON(w, 400, map[string]any{"error": err.Error()})
			return
		}
		log.Printf("[mumu] uploaded db import ok: %d records (+%d/-%d), %d assets", res.RecordCount, res.AddedCount, res.RemovedCount, res.AssetCount)
		util.WriteJSON(w, 200, res)
	}
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

func round2(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return math.Round(v*100) / 100
}

func parseInt64(s string) int64 {
	n, _ := strconv.ParseInt(strings.TrimSpace(s), 10, 64)
	return n
}
