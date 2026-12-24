package invest

import (
	"database/sql"
	"testing"

	_ "modernc.org/sqlite"
)

func TestEastmoneyParserAndPortfolio(t *testing.T) {
	sample := "发生日期\t证券代码\t证券名称\t操作\t成交均价\t成交数量\t成交金额\t佣金\t印花税\t过户费\t发生金额\t成交编号\n" +
		"20261201\t=\"600519\"\t贵州茅台\t证券买入\t1500.00\t100\t150000.00\t37.50\t0.00\t1.50\t-150039.00\tT001\n" +
		"20261215\t=\"600519\"\t贵州茅台\t证券卖出\t1600.00\t50\t80000.00\t20.00\t40.00\t0.80\t79939.20\tT002\n" +
		"20261216\t=\"000001\"\t平安银行\t银证转入\t0\t0\t10000\t0\t0\t0\t10000\tT003\n"

	trades, total, skipped, err := ParseEastmoneyBytes([]byte(sample))
	if err != nil {
		t.Fatal(err)
	}
	if total != 3 || len(trades) != 2 || skipped != 1 {
		t.Fatalf("unexpected parse counts: total=%d len=%d skipped=%d", total, len(trades), skipped)
	}

	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	s := &service{db: db, qCache: map[string]quoteCacheItem{}}
	if err := s.initSchema(); err != nil {
		t.Fatal(err)
	}
	for _, tr := range trades {
		ok, err := s.insertTrade(tr)
		if err != nil || !ok {
			t.Fatalf("insert failed: %v ok=%v", err, ok)
		}
		// 重复插入应被去重
		ok2, err := s.insertTrade(tr)
		if err != nil || ok2 {
			t.Fatalf("dedup failed: %v ok2=%v", err, ok2)
		}
	}

	sum, positions, _, err := s.computePortfolio(false)
	if err != nil {
		t.Fatal(err)
	}
	if sum.HoldingCount != 1 || len(positions) != 1 {
		t.Fatalf("expected 1 holding, got %d", sum.HoldingCount)
	}
	p := positions[0]
	if p.HoldingShares != 50 {
		t.Fatalf("expected 50 shares, got %v", p.HoldingShares)
	}
	if p.RealizedPnL <= 0 {
		t.Fatalf("expected positive realized pnl, got %v", p.RealizedPnL)
	}
}
