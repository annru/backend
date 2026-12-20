package aaa

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"homeserver/internal/util"
)

// MediaRef 描述挂在账单条目下的加密图片或视频元数据。
type MediaRef struct {
	ID        string `json:"id"`
	Kind      string `json:"kind"` // "image" | "video"
	Mime      string `json:"mime"`
	Name      string `json:"name"`
	Size      int64  `json:"size"`
	CreatedAt int64  `json:"created_at"`
}

// Record 表示单条「啊啊啊」私密账单记录。
// 落库时整个 JSON payload 使用 AES-256-GCM 加密，SQLite 文件中不留任何明文业务字段。
type Record struct {
	ID          int64      `json:"id"`
	Time        string     `json:"time"`         // YYYY-MM-DD HH:mm
	Type        string     `json:"type"`         // 支出 | 收入
	Category    string     `json:"category"`     // 分类
	SubCategory string     `json:"sub_category"` // 二级分类
	Amount      float64    `json:"amount"`       // 非负金额（元）
	Ledger      string     `json:"ledger"`       // 账本
	AccountOut  string     `json:"account_out"`  // 转出账户
	AccountIn   string     `json:"account_in"`   // 转入账户
	Note        string     `json:"note"`         // 备注
	Reimburse   string     `json:"reimburse"`    // 报销
	Discount    float64    `json:"discount"`     // 优惠金额
	Tags        []string   `json:"tags"`         // 标签列表（不含 #）
	Member      string     `json:"member"`       // 成员
	Media       []MediaRef `json:"media"`        // 加密附件（图片/视频）
	CreatedAt   int64      `json:"created_at"`
	UpdatedAt   int64      `json:"updated_at"`
}

// MumuFileInfo 表示 backend 同级目录发现的可导入木木导出文件。
type MumuFileInfo struct {
	Name    string `json:"name"`
	Size    int64  `json:"size"`
	ModTime string `json:"mod_time"`
}

// StatBucket 用于年度/分类/标签聚合统计。
type StatBucket struct {
	Key     string  `json:"key"`
	Expense float64 `json:"expense"`
	Income  float64 `json:"income"`
	Count   int     `json:"count"`
}

// Summary 表示当前筛选条件下的账单汇总统计。
type Summary struct {
	TotalCount   int          `json:"total_count"`
	ExpenseCount int          `json:"expense_count"`
	IncomeCount  int          `json:"income_count"`
	TotalExpense float64      `json:"total_expense"`
	TotalIncome  float64      `json:"total_income"`
	NetExpense   float64      `json:"net_expense"`
	TotalDisc    float64      `json:"total_discount"`
	MediaCount   int          `json:"media_count"`
	ByYear       []StatBucket `json:"by_year"`
	ByCategory   []StatBucket `json:"by_category"`
	ByTag        []StatBucket `json:"by_tag"`
}

// FilterOptions 表示前端筛选下拉选项。
type FilterOptions struct {
	Years         []string `json:"years"`
	Categories    []string `json:"categories"`
	SubCategories []string `json:"sub_categories"`
	Tags          []string `json:"tags"`
}

// Service 封装加密存储与业务逻辑（方便 HTTP handler 和单测直接调用）。
type Service struct {
	db           *sql.DB
	vault        *Vault
	workspaceDir string
}

// NewService 初始化数据库表与 AES-256 加密保险箱。
func NewService(db *sql.DB, baseDir string, workspaceDir string) (*Service, error) {
	vault, err := OpenVault(baseDir)
	if err != nil {
		return nil, err
	}
	InitSchema(db)
	return &Service{
		db:           db,
		vault:        vault,
		workspaceDir: workspaceDir,
	}, nil
}

// Register 注册 /api/aaa/* 路由。
func Register(mux *http.ServeMux, db *sql.DB, baseDir string, workspaceDir string) *Service {
	svc, err := NewService(db, baseDir, workspaceDir)
	if err != nil {
		log.Fatalf("aaa init: %v", err)
	}
	log.Printf("  🔐 啊啊啊（加密账单）模块已注册 → %s", baseDir)

	mux.HandleFunc("/api/aaa/records", svc.handleRecords)
	mux.HandleFunc("/api/aaa/records/", svc.handleRecordOne)
	mux.HandleFunc("/api/aaa/media/upload", svc.handleMediaUpload)
	mux.HandleFunc("/api/aaa/media/", svc.handleMediaOne)
	mux.HandleFunc("/api/aaa/mumu-files", svc.handleMumuFiles)
	mux.HandleFunc("/api/aaa/import-mumu-local", svc.handleImportMumuLocal)
	mux.HandleFunc("/api/aaa/import-mumu-upload", svc.handleImportMumuUpload)
	mux.HandleFunc("/api/aaa/export", svc.handleExport)
	return svc
}

