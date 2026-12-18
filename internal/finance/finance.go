// Package finance 提供网页端「其他 -> 收支统计」功能模块：
// 独立数据库 finance.db，不与手机端产生同步冲突；
// 只读关联 tennislog.db 汇总每月网球陪练收入用于自动填充（支持手动覆盖）；
// 提供月度/年度统计汇总以及面向跨电脑手动同步的 JSON 导入导出（附 CSV 导出）。
package finance

import (
	"database/sql"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"homeserver/internal/util"
)

var monthPattern = regexp.MustCompile(`^\d{4}-(0[1-9]|1[0-2])$`)

func validateDate(d string) bool {
	d = strings.TrimSpace(d)
	if len(d) != 10 {
		return false
	}
	_, err := time.Parse("2006-01-02", d)
	return err == nil
}

// SalaryItem 表示单个月内的一笔工资入账明细（支持单月多次发薪/补发/年终奖）。
type SalaryItem struct {
	Amount   float64 `json:"amount"`              // 入账金额（元）
	ForMonth string  `json:"for_month,omitempty"` // 对应工资年月（YYYY-MM，可空）
	PayDay   int     `json:"pay_day,omitempty"`   // 发放日（1-31，0表示未填）
	Tag      string  `json:"tag,omitempty"`       // 公司/来源标签（如 deayea）
	Note     string  `json:"note,omitempty"`      // 备注（如 年终奖、part1）
}

// LoanItem 表示单笔银行贷款的余额、本月还本金、当月利息、还款日与是否提前还款。
type LoanItem struct {
	Bank      string  `json:"bank"`                // 浦发银行 / 招商银行
	Balance   float64 `json:"balance"`             // 贷款余额（元）
	Principal float64 `json:"principal"`           // 本月还本金（元）
	Interest  float64 `json:"interest"`            // 当月利息（元）
	RepayDay  int     `json:"repay_day,omitempty"` // 还款日（1-31，0表示未填）
	IsPrepay  bool    `json:"is_prepay,omitempty"` // 是否提前还款（默认 false）
	Note      string  `json:"note,omitempty"`      // 可选备注
}

// MonthlyRecord 表示单个月份的收支记录及其衍生统计字段。
type MonthlyRecord struct {
	Month               string     `json:"month"`                     // YYYY-MM
	Salary              float64      `json:"salary"`                    // 工资收入
	SalaryForMonth      string       `json:"salary_for_month"`          // 对应哪个年月的工资（YYYY-MM，可空）
	SalaryPayDay        int          `json:"salary_pay_day"`            // 工资发放日（1-31，0表示未填）
	SalaryPayDate       string       `json:"salary_pay_date,omitempty"` // 兼容历史备份字段
	SalaryTags          []string     `json:"salary_tags"`               // 工资标签（如 deayea、证大爱特）
	SalaryItems         []SalaryItem `json:"salary_items"`              // 单月多笔工资明细（可空）
	InvestTiantian      float64      `json:"invest_tiantian"`           // 天天基金盈亏（可为负）
	InvestEastmoney     float64    `json:"invest_eastmoney"`          // 东方财富盈亏（可为负）
	TennisCoach         float64    `json:"tennis_coach"`              // 网球陪练收入
	TennisCoachOverride bool       `json:"tennis_coach_override"`     // 是否手动覆盖过网球陪练收入
	LivingExpense       float64    `json:"living_expense"`            // 日常消费支出（记账 App 汇总）
	LoanItems           []LoanItem `json:"loan_items"`                // 银行贷款逐笔明细（本金+利息）
	LoanSPDB            float64    `json:"loan_spdb"`                 // 浦发银行贷款利息合计
	LoanCMB             float64    `json:"loan_cmb"`                  // 招商银行贷款利息合计
	LoanInterest        float64    `json:"loan_interest"`             // 银行贷款利息总计（浦发+招商）
	Note                string  `json:"note"`                  // 备注
	CreatedAt           int64   `json:"created_at"`            // Unix ms
	UpdatedAt           int64   `json:"updated_at"`            // Unix ms

	// 计算字段（不落库，每次响应动态计算）
	InvestTotal  float64 `json:"invest_total"`
	TotalIncome  float64 `json:"total_income"`
	TotalExpense float64 `json:"total_expense"`
	NetSavings   float64 `json:"net_savings"`
	SavingsRate  float64 `json:"savings_rate"` // 百分比，如 42.5 表示 42.5%

	// 网球日志实时参考值（不落库）
	TennisLogFee   float64 `json:"tennis_log_fee"`
	TennisLogCount int     `json:"tennis_log_count"`
}

// TennisCoachItem 单次网球陪练收费记录明细。
type TennisCoachItem struct {
	ID              int64   `json:"id"`
	Date            string  `json:"date"` // YYYY-MM-DD
	Partner         string  `json:"partner"`
	Fee             float64 `json:"fee"`
	DurationMinutes int     `json:"duration_minutes"`
	Notes           string  `json:"notes"`
}

// TennisCoachMonthSummary 单月网球陪练收入汇总。
type TennisCoachMonthSummary struct {
	Month    string            `json:"month"`
	TotalFee float64           `json:"total_fee"`
	Count    int               `json:"count"`
	Items    []TennisCoachItem `json:"items,omitempty"`
}

// AutoSyncedTennisInfo 记录进入收支统计页面时对当前月份网球陪练收入自动同步的结果。
type AutoSyncedTennisInfo struct {
	Month  string  `json:"month"`
	OldFee float64 `json:"old_fee"`
	NewFee float64 `json:"new_fee"`
}

// MonthSlot 年度视图中的单月槽位（1..12 月均返回，方便前端展示全年趋势和补录入口）。
type MonthSlot struct {
	Month          string         `json:"month"` // YYYY-MM
	HasRecord      bool           `json:"has_record"`
	Record         *MonthlyRecord `json:"record,omitempty"`
	TennisLogFee   float64        `json:"tennis_log_fee"`
	TennisLogCount int            `json:"tennis_log_count"`
}

// SalaryTagTotal 表示按工资标签（公司）汇总的累计金额与笔数/月数统计。
type SalaryTagTotal struct {
	Tag        string  `json:"tag"`                   // 标签名，空字符串表示未标记
	Amount     float64 `json:"amount"`                // 累计金额
	Count      int     `json:"count"`                 // 入账笔数
	MonthCount int     `json:"month_count"`           // 涉及月数
	FirstMonth string  `json:"first_month,omitempty"` // 第一次录入工资的年月（YYYY-MM）
	LastMonth  string  `json:"last_month,omitempty"`  // 最后一次录入工资的年月（YYYY-MM）
}

