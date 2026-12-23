package diet

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/jpeg"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"homeserver/internal/db"
	"homeserver/internal/emr"
)

func TestPhotoRotateHandler(t *testing.T) {
	tmp := t.TempDir()
	mediaDir := filepath.Join(tmp, "media")
	if err := os.MkdirAll(mediaDir, 0o755); err != nil {
		t.Fatal(err)
	}

	// 创建一个 40x20 横图
	img := image.NewRGBA(image.Rect(0, 0, 40, 20))
	img.Set(0, 0, color.RGBA{255, 0, 0, 255})
	imgPath := filepath.Join(mediaDir, "test.jpg")
	f, err := os.Create(imgPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := jpeg.Encode(f, img, &jpeg.Options{Quality: 95}); err != nil {
		t.Fatal(err)
	}
	f.Close()

	h := photoRotateHandler(tmp)

	// 1. 顺时针旋转 90° → 变成 20x40
	req := httptest.NewRequest(http.MethodPost, "/api/diet/photos/rotate", bytes.NewBufferString(`{"path":"healthydietlog/media/test.jpg","degrees":90}`))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("rotate 90 expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	raw, err := os.ReadFile(imgPath)
	if err != nil {
		t.Fatal(err)
	}
	rotImg, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	if rotImg.Bounds().Dx() != 20 || rotImg.Bounds().Dy() != 40 {
		t.Fatalf("expected 20x40 after 90deg rotate, got %dx%d", rotImg.Bounds().Dx(), rotImg.Bounds().Dy())
	}

	// 2. 路径穿越应被拒绝
	badReq := httptest.NewRequest(http.MethodPost, "/api/diet/photos/rotate", bytes.NewBufferString(`{"path":"healthydietlog/../secret.jpg","degrees":90}`))
	badRec := httptest.NewRecorder()
	h.ServeHTTP(badRec, badReq)
	if badRec.Code != 400 && badRec.Code != 403 {
		t.Fatalf("expected 400/403 for traversal, got %d", badRec.Code)
	}
}

func TestSnapshotSyncPreservesRotatedMedia(t *testing.T) {
	tmp := t.TempDir()
	sqlDB, err := db.Open(filepath.Join(tmp, "diet.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	InitSchema(sqlDB)
	emr.InitSchema(sqlDB)

	// 构造一个包含 40x20 横图（未摆正）的手机快照 zip
	var origBuf bytes.Buffer
	origImg := image.NewRGBA(image.Rect(0, 0, 40, 20))
	if err := jpeg.Encode(&origBuf, origImg, &jpeg.Options{Quality: 90}); err != nil {
		t.Fatal(err)
	}
	zipName := "phone_snap.zip"
	zipPath := filepath.Join(tmp, zipName)
	zf, err := os.Create(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(zf)
	wJSON, _ := zw.Create("data.json")
	wJSON.Write([]byte(`{"records":[{"id":1,"timestamp":1700000000000,"title":"测试","imageUris":"/data/user/0/com.annru.healthydietlog/files/media/food1.jpg"}]}`))
	wImg, _ := zw.Create("media/food1.jpg")
	wImg.Write(origBuf.Bytes())
	zw.Close()
	zf.Close()

	// 首次导入快照并登记 snapshots 表
	if err := ImportSnapshotZip(sqlDB, zipPath, tmp); err != nil {
		t.Fatalf("first import: %v", err)
	}
	if _, err := sqlDB.Exec("INSERT INTO snapshots(project,file_name,size_bytes,created_at) VALUES('diet',?,100,1)", zipName); err != nil {
		t.Fatal(err)
	}

	// 模拟网页端将 food1.jpg 旋转 90° → 变成 20x40
	rotH := photoRotateHandler(tmp)
	req := httptest.NewRequest(http.MethodPost, "/api/diet/photos/rotate", bytes.NewBufferString(`{"path":"healthydietlog/media/food1.jpg","degrees":90}`))
	rec := httptest.NewRecorder()
	rotH.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("rotate expected 200, got %d", rec.Code)
	}

	// 再次导入同一个旧手机快照：服务器已旋转的 20x40 不应被旧图覆盖
	if err := ImportSnapshotZip(sqlDB, zipPath, tmp); err != nil {
		t.Fatalf("second import: %v", err)
	}
	diskBytes, err := os.ReadFile(filepath.Join(tmp, "media", "food1.jpg"))
	if err != nil {
		t.Fatal(err)
	}
	diskImg, _, err := image.Decode(bytes.NewReader(diskBytes))
	if err != nil {
		t.Fatal(err)
	}
	if diskImg.Bounds().Dx() != 20 || diskImg.Bounds().Dy() != 40 {
		t.Fatalf("re-import overwrote rotated media: got %dx%d, want 20x40", diskImg.Bounds().Dx(), diskImg.Bounds().Dy())
	}

	// 导出给手机恢复的合并快照：应包含服务器磁盘上已旋转的 20x40 版本
	mergedZip, err := ExportMergedSnapshot(sqlDB, tmp)
	if err != nil {
		t.Fatalf("ExportMergedSnapshot: %v", err)
	}
	defer os.Remove(mergedZip)
	zr, err := zip.OpenReader(mergedZip)
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()
	var found bool
	for _, f := range zr.File {
		if f.Name == "media/food1.jpg" {
			found = true
			rc, err := f.Open()
			if err != nil {
				t.Fatal(err)
			}
			b, _ := io.ReadAll(rc)
			rc.Close()
			expImg, _, err := image.Decode(bytes.NewReader(b))
			if err != nil {
				t.Fatal(err)
			}
			if expImg.Bounds().Dx() != 20 || expImg.Bounds().Dy() != 40 {
				t.Fatalf("exported snapshot had stale unrotated media: got %dx%d, want 20x40", expImg.Bounds().Dx(), expImg.Bounds().Dy())
			}
		}
	}
	if !found {
		t.Fatalf("media/food1.jpg missing from ExportMergedSnapshot")
	}
}

func TestIngredientsAndPurchasesPostCreate(t *testing.T) {
	tmp := t.TempDir()
	sqlDB, err := db.Open(filepath.Join(tmp, "diet.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	InitSchema(sqlDB)
	emr.InitSchema(sqlDB)

	ingH := ingredientsList(sqlDB)
	purH := purchasesList(sqlDB)

	// 1. 新增食材
	req1 := httptest.NewRequest(http.MethodPost, "/api/diet/ingredients", bytes.NewBufferString(`{"name":"鸡蛋","category":"蛋奶","defaultUnit":"个","note":"土鸡蛋"}`))
	rec1 := httptest.NewRecorder()
	ingH.ServeHTTP(rec1, req1)
	if rec1.Code != 201 {
		t.Fatalf("POST ingredient expected 201, got %d: %s", rec1.Code, rec1.Body.String())
	}

	// 验证 GET 能查到
	reqGet := httptest.NewRequest(http.MethodGet, "/api/diet/ingredients", nil)
	recGet := httptest.NewRecorder()
	ingH.ServeHTTP(recGet, reqGet)
	var list []map[string]any
	_ = json.Unmarshal(recGet.Body.Bytes(), &list)
	if len(list) != 1 || list[0]["name"] != "鸡蛋" {
		t.Fatalf("expected 1 ingredient 鸡蛋, got %#v", list)
	}

	// 2. 新增采购记录（带小数）
	req2 := httptest.NewRequest(http.MethodPost, "/api/diet/purchases", bytes.NewBufferString(`{"ingredientName":"鸡蛋","quantity":1.5,"unit":"盒","pricePerUnit":12.8,"totalPrice":19.2,"purchaseDate":1797769600000,"place":"盒马"}`))
	rec2 := httptest.NewRecorder()
	purH.ServeHTTP(rec2, req2)
	if rec2.Code != 201 {
		t.Fatalf("POST purchase expected 201, got %d: %s", rec2.Code, rec2.Body.String())
	}

	reqGet2 := httptest.NewRequest(http.MethodGet, "/api/diet/purchases", nil)
	recGet2 := httptest.NewRecorder()
	purH.ServeHTTP(recGet2, reqGet2)
	var plist []map[string]any
	_ = json.Unmarshal(recGet2.Body.Bytes(), &plist)
	if len(plist) != 1 || plist[0]["totalPrice"] != 19.2 || plist[0]["ingredientId"] != float64(1) {
		t.Fatalf("expected 1 purchase with totalPrice=19.2 and auto-linked ingredientId=1, got %#v", plist)
	}

	// 3. 测试库存快捷更新：设置数量、-1、冰箱冷藏/冷冻、更新周期
	oneH := ingredientOne(sqlDB)
	reqUpd1 := httptest.NewRequest(http.MethodPost, "/api/diet/ingredients/1/update", bytes.NewBufferString(`{"stockQty":5,"reminderDays":7,"storageType":"refrigerated"}`))
	recUpd1 := httptest.NewRecorder()
	oneH.ServeHTTP(recUpd1, reqUpd1)
	if recUpd1.Code != 200 {
		t.Fatalf("quick update 1 expected 200, got %d: %s", recUpd1.Code, recUpd1.Body.String())
	}
	var item1 map[string]any
	_ = json.Unmarshal(recUpd1.Body.Bytes(), &item1)
	if item1["stockQty"] != float64(5) || item1["reminderDays"] != float64(7) || item1["storageType"] != "refrigerated" {
		t.Fatalf("unexpected item1: %#v", item1)
	}

	// 数量 -1
	reqUpd2 := httptest.NewRequest(http.MethodPost, "/api/diet/ingredients/1/update", bytes.NewBufferString(`{"delta":-1}`))
	recUpd2 := httptest.NewRecorder()
	oneH.ServeHTTP(recUpd2, reqUpd2)
	var item2 map[string]any
	_ = json.Unmarshal(recUpd2.Body.Bytes(), &item2)
	if item2["stockQty"] != float64(4) {
		t.Fatalf("expected stockQty=4 after delta -1, got %#v", item2)
	}

	// 切冷冻 + 设置保质期（不改更新时间）
	reqUpd3 := httptest.NewRequest(http.MethodPost, "/api/diet/ingredients/1/update", bytes.NewBufferString(`{"storageType":"frozen","expiresAt":1800000000000,"touchTime":false}`))
	recUpd3 := httptest.NewRecorder()
	oneH.ServeHTTP(recUpd3, reqUpd3)
	var item3 map[string]any
	_ = json.Unmarshal(recUpd3.Body.Bytes(), &item3)
	if item3["storageType"] != "frozen" || item3["stockQty"] != float64(4) || item3["expiresAt"] != float64(1800000000000) {
		t.Fatalf("expected storageType=frozen, stockQty=4, expiresAt=1800000000000, got %#v", item3)
	}
}