// InitSchema 幂等建表。仅存密文 blob 与 HMAC 去重指纹。
func InitSchema(db *sql.DB) {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS aaa_records (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			record_hash TEXT UNIQUE,
			payload BLOB NOT NULL,
			created_at INTEGER NOT NULL DEFAULT 0,
			updated_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE TABLE IF NOT EXISTS aaa_media (
			id TEXT PRIMARY KEY,
			record_id INTEGER NOT NULL DEFAULT 0,
			payload BLOB NOT NULL,
			created_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE INDEX IF NOT EXISTS idx_aaa_media_record ON aaa_media(record_id)`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			panic("aaa init schema: " + err.Error())
		}
	}
}

func normalizeRecord(r *Record) {
	r.Time = normalizeMumuTime(r.Time)
	if r.Time == "" {
		r.Time = time.Now().Format("2006-01-02 15:04")
	}
	r.Type = strings.TrimSpace(r.Type)
	if r.Type != "收入" {
		r.Type = "支出"
	}
	r.Category = strings.TrimSpace(r.Category)
	r.SubCategory = strings.TrimSpace(r.SubCategory)
	r.Amount = math.Round(math.Abs(r.Amount)*100) / 100
	r.Discount = math.Round(math.Abs(r.Discount)*100) / 100
	r.Ledger = strings.TrimSpace(r.Ledger)
	if r.Ledger == "" {
		r.Ledger = "啊啊啊"
	}
	r.AccountOut = strings.TrimSpace(r.AccountOut)
	r.AccountIn = strings.TrimSpace(r.AccountIn)
	r.Note = strings.TrimSpace(r.Note)
	r.Reimburse = strings.TrimSpace(r.Reimburse)
	r.Member = strings.TrimSpace(r.Member)

	seenTag := map[string]bool{}
	cleanTags := make([]string, 0, len(r.Tags))
	for _, t := range r.Tags {
		t = strings.TrimSpace(strings.TrimLeft(strings.TrimSpace(t), "#"))
		if t != "" && !seenTag[t] {
			seenTag[t] = true
			cleanTags = append(cleanTags, t)
		}
	}
	r.Tags = cleanTags

	if r.Media == nil {
		r.Media = []MediaRef{}
	}
}

func (s *Service) encryptRecordPayload(r Record) ([]byte, error) {
	// ID / CreatedAt / UpdatedAt 也在行上，序列化时保留完整结构方便读取
	raw, err := json.Marshal(r)
	if err != nil {
		return nil, err
	}
	return s.vault.EncryptBytes(raw)
}

func (s *Service) decryptRecordRow(id int64, blob []byte, createdAt, updatedAt int64) (Record, error) {
	plain, err := s.vault.DecryptBytes(blob)
	if err != nil {
		return Record{}, err
	}
	var rec Record
	if err := json.Unmarshal(plain, &rec); err != nil {
		return Record{}, err
	}
	rec.ID = id
	rec.CreatedAt = createdAt
	rec.UpdatedAt = updatedAt
	if rec.Tags == nil {
		rec.Tags = []string{}
	}
	if rec.Media == nil {
		rec.Media = []MediaRef{}
	}
	return rec, nil
}

// ListAllRecords 读取并解密全部账单记录（按时间倒序）。
func (s *Service) ListAllRecords() ([]Record, error) {
	rows, err := s.db.Query(`SELECT id, payload, created_at, updated_at FROM aaa_records ORDER BY id DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]Record, 0, 256)
	for rows.Next() {
		var id, createdAt, updatedAt int64
		var blob []byte
		if err := rows.Scan(&id, &blob, &createdAt, &updatedAt); err != nil {
			return nil, err
		}
		rec, err := s.decryptRecordRow(id, blob, createdAt, updatedAt)
		if err != nil {
			return nil, fmt.Errorf("decrypt record %d: %w", id, err)
		}
		out = append(out, rec)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Time != out[j].Time {
			return out[i].Time > out[j].Time
		}
		return out[i].ID > out[j].ID
	})
	return out, nil
}

