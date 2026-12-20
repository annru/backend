package aaa

import (
	"bytes"
	"crypto/rand"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"homeserver/internal/db"
	"homeserver/internal/media"
)

func setupTestService(t *testing.T) (*Service, string) {
	t.Helper()
	tmp := t.TempDir()
	aaaDir := filepath.Join(tmp, "aaa")
	if err := os.MkdirAll(aaaDir, 0o700); err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.Open(filepath.Join(aaaDir, "aaa.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sqlDB.Close() })

	svc, err := NewService(sqlDB, aaaDir, tmp)
	if err != nil {
		t.Fatal(err)
	}
	return svc, aaaDir
}

func TestRecordEncryptionAtRestAndCRUD(t *testing.T) {
	svc, aaaDir := setupTestService(t)

	secretNote := "绝密账单备注_SECRET_NOTE_987654"
	created, err := svc.CreateRecord(Record{
		Time:        "2026-12-20 08:30",
		Type:        "支出",
		Category:    "娱乐",
		SubCategory: "聚会",
		Amount:      418.50,
		Discount:    12.00,
		Note:        secretNote,
		Tags:        []string{"#1992", "汇丽花园"},
	})
	if err != nil {
		t.Fatalf("CreateRecord: %v", err)
	}
	if created.ID <= 0 {
		t.Fatalf("expected positive ID, got %d", created.ID)
	}

	// 检查 SQLite 磁盘文件不应包含明文备注或标签
	dbBytes, err := os.ReadFile(filepath.Join(aaaDir, "aaa.db"))
	if err != nil {
		t.Fatalf("read db file: %v", err)
	}
	if bytes.Contains(dbBytes, []byte(secretNote)) || bytes.Contains(dbBytes, []byte("汇丽花园")) {
		t.Fatalf("aaa.db leaked plaintext data on disk!")
	}

	// 读取解密
	got, err := svc.GetRecord(created.ID)
	if err != nil {
		t.Fatalf("GetRecord: %v", err)
	}
	if got.Note != secretNote || got.Amount != 418.50 || len(got.Tags) != 2 || got.Tags[0] != "1992" {
		t.Fatalf("unexpected decrypted record: %+v", got)
	}

	// 更新
	got.Note = "修改后的私密备注"
	got.Amount = 500
	updated, err := svc.UpdateRecord(created.ID, got)
	if err != nil {
		t.Fatalf("UpdateRecord: %v", err)
	}
	if updated.Note != "修改后的私密备注" || updated.Amount != 500 {
		t.Fatalf("unexpected updated record: %+v", updated)
	}

	// 删除
	if err := svc.DeleteRecord(created.ID); err != nil {
		t.Fatalf("DeleteRecord: %v", err)
	}
	all, err := svc.ListAllRecords()
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 0 {
		t.Fatalf("expected 0 records after delete, got %d", len(all))
	}
}

func TestMediaVaultEncryptionSeekAndRangeHTTP(t *testing.T) {
	svc, aaaDir := setupTestService(t)

	// 构造 > 3 个分块（200KB）的模拟 MP4 视频流，前部带典型 MP4 头特征
	videoPlain := make([]byte, 200*1024+123)
	copy(videoPlain[0:], []byte{0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm'})
	if _, err := io.ReadFull(rand.Reader, videoPlain[12:]); err != nil {
		t.Fatal(err)
	}

	ref, err := svc.SaveEncryptedMedia("clip.mp4", "video/mp4", bytes.NewReader(videoPlain))
	if err != nil {
		t.Fatalf("SaveEncryptedMedia: %v", err)
	}
	if ref.Kind != "video" || ref.Mime != "video/mp4" || ref.Size != int64(len(videoPlain)) {
		t.Fatalf("unexpected media ref: %+v", ref)
	}

	// 验证磁盘文件为密文：不含 MP4 magic，也没有 .mp4 扩展名
	vaultPath := filepath.Join(aaaDir, "vault", ref.ID+".vault")
	encBytes, err := os.ReadFile(vaultPath)
	if err != nil {
		t.Fatalf("read vault file: %v", err)
	}
	if bytes.Contains(encBytes, []byte("ftypisom")) {
		t.Fatalf("vault file leaked MP4 header!")
	}
	if !bytes.HasPrefix(encBytes, []byte(vaultMagic)) {
		t.Fatalf("vault file missing AAAV1 magic")
	}

	// 验证 http.ServeContent + HTTP Range 请求（视频拖拽播放核心能力）
	mux := http.NewServeMux()
	mux.HandleFunc("/api/aaa/media/", svc.handleMediaOne)

	req := httptest.NewRequest(http.MethodGet, "/api/aaa/media/"+ref.ID, nil)
	req.Header.Set("Range", "bytes=70000-140000")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)

	if rec.Code != http.StatusPartialContent {
		t.Fatalf("expected 206 Partial Content, got %d", rec.Code)
	}
	wantSlice := videoPlain[70000:140001]
	if !bytes.Equal(rec.Body.Bytes(), wantSlice) {
		t.Fatalf("decrypted Range bytes mismatch (got %d bytes, want %d)", rec.Body.Len(), len(wantSlice))
	}

	// 关联到记录后删除记录，验证加密媒体文件也被自动清理
	created, err := svc.CreateRecord(Record{
		Time:   "2026-12-20 09:00",
		Type:   "支出",
		Amount: 100,
		Media:  []MediaRef{ref},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.DeleteRecord(created.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(vaultPath); !os.IsNotExist(err) {
		t.Fatalf("expected vault file deleted after record deletion")
	}
}

func TestImportRealMumuXlsxAndDedup(t *testing.T) {
	realPath := filepath.Join("..", "..", "..", "mumu202612200826.xlsx")
	data, err := os.ReadFile(realPath)
	if err != nil {
		t.Skipf("real mumu file not found at %s: %v", realPath, err)
	}

	svc, _ := setupTestService(t)
	total, inserted, skipped, err := svc.ImportMumuBytes("mumu202612200826.xlsx", data)
	if err != nil {
		t.Fatalf("ImportMumuBytes: %v", err)
	}
	if total != 289 || inserted != 289 || skipped != 0 {
		t.Fatalf("first import expected 289/289/0, got %d/%d/%d", total, inserted, skipped)
	}

	// 第二次重复导入应全部跳过
	total2, inserted2, skipped2, err := svc.ImportMumuBytes("mumu202612200826.xlsx", data)
	if err != nil {
		t.Fatalf("second ImportMumuBytes: %v", err)
	}
	if total2 != 289 || inserted2 != 0 || skipped2 != 289 {
		t.Fatalf("second import expected 289/0/289, got %d/%d/%d", total2, inserted2, skipped2)
	}

	all, err := svc.ListAllRecords()
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 289 {
		t.Fatalf("expected 289 records, got %d", len(all))
	}
	// 检查最新一条时间应为 2026-12-06 19:58
	if all[0].Time != "2026-12-06 19:58" || all[0].Amount != 127 || all[0].Note != "花千树" {
		t.Fatalf("unexpected newest record: %+v", all[0])
	}
}

func TestStaticMediaHandlerBlocksAAA(t *testing.T) {
	tmp := t.TempDir()
	if err := os.MkdirAll(filepath.Join(tmp, "aaa", "vault"), 0o700); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(tmp, "aaa", ".vault.key"), []byte("secret"), 0o600)

	h := media.Handler(tmp)
	for _, p := range []string{"/api/media/stored/aaa/.vault.key", "/api/media/stored/aaa/vault/test.vault", "/api/media/stored/aaa/aaa.db"} {
		req := httptest.NewRequest(http.MethodGet, p, nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for %s, got %d", p, rec.Code)
		}
	}
}
