package mumu

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"homeserver/internal/util"
)

// ===================== 数据结构 =====================

type RecordItem struct {
	RID            int64    `json:"rid"`
	Income         int      `json:"income"` // 1=收入 2=支出 3=转账 4=借贷/调整
	BillTime       int64    `json:"bill_time"`
	DateStr        string   `json:"date_str"`
	MonthStr       string   `json:"month_str"`
	YearStr        string   `json:"year_str"`
	Weekday        int      `json:"weekday"`
	Hour           int      `json:"hour"`
	Amount         float64  `json:"amount"`
	RefundAmount   float64  `json:"refund_amount"`
	NetAmount      float64  `json:"net_amount"`
	CatName        string   `json:"cat_name"`
	SubCatName     string   `json:"sub_cat_name"`
	AccountName    string   `json:"account_name"`
	ToAccountName  string   `json:"to_account_name"`
	Remark         string   `json:"remark"`
	Tags           []string `json:"tags"`
	NoStatistics   bool     `json:"no_statistics"`
	ExcludeBudget  bool     `json:"exclude_budget"`
	IsRefundIncome bool     `json:"is_refund_income"`
}

type AnalyticsKPIs struct {
	NetExpense     float64     `json:"net_expense"`
	GrossExpense   float64     `json:"gross_expense"`
	RefundTotal    float64     `json:"refund_total"`
	NetIncome      float64     `json:"net_income"`
	NetBalance     float64     `json:"net_balance"`
	ExpenseCount   int         `json:"expense_count"`
	IncomeCount    int         `json:"income_count"`
	ActiveDays     int         `json:"active_days"`
	TotalDays      int         `json:"total_days"`
	ZeroSpendDays  int         `json:"zero_spend_days"`
	DailyAvg       float64     `json:"daily_avg"`
	ActiveDailyAvg float64     `json:"active_daily_avg"`
	MaxExpense     *RecordItem `json:"max_expense,omitempty"`
	TransferTotal  float64     `json:"transfer_total"`
	LoanTotal      float64     `json:"loan_total"`
}

type TrendPoint struct {
	Label   string  `json:"label"`
	Key     string  `json:"key"`
	Expense float64 `json:"expense"`
	Income  float64 `json:"income"`
	Balance float64 `json:"balance"`
	Count   int     `json:"count"`
}

type YearCompareRow struct {
	Year         string    `json:"year"`
	Months       []float64 `json:"months"` // 12 个月净支出
	TotalExpense float64   `json:"total_expense"`
	TotalIncome  float64   `json:"total_income"`
	NetBalance   float64   `json:"net_balance"`
	ExpenseCount int       `json:"expense_count"`
	ActiveMonths int       `json:"active_months"`
	MonthlyAvg   float64   `json:"monthly_avg"`
}

type SubCategoryStat struct {
	Name    string  `json:"name"`
	Amount  float64 `json:"amount"`
	Count   int     `json:"count"`
	Percent float64 `json:"percent"`
}

type CategoryStat struct {
	Name          string            `json:"name"`
	Amount        float64           `json:"amount"`
	Count         int               `json:"count"`
	Percent       float64           `json:"percent"`
	Subcategories []SubCategoryStat `json:"subcategories,omitempty"`
}

type TagStat struct {
	Tag     string  `json:"tag"`
	Amount  float64 `json:"amount"`
	Count   int     `json:"count"`
	Percent float64 `json:"percent"`
	Avg     float64 `json:"avg"`
}

type CalendarDayStat struct {
	Date   string  `json:"date"`
	Amount float64 `json:"amount"`
	Count  int     `json:"count"`
}

type WeekdayStat struct {
	Weekday  int     `json:"weekday"` // 1=周一 .. 7=周日
	Label    string  `json:"label"`
	Total    float64 `json:"total"`
	Count    int     `json:"count"`
	DayCount int     `json:"day_count"`
	Avg      float64 `json:"avg"`
}

type AccountItem struct {
	CID      int64   `json:"cid"`
	Name     string  `json:"name"`
	Amount   float64 `json:"amount"`
	IsCredit bool    `json:"is_credit"`
	Reckon   bool    `json:"reckon"`
}

// ===================== Analytics Handler =====================