// AggregateTotals 周期（年度/全周期）汇总数据。
type AggregateTotals struct {
	Year              string           `json:"year,omitempty"`
	RecordedMonths    int              `json:"recorded_months"`
	Salary            float64          `json:"salary"`
	SalaryByTag       []SalaryTagTotal `json:"salary_by_tag,omitempty"`
	InvestTiantian    float64          `json:"invest_tiantian"`
	InvestEastmoney   float64 `json:"invest_eastmoney"`
	InvestTotal       float64 `json:"invest_total"`
	TennisCoach       float64 `json:"tennis_coach"`
	TotalIncome       float64 `json:"total_income"`
	LivingExpense     float64 `json:"living_expense"`
	LoanSPDB          float64 `json:"loan_spdb"`
	LoanCMB           float64 `json:"loan_cmb"`
	LoanInterest      float64 `json:"loan_interest"`
	TotalExpense      float64 `json:"total_expense"`
	NetSavings        float64 `json:"net_savings"`
	SavingsRate       float64 `json:"savings_rate"`
	AvgMonthlyIncome  float64 `json:"avg_monthly_income"`
	AvgMonthlyExpense float64 `json:"avg_monthly_expense"`
	AvgMonthlyNet     float64 `json:"avg_monthly_net"`
}

// ExportPayload 导出的 JSON 备份格式（便于公司与家里电脑之间手动导入导出）。
type ExportPayload struct {
	Schema     string          `json:"schema"`
	Version    int             `json:"version"`
	ExportedAt string          `json:"exported_at"`
	Count      int             `json:"count"`
	Records    []ExportRecord  `json:"records"`
}

// ExportRecord 仅包含持久化原始字段，确保导入导出无损往返。
type ExportRecord struct {
	Month               string     `json:"month"`
	Salary              float64      `json:"salary"`
	SalaryForMonth      string       `json:"salary_for_month"`
	SalaryPayDay        int          `json:"salary_pay_day"`
	SalaryPayDate       string       `json:"salary_pay_date,omitempty"`
	SalaryTags          []string     `json:"salary_tags,omitempty"`
	SalaryItems         []SalaryItem `json:"salary_items,omitempty"`
	InvestTiantian      float64      `json:"invest_tiantian"`
	InvestEastmoney     float64    `json:"invest_eastmoney"`
	TennisCoach         float64    `json:"tennis_coach"`
	TennisCoachOverride bool       `json:"tennis_coach_override"`
	LivingExpense       float64    `json:"living_expense"`
	LoanItems           []LoanItem `json:"loan_items,omitempty"`
	LoanSPDB            float64    `json:"loan_spdb"`
	LoanCMB             float64    `json:"loan_cmb"`
	LoanInterest        float64    `json:"loan_interest"`
	Note                string     `json:"note"`
	CreatedAt           int64      `json:"created_at,omitempty"`
	UpdatedAt           int64      `json:"updated_at,omitempty"`
}

// Register 注册所有 /api/finance/* 路由。
// tennisDB 可以为 nil（例如单元测试或未启用网球库时）。
func Register(mux *http.ServeMux, db *sql.DB, tennisDB *sql.DB) {
	InitSchema(db)
	log.Println("  💰 收支统计模块已注册")

	mux.HandleFunc("/api/finance/records", recordsHandler(db, tennisDB))
	mux.HandleFunc("/api/finance/records/", recordOneHandler(db, tennisDB))
	mux.HandleFunc("/api/finance/summary", summaryHandler(db, tennisDB))
	mux.HandleFunc("/api/finance/tennis-coach", tennisCoachHandler(tennisDB))
	mux.HandleFunc("/api/finance/export", exportHandler(db))
	mux.HandleFunc("/api/finance/import", importHandler(db))
}

