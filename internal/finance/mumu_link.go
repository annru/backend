package finance

import (
	"database/sql"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"homeserver/internal/mumu"
	"homeserver/internal/util"
)

// MumuCompareItem 表示单月「收支统计日常消费」与「木木记账净支出」的对照行。
type MumuCompareItem struct {
	Month            string  `json:"month"`
	HasFinanceRecord bool    `json:"has_finance_record"`
	FinanceExpense   float64 `json:"finance_expense"`
	MumuExpense      float64 `json:"mumu_expense"`
	MumuCount        int     `json:"mumu_count"`
	MumuRefund       float64 `json:"mumu_refund"`
	Diff             float64 `json:"diff"` // mumu_expense - finance_expense
}

// RegisterMumuLink 注册收支统计与木木记账的联动接口（只读查 mumuDB，按需回填 finance_monthly.living_expense）。
func RegisterMumuLink(mux *http.ServeMux, financeDB *sql.DB, tennisDB *sql.DB, mumuDB *sql.DB) {
	mux.HandleFunc("/api/finance/mumu-compare", mumuCompareHandler(financeDB, mumuDB))
	mux.HandleFunc("/api/finance/sync-mumu", syncMumuHandler(financeDB, tennisDB, mumuDB))
}

func mumuCompareHandler(financeDB *sql.DB, mumuDB *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		monthParam := strings.TrimSpace(r.URL.Query().Get("month"))
		year := strings.TrimSpace(r.URL.Query().Get("year"))
		if monthParam != "" && monthPattern.MatchString(monthParam) {
			year = monthParam[:4]
		}
		if year == "" {
			year = strconv.Itoa(time.Now().Year())
		}

		mumuMap, err := mumu.MonthlyExpenseMap(mumuDB, year)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}

		// 读取 finance_monthly 当年数据
		finMap := map[string]float64{}
		hasFin := map[string]bool{}
		if rows, err := financeDB.Query(`SELECT month, living_expense FROM finance_monthly WHERE month LIKE ?`, year+"-%"); err == nil {
			for rows.Next() {
				var m string
				var exp float64
				if rows.Scan(&m, &exp) == nil {
					finMap[m] = round2(exp)
					hasFin[m] = true
				}
			}
			rows.Close()
		}

		if monthParam != "" && monthPattern.MatchString(monthParam) {
			ms := mumuMap[monthParam]
			fe := finMap[monthParam]
			util.WriteJSON(w, 200, MumuCompareItem{
				Month:            monthParam,
				HasFinanceRecord: hasFin[monthParam],
				FinanceExpense:   fe,
				MumuExpense:      ms.NetExpense,
				MumuCount:        ms.Count,
				MumuRefund:       ms.RefundTotal,
				Diff:             round2(ms.NetExpense - fe),
			})
			return
		}

		items := make([]MumuCompareItem, 0, 12)
		for i := 1; i <= 12; i++ {
			m := fmt.Sprintf("%s-%02d", year, i)
			ms := mumuMap[m]
			fe := finMap[m]
			items = append(items, MumuCompareItem{
				Month:            m,
				HasFinanceRecord: hasFin[m],
				FinanceExpense:   fe,
				MumuExpense:      ms.NetExpense,
				MumuCount:        ms.Count,
				MumuRefund:       ms.RefundTotal,
				Diff:             round2(ms.NetExpense - fe),
			})
		}

		hasMumuData := len(mumuMap) > 0
		util.WriteJSON(w, 200, map[string]any{
			"year":          year,
			"has_mumu_data": hasMumuData,
			"items":         items,
		})
	}
}

func syncMumuHandler(financeDB *sql.DB, tennisDB *sql.DB, mumuDB *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var req struct {
			Months []string `json:"months"`
		}
		if err := util.DecodeJSON(r, &req); err != nil {
			util.WriteJSON(w, 400, map[string]any{"error": "invalid json: " + err.Error()})
			return
		}
		if len(req.Months) == 0 {
			util.WriteJSON(w, 400, map[string]any{"error": "请至少选择一个月份"})
			return
		}
		allMumu, err := mumu.MonthlyExpenseMap(mumuDB, "")
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		tennisMap := queryTennisCoachMonthly(tennisDB, "")
		now := time.Now().UnixMilli()

		updated := []string{}
		created := []string{}
		for _, rawM := range req.Months {
			m := strings.TrimSpace(rawM)
			if !monthPattern.MatchString(m) {
				continue
			}
			ms, ok := allMumu[m]
			if !ok || (ms.Count == 0 && ms.NetExpense == 0) {
				continue
			}
			var existing float64
			err := financeDB.QueryRow(`SELECT living_expense FROM finance_monthly WHERE month=?`, m).Scan(&existing)
			if err == nil {
				if math.Abs(existing-ms.NetExpense) >= 0.005 {
					if _, uErr := financeDB.Exec(`UPDATE finance_monthly SET living_expense=?, updated_at=? WHERE month=?`, ms.NetExpense, now, m); uErr == nil {
						updated = append(updated, m)
					}
				}
			} else if err == sql.ErrNoRows {
				var tennisFee float64
				if ts, tok := tennisMap[m]; tok {
					tennisFee = ts.TotalFee
				}
				if _, iErr := financeDB.Exec(`
					INSERT INTO finance_monthly
					(month, tennis_coach, living_expense, created_at, updated_at)
					VALUES(?,?,?,?,?)`, m, tennisFee, ms.NetExpense, now, now); iErr == nil {
					created = append(created, m)
				}
			}
		}

		util.WriteJSON(w, 200, map[string]any{
			"ok":      true,
			"updated": updated,
			"created": created,
			"count":   len(updated) + len(created),
		})
	}
}