func analyticsHandler(db *sql.DB, configuredSourcePath string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		status := getSyncStatus(db, configuredSourcePath)
		scope := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("scope")))
		if scope != "year" && scope != "month" && scope != "all" {
			scope = "year"
		}
		year := strings.TrimSpace(r.URL.Query().Get("year"))
		month := strings.TrimSpace(r.URL.Query().Get("month"))

		curYear := strconv.Itoa(time.Now().Year())
		if year == "" {
			if len(status.AvailableYears) > 0 {
				year = status.AvailableYears[0]
			} else {
				year = curYear
			}
		}
		if scope == "month" {
			if len(month) == 7 && month[4] == '-' {
				year = month[:4]
			} else {
				month = time.Now().Format("2006-01")
				if year != month[:4] {
					month = year + "-12"
				}
			}
		}

		// 构建作用域 WHERE 条件
		scopeWhere := "1=1"
		var scopeArgs []any
		switch scope {
		case "year":
			scopeWhere = "year_str = ?"
			scopeArgs = append(scopeArgs, year)
		case "month":
			scopeWhere = "month_str = ?"
			scopeArgs = append(scopeArgs, month)
		}

		// 读取作用域内全部记录进行多维聚合
		q := `SELECT rid,income,bill_time,date_str,month_str,year_str,weekday,hour,
			amount,refund_amount,net_amount,cat_name,sub_cat_name,account_name,to_account_name,
			remark,tags,no_statistics,exclude_budget,is_refund_income
			FROM mumu_records WHERE ` + scopeWhere + ` ORDER BY bill_time DESC`
		rows, err := db.Query(q, scopeArgs...)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}

		var kpis AnalyticsKPIs
		activeDaySet := map[string]bool{}
		daySpendMap := map[string]*CalendarDayStat{}

		type subAgg struct {
			amt float64
			cnt int
		}
		type catAgg struct {
			amt  float64
			cnt  int
			subs map[string]*subAgg
		}
		expCats := map[string]*catAgg{}
		incCats := map[string]*catAgg{}
		tagMap := map[string]*subAgg{}

		// 周内统计（1=周一..7=周日）
		wdTotals := make([]float64, 8)
		wdCounts := make([]int, 8)
		wdDays := make([]map[string]bool, 8)
		for i := 1; i <= 7; i++ {
			wdDays[i] = map[string]bool{}
		}

		// 趋势桶
		trendMap := map[string]*TrendPoint{}
		var expRecords []RecordItem

		for rows.Next() {
			var it RecordItem
			var tagsRaw string
			var noStats, exBud, isRefInc int
			if rows.Scan(
				&it.RID, &it.Income, &it.BillTime, &it.DateStr, &it.MonthStr, &it.YearStr, &it.Weekday, &it.Hour,
				&it.Amount, &it.RefundAmount, &it.NetAmount, &it.CatName, &it.SubCatName, &it.AccountName, &it.ToAccountName,
				&it.Remark, &tagsRaw, &noStats, &exBud, &isRefInc,
			) != nil {
				continue
			}
			it.NoStatistics = noStats != 0
			it.ExcludeBudget = exBud != 0
			it.IsRefundIncome = isRefInc != 0
			it.Tags = splitTags(tagsRaw)

			if it.Income == 3 {
				kpis.TransferTotal += it.Amount
				continue
			}
			if it.Income == 4 {
				kpis.LoanTotal += it.Amount
				continue
			}
			if it.NoStatistics {
				continue
			}

			// 趋势桶 key
			tKey := it.MonthStr
			if scope == "month" {
				tKey = it.DateStr
			} else if scope == "all" {
				tKey = it.YearStr
			}
			tp := trendMap[tKey]
			if tp == nil && tKey != "" {
				tp = &TrendPoint{Key: tKey, Label: tKey}
				trendMap[tKey] = tp
			}

			if it.Income == 2 {
				kpis.GrossExpense += it.Amount
				kpis.RefundTotal += it.RefundAmount
				kpis.NetExpense += it.NetAmount
				kpis.ExpenseCount++

				if it.DateStr != "" {
					activeDaySet[it.DateStr] = true
					ds := daySpendMap[it.DateStr]
					if ds == nil {
						ds = &CalendarDayStat{Date: it.DateStr}
						daySpendMap[it.DateStr] = ds
					}
					ds.Amount += it.NetAmount
					ds.Count++

					wd := it.Weekday
					if wd == 0 {
						wd = 7
					}
					wdTotals[wd] += it.NetAmount
					wdCounts[wd]++
					wdDays[wd][it.DateStr] = true
				}

				if tp != nil {
					tp.Expense += it.NetAmount
					tp.Count++
				}

				if kpis.MaxExpense == nil || it.NetAmount > kpis.MaxExpense.NetAmount {
					cp := it
					kpis.MaxExpense = &cp
				}
				expRecords = append(expRecords, it)

				cat := it.CatName
				if cat == "" {
					cat = "未分类"
				}
				ca := expCats[cat]
				if ca == nil {
					ca = &catAgg{subs: map[string]*subAgg{}}
					expCats[cat] = ca
				}
				ca.amt += it.NetAmount
				ca.cnt++
				sub := it.SubCatName
				if sub == "" {
					sub = "常规"
				}
				sa := ca.subs[sub]
				if sa == nil {
					sa = &subAgg{}
					ca.subs[sub] = sa
				}
				sa.amt += it.NetAmount
				sa.cnt++

				for _, tg := range it.Tags {
					ts := tagMap[tg]
					if ts == nil {
						ts = &subAgg{}
						tagMap[tg] = ts
					}
					ts.amt += it.NetAmount
					ts.cnt++
				}
			} else if it.Income == 1 && !it.IsRefundIncome {
				kpis.NetIncome += it.Amount
				kpis.IncomeCount++
				if tp != nil {
					tp.Income += it.Amount
				}
				cat := it.CatName
				if cat == "" {
					cat = "其他收入"
				}
				ca := incCats[cat]
				if ca == nil {
					ca = &catAgg{subs: map[string]*subAgg{}}
					incCats[cat] = ca
				}
				ca.amt += it.Amount
				ca.cnt++
			}
		}
		rows.Close()

		// 计算天数与日均
		totalDays := calcScopeTotalDays(scope, year, month, status.FirstDate, status.LastDate)
		kpis.NetExpense = round2(kpis.NetExpense)
		kpis.GrossExpense = round2(kpis.GrossExpense)
		kpis.RefundTotal = round2(kpis.RefundTotal)
		kpis.NetIncome = round2(kpis.NetIncome)
		kpis.NetBalance = round2(kpis.NetIncome - kpis.NetExpense)
		kpis.TransferTotal = round2(kpis.TransferTotal)
		kpis.LoanTotal = round2(kpis.LoanTotal)
		kpis.ActiveDays = len(activeDaySet)
		kpis.TotalDays = totalDays
		if totalDays > kpis.ActiveDays {
			kpis.ZeroSpendDays = totalDays - kpis.ActiveDays
		}
		if totalDays > 0 {
			kpis.DailyAvg = round2(kpis.NetExpense / float64(totalDays))
		}
		if kpis.ActiveDays > 0 {
			kpis.ActiveDailyAvg = round2(kpis.NetExpense / float64(kpis.ActiveDays))
		}

		// 构建有序趋势序列
		trend := buildOrderedTrend(scope, year, month, trendMap)

		// 分类汇总
		buildCatList := func(m map[string]*catAgg, total float64) []CategoryStat {
			out := make([]CategoryStat, 0, len(m))
			for name, ca := range m {
				pct := 0.0
				if total > 0 {
					pct = round2(ca.amt * 100 / total)
				}
				subs := make([]SubCategoryStat, 0, len(ca.subs))
				for sn, sa := range ca.subs {
					spct := 0.0
					if ca.amt > 0 {
						spct = round2(sa.amt * 100 / ca.amt)
					}
					subs = append(subs, SubCategoryStat{Name: sn, Amount: round2(sa.amt), Count: sa.cnt, Percent: spct})
				}
				sort.Slice(subs, func(i, j int) bool { return subs[i].Amount > subs[j].Amount })
				out = append(out, CategoryStat{
					Name:          name,
					Amount:        round2(ca.amt),
					Count:         ca.cnt,
					Percent:       pct,
					Subcategories: subs,
				})
			}
			sort.Slice(out, func(i, j int) bool { return out[i].Amount > out[j].Amount })
			return out
		}
		categories := buildCatList(expCats, kpis.NetExpense)
		incomeCategories := buildCatList(incCats, kpis.NetIncome)

		// 标签榜
		tags := make([]TagStat, 0, len(tagMap))
		for tg, sa := range tagMap {
			pct := 0.0
			if kpis.NetExpense > 0 {
				pct = round2(sa.amt * 100 / kpis.NetExpense)
			}
			avg := 0.0
			if sa.cnt > 0 {
				avg = round2(sa.amt / float64(sa.cnt))
			}
			tags = append(tags, TagStat{Tag: tg, Amount: round2(sa.amt), Count: sa.cnt, Percent: pct, Avg: avg})
		}
		sort.Slice(tags, func(i, j int) bool { return tags[i].Amount > tags[j].Amount })

		// 周内统计 + 工作日 vs 周末
		wdLabels := []string{"", "周一", "周二", "周三", "周四", "周五", "周六", "周日"}
		weekdayStats := make([]WeekdayStat, 0, 7)
		var workTotal, endTotal float64
		var workDays, endDays int
		for i := 1; i <= 7; i++ {
			dc := len(wdDays[i])
			avg := 0.0
			if dc > 0 {
				avg = round2(wdTotals[i] / float64(dc))
			}
			weekdayStats = append(weekdayStats, WeekdayStat{
				Weekday:  i,
				Label:    wdLabels[i],
				Total:    round2(wdTotals[i]),
				Count:    wdCounts[i],
				DayCount: dc,
				Avg:      avg,
			})
			if i <= 5 {
				workTotal += wdTotals[i]
				workDays += dc
			} else {
				endTotal += wdTotals[i]
				endDays += dc
			}
		}
		workdayAvg, weekendAvg := 0.0, 0.0
		if workDays > 0 {
			workdayAvg = round2(workTotal / float64(workDays))
		}
		if endDays > 0 {
			weekendAvg = round2(endTotal / float64(endDays))
		}

		// 大额消费 Top 20
		sort.Slice(expRecords, func(i, j int) bool {
			if expRecords[i].NetAmount != expRecords[j].NetAmount {
				return expRecords[i].NetAmount > expRecords[j].NetAmount
			}
			return expRecords[i].BillTime > expRecords[j].BillTime
		})
		topExpenses := expRecords
		if len(topExpenses) > 20 {
			topExpenses = topExpenses[:20]
		}
		if topExpenses == nil {
			topExpenses = []RecordItem{}
		}

		// 日历热力图数据（始终按当前选中年份返回全年每日支出，便于月视图也能看到全年或当月）
		calYear := year
		if scope == "all" && len(status.AvailableYears) > 0 {
			calYear = status.AvailableYears[0]
		}
		calendarDaily := queryYearDailySpend(db, calYear)

		// 多年同比数据
		yearlyCompare := queryYearlyCompare(db)

		// 账户概览
		accounts := queryAccounts(db)

		util.WriteJSON(w, 200, map[string]any{
			"status":            status,
			"scope":             scope,
			"selected_year":     year,
			"selected_month":    month,
			"calendar_year":     calYear,
			"available_years":   status.AvailableYears,
			"kpis":              kpis,
			"trend":             trend,
			"yearly_compare":    yearlyCompare,
			"categories":        categories,
			"income_categories": incomeCategories,
			"tags":              tags,
			"calendar_daily":    calendarDaily,
			"weekday_stats":     weekdayStats,
			"workday_avg":       workdayAvg,
			"weekend_avg":       weekendAvg,
			"top_expenses":      topExpenses,
			"accounts":          accounts,
		})
	}
}

