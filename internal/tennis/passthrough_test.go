package tennis

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"homeserver/internal/db"
)

func writeTestZip(t *testing.T, zipPath string, dataJSON string, images map[string][]byte) {
	t.Helper()
	f, err := os.Create(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	zw := zip.NewWriter(f)
	w, err := zw.Create("data.json")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write([]byte(dataJSON)); err != nil {
		t.Fatal(err)
	}
	for name, content := range images {
		iw, err := zw.Create("images/" + name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := iw.Write(content); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestMobilePassthroughPreservesStringingRecords(t *testing.T) {
	tmp := t.TempDir()
	sqlDB, err := db.Open(filepath.Join(tmp, "tennis.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	InitSchema(sqlDB)
	initTables(sqlDB)

	mediaRoot := filepath.Join(tmp, "tennislog")
	zip1 := filepath.Join(tmp, "snap1.zip")
	writeTestZip(t, zip1, `{
		"records": [{"id": 1, "timestamp": 1700000000000, "durationMinutes": 60, "courtId": 1, "partner": "A", "type": "单打"}],
		"stringingRecords": [
			{"id": 10, "date": 1700000000000, "stringName": "RPM Blast", "brand": "Babolat", "racket": "Pure Aero", "tensionMain": 52, "tensionCross": 50, "imagePaths": "str_01.jpg"}
		],
		"ballPurchaseRecords": [{"id": 20, "name": "Slazenger", "cans": 4}],
		"physicalRecords": [{"id": 30, "name": "体能训练"}],
		"diaries": [{"id": 40, "title": "网球日记", "content": "反手有进步"}]
	}`, map[string][]byte{
		"str_01.jpg": []byte("FAKEJPEGDATA"),
	})

	if _, err := ImportSnapshotZip(sqlDB, zip1, mediaRoot); err != nil {
		t.Fatalf("ImportSnapshotZip 1: %v", err)
	}

	// 模拟手机端清空穿线记录后误上传空数组 → 不应抹掉服务器已保存的穿线记录
	zip2 := filepath.Join(tmp, "snap2.zip")
	writeTestZip(t, zip2, `{
		"records": [{"id": 1, "timestamp": 1700000000000, "durationMinutes": 60, "courtId": 1, "partner": "A", "type": "单打"}],
		"stringingRecords": []
	}`, nil)
	if _, err := ImportSnapshotZip(sqlDB, zip2, mediaRoot); err != nil {
		t.Fatalf("ImportSnapshotZip 2: %v", err)
	}

	// 导出并验证穿线记录、其他手机独有表和图片均无损保留
	exportZip := filepath.Join(tmp, "export.zip")
	if err := ExportZipFromDB(sqlDB, mediaRoot, exportZip); err != nil {
		t.Fatalf("ExportZipFromDB: %v", err)
	}

	zr, err := zip.OpenReader(exportZip)
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()

	var exported map[string]any
	hasStrImg := false
	for _, f := range zr.File {
		if f.Name == "data.json" {
			rc, _ := f.Open()
			b, _ := io.ReadAll(rc)
			rc.Close()
			if err := json.Unmarshal(b, &exported); err != nil {
				t.Fatal(err)
			}
		}
		if f.Name == "images/str_01.jpg" {
			hasStrImg = true
		}
	}
	if !hasStrImg {
		t.Fatalf("expected images/str_01.jpg in exported zip")
	}
	for _, key := range []string{"stringingRecords", "ballPurchaseRecords", "physicalRecords", "diaries"} {
		arr, ok := exported[key].([]any)
		if !ok || len(arr) != 1 {
			t.Fatalf("expected 1 item in exported[%s], got %#v", key, exported[key])
		}
	}
}

func TestCleanupOldSnapshotsDoesNotDeleteKeptSameName(t *testing.T) {
	tmp := t.TempDir()
	sqlDB, err := db.Open(filepath.Join(tmp, "tennis.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	initTables(sqlDB)

	snapDir := filepath.Join(tmp, "snapshots")
	if err := os.MkdirAll(snapDir, 0o755); err != nil {
		t.Fatal(err)
	}
	samePath := filepath.Join(snapDir, "tennis_backup_temp.zip")
	if err := os.WriteFile(samePath, []byte("latest"), 0o644); err != nil {
		t.Fatal(err)
	}
	for i := 1; i <= 7; i++ {
		_, _ = sqlDB.Exec("INSERT INTO snapshots(project, file_name, size_bytes, created_at) VALUES('tennis', 'tennis_backup_temp.zip', 6, ?)", int64(i))
	}

	cleanupOldSnapshots(sqlDB, snapDir, "tennis", 5)

	if _, err := os.Stat(samePath); err != nil {
		t.Fatalf("expected kept snapshot file to remain on disk, got err: %v", err)
	}
}

func TestGearCRUDArchiveAndExportParity(t *testing.T) {
	tmp := t.TempDir()
	sqlDB, err := db.Open(filepath.Join(tmp, "tennis.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	InitSchema(sqlDB)
	initTables(sqlDB)

	mux := http.NewServeMux()
	mux.HandleFunc("/api/tennis/gear/stringing", tennisGearCollectionHandler(sqlDB, "stringingRecords"))
	mux.HandleFunc("/api/tennis/gear/stringing/", tennisGearItemHandler(sqlDB, "stringingRecords", "/api/tennis/gear/stringing/"))

	// 1. 新增穿线记录（在役）
	req := httptest.NewRequest(http.MethodPost, "/api/tennis/gear/stringing", bytes.NewBufferString(`{"brand":"SOLINCO","stringName":"Hyper G","racket":"Speed MP","date":1790000000000,"isArchived":false}`))
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != 201 {
		t.Fatalf("create stringing expected 201, got %d: %s", rec.Code, rec.Body.String())
	}

	// 2. 快捷归档（断线了 + 日期）
	req2 := httptest.NewRequest(http.MethodPut, "/api/tennis/gear/stringing/1", bytes.NewBufferString(`{"isArchived":true,"archiveReason":"断线了","archiveDate":1797744000000}`))
	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, req2)
	if rec2.Code != 200 {
		t.Fatalf("archive stringing expected 200, got %d: %s", rec2.Code, rec2.Body.String())
	}
	var updated map[string]any
	_ = json.Unmarshal(rec2.Body.Bytes(), &updated)
	if updated["isArchived"] != true || updated["archiveReason"] != "断线了" || int64d(updated["archiveDate"]) != 1797744000000 || updated["brand"] != "SOLINCO" {
		t.Fatalf("unexpected archived item: %#v", updated)
	}

	// 3. 切回在役应移除 archiveReason/archiveDate
	req3 := httptest.NewRequest(http.MethodPut, "/api/tennis/gear/stringing/1", bytes.NewBufferString(`{"isArchived":false}`))
	rec3 := httptest.NewRecorder()
	mux.ServeHTTP(rec3, req3)
	var unarchived map[string]any
	_ = json.Unmarshal(rec3.Body.Bytes(), &unarchived)
	if _, hasReason := unarchived["archiveReason"]; hasReason {
		t.Fatalf("expected archiveReason removed when unarchived: %#v", unarchived)
	}
}
