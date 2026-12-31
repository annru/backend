package renttimeline

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"homeserver/internal/db"
	"homeserver/internal/mumu"
)

func TestRentTimelineSyncAndManualEdit(t *testing.T) {
	tmp := t.TempDir()
	rtDB, err := db.Open(filepath.Join(tmp, "renttimeline.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer rtDB.Close()

	mDB, err := db.Open(filepath.Join(tmp, "mumu.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer mDB.Close()
	mumu.InitSchema(mDB)

	// 插入测试数据：草莓社区（无燃气）与新虹桥首府7号（有燃气）
	stmts := []string{
		`INSERT INTO mumu_records (rid, income, bill_time, date_str, cat_name, sub_cat_name, net_amount, tags) VALUES (1, 2, 1605484800000, '2020-11-16', '住房', '房租', 3000, '草莓社区')`,
		`INSERT INTO mumu_records (rid, income, bill_time, date_str, cat_name, sub_cat_name, net_amount, tags) VALUES (2, 2, 1660003200000, '2022-08-09', '住房', '电费', 200, '草莓社区')`,
		`INSERT INTO mumu_records (rid, income, bill_time, date_str, cat_name, sub_cat_name, net_amount, tags) VALUES (3, 2, 1774742400000, '2026-03-29', '住房', '房租', 4000, '新虹桥首府7号')`,
		`INSERT INTO mumu_records (rid, income, bill_time, date_str, cat_name, sub_cat_name, net_amount, tags) VALUES (4, 2, 1776000000000, '2026-12-12', '住房', '燃气费', 19.49, '新虹桥首府7号')`,
	}
	for _, s := range stmts {
		if _, err := mDB.Exec(s); err != nil {
			t.Fatal(err)
		}
	}

	mux := http.NewServeMux()
	Register(mux, rtDB, mDB)

	// 1. 首次 GET 自动从木木记账聚合
	req := httptest.NewRequest(http.MethodGet, "/api/rent-timeline", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("GET status=%d body=%s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Nodes []RentNode `json:"nodes"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if len(resp.Nodes) != 2 {
		t.Fatalf("expected 2 nodes, got %d", len(resp.Nodes))
	}
	if resp.Nodes[0].Tag != "草莓社区" || resp.Nodes[0].GasAmount != 0 || resp.Nodes[0].RentAmount != 3000 {
		t.Fatalf("unexpected first node: %+v", resp.Nodes[0])
	}
	if resp.Nodes[1].Tag != "新虹桥首府7号" || resp.Nodes[1].GasAmount != 19.49 {
		t.Fatalf("unexpected second node: %+v", resp.Nodes[1])
	}

	// 2. 手动编辑第一个节点后，再次 sync 不覆盖手动修改
	if _, err := rtDB.Exec(`UPDATE rent_timeline_nodes SET note='已手动备注', manual_override=1 WHERE id=?`, resp.Nodes[0].ID); err != nil {
		t.Fatal(err)
	}
	_, skipped, err := syncFromMumu(rtDB, mDB, false)
	if err != nil || skipped != 1 {
		t.Fatalf("expected skipped=1, got skipped=%d err=%v", skipped, err)
	}
	nodes := listNodes(rtDB)
	if nodes[0].Note != "已手动备注" {
		t.Fatalf("manual note overwritten: %+v", nodes[0])
	}
}