func calcScopeTotalDays(scope, year, month, firstDate, lastDate string) int {
	now := time.Now()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.Local)
	switch scope {
	case "month":
		t, err := time.ParseInLocation("2006-01", month, time.Local)
		if err != nil {
			return 30
		}
		next := t.AddDate(0, 1, 0)
		end := next.AddDate(0, 0, -1)
		if today.Before(end) && !today.Before(t) {
			end = today
		}
		return int(end.Sub(t).Hours()/24) + 1
	case "year":
		y, err := strconv.Atoi(year)
		if err != nil {
			return 365
		}
		start := time.Date(y, 1, 1, 0, 0, 0, 0, time.Local)
		end := time.Date(y, 12, 31, 0, 0, 0, 0, time.Local)
		if today.Year() == y && today.Before(end) {
			end = today
		}
		return int(end.Sub(start).Hours()/24) + 1
	default:
		if firstDate == "" || lastDate == "" {
			return 0
		}
		t1, e1 := time.ParseInLocation("2006-01-02", firstDate, time.Local)
		t2, e2 := time.ParseInLocation("2006-01-02", lastDate, time.Local)
		if e1 != nil || e2 != nil || t2.Before(t1) {
			return 1
		}
		return int(t2.Sub(t1).Hours()/24) + 1
	}
}