// InitSchema 幂等创建收支统计表，并执行增量列迁移。
func InitSchema(db *sql.DB) {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS finance_monthly (
			month TEXT PRIMARY KEY,
			salary REAL NOT NULL DEFAULT 0,
			salary_for_month TEXT NOT NULL DEFAULT '',
			salary_pay_day INTEGER NOT NULL DEFAULT 0,
			salary_pay_date TEXT NOT NULL DEFAULT '',
			salary_tags TEXT NOT NULL DEFAULT '[]',
			salary_items TEXT NOT NULL DEFAULT '[]',
			invest_tiantian REAL NOT NULL DEFAULT 0,
			invest_eastmoney REAL NOT NULL DEFAULT 0,
			tennis_coach REAL NOT NULL DEFAULT 0,
			tennis_coach_override INTEGER NOT NULL DEFAULT 0,
			living_expense REAL NOT NULL DEFAULT 0,
			loan_items TEXT NOT NULL DEFAULT '[]',
			loan_spdb REAL NOT NULL DEFAULT 0,
			loan_cmb REAL NOT NULL DEFAULT 0,
			loan_interest REAL NOT NULL DEFAULT 0,
			note TEXT NOT NULL DEFAULT '',
			created_at INTEGER NOT NULL DEFAULT 0,
			updated_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE INDEX IF NOT EXISTS idx_finance_monthly_month ON finance_monthly(month DESC)`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			panic("finance init: " + err.Error())
		}
	}
	// 增量迁移：兼容旧表新增列
	migrations := []struct {
		col string
		def string
	}{
		{"salary_for_month", "TEXT NOT NULL DEFAULT ''"},
		{"salary_pay_day", "INTEGER NOT NULL DEFAULT 0"},
		{"salary_pay_date", "TEXT NOT NULL DEFAULT ''"},
		{"salary_tags", "TEXT NOT NULL DEFAULT '[]'"},
		{"salary_items", "TEXT NOT NULL DEFAULT '[]'"},
		{"loan_items", "TEXT NOT NULL DEFAULT '[]'"},
		{"loan_spdb", "REAL NOT NULL DEFAULT 0"},
		{"loan_cmb", "REAL NOT NULL DEFAULT 0"},
	}
	for _, m := range migrations {
		if !columnExists(db, "finance_monthly", m.col) {
			if _, err := db.Exec(fmt.Sprintf("ALTER TABLE finance_monthly ADD COLUMN %s %s", m.col, m.def)); err != nil {
				panic("finance migrate " + m.col + ": " + err.Error())
			}
		}
	}
}

func columnExists(db *sql.DB, table, col string) bool {
	rows, err := db.Query(fmt.Sprintf("PRAGMA table_info(%s)", table))
	if err != nil {
		return false
	}
	defer rows.Close()
	for rows.Next() {
		var cid, notnull, pk int
		var name, ctype string
		var dflt any
		if rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk) == nil && name == col {
			return true
		}
	}
	return false
}

func round2(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return math.Round(v*100) / 100
}

func normalizeTags(tags []string) []string {
	out := make([]string, 0, len(tags))
	seen := map[string]bool{}
	for _, t := range tags {
		t = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(t), "#"))
		if t == "" || seen[t] {
			continue
		}
		seen[t] = true
		out = append(out, t)
	}
	return out
}

func normalizeSalaryItems(items []SalaryItem) []SalaryItem {
	out := make([]SalaryItem, 0, len(items))
	for _, it := range items {
		amt := round2(it.Amount)
		fm := strings.TrimSpace(it.ForMonth)
		if fm != "" && !validateMonth(fm) {
			fm = ""
		}
		day := it.PayDay
		if day < 0 || day > 31 {
			day = 0
		}
		tag := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(it.Tag), "#"))
		note := strings.TrimSpace(it.Note)
		if amt == 0 && fm == "" && day == 0 && tag == "" && note == "" {
			continue
		}
		out = append(out, SalaryItem{
			Amount:   amt,
			ForMonth: fm,
			PayDay:   day,
			Tag:      tag,
			Note:     note,
		})
	}
	return out
}

func normalizeLoanItems(items []LoanItem) []LoanItem {
	out := make([]LoanItem, 0, len(items))
	for _, it := range items {
		bank := strings.TrimSpace(it.Bank)
		bal := round2(it.Balance)
		p := round2(it.Principal)
		i := round2(it.Interest)
		day := it.RepayDay
		if day < 0 || day > 31 {
			day = 0
		}
		note := strings.TrimSpace(it.Note)
		if bank == "" || (bal == 0 && p == 0 && i == 0 && day == 0 && !it.IsPrepay && note == "") {
			continue
		}
		out = append(out, LoanItem{
			Bank:      bank,
			Balance:   bal,
			Principal: p,
			Interest:  i,
			RepayDay:  day,
			IsPrepay:  it.IsPrepay,
			Note:      note,
		})
	}
	return out
}

func resolveSalaryPayDay(day int, legacyDate string) int {
	if day >= 1 && day <= 31 {
		return day
	}
	legacyDate = strings.TrimSpace(legacyDate)
	if validateDate(legacyDate) {
		if d, err := strconv.Atoi(legacyDate[8:10]); err == nil && d >= 1 && d <= 31 {
			return d
		}
	}
	return 0
}

func resolveLoans(items []LoanItem, spdb, cmb, fallback float64) ([]LoanItem, float64, float64, float64) {
	norm := normalizeLoanItems(items)
	if len(norm) > 0 {
		var s, c, total float64
		for _, it := range norm {
			total += it.Interest
			switch it.Bank {
			case "浦发银行":
				s += it.Interest
			case "招商银行":
				c += it.Interest
			}
		}
		return norm, round2(s), round2(c), round2(total)
	}
	s := round2(spdb)
	c := round2(cmb)
	if s != 0 || c != 0 {
		return norm, s, c, round2(s + c)
	}
	return norm, 0, 0, round2(fallback)
}

func (r *MonthlyRecord) computeDerived() {
	r.Salary = round2(r.Salary)
	r.SalaryPayDay = resolveSalaryPayDay(r.SalaryPayDay, r.SalaryPayDate)
	r.SalaryTags = normalizeTags(r.SalaryTags)
	r.SalaryItems = normalizeSalaryItems(r.SalaryItems)
	r.InvestTiantian = round2(r.InvestTiantian)
	r.InvestEastmoney = round2(r.InvestEastmoney)
	r.TennisCoach = round2(r.TennisCoach)
	r.LivingExpense = round2(r.LivingExpense)
	r.LoanItems, r.LoanSPDB, r.LoanCMB, r.LoanInterest = resolveLoans(r.LoanItems, r.LoanSPDB, r.LoanCMB, r.LoanInterest)

	r.InvestTotal = round2(r.InvestTiantian + r.InvestEastmoney)
	r.TotalIncome = round2(r.Salary + r.InvestTotal + r.TennisCoach)
	r.TotalExpense = round2(r.LivingExpense + r.LoanInterest)
	r.NetSavings = round2(r.TotalIncome - r.TotalExpense)
	if r.TotalIncome > 0 {
		r.SavingsRate = round2((r.NetSavings / r.TotalIncome) * 100)
	} else {
		r.SavingsRate = 0
	}
}

func computeAggregate(year string, recs []MonthlyRecord) AggregateTotals {
	agg := AggregateTotals{Year: year, RecordedMonths: len(recs)}
	type tagAcc struct {
		amount     float64
		count      int
		months     map[string]bool
		firstMonth string
		lastMonth  string
	}
	tagMap := map[string]*tagAcc{}
	addTag := func(tag string, amt float64, month string, incCount bool) {
		if math.Abs(amt) < 0.005 {
			return
		}
		acc, ok := tagMap[tag]
		if !ok {
			acc = &tagAcc{months: map[string]bool{}}
			tagMap[tag] = acc
		}
		acc.amount += amt
		if incCount {
			acc.count++
		}
		if month != "" {
			acc.months[month] = true
			if acc.firstMonth == "" || month < acc.firstMonth {
				acc.firstMonth = month
			}
			if acc.lastMonth == "" || month > acc.lastMonth {
				acc.lastMonth = month
			}
		}
	}

	for _, r := range recs {
		agg.Salary += r.Salary
		agg.InvestTiantian += r.InvestTiantian
		agg.InvestEastmoney += r.InvestEastmoney
		agg.TennisCoach += r.TennisCoach
		agg.LivingExpense += r.LivingExpense
		agg.LoanSPDB += r.LoanSPDB
		agg.LoanCMB += r.LoanCMB
		agg.LoanInterest += r.LoanInterest

		if len(r.SalaryItems) > 0 {
			var itemSum float64
			for _, it := range r.SalaryItems {
				if math.Abs(it.Amount) < 0.005 {
					continue
				}
				itemSum += it.Amount
				t := strings.TrimSpace(it.Tag)
				if t == "" && len(r.SalaryTags) == 1 {
					t = r.SalaryTags[0]
				}
				addTag(t, it.Amount, r.Month, true)
			}
			if diff := round2(r.Salary - itemSum); math.Abs(diff) >= 0.01 {
				fallbackTag := ""
				if len(r.SalaryTags) == 1 {
					fallbackTag = r.SalaryTags[0]
				}
				addTag(fallbackTag, diff, r.Month, false)
			}
		} else if math.Abs(r.Salary) >= 0.005 {
			t := ""
			if len(r.SalaryTags) == 1 {
				t = r.SalaryTags[0]
			} else if len(r.SalaryTags) > 1 {
				t = strings.Join(r.SalaryTags, "/")
			}
			addTag(t, r.Salary, r.Month, true)
		}
	}
	if len(tagMap) > 0 {
		list := make([]SalaryTagTotal, 0, len(tagMap))
		for t, acc := range tagMap {
			list = append(list, SalaryTagTotal{
				Tag:        t,
				Amount:     round2(acc.amount),
				Count:      acc.count,
				MonthCount: len(acc.months),
				FirstMonth: acc.firstMonth,
				LastMonth:  acc.lastMonth,
			})
		}
		sort.Slice(list, func(i, j int) bool {
			// 按时间倒序排列（最后一次录入工资的年月越晚越靠上），同月按开始年月倒序、有标签优先、金额降序兜底
			if list[i].LastMonth != list[j].LastMonth {
				return list[i].LastMonth > list[j].LastMonth
			}
			if list[i].FirstMonth != list[j].FirstMonth {
				return list[i].FirstMonth > list[j].FirstMonth
			}
			if (list[i].Tag == "") != (list[j].Tag == "") {
				return list[i].Tag != ""
			}
			if list[i].Amount != list[j].Amount {
				return list[i].Amount > list[j].Amount
			}
			return list[i].Tag < list[j].Tag
		})
		agg.SalaryByTag = list
	}
	agg.Salary = round2(agg.Salary)
	agg.InvestTiantian = round2(agg.InvestTiantian)
	agg.InvestEastmoney = round2(agg.InvestEastmoney)
	agg.InvestTotal = round2(agg.InvestTiantian + agg.InvestEastmoney)
	agg.TennisCoach = round2(agg.TennisCoach)
	agg.TotalIncome = round2(agg.Salary + agg.InvestTotal + agg.TennisCoach)
	agg.LivingExpense = round2(agg.LivingExpense)
	agg.LoanSPDB = round2(agg.LoanSPDB)
	agg.LoanCMB = round2(agg.LoanCMB)
	agg.LoanInterest = round2(agg.LoanInterest)
	agg.TotalExpense = round2(agg.LivingExpense + agg.LoanInterest)
	agg.NetSavings = round2(agg.TotalIncome - agg.TotalExpense)
	if agg.TotalIncome > 0 {
		agg.SavingsRate = round2((agg.NetSavings / agg.TotalIncome) * 100)
	}
	if agg.RecordedMonths > 0 {
		m := float64(agg.RecordedMonths)
		agg.AvgMonthlyIncome = round2(agg.TotalIncome / m)
		agg.AvgMonthlyExpense = round2(agg.TotalExpense / m)
		agg.AvgMonthlyNet = round2(agg.NetSavings / m)
	}
	return agg
}

func scanMonthlyRecord(scanner interface {
	Scan(dest ...any) error
}) (MonthlyRecord, error) {
	var r MonthlyRecord
	var ov int
	var salaryTagsRaw, salaryItemsRaw, loanItemsRaw string
	err := scanner.Scan(
		&r.Month,
		&r.Salary,
		&r.SalaryForMonth,
		&r.SalaryPayDay,
		&r.SalaryPayDate,
		&salaryTagsRaw,
		&salaryItemsRaw,
		&r.InvestTiantian,
		&r.InvestEastmoney,
		&r.TennisCoach,
		&ov,
		&r.LivingExpense,
		&loanItemsRaw,
		&r.LoanSPDB,
		&r.LoanCMB,
		&r.LoanInterest,
		&r.Note,
		&r.CreatedAt,
		&r.UpdatedAt,
	)
	if err != nil {
		return r, err
	}
	if strings.TrimSpace(salaryTagsRaw) != "" {
		_ = json.Unmarshal([]byte(salaryTagsRaw), &r.SalaryTags)
	}
	if strings.TrimSpace(salaryItemsRaw) != "" {
		_ = json.Unmarshal([]byte(salaryItemsRaw), &r.SalaryItems)
	}
	if strings.TrimSpace(loanItemsRaw) != "" {
		_ = json.Unmarshal([]byte(loanItemsRaw), &r.LoanItems)
	}
	r.TennisCoachOverride = ov != 0
	r.computeDerived()
	return r, nil
}

func loadAllRecords(db *sql.DB, year string) ([]MonthlyRecord, error) {
	var (
		rows *sql.Rows
		err  error
	)
	if year != "" {
		rows, err = db.Query(`
			SELECT month, salary, salary_for_month, salary_pay_day, salary_pay_date, salary_tags, salary_items,
			       invest_tiantian, invest_eastmoney, tennis_coach, tennis_coach_override,
			       living_expense, loan_items, loan_spdb, loan_cmb, loan_interest, note, created_at, updated_at
			FROM finance_monthly
			WHERE substr(month, 1, 4) = ?
			ORDER BY month DESC
		`, year)
	} else {
		rows, err = db.Query(`
			SELECT month, salary, salary_for_month, salary_pay_day, salary_pay_date, salary_tags, salary_items,
			       invest_tiantian, invest_eastmoney, tennis_coach, tennis_coach_override,
			       living_expense, loan_items, loan_spdb, loan_cmb, loan_interest, note, created_at, updated_at
			FROM finance_monthly
			ORDER BY month DESC
		`)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]MonthlyRecord, 0)
	for rows.Next() {
		r, err := scanMonthlyRecord(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, r)
	}
	return list, rows.Err()
}

func loadOneRecord(db *sql.DB, month string) (MonthlyRecord, error) {
	row := db.QueryRow(`
		SELECT month, salary, salary_for_month, salary_pay_day, salary_pay_date, salary_tags, salary_items,
		       invest_tiantian, invest_eastmoney, tennis_coach, tennis_coach_override,
		       living_expense, loan_items, loan_spdb, loan_cmb, loan_interest, note, created_at, updated_at
		FROM finance_monthly
		WHERE month = ?
	`, month)
	return scanMonthlyRecord(row)
}

// queryTennisCoachMonthly 从 tennislog.db 汇总每月陪练收费记录。
// 口径与网球日志「陪练分析」一致：appoint_type='陪练' 且未取消且 fee > 0。
func queryTennisCoachMonthly(tennisDB *sql.DB, filterMonth string) map[string]*TennisCoachMonthSummary {
	res := map[string]*TennisCoachMonthSummary{}
	if tennisDB == nil {
		return res
	}
	rows, err := tennisDB.Query(`
		SELECT id, timestamp, partner, fee, duration_minutes, notes
		FROM tennis_records
		WHERE appoint_type = '陪练'
		  AND COALESCE(is_cancelled, 0) = 0
		  AND fee > 0
		ORDER BY timestamp ASC
	`)
	if err != nil {
		// tennis_records 表尚未初始化时静默返回空映射，不阻断收支统计使用
		return res
	}
	defer rows.Close()

	for rows.Next() {
		var id int64
		var ts int64
		var partner, notes string
		var fee float64
		var dur int
		if err := rows.Scan(&id, &ts, &partner, &fee, &dur, &notes); err != nil {
			continue
		}
		if ts <= 0 {
			continue
		}
		var t time.Time
		if ts > 1_000_000_000_000 {
			t = time.UnixMilli(ts).In(time.Local)
		} else {
			t = time.Unix(ts, 0).In(time.Local)
		}
		m := t.Format("2006-01")
		if filterMonth != "" && m != filterMonth {
			continue
		}
		s, ok := res[m]
		if !ok {
			s = &TennisCoachMonthSummary{Month: m}
			res[m] = s
		}
		s.TotalFee = round2(s.TotalFee + fee)
		s.Count++
		if filterMonth != "" {
			s.Items = append(s.Items, TennisCoachItem{
				ID:              id,
				Date:            t.Format("2006-01-02"),
				Partner:         partner,
				Fee:             round2(fee),
				DurationMinutes: dur,
				Notes:           notes,
			})
		}
	}
	return res
}

func collectAvailableYears(records []MonthlyRecord, tennisMap map[string]*TennisCoachMonthSummary) []string {
	set := map[string]bool{
		time.Now().In(time.Local).Format("2006"): true,
	}
	for _, r := range records {
		if len(r.Month) >= 4 {
			set[r.Month[:4]] = true
		}
	}
	for m := range tennisMap {
		if len(m) >= 4 {
			set[m[:4]] = true
		}
	}
	years := make([]string, 0, len(set))
	for y := range set {
		years = append(years, y)
	}
	sort.Sort(sort.Reverse(sort.StringSlice(years)))
	return years
}

func validateMonth(m string) bool {
	return monthPattern.MatchString(strings.TrimSpace(m))
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

type upsertPayload struct {
	Month               string       `json:"month"`
	Salary              float64      `json:"salary"`
	SalaryForMonth      string       `json:"salary_for_month"`
	SalaryPayDay        int          `json:"salary_pay_day"`
	SalaryPayDate       string       `json:"salary_pay_date"`
	SalaryTags          []string     `json:"salary_tags"`
	SalaryItems         []SalaryItem `json:"salary_items"`
	InvestTiantian      float64      `json:"invest_tiantian"`
	InvestEastmoney     float64      `json:"invest_eastmoney"`
	TennisCoach         float64      `json:"tennis_coach"`
	TennisCoachOverride bool         `json:"tennis_coach_override"`
	LivingExpense       float64      `json:"living_expense"`
	LoanItems           []LoanItem   `json:"loan_items"`
	LoanSPDB            float64      `json:"loan_spdb"`
	LoanCMB             float64      `json:"loan_cmb"`
	LoanInterest        float64      `json:"loan_interest"`
	Note                string       `json:"note"`
}

func upsertRecord(db *sql.DB, p upsertPayload) (MonthlyRecord, error) {
	month := strings.TrimSpace(p.Month)
	if !validateMonth(month) {
		return MonthlyRecord{}, fmt.Errorf("月份格式必须为 YYYY-MM")
	}
	salaryForMonth := strings.TrimSpace(p.SalaryForMonth)
	if salaryForMonth != "" && !validateMonth(salaryForMonth) {
		return MonthlyRecord{}, fmt.Errorf("对应工资年月格式必须为 YYYY-MM")
	}
	if p.SalaryPayDay < 0 || p.SalaryPayDay > 31 {
		return MonthlyRecord{}, fmt.Errorf("工资发放日应为 1-31")
	}
	salaryPayDate := strings.TrimSpace(p.SalaryPayDate)
	if salaryPayDate != "" && !validateDate(salaryPayDate) {
		return MonthlyRecord{}, fmt.Errorf("工资发放日期格式必须为 YYYY-MM-DD")
	}
	salaryPayDay := resolveSalaryPayDay(p.SalaryPayDay, salaryPayDate)
	salaryTags := normalizeTags(p.SalaryTags)
	salaryItems := normalizeSalaryItems(p.SalaryItems)
	salaryTagsJSON, _ := json.Marshal(salaryTags)
	salaryItemsJSON, _ := json.Marshal(salaryItems)
	loanItems, loanSPDB, loanCMB, loanInterest := resolveLoans(p.LoanItems, p.LoanSPDB, p.LoanCMB, p.LoanInterest)
	loanItemsJSON, _ := json.Marshal(loanItems)

	now := time.Now().UnixMilli()
	var existingCreated int64
	_ = db.QueryRow(`SELECT created_at FROM finance_monthly WHERE month = ?`, month).Scan(&existingCreated)
	createdAt := existingCreated
	if createdAt <= 0 {
		createdAt = now
	}

	_, err := db.Exec(`
		INSERT INTO finance_monthly (
			month, salary, salary_for_month, salary_pay_day, salary_pay_date, salary_tags, salary_items,
			invest_tiantian, invest_eastmoney, tennis_coach, tennis_coach_override,
			living_expense, loan_items, loan_spdb, loan_cmb, loan_interest, note, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(month) DO UPDATE SET
			salary = excluded.salary,
			salary_for_month = excluded.salary_for_month,
			salary_pay_day = excluded.salary_pay_day,
			salary_pay_date = excluded.salary_pay_date,
			salary_tags = excluded.salary_tags,
			salary_items = excluded.salary_items,
			invest_tiantian = excluded.invest_tiantian,
			invest_eastmoney = excluded.invest_eastmoney,
			tennis_coach = excluded.tennis_coach,
			tennis_coach_override = excluded.tennis_coach_override,
			living_expense = excluded.living_expense,
			loan_items = excluded.loan_items,
			loan_spdb = excluded.loan_spdb,
			loan_cmb = excluded.loan_cmb,
			loan_interest = excluded.loan_interest,
			note = excluded.note,
			updated_at = excluded.updated_at
	`,
		month,
		round2(p.Salary),
		salaryForMonth,
		salaryPayDay,
		salaryPayDate,
		string(salaryTagsJSON),
		string(salaryItemsJSON),
		round2(p.InvestTiantian),
		round2(p.InvestEastmoney),
		round2(p.TennisCoach),
		boolToInt(p.TennisCoachOverride),
		round2(p.LivingExpense),
		string(loanItemsJSON),
		loanSPDB,
		loanCMB,
		loanInterest,
		strings.TrimSpace(p.Note),
		createdAt,
		now,
	)
	if err != nil {
		return MonthlyRecord{}, err
	}
	return loadOneRecord(db, month)
}

func recordsHandler(db *sql.DB, tennisDB *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			year := strings.TrimSpace(r.URL.Query().Get("year"))
			recs, err := loadAllRecords(db, year)
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			tennisMap := queryTennisCoachMonthly(tennisDB, "")
			for i := range recs {
				if ts, ok := tennisMap[recs[i].Month]; ok {
					recs[i].TennisLogFee = ts.TotalFee
					recs[i].TennisLogCount = ts.Count
				}
			}
			allRecs := recs
			if year != "" {
				if full, err := loadAllRecords(db, ""); err == nil {
					allRecs = full
				}
			}
			util.WriteJSON(w, 200, map[string]any{
				"records":         recs,
				"available_years": collectAvailableYears(allRecs, tennisMap),
			})

		case http.MethodPost:
			var p upsertPayload
			if err := util.DecodeJSON(r, &p); err != nil {
				util.WriteJSON(w, 400, map[string]string{"error": "请求体 JSON 无效: " + err.Error()})
				return
			}
			saved, err := upsertRecord(db, p)
			if err != nil {
				util.WriteJSON(w, 400, map[string]string{"error": err.Error()})
				return
			}
			if ts, ok := queryTennisCoachMonthly(tennisDB, saved.Month)[saved.Month]; ok {
				saved.TennisLogFee = ts.TotalFee
				saved.TennisLogCount = ts.Count
			}
			util.WriteJSON(w, 200, saved)

		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	}
}

func recordOneHandler(db *sql.DB, tennisDB *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		month := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/finance/records/"), "/")
		if !validateMonth(month) {
			util.WriteJSON(w, 400, map[string]string{"error": "无效月份，格式应为 YYYY-MM"})
			return
		}
		switch r.Method {
		case http.MethodGet:
			rec, err := loadOneRecord(db, month)
			if err == sql.ErrNoRows {
				util.WriteJSON(w, 404, map[string]string{"error": "该月份尚未录入"})
				return
			}
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			if ts, ok := queryTennisCoachMonthly(tennisDB, month)[month]; ok {
				rec.TennisLogFee = ts.TotalFee
				rec.TennisLogCount = ts.Count
			}
			util.WriteJSON(w, 200, rec)

		case http.MethodPut:
			var p upsertPayload
			if err := util.DecodeJSON(r, &p); err != nil {
				util.WriteJSON(w, 400, map[string]string{"error": "请求体 JSON 无效: " + err.Error()})
				return
			}
			p.Month = month
			saved, err := upsertRecord(db, p)
			if err != nil {
				util.WriteJSON(w, 400, map[string]string{"error": err.Error()})
				return
			}
			if ts, ok := queryTennisCoachMonthly(tennisDB, month)[month]; ok {
				saved.TennisLogFee = ts.TotalFee
				saved.TennisLogCount = ts.Count
			}
			util.WriteJSON(w, 200, saved)

		case http.MethodDelete:
			res, err := db.Exec(`DELETE FROM finance_monthly WHERE month = ?`, month)
			if err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			n, _ := res.RowsAffected()
			if n == 0 {
				util.WriteJSON(w, 404, map[string]string{"error": "记录不存在"})
				return
			}
			util.WriteJSON(w, 200, map[string]any{"deleted": month})

		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	}
}

func tennisCoachHandler(tennisDB *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		month := strings.TrimSpace(r.URL.Query().Get("month"))
		if month != "" {
			if !validateMonth(month) {
				util.WriteJSON(w, 400, map[string]string{"error": "月份格式应为 YYYY-MM"})
				return
			}
			m := queryTennisCoachMonthly(tennisDB, month)
			if s, ok := m[month]; ok {
				if s.Items == nil {
					s.Items = []TennisCoachItem{}
				}
				util.WriteJSON(w, 200, s)
				return
			}
			util.WriteJSON(w, 200, TennisCoachMonthSummary{
				Month:    month,
				TotalFee: 0,
				Count:    0,
				Items:    []TennisCoachItem{},
			})
			return
		}
		util.WriteJSON(w, 200, map[string]any{
			"months": queryTennisCoachMonthly(tennisDB, ""),
		})
	}
}

// syncCurrentMonthTennisCoach 仅针对当前月份（YYYY-MM）检查网球日志中的陪练收入是否有变化；
// 若当月已录入且未被手动覆盖（tennis_coach_override == false），则在金额变动时自动回写数据库，
// 其他历史月份已结束保持固定不动。
func syncCurrentMonthTennisCoach(
	db *sql.DB,
	tennisDB *sql.DB,
	allRecs []MonthlyRecord,
	tennisMap map[string]*TennisCoachMonthSummary,
	currentMonth string,
) *AutoSyncedTennisInfo {
	if tennisDB == nil || !validateMonth(currentMonth) {
		return nil
	}
	for i := range allRecs {
		if allRecs[i].Month != currentMonth {
			continue
		}
		if allRecs[i].TennisCoachOverride {
			return nil
		}
		var logFee float64
		if ts, ok := tennisMap[currentMonth]; ok && ts != nil {
			logFee = round2(ts.TotalFee)
		}
		oldFee := round2(allRecs[i].TennisCoach)
		if math.Abs(oldFee-logFee) < 0.01 {
			return nil
		}
		now := time.Now().UnixMilli()
		if _, err := db.Exec(
			`UPDATE finance_monthly SET tennis_coach = ?, updated_at = ? WHERE month = ?`,
			logFee, now, currentMonth,
		); err != nil {
			log.Printf("finance auto-sync current month tennis coach failed: %v", err)
			return nil
		}
		allRecs[i].TennisCoach = logFee
		allRecs[i].UpdatedAt = now
		allRecs[i].computeDerived()
		return &AutoSyncedTennisInfo{
			Month:  currentMonth,
			OldFee: oldFee,
			NewFee: logFee,
		}
	}
	return nil
}

func summaryHandler(db *sql.DB, tennisDB *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		allRecs, err := loadAllRecords(db, "")
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		tennisMap := queryTennisCoachMonthly(tennisDB, "")
		currentMonth := time.Now().In(time.Local).Format("2006-01")
		autoSyncedTennis := syncCurrentMonthTennisCoach(db, tennisDB, allRecs, tennisMap, currentMonth)

		recByMonth := make(map[string]MonthlyRecord, len(allRecs))
		recsByYear := map[string][]MonthlyRecord{}
		for i := range allRecs {
			if ts, ok := tennisMap[allRecs[i].Month]; ok {
				allRecs[i].TennisLogFee = ts.TotalFee
				allRecs[i].TennisLogCount = ts.Count
			}
			recByMonth[allRecs[i].Month] = allRecs[i]
			y := allRecs[i].Month[:4]
			recsByYear[y] = append(recsByYear[y], allRecs[i])
		}

		availableYears := collectAvailableYears(allRecs, tennisMap)
		selectedYear := strings.TrimSpace(r.URL.Query().Get("year"))
		if len(selectedYear) != 4 {
			selectedYear = time.Now().In(time.Local).Format("2006")
			// 如果当年还没有数据但历史年份有数据，依然默认展示当前年份，用户可一键切换
		} else if _, err := strconv.Atoi(selectedYear); err != nil {
			util.WriteJSON(w, 400, map[string]string{"error": "无效年份"})
			return
		}

		// 确保选中的年份在可选列表中
		hasSel := false
		for _, y := range availableYears {
			if y == selectedYear {
				hasSel = true
				break
			}
		}
		if !hasSel {
			availableYears = append(availableYears, selectedYear)
			sort.Sort(sort.Reverse(sort.StringSlice(availableYears)))
		}

		// 构造选定年份的 12 个月槽位
		slots := make([]MonthSlot, 12)
		for m := 1; m <= 12; m++ {
			key := fmt.Sprintf("%s-%02d", selectedYear, m)
			slot := MonthSlot{Month: key}
			if ts, ok := tennisMap[key]; ok {
				slot.TennisLogFee = ts.TotalFee
				slot.TennisLogCount = ts.Count
			}
			if rec, ok := recByMonth[key]; ok {
				recCopy := rec
				slot.HasRecord = true
				slot.Record = &recCopy
			}
			slots[m-1] = slot
		}

		yearTotals := computeAggregate(selectedYear, recsByYear[selectedYear])

		// 历年年度汇总（仅包含已录入记录的年份，按年份降序）
		recordedYears := make([]string, 0, len(recsByYear))
		for y := range recsByYear {
			recordedYears = append(recordedYears, y)
		}
		sort.Sort(sort.Reverse(sort.StringSlice(recordedYears)))
		yearlySummary := make([]AggregateTotals, 0, len(recordedYears))
		for _, y := range recordedYears {
			yearlySummary = append(yearlySummary, computeAggregate(y, recsByYear[y]))
		}

		allTimeTotals := computeAggregate("", allRecs)

		resp := map[string]any{
			"selected_year":   selectedYear,
			"available_years": availableYears,
			"year_totals":     yearTotals,
			"months_in_year":  slots,
			"yearly_summary":  yearlySummary,
			"all_time_totals": allTimeTotals,
			"total_records":   len(allRecs),
		}
		if autoSyncedTennis != nil {
			resp["auto_synced_tennis"] = autoSyncedTennis
		}
		util.WriteJSON(w, 200, resp)
	}
}

func exportHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		recs, err := loadAllRecords(db, "")
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		// 导出时按月份升序排列，阅读和 diff 更清晰
		sort.Slice(recs, func(i, j int) bool { return recs[i].Month < recs[j].Month })

		format := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("format")))
		stamp := time.Now().In(time.Local).Format("20060102_150405")

		if format == "csv" {
			w.Header().Set("Content-Type", "text/csv; charset=utf-8")
			w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="finance_%s.csv"`, stamp))
			w.WriteHeader(200)
			// 写入 UTF-8 BOM 方便 Excel 直接打开不乱码
			w.Write([]byte{0xEF, 0xBB, 0xBF})
			cw := csv.NewWriter(w)
			_ = cw.Write([]string{
				"月份", "工资发放日", "工资收入", "对应工资年月", "工资标签", "天天基金盈亏", "东方财富盈亏", "投资合计",
				"网球陪练收入", "总收入", "日常消费支出", "浦发银行利息", "浦发明细", "招商银行利息", "招行明细", "贷款利息合计", "总支出",
				"月结余", "储蓄率(%)", "备注",
			})
			fmtF := func(v float64) string { return strconv.FormatFloat(v, 'f', 2, 64) }
			fmtBankLoans := func(items []LoanItem, bank string) string {
				parts := []string{}
				for _, it := range items {
					if it.Bank != bank {
						continue
					}
					s := fmt.Sprintf("余额%s/还本%s/利息%s", fmtF(it.Balance), fmtF(it.Principal), fmtF(it.Interest))
					if it.RepayDay > 0 {
						s += fmt.Sprintf("/%d日", it.RepayDay)
					}
					if it.IsPrepay {
						s += "/提前还款"
					}
					parts = append(parts, s)
				}
				return strings.Join(parts, "; ")
			}
			for _, rec := range recs {
				payDayStr := ""
				if rec.SalaryPayDay > 0 {
					payDayStr = fmt.Sprintf("%d日", rec.SalaryPayDay)
				}
				_ = cw.Write([]string{
					rec.Month,
					payDayStr,
					fmtF(rec.Salary),
					rec.SalaryForMonth,
					strings.Join(rec.SalaryTags, ","),
					fmtF(rec.InvestTiantian),
					fmtF(rec.InvestEastmoney),
					fmtF(rec.InvestTotal),
					fmtF(rec.TennisCoach),
					fmtF(rec.TotalIncome),
					fmtF(rec.LivingExpense),
					fmtF(rec.LoanSPDB),
					fmtBankLoans(rec.LoanItems, "浦发银行"),
					fmtF(rec.LoanCMB),
					fmtBankLoans(rec.LoanItems, "招商银行"),
					fmtF(rec.LoanInterest),
					fmtF(rec.TotalExpense),
					fmtF(rec.NetSavings),
					fmtF(rec.SavingsRate),
					rec.Note,
				})
			}
			cw.Flush()
			return
		}

		exportRecs := make([]ExportRecord, 0, len(recs))
		for _, rec := range recs {
			exportRecs = append(exportRecs, ExportRecord{
				Month:               rec.Month,
				Salary:              rec.Salary,
				SalaryForMonth:      rec.SalaryForMonth,
				SalaryPayDay:        rec.SalaryPayDay,
				SalaryTags:          rec.SalaryTags,
				SalaryItems:         rec.SalaryItems,
				InvestTiantian:      rec.InvestTiantian,
				InvestEastmoney:     rec.InvestEastmoney,
				TennisCoach:         rec.TennisCoach,
				TennisCoachOverride: rec.TennisCoachOverride,
				LivingExpense:       rec.LivingExpense,
				LoanItems:           rec.LoanItems,
				LoanSPDB:            rec.LoanSPDB,
				LoanCMB:             rec.LoanCMB,
				LoanInterest:        rec.LoanInterest,
				Note:                rec.Note,
				CreatedAt:           rec.CreatedAt,
				UpdatedAt:           rec.UpdatedAt,
			})
		}
		payload := ExportPayload{
			Schema:     "homeserver-finance",
			Version:    1,
			ExportedAt: time.Now().In(time.Local).Format(time.RFC3339),
			Count:      len(exportRecs),
			Records:    exportRecs,
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="finance_backup_%s.json"`, stamp))
		w.WriteHeader(200)
		enc := json.NewEncoder(w)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		_ = enc.Encode(payload)
	}
}

type importRequest struct {
	Mode    string         `json:"mode"` // "merge" (默认) 或 "replace"
	Schema  string         `json:"schema"`
	Records []ExportRecord `json:"records"`
}

func importHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 10<<20)
		var req importRequest
		if err := util.DecodeJSON(r, &req); err != nil {
			util.WriteJSON(w, 400, map[string]string{"error": "导入文件 JSON 格式错误: " + err.Error()})
			return
		}
		if req.Schema != "" && req.Schema != "homeserver-finance" {
			util.WriteJSON(w, 400, map[string]string{"error": "不支持的备份文件类型（schema=" + req.Schema + "）"})
			return
		}
		if len(req.Records) == 0 {
			util.WriteJSON(w, 400, map[string]string{"error": "导入文件中没有有效的收支记录"})
			return
		}
		mode := strings.ToLower(strings.TrimSpace(req.Mode))
		if mode == "" {
			mode = "merge"
		}
		if mode != "merge" && mode != "replace" {
			util.WriteJSON(w, 400, map[string]string{"error": "导入模式无效，应为 merge 或 replace"})
			return
		}

		// 先全量校验月份格式，避免导入一半失败
		dedup := map[string]ExportRecord{}
		order := make([]string, 0, len(req.Records))
		for idx, rec := range req.Records {
			m := strings.TrimSpace(rec.Month)
			if !validateMonth(m) {
				util.WriteJSON(w, 400, map[string]string{"error": fmt.Sprintf("第 %d 条记录月份格式无效：%q（应为 YYYY-MM）", idx+1, rec.Month)})
				return
			}
			sfm := strings.TrimSpace(rec.SalaryForMonth)
			if sfm != "" && !validateMonth(sfm) {
				util.WriteJSON(w, 400, map[string]string{"error": fmt.Sprintf("第 %d 条记录对应工资年月格式无效：%q（应为 YYYY-MM）", idx+1, rec.SalaryForMonth)})
				return
			}
			if rec.SalaryPayDay < 0 || rec.SalaryPayDay > 31 {
				util.WriteJSON(w, 400, map[string]string{"error": fmt.Sprintf("第 %d 条记录工资发放日无效：%d（应为 1-31）", idx+1, rec.SalaryPayDay)})
				return
			}
			spd := strings.TrimSpace(rec.SalaryPayDate)
			if spd != "" && !validateDate(spd) {
				util.WriteJSON(w, 400, map[string]string{"error": fmt.Sprintf("第 %d 条记录工资发放日期格式无效：%q（应为 YYYY-MM-DD）", idx+1, rec.SalaryPayDate)})
				return
			}
			rec.Month = m
			rec.SalaryForMonth = sfm
			rec.SalaryPayDay = resolveSalaryPayDay(rec.SalaryPayDay, spd)
			rec.SalaryPayDate = spd
			if _, exists := dedup[m]; !exists {
				order = append(order, m)
			}
			dedup[m] = rec
		}

		tx, err := db.Begin()
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		defer tx.Rollback()

		existing := map[string]bool{}
		if rows, err := tx.Query(`SELECT month FROM finance_monthly`); err == nil {
			for rows.Next() {
				var m string
				if rows.Scan(&m) == nil {
					existing[m] = true
				}
			}
			rows.Close()
		}

		deletedCount := 0
		if mode == "replace" {
			deletedCount = len(existing)
			if _, err := tx.Exec(`DELETE FROM finance_monthly`); err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			existing = map[string]bool{}
		}

		stmt, err := tx.Prepare(`
			INSERT INTO finance_monthly (
				month, salary, salary_for_month, salary_pay_day, salary_pay_date, salary_tags, salary_items,
				invest_tiantian, invest_eastmoney, tennis_coach, tennis_coach_override,
				living_expense, loan_items, loan_spdb, loan_cmb, loan_interest, note, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(month) DO UPDATE SET
				salary = excluded.salary,
				salary_for_month = excluded.salary_for_month,
				salary_pay_day = excluded.salary_pay_day,
				salary_pay_date = excluded.salary_pay_date,
				salary_tags = excluded.salary_tags,
				salary_items = excluded.salary_items,
				invest_tiantian = excluded.invest_tiantian,
				invest_eastmoney = excluded.invest_eastmoney,
				tennis_coach = excluded.tennis_coach,
				tennis_coach_override = excluded.tennis_coach_override,
				living_expense = excluded.living_expense,
				loan_items = excluded.loan_items,
				loan_spdb = excluded.loan_spdb,
				loan_cmb = excluded.loan_cmb,
				loan_interest = excluded.loan_interest,
				note = excluded.note,
				updated_at = excluded.updated_at
		`)
		if err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		defer stmt.Close()

		now := time.Now().UnixMilli()
		inserted, updated := 0, 0
		for _, m := range order {
			rec := dedup[m]
			createdAt := rec.CreatedAt
			if createdAt <= 0 {
				createdAt = now
			}
			updatedAt := rec.UpdatedAt
			if updatedAt <= 0 {
				updatedAt = now
			}
			salaryTagsJSON, _ := json.Marshal(normalizeTags(rec.SalaryTags))
			salaryItemsJSON, _ := json.Marshal(normalizeSalaryItems(rec.SalaryItems))
			loanItems, loanSPDB, loanCMB, loanInterest := resolveLoans(rec.LoanItems, rec.LoanSPDB, rec.LoanCMB, rec.LoanInterest)
			loanItemsJSON, _ := json.Marshal(loanItems)
			if _, err := stmt.Exec(
				rec.Month,
				round2(rec.Salary),
				strings.TrimSpace(rec.SalaryForMonth),
				resolveSalaryPayDay(rec.SalaryPayDay, rec.SalaryPayDate),
				strings.TrimSpace(rec.SalaryPayDate),
				string(salaryTagsJSON),
				string(salaryItemsJSON),
				round2(rec.InvestTiantian),
				round2(rec.InvestEastmoney),
				round2(rec.TennisCoach),
				boolToInt(rec.TennisCoachOverride),
				round2(rec.LivingExpense),
				string(loanItemsJSON),
				loanSPDB,
				loanCMB,
				loanInterest,
				strings.TrimSpace(rec.Note),
				createdAt,
				updatedAt,
			); err != nil {
				util.WriteJSON(w, 500, map[string]string{"error": "写入月份 " + rec.Month + " 失败: " + err.Error()})
				return
			}
			if existing[m] {
				updated++
			} else {
				inserted++
			}
		}

		if err := tx.Commit(); err != nil {
			util.WriteJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}

		util.WriteJSON(w, 200, map[string]any{
			"mode":          mode,
			"total":         len(order),
			"inserted":      inserted,
			"updated":       updated,
			"replaced_from": deletedCount,
		})
	}
}
