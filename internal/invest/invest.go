package invest

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type AIConfig struct {
	BaseURL        string
	APIKey         string
	Model          string
	TimeoutSeconds int
}

type Trade struct {
	ID          int64   `json:"id"`
	DedupKey    string  `json:"dedup_key"`
	TradeDate   string  `json:"trade_date"`
	TradeTime   string  `json:"trade_time"`
	Code        string  `json:"code"`
	Name        string  `json:"name"`
	Market      string  `json:"market"`
	Side        string  `json:"side"` // buy | sell | dividend | other
	Price       float64 `json:"price"`
	Shares      float64 `json:"shares"`
	Amount      float64 `json:"amount"`
	Commission  float64 `json:"commission"`
	StampTax    float64 `json:"stamp_tax"`
	TransferFee float64 `json:"transfer_fee"`
	TotalFee    float64 `json:"total_fee"`
	NetAmount   float64 `json:"net_amount"`
	TradeNo     string  `json:"trade_no"`
	Source      string  `json:"source"`
	Note        string  `json:"note"`
	CreatedAt   int64   `json:"created_at"`
}

type Position struct {
	Code            string  `json:"code"`
	Name            string  `json:"name"`
	Market          string  `json:"market"`
	HoldingShares   float64 `json:"holding_shares"`
	AvgCost         float64 `json:"avg_cost"`
	CostBasis       float64 `json:"cost_basis"`
	CurrentPrice    float64 `json:"current_price"`
	PrevClose       float64 `json:"prev_close"`
	ChangePct       float64 `json:"change_pct"`
	QuoteTime       string  `json:"quote_time"`
	QuoteLive       bool    `json:"quote_live"`
	MarketValue     float64 `json:"market_value"`
	TodayPnL        float64 `json:"today_pnl"`
	UnrealizedPnL   float64 `json:"unrealized_pnl"`
	UnrealizedPct   float64 `json:"unrealized_pct"`
	RealizedPnL     float64 `json:"realized_pnl"`
	TotalPnL        float64 `json:"total_pnl"`
	TotalBuyAmount  float64 `json:"total_buy_amount"`
	TotalSellAmount float64 `json:"total_sell_amount"`
	TotalFees       float64 `json:"total_fees"`
	TradeCount      int     `json:"trade_count"`
	LastTradeDate   string  `json:"last_trade_date"`
	WeightPct       float64 `json:"weight_pct"`
	prevShares      float64
	todayBuyCost    float64
	todaySellProceeds float64
}

type PortfolioSummary struct {
	TotalMarketValue   float64 `json:"total_market_value"`
	TotalCostBasis     float64 `json:"total_cost_basis"`
	TotalTodayPnL      float64 `json:"total_today_pnl"`
	TotalUnrealizedPnL float64 `json:"total_unrealized_pnl"`
	TotalRealizedPnL   float64 `json:"total_realized_pnl"`
	TotalPnL           float64 `json:"total_pnl"`
	TotalFees          float64 `json:"total_fees"`
	TotalBuyAmount     float64 `json:"total_buy_amount"`
	TotalSellAmount    float64 `json:"total_sell_amount"`
	HoldingCount       int     `json:"holding_count"`
	ClosedCount        int     `json:"closed_count"`
	TradeCount         int     `json:"trade_count"`
	WinSells           int     `json:"win_sells"`
	TotalSells         int     `json:"total_sells"`
	WinRatePct         float64 `json:"win_rate_pct"`
}

type AdviceRecord struct {
	ID        int64  `json:"id"`
	Title     string `json:"title"`
	Scope     string `json:"scope"`
	Content   string `json:"content"`
	CreatedAt int64  `json:"created_at"`
}

type service struct {
	db     *sql.DB
	ai     AIConfig
	qMu    sync.Mutex
	qCache map[string]quoteCacheItem
}

type quoteCacheItem struct {
	q         Quote
	fetchedAt time.Time
}