func buildOrderedTrend(scope, year, month string, m map[string]*TrendPoint) []TrendPoint {
	var out []TrendPoint
	switch scope {
	case "year":
		for i := 1; i <= 12; i++ {
			k := fmt.Sprintf("%s-%02d", year, i)
			if tp, ok := m[k]; ok {
				out = append(out, TrendPoint{
					Key:     k,
					Label:   fmt.Sprintf("%d月", i),
					Expense: round2(tp.Expense),
					Income:  round2(tp.Income),
					Balance: round2(tp.Income - tp.Expense),
					Count:   tp.Count,
				})
			} else {
				out = append(out, TrendPoint{Key: k, Label: fmt.Sprintf("%d月", i)})
			}
		}
	case "month":
		t, err := time.ParseInLocation("2006-01", month, time.Local)
		if err == nil {
			days := t.AddDate(0, 1, 0).AddDate(0, 0, -1).Day()
			for d := 1; d <= days; d++ {
				k := fmt.Sprintf("%s-%02d", month, d)
				if tp, ok := m[k]; ok {
					out = append(out, TrendPoint{
						Key:     k,
						Label:   fmt.Sprintf("%d日", d),
						Expense: round2(tp.Expense),
						Income:  round2(tp.Income),
						Balance: round2(tp.Income - tp.Expense),
						Count:   tp.Count,
					})
				} else {
					out = append(out, TrendPoint{Key: k, Label: fmt.Sprintf("%d日", d)})
				}
			}
		}
	default:
		keys := make([]string, 0, len(m))
		for k := range m {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			tp := m[k]
			out = append(out, TrendPoint{
				Key:     k,
				Label:   k + "年",
				Expense: round2(tp.Expense),
				Income:  round2(tp.Income),
				Balance: round2(tp.Income - tp.Expense),
				Count:   tp.Count,
			})
		}
	}
	if out == nil {
		out = []TrendPoint{}
	}
	return out
}