// GetRecord 读取并解密单条记录。
func (s *Service) GetRecord(id int64) (Record, error) {
	var blob []byte
	var createdAt, updatedAt int64
	err := s.db.QueryRow(`SELECT payload, created_at, updated_at FROM aaa_records WHERE id = ?`, id).
		Scan(&blob, &createdAt, &updatedAt)
	if err != nil {
		return Record{}, err
	}
	return s.decryptRecordRow(id, blob, createdAt, updatedAt)
}

// CreateRecord 加密写入一条新账单。
func (s *Service) CreateRecord(r Record) (Record, error) {
	normalizeRecord(&r)
	now := time.Now().UnixMilli()
	r.CreatedAt = now
	r.UpdatedAt = now
	blob, err := s.encryptRecordPayload(r)
	if err != nil {
		return Record{}, err
	}
	res, err := s.db.Exec(
		`INSERT INTO aaa_records (record_hash, payload, created_at, updated_at) VALUES (NULL, ?, ?, ?)`,
		blob, now, now,
	)
	if err != nil {
		return Record{}, err
	}
	id, _ := res.LastInsertId()
	r.ID = id
	s.bindMediaToRecord(id, r.Media)
	return r, nil
}

// UpdateRecord 更新单条账单，并清理被移除的加密媒体文件。
func (s *Service) UpdateRecord(id int64, r Record) (Record, error) {
	oldRec, err := s.GetRecord(id)
	if err != nil {
		return Record{}, err
	}
	normalizeRecord(&r)
	r.ID = id
	r.CreatedAt = oldRec.CreatedAt
	r.UpdatedAt = time.Now().UnixMilli()

	// 补全媒体元数据（防止前端只传了 id）
	if len(r.Media) > 0 {
		enriched := make([]MediaRef, 0, len(r.Media))
		for _, m := range r.Media {
			if m.ID == "" {
				continue
			}
			if meta, err := s.getMediaMeta(m.ID); err == nil {
				enriched = append(enriched, meta)
			} else {
				enriched = append(enriched, m)
			}
		}
		r.Media = enriched
	}

	blob, err := s.encryptRecordPayload(r)
	if err != nil {
		return Record{}, err
	}
	if _, err := s.db.Exec(
		`UPDATE aaa_records SET payload = ?, updated_at = ? WHERE id = ?`,
		blob, r.UpdatedAt, id,
	); err != nil {
		return Record{}, err
	}

	// 绑定新附件并清理已移出的加密文件
	keepSet := map[string]bool{}
	for _, m := range r.Media {
		keepSet[m.ID] = true
	}
	s.bindMediaToRecord(id, r.Media)
	for _, oldM := range oldRec.Media {
		if !keepSet[oldM.ID] {
			_ = s.DeleteMedia(oldM.ID)
		}
	}
	return r, nil
}

// DeleteRecord 删除记录并彻底删除关联的加密图片/视频文件。
func (s *Service) DeleteRecord(id int64) error {
	oldRec, err := s.GetRecord(id)
	if err != nil {
		return err
	}
	if _, err := s.db.Exec(`DELETE FROM aaa_records WHERE id = ?`, id); err != nil {
		return err
	}
	for _, m := range oldRec.Media {
		_ = s.DeleteMedia(m.ID)
	}
	return nil
}

func (s *Service) bindMediaToRecord(recordID int64, media []MediaRef) {
	for _, m := range media {
		if m.ID != "" {
			_, _ = s.db.Exec(`UPDATE aaa_media SET record_id = ? WHERE id = ?`, recordID, m.ID)
		}
	}
}

// SaveEncryptedMedia 加密保存一张图片或一段视频到 vault/，并将元数据加密落库。
func (s *Service) SaveEncryptedMedia(filename, contentType string, src io.Reader) (MediaRef, error) {
	id := strings.ReplaceAll(uuid.New().String(), "-", "")
	dstPath := s.vault.VaultFilePath(id)

	// 预先读取前 512 字节探测 MIME，再与剩余流拼接一起加密写入
	head := make([]byte, 512)
	n, err := io.ReadFull(src, head)
	if err != nil && err != io.EOF && err != io.ErrUnexpectedEOF {
		return MediaRef{}, err
	}
	head = head[:n]
	combined := io.MultiReader(bytesReader(head), src)

	detectedMime := detectMediaMime(filename, contentType, head)
	kind := classifyMediaKind(filename, detectedMime)
	if kind == "" {
		return MediaRef{}, errors.New("仅支持上传图片或视频文件")
	}

	plainSize, err := s.vault.EncryptStreamToFile(dstPath, combined)
	if err != nil {
		return MediaRef{}, fmt.Errorf("encrypt media: %w", err)
	}

	ref := MediaRef{
		ID:        id,
		Kind:      kind,
		Mime:      detectedMime,
		Name:      filepath.Base(strings.TrimSpace(filename)),
		Size:      plainSize,
		CreatedAt: time.Now().UnixMilli(),
	}
	rawMeta, err := json.Marshal(ref)
	if err != nil {
		os.Remove(dstPath)
		return MediaRef{}, err
	}
	encMeta, err := s.vault.EncryptBytes(rawMeta)
	if err != nil {
		os.Remove(dstPath)
		return MediaRef{}, err
	}
	if _, err := s.db.Exec(
		`INSERT INTO aaa_media (id, record_id, payload, created_at) VALUES (?, 0, ?, ?)`,
		id, encMeta, ref.CreatedAt,
	); err != nil {
		os.Remove(dstPath)
		return MediaRef{}, err
	}
	return ref, nil
}