func Register(mux *http.ServeMux, db *sql.DB, ai AIConfig) {
	s := &service{
		db:     db,
		ai:     ai,
		qCache: map[string]quoteCacheItem{},
	}
	if err := s.initSchema(); err != nil {
		panic(fmt.Sprintf("invest init schema: %v", err))
	}

	mux.HandleFunc("/api/invest/portfolio", s.handlePortfolio)
	mux.HandleFunc("/api/invest/watchlist", s.handleWatchlist)
	mux.HandleFunc("/api/invest/watchlist/", s.handleWatchlistByCode)
	mux.HandleFunc("/api/invest/overlay", s.handleOverlay)
	mux.HandleFunc("/api/invest/news", s.handleNews)
	mux.HandleFunc("/api/invest/trades", s.handleTrades)
	mux.HandleFunc("/api/invest/trades/", s.handleTradeByID)
	mux.HandleFunc("/api/invest/import", s.handleImport)
	mux.HandleFunc("/api/invest/advice", s.handleAdvice)
	mux.HandleFunc("/api/invest/advice/", s.handleAdviceByID)
}

func (s *service) initSchema() error {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS invest_trades (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			dedup_key TEXT UNIQUE,
			trade_date TEXT NOT NULL,
			trade_time TEXT NOT NULL DEFAULT '',
			code TEXT NOT NULL,
			name TEXT NOT NULL DEFAULT '',
			market TEXT NOT NULL DEFAULT '',
			side TEXT NOT NULL,
			price REAL NOT NULL DEFAULT 0,
			shares REAL NOT NULL DEFAULT 0,
			amount REAL NOT NULL DEFAULT 0,
			commission REAL NOT NULL DEFAULT 0,
			stamp_tax REAL NOT NULL DEFAULT 0,
			transfer_fee REAL NOT NULL DEFAULT 0,
			total_fee REAL NOT NULL DEFAULT 0,
			net_amount REAL NOT NULL DEFAULT 0,
			trade_no TEXT NOT NULL DEFAULT '',
			source TEXT NOT NULL DEFAULT 'eastmoney',
			note TEXT NOT NULL DEFAULT '',
			created_at INTEGER NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS idx_invest_trades_date ON invest_trades(trade_date DESC, trade_time DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_invest_trades_code ON invest_trades(code)`,
		`CREATE TABLE IF NOT EXISTS invest_advice (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			title TEXT NOT NULL,
			scope TEXT NOT NULL DEFAULT 'portfolio',
			content TEXT NOT NULL,
			created_at INTEGER NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS invest_watchlist (
			code TEXT PRIMARY KEY,
			name TEXT NOT NULL DEFAULT '',
			sector TEXT NOT NULL DEFAULT '',
			note TEXT NOT NULL DEFAULT '',
			created_at INTEGER NOT NULL
		)`,
	}
	for _, st := range stmts {
		if _, err := s.db.Exec(st); err != nil {
			return err
		}
	}
	return nil
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func round2(v float64) float64 { return math.Round(v*100) / 100 }
func round3(v float64) float64 { return math.Round(v*1000) / 1000 }

func inferMarket(code string) string {
	c := strings.TrimSpace(code)
	if len(c) == 0 {
		return ""
	}
	switch c[0] {
	case '6', '5':
		return "SH"
	case '0', '3', '1', '2':
		return "SZ"
	case '4', '8', '9':
		return "BJ"
	default:
		return "SH"
	}
}

func buildDedupKey(t Trade) string {
	raw := fmt.Sprintf("%s|%s|%s|%s|%.4f|%.4f|%.2f|%s",
		strings.TrimSpace(t.TradeDate),
		strings.TrimSpace(t.TradeTime),
		strings.TrimSpace(t.Code),
		strings.TrimSpace(t.Side),
		t.Price,
		t.Shares,
		t.Amount,
		strings.TrimSpace(t.TradeNo),
	)
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:16])
}

func (s *service) listAllTradesAsc() ([]Trade, error) {
	rows, err := s.db.Query(`SELECT id, dedup_key, trade_date, trade_time, code, name, market, side,
		price, shares, amount, commission, stamp_tax, transfer_fee, total_fee, net_amount,
		trade_no, source, note, created_at
		FROM invest_trades ORDER BY trade_date ASC, trade_time ASC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []Trade
	for rows.Next() {
		var t Trade
		if err := rows.Scan(&t.ID, &t.DedupKey, &t.TradeDate, &t.TradeTime, &t.Code, &t.Name, &t.Market, &t.Side,
			&t.Price, &t.Shares, &t.Amount, &t.Commission, &t.StampTax, &t.TransferFee, &t.TotalFee, &t.NetAmount,
			&t.TradeNo, &t.Source, &t.Note, &t.CreatedAt); err != nil {
			return nil, err
		}
		list = append(list, t)
	}
	return list, rows.Err()
}

func (s *service) computePortfolio(withQuotes bool) (PortfolioSummary, []Position, []map[string]any, error) {
	trades, err := s.listAllTradesAsc()
	if err != nil {
		return PortfolioSummary{}, nil, nil, err
	}

	type acc struct {
		pos       Position
		lastPrice float64
	}
	byCode := map[string]*acc{}
	monthlyMap := map[string]map[string]float64{}
	var sum PortfolioSummary
	sum.TradeCount = len(trades)
	todayStr := time.Now().Format("2006-01-02")

	for _, t := range trades {
		a, ok := byCode[t.Code]
		if !ok {
			a = &acc{pos: Position{Code: t.Code, Name: t.Name, Market: t.Market}}
			byCode[t.Code] = a
		}
		if t.Name != "" {
			a.pos.Name = t.Name
		}
		if t.Market != "" {
			a.pos.Market = t.Market
		}
		a.pos.TradeCount++
		a.pos.TotalFees += t.TotalFee
		sum.TotalFees += t.TotalFee
		if t.TradeDate > a.pos.LastTradeDate {
			a.pos.LastTradeDate = t.TradeDate
		}
		if t.Price > 0 {
			a.lastPrice = t.Price
		}

		ym := ""
		if len(t.TradeDate) >= 7 {
			ym = t.TradeDate[:7]
		}
		if ym != "" && monthlyMap[ym] == nil {
			monthlyMap[ym] = map[string]float64{"buy": 0, "sell": 0, "realized": 0, "fees": 0}
		}
		if ym != "" {
			monthlyMap[ym]["fees"] += t.TotalFee
		}

		switch t.Side {
		case "buy":
			cost := t.Amount
			if cost <= 0 && t.Price > 0 && t.Shares > 0 {
				cost = t.Price * t.Shares
			}
			a.pos.HoldingShares += t.Shares
			a.pos.CostBasis += cost + t.TotalFee
			a.pos.TotalBuyAmount += cost
			sum.TotalBuyAmount += cost
			if t.TradeDate == todayStr {
				a.pos.todayBuyCost += cost + t.TotalFee
			} else if t.TradeDate < todayStr {
				a.pos.prevShares = a.pos.HoldingShares
			}
			if ym != "" {
				monthlyMap[ym]["buy"] += cost
			}
		case "sell":
			proceeds := t.Amount
			if proceeds <= 0 && t.Price > 0 && t.Shares > 0 {
				proceeds = t.Price * t.Shares
			}
			a.pos.TotalSellAmount += proceeds
			sum.TotalSellAmount += proceeds
			if t.TradeDate == todayStr {
				a.pos.todaySellProceeds += proceeds - t.TotalFee
			}
			if ym != "" {
				monthlyMap[ym]["sell"] += proceeds
			}
			var soldCost float64
			if a.pos.HoldingShares > 0 {
				ratio := t.Shares / a.pos.HoldingShares
				if ratio > 1 {
					ratio = 1
				}
				soldCost = a.pos.CostBasis * ratio
				a.pos.HoldingShares -= t.Shares
				if a.pos.HoldingShares < 0.0001 {
					a.pos.HoldingShares = 0
					a.pos.CostBasis = 0
				} else {
					a.pos.CostBasis -= soldCost
				}
			}
			if t.TradeDate < todayStr {
				a.pos.prevShares = a.pos.HoldingShares
			}
			pnl := (proceeds - t.TotalFee) - soldCost
			a.pos.RealizedPnL += pnl
			sum.TotalSells++
			if pnl > 0 {
				sum.WinSells++
			}
			if ym != "" {
				monthlyMap[ym]["realized"] += pnl
			}
		case "dividend":
			div := t.NetAmount
			if div == 0 {
				div = t.Amount
			}
			a.pos.RealizedPnL += div
			if ym != "" {
				monthlyMap[ym]["realized"] += div
			}
		}
	}

	var holdingCodes []string
	for code, a := range byCode {
		if a.pos.HoldingShares > 0.0001 {
			holdingCodes = append(holdingCodes, code)
		}
	}
	quotes := map[string]Quote{}
	if withQuotes && len(holdingCodes) > 0 {
		quotes = s.fetchQuotes(holdingCodes)
	}

	positions := make([]Position, 0, len(byCode))
	for _, a := range byCode {
		p := &a.pos
		if p.HoldingShares > 0.0001 {
			p.AvgCost = round3(p.CostBasis / p.HoldingShares)
			if q, ok := quotes[p.Code]; ok && q.Price > 0 {
				p.CurrentPrice = q.Price
				p.PrevClose = q.PrevClose
				p.ChangePct = q.ChangePct
				p.QuoteTime = q.QuoteTime
				p.QuoteLive = true
				p.TodayPnL = calcTodayPnL(p.HoldingShares, p.prevShares, p.todayBuyCost, p.todaySellProceeds, q.Price, q.PrevClose)
				if p.Name == "" && q.Name != "" {
					p.Name = q.Name
				}
			} else {
				p.CurrentPrice = round3(a.lastPrice)
			}
			p.MarketValue = round2(p.HoldingShares * p.CurrentPrice)
			p.UnrealizedPnL = round2(p.MarketValue - p.CostBasis)
			if p.CostBasis > 0 {
				p.UnrealizedPct = round2(p.UnrealizedPnL * 100 / p.CostBasis)
			}
			sum.HoldingCount++
			sum.TotalMarketValue += p.MarketValue
			sum.TotalCostBasis += p.CostBasis
			sum.TotalTodayPnL += p.TodayPnL
			sum.TotalUnrealizedPnL += p.UnrealizedPnL
		} else {
			p.HoldingShares = 0
			p.CostBasis = 0
			sum.ClosedCount++
		}
		p.CostBasis = round2(p.CostBasis)
		p.RealizedPnL = round2(p.RealizedPnL)
		p.TotalPnL = round2(p.RealizedPnL + p.UnrealizedPnL)
		p.TotalBuyAmount = round2(p.TotalBuyAmount)
		p.TotalSellAmount = round2(p.TotalSellAmount)
		p.TotalFees = round2(p.TotalFees)
		sum.TotalRealizedPnL += p.RealizedPnL
		positions = append(positions, *p)
	}

	for i := range positions {
		if sum.TotalMarketValue > 0 && positions[i].MarketValue > 0 {
			positions[i].WeightPct = round2(positions[i].MarketValue * 100 / sum.TotalMarketValue)
		}
	}

	sort.Slice(positions, func(i, j int) bool {
		if (positions[i].HoldingShares > 0) != (positions[j].HoldingShares > 0) {
			return positions[i].HoldingShares > 0
		}
		if positions[i].MarketValue != positions[j].MarketValue {
			return positions[i].MarketValue > positions[j].MarketValue
		}
		return positions[i].LastTradeDate > positions[j].LastTradeDate
	})

	sum.TotalMarketValue = round2(sum.TotalMarketValue)
	sum.TotalCostBasis = round2(sum.TotalCostBasis)
	sum.TotalTodayPnL = round2(sum.TotalTodayPnL)
	sum.TotalUnrealizedPnL = round2(sum.TotalUnrealizedPnL)
	sum.TotalRealizedPnL = round2(sum.TotalRealizedPnL)
	sum.TotalPnL = round2(sum.TotalUnrealizedPnL + sum.TotalRealizedPnL)
	sum.TotalFees = round2(sum.TotalFees)
	sum.TotalBuyAmount = round2(sum.TotalBuyAmount)
	sum.TotalSellAmount = round2(sum.TotalSellAmount)
	if sum.TotalSells > 0 {
		sum.WinRatePct = round2(float64(sum.WinSells) * 100 / float64(sum.TotalSells))
	}

	var months []string
	for m := range monthlyMap {
		months = append(months, m)
	}
	sort.Strings(months)
	monthly := make([]map[string]any, 0, len(months))
	for _, m := range months {
		v := monthlyMap[m]
		monthly = append(monthly, map[string]any{
			"month":    m,
			"buy":      round2(v["buy"]),
			"sell":     round2(v["sell"]),
			"realized": round2(v["realized"]),
			"fees":     round2(v["fees"]),
		})
	}

	return sum, positions, monthly, nil
}

func (s *service) handlePortfolio(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	withQuotes := r.URL.Query().Get("quotes") != "0"
	sum, positions, monthly, err := s.computePortfolio(withQuotes)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"summary":   sum,
		"positions": positions,
		"monthly":   monthly,
	})
}

func (s *service) handleTrades(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		code := strings.TrimSpace(r.URL.Query().Get("code"))
		side := strings.TrimSpace(r.URL.Query().Get("side"))
		q := strings.TrimSpace(r.URL.Query().Get("q"))
		limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
		if limit <= 0 || limit > 1000 {
			limit = 300
		}

		where := []string{"1=1"}
		var args []any
		if code != "" {
			where = append(where, "code = ?")
			args = append(args, code)
		}
		if side != "" && side != "all" {
			where = append(where, "side = ?")
			args = append(args, side)
		}
		if q != "" {
			where = append(where, "(code LIKE ? OR name LIKE ? OR note LIKE ?)")
			like := "%" + q + "%"
			args = append(args, like, like, like)
		}
		query := fmt.Sprintf(`SELECT id, dedup_key, trade_date, trade_time, code, name, market, side,
			price, shares, amount, commission, stamp_tax, transfer_fee, total_fee, net_amount,
			trade_no, source, note, created_at
			FROM invest_trades WHERE %s ORDER BY trade_date DESC, trade_time DESC, id DESC LIMIT ?`, strings.Join(where, " AND "))
		args = append(args, limit)

		rows, err := s.db.Query(query, args...)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		defer rows.Close()
		items := []Trade{}
		for rows.Next() {
			var t Trade
			if err := rows.Scan(&t.ID, &t.DedupKey, &t.TradeDate, &t.TradeTime, &t.Code, &t.Name, &t.Market, &t.Side,
				&t.Price, &t.Shares, &t.Amount, &t.Commission, &t.StampTax, &t.TransferFee, &t.TotalFee, &t.NetAmount,
				&t.TradeNo, &t.Source, &t.Note, &t.CreatedAt); err != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
				return
			}
			items = append(items, t)
		}
		writeJSON(w, http.StatusOK, map[string]any{"trades": items})

	case http.MethodPost:
		var t Trade
		if err := json.NewDecoder(r.Body).Decode(&t); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "无效的 JSON"})
			return
		}
		t.Code = strings.TrimSpace(t.Code)
		t.TradeDate = strings.TrimSpace(t.TradeDate)
		if t.Code == "" || t.TradeDate == "" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "股票代码和成交日期不能为空"})
			return
		}
		if t.Market == "" {
			t.Market = inferMarket(t.Code)
		}
		if t.Side == "" {
			t.Side = "buy"
		}
		if t.Amount == 0 && t.Price > 0 && t.Shares > 0 {
			t.Amount = round2(t.Price * t.Shares)
		}
		t.TotalFee = round2(t.Commission + t.StampTax + t.TransferFee)
		if t.NetAmount == 0 {
			if t.Side == "buy" {
				t.NetAmount = -round2(t.Amount + t.TotalFee)
			} else if t.Side == "sell" {
				t.NetAmount = round2(t.Amount - t.TotalFee)
			} else {
				t.NetAmount = round2(t.Amount)
			}
		}
		if t.Source == "" {
			t.Source = "manual"
		}
		t.CreatedAt = time.Now().UnixMilli()
		t.DedupKey = buildDedupKey(t)

		res, err := s.insertTrade(t)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "inserted": res})

	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
	}
}