func queryYearDailySpend(db *sql.DB, year string) []CalendarDayStat {
	out := []CalendarDayStat{}
	if year == "" {
		return out
	}
	rows, err := db.Query(`
		SELECT date_str, COALESCE(SUM(net_amount),0), COUNT(*)
		FROM mumu_records
		WHERE income=2 AND no_statistics=0 AND year_str=? AND date_str<>''
		GROUP BY date_str ORDER BY date_str`, year)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var d string
		var amt float64
		var cnt int
		if rows.Scan(&d, &amt, &cnt) == nil {
			out = append(out, CalendarDayStat{Date: d, Amount: round2(amt), Count: cnt})
		}
	}
	return out
}

func queryYearlyCompare(db *sql.DB) []YearCompareRow {
	byYear := map[string]*YearCompareRow{}
	rows, err := db.Query(`
		SELECT year_str, month_str, income, is_refund_income,
		       COUNT(*), COALESCE(SUM(net_amount),0), COALESCE(SUM(amount),0)
		FROM mumu_records
		WHERE no_statistics=0 AND income IN (1,2) AND year_str<>''
		GROUP BY year_str, month_str, income, is_refund_income`)
	if err != nil {
		return []YearCompareRow{}
	}
	defer rows.Close()
	for rows.Next() {
		var y, ym string
		var inc, isRef, cnt int
		var netAmt, rawAmt float64
		if rows.Scan(&y, &ym, &inc, &isRef, &cnt, &netAmt, &rawAmt) != nil {
			continue
		}
		row := byYear[y]
		if row == nil {
			row = &YearCompareRow{Year: y, Months: make([]float64, 12)}
			byYear[y] = row
		}
		if inc == 2 {
			row.TotalExpense += netAmt
			row.ExpenseCount += cnt
			if len(ym) == 7 {
				if mIdx, err := strconv.Atoi(ym[5:7]); err == nil && mIdx >= 1 && mIdx <= 12 {
					row.Months[mIdx-1] = round2(row.Months[mIdx-1] + netAmt)
				}
			}
		} else if inc == 1 && isRef == 0 {
			row.TotalIncome += rawAmt
		}
	}
	years := make([]string, 0, len(byYear))
	for y := range byYear {
		years = append(years, y)
	}
	sort.Sort(sort.Reverse(sort.StringSlice(years)))
	out := make([]YearCompareRow, 0, len(years))
	for _, y := range years {
		r := byYear[y]
		r.TotalExpense = round2(r.TotalExpense)
		r.TotalIncome = round2(r.TotalIncome)
		r.NetBalance = round2(r.TotalIncome - r.TotalExpense)
		active := 0
		for _, mv := range r.Months {
			if mv > 0 {
				active++
			}
		}
		r.ActiveMonths = active
		if active > 0 {
			r.MonthlyAvg = round2(r.TotalExpense / float64(active))
		}
		out = append(out, *r)
	}
	return out
}