func (s *Service) getMediaMeta(mediaID string) (MediaRef, error) {
	var blob []byte
	err := s.db.QueryRow(`SELECT payload FROM aaa_media WHERE id = ?`, mediaID).Scan(&blob)
	if err != nil {
		return MediaRef{}, err
	}
	plain, err := s.vault.DecryptBytes(blob)
	if err != nil {
		return MediaRef{}, err
	}
	var ref MediaRef
	if err := json.Unmarshal(plain, &ref); err != nil {
		return MediaRef{}, err
	}
	return ref, nil
}

// DeleteMedia 删除加密媒体文件及其元数据记录。
func (s *Service) DeleteMedia(mediaID string) error {
	mediaID = filepath.Base(strings.TrimSpace(mediaID))
	if mediaID == "" || mediaID == "." {
		return errors.New("invalid media id")
	}
	_, err := s.db.Exec(`DELETE FROM aaa_media WHERE id = ?`, mediaID)
	_ = os.Remove(s.vault.VaultFilePath(mediaID))
	return err
}

// ImportMumuBytes 解析并加密导入木木导出文件，按 HMAC 指纹自动去重。
func (s *Service) ImportMumuBytes(filename string, data []byte) (total, inserted, skipped int, err error) {
	rows, err := ParseMumuBytes(filename, data)
	if err != nil {
		return 0, 0, 0, err
	}
	total = len(rows)
	if total == 0 {
		return 0, 0, 0, nil
	}

	tx, err := s.db.Begin()
	if err != nil {
		return 0, 0, 0, err
	}
	defer tx.Rollback()

	now := time.Now().UnixMilli()
	// 同文件内如果出现完全一模一样的两行，通过出现序号区分，避免误去重；但跨次重复导入同一文件时序号一致，可准确跳过
	occ := map[string]int{}

	for _, row := range rows {
		rec := Record{
			Time:        row.Time,
			Type:        row.Type,
			Category:    row.Category,
			SubCategory: row.SubCategory,
			Amount:      row.Amount,
			Ledger:      row.Ledger,
			AccountOut:  row.AccountOut,
			AccountIn:   row.AccountIn,
			Note:        row.Note,
			Reimburse:   row.Reimburse,
			Discount:    row.Discount,
			Tags:        row.Tags,
			Member:      row.Member,
			Media:       []MediaRef{},
			CreatedAt:   now,
			UpdatedAt:   now,
		}
		normalizeRecord(&rec)

		baseKey := strings.Join([]string{
			rec.Time,
			rec.Type,
			rec.Category,
			rec.SubCategory,
			fmt.Sprintf("%.2f", rec.Amount),
			rec.Ledger,
			rec.Note,
			fmt.Sprintf("%.2f", rec.Discount),
			strings.Join(rec.Tags, ","),
		}, "|")
		occ[baseKey]++
		hash := s.vault.Fingerprint(baseKey, strconv.Itoa(occ[baseKey]))

		blob, err := s.encryptRecordPayload(rec)
		if err != nil {
			return total, inserted, skipped, err
		}

		res, err := tx.Exec(
			`INSERT OR IGNORE INTO aaa_records (record_hash, payload, created_at, updated_at) VALUES (?, ?, ?, ?)`,
			hash, blob, now, now,
		)
		if err != nil {
			return total, inserted, skipped, err
		}
		aff, _ := res.RowsAffected()
		if aff > 0 {
			inserted++
		} else {
			skipped++
		}
	}

	if err := tx.Commit(); err != nil {
		return total, inserted, skipped, err
	}
	return total, inserted, skipped, nil
}