func (s *service) insertTrade(t Trade) (bool, error) {
	res, err := s.db.Exec(`INSERT OR IGNORE INTO invest_trades(
		dedup_key, trade_date, trade_time, code, name, market, side,
		price, shares, amount, commission, stamp_tax, transfer_fee, total_fee,
		net_amount, trade_no, source, note, created_at
	) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		t.DedupKey, t.TradeDate, t.TradeTime, t.Code, t.Name, t.Market, t.Side,
		t.Price, t.Shares, t.Amount, t.Commission, t.StampTax, t.TransferFee, t.TotalFee,
		t.NetAmount, t.TradeNo, t.Source, t.Note, t.CreatedAt,
	)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

func calcTodayPnL(holdingShares, prevShares, todayBuyCost, todaySellProceeds, price, prevClose float64) float64 {
	if price <= 0 {
		return 0
	}
	if todayBuyCost == 0 && todaySellProceeds == 0 {
		if prevClose <= 0 {
			return 0
		}
		return round2(holdingShares * (price - prevClose))
	}
	if prevShares > 0 && prevClose <= 0 {
		return 0
	}
	return round2(holdingShares*price - prevShares*prevClose - todayBuyCost + todaySellProceeds)
}

func (s *service) handleTradeByID(w http.ResponseWriter, r *http.Request) {
	idStr := strings.TrimPrefix(r.URL.Path, "/api/invest/trades/")
	id, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil || id <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid id"})
		return
	}
	if r.Method != http.MethodDelete {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	if _, err := s.db.Exec(`DELETE FROM invest_trades WHERE id = ?`, id); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *service) handleAdvice(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		rows, err := s.db.Query(`SELECT id, title, scope, content, created_at FROM invest_advice ORDER BY created_at DESC LIMIT 30`)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		defer rows.Close()
		var list []AdviceRecord
		for rows.Next() {
			var a AdviceRecord
			if err := rows.Scan(&a.ID, &a.Title, &a.Scope, &a.Content, &a.CreatedAt); err != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
				return
			}
			list = append(list, a)
		}
		if list == nil {
			list = []AdviceRecord{}
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"items":      list,
			"ai_enabled": strings.TrimSpace(s.ai.APIKey) != "",
		})

	case http.MethodPost:
		var req struct {
			UseAI bool   `json:"use_ai"`
			Focus string `json:"focus"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)

		sum, positions, monthly, err := s.computePortfolio(true)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		ruleText := buildRuleDiagnosis(sum, positions)
		content := ruleText
		title := fmt.Sprintf("持仓诊断 (%s)", time.Now().Format("01-02 15:04"))

		if req.UseAI && strings.TrimSpace(s.ai.APIKey) != "" {
			aiText, err := s.callAIAdvice(sum, positions, monthly, req.Focus)
			if err != nil {
				content += "\n\n---\n⚠️ AI 深度分析暂不可用：" + err.Error()
			} else {
				title = fmt.Sprintf("AI 投资复盘与建议 (%s)", time.Now().Format("01-02 15:04"))
				content = aiText + "\n\n---\n### 📊 量化指标体检\n" + ruleText
			}
		}

		now := time.Now().UnixMilli()
		res, err := s.db.Exec(`INSERT INTO invest_advice(title, scope, content, created_at) VALUES (?,?,?,?)`,
			title, "portfolio", content, now)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		id, _ := res.LastInsertId()
		writeJSON(w, http.StatusOK, map[string]any{
			"ok": true,
			"item": AdviceRecord{
				ID:        id,
				Title:     title,
				Scope:     "portfolio",
				Content:   content,
				CreatedAt: now,
			},
		})

	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
	}
}