func queryAccounts(db *sql.DB) []AccountItem {
	out := []AccountItem{}
	rows, err := db.Query(`SELECT cid, name, amount, is_credit, reckon FROM mumu_accounts ORDER BY cid`)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var a AccountItem
		var isC, rec int
		if rows.Scan(&a.CID, &a.Name, &a.Amount, &isC, &rec) == nil {
			a.IsCredit = isC != 0
			a.Reckon = rec != 0
			out = append(out, a)
		}
	}
	return out
}

// ===================== Records Query Handler =====================

func recordsHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		qv := r.URL.Query()
		year := strings.TrimSpace(qv.Get("year"))
		month := strings.TrimSpace(qv.Get("month"))
		date := strings.TrimSpace(qv.Get("date"))
		income := strings.TrimSpace(qv.Get("income"))
		cat := strings.TrimSpace(qv.Get("cat"))
		subCat := strings.TrimSpace(qv.Get("sub_cat"))
		tag := strings.TrimSpace(qv.Get("tag"))
		keyword := strings.TrimSpace(qv.Get("q"))
		minAmtStr := strings.TrimSpace(qv.Get("min_amount"))
		maxAmtStr := strings.TrimSpace(qv.Get("max_amount"))
		includeNoStats := qv.Get("include_no_stats") == "1"
		sortBy := strings.TrimSpace(qv.Get("sort"))
		page, _ := strconv.Atoi(qv.Get("page"))
		if page < 1 {
			page = 1
		}
		pageSize, _ := strconv.Atoi(qv.Get("page_size"))
		if pageSize <= 0 || pageSize > 200 {
			pageSize = 50
		}

		where := []string{"1=1"}
		var args []any

		if date != "" {
			where = append(where, "date_str = ?")
			args = append(args, date)
		} else if month != "" {
			where = append(where, "month_str = ?")
			args = append(args, month)
		} else if year != "" && year != "all" {
			where = append(where, "year_str = ?")
			args = append(args, year)
		}

		switch income {
		case "2", "expense":
			where = append(where, "income = 2")
		case "1", "income":
			where = append(where, "income = 1 AND is_refund_income = 0")
		case "3", "transfer":
			where = append(where, "income = 3")
		case "4", "loan":
			where = append(where, "income = 4")
		default:
			where = append(where, "is_refund_income = 0")
		}

		if !includeNoStats && income != "3" && income != "4" && income != "transfer" && income != "loan" {
			where = append(where, "no_statistics = 0")
		}
		if cat != "" {
			where = append(where, "cat_name = ?")
			args = append(args, cat)
		}
		if subCat != "" {
			if subCat == "常规" {
				where = append(where, "(sub_cat_name = '' OR sub_cat_name = '常规')")
			} else {
				where = append(where, "sub_cat_name = ?")
				args = append(args, subCat)
			}
		}
		if tag != "" {
			where = append(where, "(',' || tags || ',') LIKE ?")
			args = append(args, "%,"+tag+",%")
		}
		if keyword != "" {
			like := "%" + keyword + "%"
			where = append(where, "(remark LIKE ? OR cat_name LIKE ? OR sub_cat_name LIKE ? OR tags LIKE ? OR account_name LIKE ?)")
			args = append(args, like, like, like, like, like)
		}
		if minAmtStr != "" {
			if v, err := strconv.ParseFloat(minAmtStr, 64); err == nil {
				where = append(where, "net_amount >= ?")
				args = append(args, v)
			}
		}
		if maxAmtStr != "" {
			if v, err := strconv.ParseFloat(maxAmtStr, 64); err == nil {
				where = append(where, "net_amount <= ?")
				args = append(args, v)
			}
		}

		whereSQL := strings.Join(where, " AND ")

		// 汇总查询（筛选结果的实时合计）
		var totalCount int
		var totalExpense, totalIncome, totalRefund float64
		sumQ := `SELECT COUNT(*),
			COALESCE(SUM(CASE WHEN income=2 THEN net_amount ELSE 0 END),0),
			COALESCE(SUM(CASE WHEN income=1 AND is_refund_income=0 THEN amount ELSE 0 END),0),
			COALESCE(SUM(CASE WHEN income=2 THEN refund_amount ELSE 0 END),0)
			FROM mumu_records WHERE ` + whereSQL
		if err := db.QueryRow(sumQ, args...).Scan(&totalCount, &totalExpense, &totalIncome, &totalRefund); err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}

		orderSQL := "bill_time DESC, rid DESC"
		switch sortBy {
		case "time_asc":
			orderSQL = "bill_time ASC, rid ASC"
		case "amount_desc":
			orderSQL = "net_amount DESC, bill_time DESC"
		case "amount_asc":
			orderSQL = "net_amount ASC, bill_time DESC"
		}

		offset := (page - 1) * pageSize
		listQ := `SELECT rid,income,bill_time,date_str,month_str,year_str,weekday,hour,
			amount,refund_amount,net_amount,cat_name,sub_cat_name,account_name,to_account_name,
			remark,tags,no_statistics,exclude_budget,is_refund_income
			FROM mumu_records WHERE ` + whereSQL + ` ORDER BY ` + orderSQL + ` LIMIT ? OFFSET ?`
		listArgs := append(append([]any{}, args...), pageSize, offset)
		rows, err := db.Query(listQ, listArgs...)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		defer rows.Close()

		items := []RecordItem{}
		for rows.Next() {
			var it RecordItem
			var tagsRaw string
			var noStats, exBud, isRefInc int
			if rows.Scan(
				&it.RID, &it.Income, &it.BillTime, &it.DateStr, &it.MonthStr, &it.YearStr, &it.Weekday, &it.Hour,
				&it.Amount, &it.RefundAmount, &it.NetAmount, &it.CatName, &it.SubCatName, &it.AccountName, &it.ToAccountName,
				&it.Remark, &tagsRaw, &noStats, &exBud, &isRefInc,
			) == nil {
				it.NoStatistics = noStats != 0
				it.ExcludeBudget = exBud != 0
				it.IsRefundIncome = isRefInc != 0
				it.Tags = splitTags(tagsRaw)
				items = append(items, it)
			}
		}

		util.WriteJSON(w, 200, map[string]any{
			"items":         items,
			"total_count":   totalCount,
			"total_expense": round2(totalExpense),
			"total_income":  round2(totalIncome),
			"total_refund":  round2(totalRefund),
			"page":          page,
			"page_size":     pageSize,
			"total_pages":   int(math.Ceil(float64(totalCount) / float64(pageSize))),
		})
	}
}