// ListLocalMumuFiles 扫描 backend 同级目录（workspaceDir）下 mumu 开头的 xlsx/csv 文件。
func (s *Service) ListLocalMumuFiles() []MumuFileInfo {
	if s.workspaceDir == "" {
		return []MumuFileInfo{}
	}
	entries, err := os.ReadDir(s.workspaceDir)
	if err != nil {
		return []MumuFileInfo{}
	}
	out := make([]MumuFileInfo, 0)
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		lower := strings.ToLower(name)
		if !strings.HasPrefix(lower, "mumu") {
			continue
		}
		if !strings.HasSuffix(lower, ".xlsx") && !strings.HasSuffix(lower, ".csv") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		out = append(out, MumuFileInfo{
			Name:    name,
			Size:    info.Size(),
			ModTime: info.ModTime().Format("2006-01-02 15:04:05"),
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].ModTime != out[j].ModTime {
			return out[i].ModTime > out[j].ModTime
		}
		return out[i].Name > out[j].Name
	})
	return out
}

// ImportLocalMumuFile 从 workspaceDir 导入指定的 mumu* 文件。
func (s *Service) ImportLocalMumuFile(filename string) (file string, total, inserted, skipped int, err error) {
	files := s.ListLocalMumuFiles()
	if len(files) == 0 {
		return "", 0, 0, 0, errors.New("backend 同级目录未找到 mumu 开头的导出文件")
	}
	target := strings.TrimSpace(filename)
	if target == "" {
		target = files[0].Name
	}
	// 严格白名单校验，防止路径穿越
	var matched string
	for _, f := range files {
		if f.Name == target {
			matched = f.Name
			break
		}
	}
	if matched == "" {
		return "", 0, 0, 0, fmt.Errorf("未找到允许导入的木木文件: %s", target)
	}
	data, err := os.ReadFile(filepath.Join(s.workspaceDir, matched))
	if err != nil {
		return matched, 0, 0, 0, err
	}
	total, inserted, skipped, err = s.ImportMumuBytes(matched, data)
	return matched, total, inserted, skipped, err
}

// ========== HTTP Handlers ==========

func (s *Service) handleRecords(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		all, err := s.ListAllRecords()
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		filters := buildFilterOptions(all)
		filtered := filterRecords(all, r)
		summary := buildSummary(filtered)
		util.WriteJSON(w, 200, map[string]any{
			"records":        filtered,
			"total_count":    len(all),
			"filtered_count": len(filtered),
			"summary":        summary,
			"filters":        filters,
			"mumu_files":     s.ListLocalMumuFiles(),
			"encrypted":      true,
		})

	case http.MethodPost:
		var req Record
		if err := util.DecodeJSON(r, &req); err != nil {
			util.WriteJSON(w, 400, map[string]any{"error": "invalid json: " + err.Error()})
			return
		}
		rec, err := s.CreateRecord(req)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		util.WriteJSON(w, 201, rec)

	default:
		util.WriteJSON(w, 405, map[string]any{"error": "method not allowed"})
	}
}

func (s *Service) handleRecordOne(w http.ResponseWriter, r *http.Request) {
	idStr := strings.TrimPrefix(r.URL.Path, "/api/aaa/records/")
	idStr = strings.TrimSuffix(idStr, "/")
	id, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil || id <= 0 {
		util.WriteJSON(w, 400, map[string]any{"error": "invalid record id"})
		return
	}

	switch r.Method {
	case http.MethodGet:
		rec, err := s.GetRecord(id)
		if err == sql.ErrNoRows {
			util.WriteJSON(w, 404, map[string]any{"error": "记录不存在"})
			return
		}
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		util.WriteJSON(w, 200, rec)

	case http.MethodPut:
		var req Record
		if err := util.DecodeJSON(r, &req); err != nil {
			util.WriteJSON(w, 400, map[string]any{"error": "invalid json: " + err.Error()})
			return
		}
		rec, err := s.UpdateRecord(id, req)
		if err == sql.ErrNoRows {
			util.WriteJSON(w, 404, map[string]any{"error": "记录不存在"})
			return
		}
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		util.WriteJSON(w, 200, rec)

	case http.MethodDelete:
		err := s.DeleteRecord(id)
		if err == sql.ErrNoRows {
			util.WriteJSON(w, 404, map[string]any{"error": "记录不存在"})
			return
		}
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		util.WriteJSON(w, 200, map[string]any{"ok": true, "id": id})

	default:
		util.WriteJSON(w, 405, map[string]any{"error": "method not allowed"})
	}
}

