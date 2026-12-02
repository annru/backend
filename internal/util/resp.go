// Package util 提供跨包共用的 HTTP 辅助函数。
package util

import (
	"encoding/json"
	"net/http"
)

// WriteJSON 写 JSON 响应（Content-Type 自动设置）。
func WriteJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	enc.Encode(v)
}

// DecodeJSON 从请求体解析 JSON 到 v。
func DecodeJSON(r *http.Request, v any) error {
	defer r.Body.Close()
	return json.NewDecoder(r.Body).Decode(v)
}
