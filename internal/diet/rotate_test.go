package diet

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"homeserver/internal/db"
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

func TestIngredientsAndPurchasesPostCreate(t *testing.T) {
	tmp := t.TempDir()
	sqlDB, err := db.Open(filepath.Join(tmp, "diet.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	InitSchema(sqlDB)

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