func (s *Service) handleMediaUpload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		util.WriteJSON(w, 405, map[string]any{"error": "method not allowed"})
		return
	}
	// 支持单次最多 512MB（含视频上传），超过 32MB 内存自动落临时文件
	r.Body = http.MaxBytesReader(w, r.Body, 512<<20)
	if err := r.ParseMultipartForm(32 << 20); err != nil {
		util.WriteJSON(w, 400, map[string]any{"error": "解析上传表单失败: " + err.Error()})
		return
	}
	defer func() {
		if r.MultipartForm != nil {
			r.MultipartForm.RemoveAll()
		}
	}()

	headers := r.MultipartForm.File["file"]
	if len(headers) == 0 {
		headers = r.MultipartForm.File["files"]
	}
	if len(headers) == 0 {
		util.WriteJSON(w, 400, map[string]any{"error": "未收到上传文件"})
		return
	}

	uploaded := make([]MediaRef, 0, len(headers))
	for _, fh := range headers {
		f, err := fh.Open()
		if err != nil {
			util.WriteJSON(w, 400, map[string]any{"error": "打开文件失败: " + err.Error()})
			return
		}
		ref, saveErr := s.SaveEncryptedMedia(fh.Filename, fh.Header.Get("Content-Type"), f)
		f.Close()
		if saveErr != nil {
			util.WriteJSON(w, 400, map[string]any{"error": saveErr.Error()})
			return
		}
		uploaded = append(uploaded, ref)
	}
	util.WriteJSON(w, 200, map[string]any{"items": uploaded})
}

func (s *Service) handleMediaOne(w http.ResponseWriter, r *http.Request) {
	mediaID := strings.TrimPrefix(r.URL.Path, "/api/aaa/media/")
	mediaID = strings.TrimSuffix(mediaID, "/")
	if mediaID == "" || strings.ContainsAny(mediaID, `/\..`) {
		util.WriteJSON(w, 400, map[string]any{"error": "invalid media id"})
		return
	}

	switch r.Method {
	case http.MethodGet, http.MethodHead:
		meta, err := s.getMediaMeta(mediaID)
		if err == sql.ErrNoRows {
			http.NotFound(w, r)
			return
		}
		if err != nil {
			http.Error(w, "decrypt metadata failed", 500)
			return
		}
		rs, err := s.vault.OpenDecryptedReader(s.vault.VaultFilePath(mediaID))
		if err != nil {
			if os.IsNotExist(err) {
				http.NotFound(w, r)
				return
			}
			http.Error(w, "open vault media failed", 500)
			return
		}
		defer rs.Close()

		if meta.Mime != "" {
			w.Header().Set("Content-Type", meta.Mime)
		}
		w.Header().Set("Cache-Control", "private, no-store, max-age=0")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Disposition", "inline")
		modTime := time.UnixMilli(meta.CreatedAt)
		if meta.CreatedAt <= 0 {
			modTime = time.Now()
		}
		http.ServeContent(w, r, meta.Name, modTime, rs)

	case http.MethodDelete:
		if err := s.DeleteMedia(mediaID); err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		util.WriteJSON(w, 200, map[string]any{"ok": true, "id": mediaID})

	default:
		util.WriteJSON(w, 405, map[string]any{"error": "method not allowed"})
	}
}

func (s *Service) handleMumuFiles(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		util.WriteJSON(w, 405, map[string]any{"error": "method not allowed"})
		return
	}
	util.WriteJSON(w, 200, map[string]any{
		"dir":   s.workspaceDir,
		"files": s.ListLocalMumuFiles(),
	})
}

func (s *Service) handleImportMumuLocal(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		util.WriteJSON(w, 405, map[string]any{"error": "method not allowed"})
		return
	}
	var req struct {
		File string `json:"file"`
	}
	_ = util.DecodeJSON(r, &req)
	file, total, inserted, skipped, err := s.ImportLocalMumuFile(req.File)
	if err != nil {
		util.WriteJSON(w, 400, map[string]any{"error": err.Error()})
		return
	}
	util.WriteJSON(w, 200, map[string]any{
		"ok":       true,
		"file":     file,
		"total":    total,
		"inserted": inserted,
		"skipped":  skipped,
	})
}