// ===================== Assets Handler =====================

type AssetItem struct {
	AID           int64             `json:"aid"`
	Type          int               `json:"type"`
	GroupType     string            `json:"group_type"` // digital | item | subscription
	Category      string            `json:"category"`
	Subcategory   string            `json:"subcategory"`
	Name          string            `json:"name"`
	TotalCost     float64           `json:"total_cost"`
	AdjustCost    float64           `json:"adjust_cost"`
	EffectiveCost float64           `json:"effective_cost"`
	PurchaseDate  string            `json:"purchase_date"`
	PurchaseMs    int64             `json:"purchase_ms"`
	EndDate       string            `json:"end_date,omitempty"`
	DaysLeft      *int              `json:"days_left,omitempty"`
	UsedDays      int               `json:"used_days"`
	DailyCost     float64           `json:"daily_cost"`
	Channel       string            `json:"channel"`
	Remark        string            `json:"remark"`
	CustomFields  map[string]string `json:"custom_fields,omitempty"`
}

func assetsHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		rows, err := db.Query(`SELECT aid,type,category,subcategory,name,total_cost,adjust_cost,effective_cost,
			purchase_date,end_date,channel,remark,extra_json
			FROM mumu_assets ORDER BY purchase_date DESC, aid DESC`)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		defer rows.Close()

		now := time.Now()
		today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.Local)

		items := []AssetItem{}
		var totalValue, totalDailyCost float64
		itemCount, subCount, digitalCount := 0, 0, 0
		catTotals := map[string]*struct {
			amt float64
			cnt int
		}{}

		for rows.Next() {
			var a AssetItem
			var endMs int64
			var extraJSON string
			if rows.Scan(
				&a.AID, &a.Type, &a.Category, &a.Subcategory, &a.Name,
				&a.TotalCost, &a.AdjustCost, &a.EffectiveCost,
				&a.PurchaseMs, &endMs, &a.Channel, &a.Remark, &extraJSON,
			) != nil {
				continue
			}

			switch a.Type {
			case 2:
				a.GroupType = "digital"
				digitalCount++
			case 3:
				a.GroupType = "subscription"
				subCount++
			default:
				a.GroupType = "item"
				itemCount++
			}

			if a.PurchaseMs > 0 {
				pt := time.UnixMilli(a.PurchaseMs).In(time.Local)
				pDay := time.Date(pt.Year(), pt.Month(), pt.Day(), 0, 0, 0, 0, time.Local)
				a.PurchaseDate = pDay.Format("2006-01-02")
				days := int(today.Sub(pDay).Hours()/24) + 1
				if days < 1 {
					days = 1
				}
				a.UsedDays = days
				if a.EffectiveCost > 0 && a.GroupType != "subscription" {
					a.DailyCost = round2(a.EffectiveCost / float64(days))
				}
			}

			if endMs > 0 {
				et := time.UnixMilli(endMs).In(time.Local)
				eDay := time.Date(et.Year(), et.Month(), et.Day(), 0, 0, 0, 0, time.Local)
				a.EndDate = eDay.Format("2006-01-02")
				left := int(eDay.Sub(today).Hours() / 24)
				a.DaysLeft = &left
			}

			if extraJSON != "" {
				var ex map[string]any
				if json.Unmarshal([]byte(extraJSON), &ex) == nil {
					if cf, ok := ex["custom_fields"].(map[string]any); ok && len(cf) > 0 {
						a.CustomFields = map[string]string{}
						for k, v := range cf {
							s := strings.TrimSpace(fmt.Sprintf("%v", v))
							if s != "" && s != "<nil>" {
								a.CustomFields[k] = s
							}
						}
					}
				}
			}

			if a.GroupType != "subscription" {
				totalValue += a.EffectiveCost
				totalDailyCost += a.DailyCost
				ct := catTotals[a.Category]
				if ct == nil {
					ct = &struct {
						amt float64
						cnt int
					}{}
					catTotals[a.Category] = ct
				}
				ct.amt += a.EffectiveCost
				ct.cnt++
			}
			items = append(items, a)
		}

		byCat := make([]CategoryStat, 0, len(catTotals))
		for name, ct := range catTotals {
			pct := 0.0
			if totalValue > 0 {
				pct = round2(ct.amt * 100 / totalValue)
			}
			byCat = append(byCat, CategoryStat{Name: name, Amount: round2(ct.amt), Count: ct.cnt, Percent: pct})
		}
		sort.Slice(byCat, func(i, j int) bool { return byCat[i].Amount > byCat[j].Amount })

		util.WriteJSON(w, 200, map[string]any{
			"items":            items,
			"total_value":      round2(totalValue),
			"total_daily_cost": round2(totalDailyCost),
			"digital_count":    digitalCount,
			"item_count":       itemCount,
			"sub_count":        subCount,
			"by_category":      byCat,
		})
	}
}

func monthlyExpensesHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		year := strings.TrimSpace(r.URL.Query().Get("year"))
		m, err := MonthlyExpenseMap(db, year)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		util.WriteJSON(w, 200, map[string]any{
			"year":   year,
			"months": m,
		})
	}
}

func splitTags(raw string) []string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return []string{}
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p != "" {
			out = append(out, p)
		}
	}
	return out
}