func (s *service) handleAdviceByID(w http.ResponseWriter, r *http.Request) {
	idStr := strings.TrimPrefix(r.URL.Path, "/api/invest/advice/")
	id, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil || id <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid id"})
		return
	}
	if r.Method != http.MethodDelete {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	_, _ = s.db.Exec(`DELETE FROM invest_advice WHERE id = ?`, id)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func buildRuleDiagnosis(sum PortfolioSummary, positions []Position) string {
	if sum.TradeCount == 0 {
		return "暂无交易记录。请先在「导入交割单」页上传东方财富导出的交割单或历史成交文件。"
	}
	var b strings.Builder
	fmt.Fprintf(&b, "- **总成交笔数**：%d 笔（已清仓 %d 只，当前持仓 %d 只）\n", sum.TradeCount, sum.ClosedCount, sum.HoldingCount)
	fmt.Fprintf(&b, "- **累计总盈亏**：%.2f 元（已实现 %.2f 元 + 浮动 %.2f 元）\n", sum.TotalPnL, sum.TotalRealizedPnL, sum.TotalUnrealizedPnL)
	if sum.TotalSells > 0 {
		fmt.Fprintf(&b, "- **卖出胜率**：%.1f%%（%d / %d 笔盈利卖出）\n", sum.WinRatePct, sum.WinSells, sum.TotalSells)
	}
	vol := sum.TotalBuyAmount + sum.TotalSellAmount
	if vol > 0 {
		fmt.Fprintf(&b, "- **交易摩擦成本**：累计手续费/税费 %.2f 元（占总成交额 %.3f%%）\n", sum.TotalFees, sum.TotalFees*100/vol)
	}

	var alerts []string
	for _, p := range positions {
		if p.HoldingShares <= 0 {
			continue
		}
		if p.WeightPct >= 40 {
			alerts = append(alerts, fmt.Sprintf("⚠️ **仓位过重**：`%s %s` 占当前持仓市值 **%.1f%%**，单一标的集中度较高，注意分散风险。", p.Name, p.Code, p.WeightPct))
		}
		if p.UnrealizedPct <= -10 {
			alerts = append(alerts, fmt.Sprintf("🔻 **回撤提醒**：`%s %s` 当前浮亏 **%.1f%%**（%.2f 元），建议复盘买入逻辑是否变化，评估止损或控制补仓节奏。", p.Name, p.Code, p.UnrealizedPct, p.UnrealizedPnL))
		} else if p.UnrealizedPct >= 25 {
			alerts = append(alerts, fmt.Sprintf("🎯 **止盈参考**：`%s %s` 当前浮盈 **+%.1f%%**（+%.2f 元），可考虑设置移动止盈或分批兑现部分利润。", p.Name, p.Code, p.UnrealizedPct, p.UnrealizedPnL))
		}
	}
	if sum.TotalSells >= 5 && sum.WinRatePct < 45 {
		alerts = append(alerts, "📉 **胜率偏低**：当前卖出胜率低于 45%，建议减少追高或频繁短线操作，拉长观察周期。")
	}
	if len(alerts) == 0 {
		alerts = append(alerts, "✅ 当前持仓集中度、回撤与交易频率整体健康，继续保持纪律。")
	}
	b.WriteString("\n### 风险与操作提示\n")
	for _, a := range alerts {
		b.WriteString("- " + a + "\n")
	}
	return b.String()
}

func (s *service) callAIAdvice(sum PortfolioSummary, positions []Position, monthly []map[string]any, focus string) (string, error) {
	payload := map[string]any{
		"summary":   sum,
		"positions": positions,
		"monthly":   monthly,
		"focus":     focus,
	}
	raw, _ := json.Marshal(payload)

	timeout := time.Duration(s.ai.TimeoutSeconds) * time.Second
	if timeout <= 0 {
		timeout = 90 * time.Second
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	model := s.ai.Model
	if model == "" {
		model = "gpt-4o-mini"
	}
	baseURL := strings.TrimRight(s.ai.BaseURL, "/")
	if baseURL == "" {
		baseURL = "https://api.openai.com/v1"
	}

	reqBody, _ := json.Marshal(map[string]any{
		"model": model,
		"messages": []map[string]string{
			{
				"role":    "system",
				"content": "你是一位理性、克制的个人投资复盘顾问。请根据用户真实的东方财富成交与持仓数据，从仓位集中度、盈亏比、交易频率与手续费损耗、持仓个股风险等角度给出清晰、可执行的复盘建议（中文 Markdown，条理清楚，不构成荐股，提示风险）。",
			},
			{
				"role":    "user",
				"content": "以下是我的投资汇总数据（JSON）：\n" + string(raw),
			},
		},
	})
	var body []byte
	var lastStatus int
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			select {
			case <-ctx.Done():
				return "", ctx.Err()
			case <-time.After(time.Duration(attempt*2) * time.Second):
			}
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/chat/completions", bytes.NewReader(reqBody))
		if err != nil {
			return "", err
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+s.ai.APIKey)

		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			return "", err
		}
		body, _ = io.ReadAll(resp.Body)
		resp.Body.Close()
		lastStatus = resp.StatusCode
		if resp.StatusCode == http.StatusServiceUnavailable || resp.StatusCode == http.StatusTooManyRequests {
			continue
		}
		break
	}
	if lastStatus >= 400 {
		return "", fmt.Errorf("HTTP %d: %s", lastStatus, strings.TrimSpace(string(body)))
	}
	var out struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(body, &out); err != nil || len(out.Choices) == 0 {
		return "", fmt.Errorf("AI 返回解析失败")
	}
	return strings.TrimSpace(out.Choices[0].Message.Content), nil
}