func (s *Service) handleImportMumuUpload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		util.WriteJSON(w, 405, map[string]any{"error": "method not allowed"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 32<<20)
	if err := r.ParseMultipartForm(16 << 20); err != nil {
		util.WriteJSON(w, 400, map[string]any{"error": "解析上传文件失败: " + err.Error()})
		return
	}
	f, fh, err := r.FormFile("file")
	if err != nil {
		util.WriteJSON(w, 400, map[string]any{"error": "请先选择木木导出的 .xlsx 或 .csv 文件"})
		return
	}
	defer f.Close()
	data, err := io.ReadAll(f)
	if err != nil {
		util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
		return
	}
	total, inserted, skipped, err := s.ImportMumuBytes(fh.Filename, data)
	if err != nil {
		util.WriteJSON(w, 400, map[string]any{"error": err.Error()})
		return
	}
	util.WriteJSON(w, 200, map[string]any{
		"ok":       true,
		"file":     fh.Filename,
		"total":    total,
		"inserted": inserted,
		"skipped":  skipped,
	})
}

func (s *Service) handleExport(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		util.WriteJSON(w, 405, map[string]any{"error": "method not allowed"})
		return
	}
	records, err := s.ListAllRecords()
	if err != nil {
		util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
		return
	}
	payload := map[string]any{
		"schema":      "homeserver.aaa.v1",
		"exported_at": time.Now().Format(time.RFC3339),
		"count":       len(records),
		"records":     records,
	}
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="aaa_backup_%s.json"`, time.Now().Format("20060102_150405")))
	util.WriteJSON(w, 200, payload)
}

// ========== 筛选与统计 ==========

func filterRecords(all []Record, r *http.Request) []Record {
	q := r.URL.Query()
	year := strings.TrimSpace(q.Get("year"))
	typ := strings.TrimSpace(q.Get("type"))
	cat := strings.TrimSpace(q.Get("category"))
	subCat := strings.TrimSpace(q.Get("sub_category"))
	tag := strings.TrimSpace(strings.TrimLeft(q.Get("tag"), "#"))
	kw := strings.ToLower(strings.TrimSpace(q.Get("q")))
	hasMedia := strings.TrimSpace(q.Get("has_media")) == "1"

	if year == "" && typ == "" && cat == "" && subCat == "" && tag == "" && kw == "" && !hasMedia {
		return all
	}
	out := make([]Record, 0, len(all))
	for _, rec := range all {
		if year != "" && !strings.HasPrefix(rec.Time, year) {
			continue
		}
		if typ != "" && rec.Type != typ {
			continue
		}
		if cat != "" && rec.Category != cat {
			continue
		}
		if subCat != "" && rec.SubCategory != subCat {
			continue
		}
		if tag != "" {
			found := false
			for _, t := range rec.Tags {
				if t == tag {
					found = true
					break
				}
			}
			if !found {
				continue
			}
		}
		if hasMedia && len(rec.Media) == 0 {
			continue
		}
		if kw != "" {
			hay := strings.ToLower(strings.Join([]string{
				rec.Time, rec.Type, rec.Category, rec.SubCategory,
				rec.Note, rec.Ledger, rec.AccountOut, rec.AccountIn,
				rec.Member, strings.Join(rec.Tags, " "),
			}, " "))
			if !strings.Contains(hay, kw) {
				continue
			}
		}
		out = append(out, rec)
	}
	return out
}

func buildFilterOptions(all []Record) FilterOptions {
	yearSet := map[string]bool{}
	catSet := map[string]bool{}
	subSet := map[string]bool{}
	tagSet := map[string]bool{}
	for _, r := range all {
		if len(r.Time) >= 4 {
			yearSet[r.Time[:4]] = true
		}
		if r.Category != "" {
			catSet[r.Category] = true
		}
		if r.SubCategory != "" {
			subSet[r.SubCategory] = true
		}
		for _, t := range r.Tags {
			if t != "" {
				tagSet[t] = true
			}
		}
	}
	keys := func(m map[string]bool, desc bool) []string {
		arr := make([]string, 0, len(m))
		for k := range m {
			arr = append(arr, k)
		}
		sort.Slice(arr, func(i, j int) bool {
			if desc {
				return arr[i] > arr[j]
			}
			return arr[i] < arr[j]
		})
		return arr
	}
	return FilterOptions{
		Years:         keys(yearSet, true),
		Categories:    keys(catSet, false),
		SubCategories: keys(subSet, false),
		Tags:          keys(tagSet, false),
	}
}

func buildSummary(records []Record) Summary {
	sum := Summary{
		TotalCount: len(records),
	}
	yearMap := map[string]*StatBucket{}
	catMap := map[string]*StatBucket{}
	tagMap := map[string]*StatBucket{}

	addBucket := func(m map[string]*StatBucket, key, typ string, amt float64) {
		if key == "" {
			key = "未分类"
		}
		b, ok := m[key]
		if !ok {
			b = &StatBucket{Key: key}
			m[key] = b
		}
		b.Count++
		if typ == "收入" {
			b.Income = round2(b.Income + amt)
		} else {
			b.Expense = round2(b.Expense + amt)
		}
	}

	for _, r := range records {
		if r.Type == "收入" {
			sum.IncomeCount++
			sum.TotalIncome = round2(sum.TotalIncome + r.Amount)
		} else {
			sum.ExpenseCount++
			sum.TotalExpense = round2(sum.TotalExpense + r.Amount)
		}
		sum.TotalDisc = round2(sum.TotalDisc + r.Discount)
		sum.MediaCount += len(r.Media)

		y := "未知"
		if len(r.Time) >= 4 {
			y = r.Time[:4]
		}
		addBucket(yearMap, y, r.Type, r.Amount)

		catKey := r.Category
		if r.SubCategory != "" {
			if catKey != "" {
				catKey = catKey + " / " + r.SubCategory
			} else {
				catKey = r.SubCategory
			}
		}
		addBucket(catMap, catKey, r.Type, r.Amount)

		for _, t := range r.Tags {
			addBucket(tagMap, t, r.Type, r.Amount)
		}
	}
	sum.NetExpense = round2(sum.TotalExpense - sum.TotalIncome)

	flatten := func(m map[string]*StatBucket, byKeyDesc bool) []StatBucket {
		arr := make([]StatBucket, 0, len(m))
		for _, v := range m {
			arr = append(arr, *v)
		}
		if byKeyDesc {
			sort.Slice(arr, func(i, j int) bool { return arr[i].Key > arr[j].Key })
		} else {
			sort.Slice(arr, func(i, j int) bool {
				if arr[i].Expense != arr[j].Expense {
					return arr[i].Expense > arr[j].Expense
				}
				return arr[i].Count > arr[j].Count
			})
		}
		return arr
	}

	sum.ByYear = flatten(yearMap, true)
	sum.ByCategory = flatten(catMap, false)
	sum.ByTag = flatten(tagMap, false)
	return sum
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}

type sliceReader struct {
	b []byte
	i int
}

func bytesReader(b []byte) io.Reader {
	return &sliceReader{b: b}
}

func (sr *sliceReader) Read(p []byte) (int, error) {
	if sr.i >= len(sr.b) {
		return 0, io.EOF
	}
	n := copy(p, sr.b[sr.i:])
	sr.i += n
	return n, nil
}

func detectMediaMime(filename, headerMime string, head []byte) string {
	ext := strings.ToLower(filepath.Ext(filename))
	switch ext {
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".png":
		return "image/png"
	case ".gif":
		return "image/gif"
	case ".webp":
		return "image/webp"
	case ".bmp":
		return "image/bmp"
	case ".avif":
		return "image/avif"
	case ".heic":
		return "image/heic"
	case ".mp4", ".m4v":
		return "video/mp4"
	case ".mov":
		return "video/quicktime"
	case ".webm":
		return "video/webm"
	case ".mkv":
		return "video/x-matroska"
	case ".avi":
		return "video/x-msvideo"
	case ".3gp":
		return "video/3gpp"
	}
	if m := strings.TrimSpace(strings.Split(headerMime, ";")[0]); m != "" && m != "application/octet-stream" {
		return m
	}
	if ext != "" {
		if m := mime.TypeByExtension(ext); m != "" {
			return strings.Split(m, ";")[0]
		}
	}
	if len(head) > 0 {
		return strings.Split(http.DetectContentType(head), ";")[0]
	}
	return "application/octet-stream"
}

func classifyMediaKind(filename, mimeType string) string {
	m := strings.ToLower(mimeType)
	if strings.HasPrefix(m, "image/") {
		return "image"
	}
	if strings.HasPrefix(m, "video/") {
		return "video"
	}
	ext := strings.ToLower(filepath.Ext(filename))
	switch ext {
	case ".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".avif", ".heic":
		return "image"
	case ".mp4", ".m4v", ".mov", ".webm", ".mkv", ".avi", ".3gp":
		return "video"
	}
	return ""
}
