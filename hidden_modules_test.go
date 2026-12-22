package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestHiddenModulesMiddleware(t *testing.T) {
	okHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})

	// 1. 只隐藏子模块「啊啊啊」和大模块「我的日记」（含顺手带 emoji 的容错）
	h := hiddenModulesMiddleware([]string{"🔐 啊啊啊", "我的日记"}, okHandler)

	cases := []struct {
		path string
		want int
	}{
		{"/api/aaa/records", http.StatusNotFound},
		{"/api/aaa/media/abc", http.StatusNotFound},
		{"/api/diary/entries", http.StatusNotFound},
		{"/api/finance/records", http.StatusOK},
		{"/api/review/years", http.StatusOK},
		{"/api/health", http.StatusOK},
	}
	for _, tc := range cases {
		req := httptest.NewRequest(http.MethodGet, tc.path, nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Fatalf("path %s: got %d, want %d", tc.path, rec.Code, tc.want)
		}
	}

	// 2. 隐藏大模块「其他」→ 收支统计、木木记账、年度复盘、啊啊啊 全部禁用
	hOther := hiddenModulesMiddleware([]string{"其他"}, okHandler)
	for _, p := range []string{"/api/finance/records", "/api/mumu/analytics", "/api/review/summary", "/api/aaa/records"} {
		req := httptest.NewRequest(http.MethodGet, p, nil)
		rec := httptest.NewRecorder()
		hOther.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("path %s under hidden 其他: got %d, want 404", p, rec.Code)
		}
	}
}
