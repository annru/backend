package ac

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"homeserver/internal/db"
)

func TestMiioEncryptDecryptAndTimers(t *testing.T) {
	c, err := NewMiioClient("192.168.1.50", "0123456789abcdef0123456789abcdef")
	if err != nil {
		t.Fatalf("NewMiioClient: %v", err)
	}
	plain := []byte(`{"id":1,"method":"get_properties","params":[]}`)
	enc, err := c.encrypt(plain)
	if err != nil {
		t.Fatalf("encrypt: %v", err)
	}
	dec, err := c.decrypt(enc)
	if err != nil {
		t.Fatalf("decrypt: %v", err)
	}
	if !bytes.Equal(dec, plain) {
		t.Fatalf("mismatch: got %s, want %s", dec, plain)
	}

	d, err := db.Open(filepath.Join(t.TempDir(), "ac.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer d.Close()

	mux := http.NewServeMux()
	Register(mux, d)

	// Create countdown timer
	req := httptest.NewRequest(http.MethodPost, "/api/ac/timers", bytes.NewBufferString(`{"action":"off","kind":"countdown","minutes":30}`))
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("create timer code=%d body=%s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Timers []ACTimer `json:"timers"`
	}
	json.Unmarshal(rec.Body.Bytes(), &resp)
	if len(resp.Timers) != 1 || resp.Timers[0].Action != "off" {
		t.Fatalf("unexpected timers: %+v", resp.Timers)
	}
}
