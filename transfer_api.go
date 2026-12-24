package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
)

const defaultTransferDir = "homeserver-transfer"

type transferSSHConfig struct {
	Host         string `json:"host"`
	Port         int    `json:"port"`
	User         string `json:"user"`
	IdentityFile string `json:"identity_file"`
	RemoteDir    string `json:"remote_dir"`
	TransferDir  string `json:"transfer_dir"`
}

type transferFileMeta struct {
	Uploader   string `json:"uploader,omitempty"`
	Note       string `json:"note,omitempty"`
	UploadedAt int64  `json:"uploaded_at,omitempty"`
}

type transferFileItem struct {
	Name     string `json:"name"`
	Size     int64  `json:"size"`
	ModTime  int64  `json:"mtime"`
	Uploader string `json:"uploader,omitempty"`
	Note     string `json:"note,omitempty"`
}

type transferDiskInfo struct {
	TotalBytes int64 `json:"total_bytes"`
	UsedBytes  int64 `json:"used_bytes"`
	AvailBytes int64 `json:"avail_bytes"`
}

func registerTransferRoutes(mux *http.ServeMux, cfg Config) {
	baseDir := resolveSyncBaseDir(cfg)

	// 列出 VPS 中转目录的文件 + 磁盘空间
	mux.HandleFunc("/api/transfer/list", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
			return
		}
		sc, err := loadTransferSSHConfig(baseDir)
		if err != nil {
			if os.IsNotExist(err) {
				writeJSON(w, http.StatusOK, map[string]any{
					"configured": false,
					"base_dir":   baseDir,
				})
				return
			}
			writeJSON(w, http.StatusBadRequest, map[string]any{
				"configured": false,
				"base_dir":   baseDir,
				"error":      err.Error(),
			})
			return
		}

		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()

		files, disk, err := listRemoteTransferFiles(ctx, sc)
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]any{
				"configured":   true,
				"host":         sc.Host,
				"port":         sc.Port,
				"user":         sc.User,
				"transfer_dir": sc.TransferDir,
				"sync_dir":     sc.RemoteDir,
				"error":        err.Error(),
			})
			return
		}

		var totalSize int64
		for _, f := range files {
			totalSize += f.Size
		}

		writeJSON(w, http.StatusOK, map[string]any{
			"configured":   true,
			"host":         sc.Host,
			"port":         sc.Port,
			"user":         sc.User,
			"transfer_dir": sc.TransferDir,
			"sync_dir":     sc.RemoteDir,
			"files":        files,
			"total_count":  len(files),
			"total_size":   totalSize,
			"disk":         disk,
		})
	})

	// 流式上传文件到 VPS 独立中转目录（支持原始请求体或 multipart/form-data）
	mux.HandleFunc("/api/transfer/upload", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
			return
		}
		sc, err := loadTransferSSHConfig(baseDir)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "尚未配置 sync.json，无法连接 VPS"})
			return
		}

		rawName := r.URL.Query().Get("name")
		note := strings.TrimSpace(r.URL.Query().Get("note"))
		if len([]rune(note)) > 200 {
			note = string([]rune(note)[:200])
		}
		overwrite := r.URL.Query().Get("overwrite") == "1"

		var bodyReader io.Reader = r.Body
		expectedSize := r.ContentLength

		// 兼容 multipart/form-data（如 curl -F 或表单提交）
		if strings.HasPrefix(strings.ToLower(r.Header.Get("Content-Type")), "multipart/form-data") {
			mr, err := r.MultipartReader()
			if err != nil {
				writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "解析上传请求失败: " + err.Error()})
				return
			}
			var found bool
			for {
				part, err := mr.NextPart()
				if err == io.EOF {
					break
				}
				if err != nil {
					writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "读取上传数据失败: " + err.Error()})
					return
				}
				if part.FormName() == "note" {
					b, _ := io.ReadAll(io.LimitReader(part, 1024))
					note = strings.TrimSpace(string(b))
					continue
				}
				if part.FileName() != "" {
					if rawName == "" {
						rawName = part.FileName()
					}
					bodyReader = part
					expectedSize = -1
					found = true
					break
				}
			}
			if !found {
				writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "未找到上传文件"})
				return
			}
		} else if szStr := r.URL.Query().Get("size"); szStr != "" {
			if sz, err := strconv.ParseInt(szStr, 10, 64); err == nil && sz >= 0 {
				expectedSize = sz
			}
		}

		safeName, err := sanitizeTransferFilename(rawName)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}

		hostname, _ := os.Hostname()
		meta := transferFileMeta{
			Uploader:   hostname,
			Note:       note,
			UploadedAt: time.Now().Unix(),
		}

		finalName, writtenSize, err := uploadRemoteTransferFile(r.Context(), sc, safeName, expectedSize, overwrite, meta, bodyReader)
		if err != nil {
			if r.Context().Err() != nil {
				writeJSON(w, 499, map[string]any{"ok": false, "error": "上传已取消"})
				return
			}
			writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error()})
			return
		}

		writeJSON(w, http.StatusOK, map[string]any{
			"ok":       true,
			"name":     finalName,
			"size":     writtenSize,
			"uploader": meta.Uploader,
			"note":     meta.Note,
		})
	})

	// 流式下载文件
	mux.HandleFunc("/api/transfer/download", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
			return
		}
		sc, err := loadTransferSSHConfig(baseDir)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "尚未配置 sync.json，无法连接 VPS"})
			return
		}
		name := r.URL.Query().Get("name")
		if err := validateExistingTransferFilename(name); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
			return
		}
		streamRemoteTransferFile(r.Context(), w, r, sc, name)
	})

	// 删除单个或多个文件
	mux.HandleFunc("/api/transfer/delete", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost && r.Method != http.MethodDelete {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
			return
		}
		sc, err := loadTransferSSHConfig(baseDir)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "尚未配置 sync.json，无法连接 VPS"})
			return
		}

		var names []string
		if q := r.URL.Query().Get("name"); q != "" {
			names = append(names, q)
		} else {
			var body struct {
				Name  string   `json:"name"`
				Names []string `json:"names"`
				All   bool     `json:"all"`
			}
			if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
				writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "请求参数错误"})
				return
			}
			if body.All {
				ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
				defer cancel()
				if err := clearRemoteTransferDir(ctx, sc); err != nil {
					writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error()})
					return
				}
				writeJSON(w, http.StatusOK, map[string]any{"ok": true, "cleared": true})
				return
			}
			if body.Name != "" {
				names = append(names, body.Name)
			}
			names = append(names, body.Names...)
		}

		if len(names) == 0 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "未指定要删除的文件"})
			return
		}
		for _, n := range names {
			if err := validateExistingTransferFilename(n); err != nil {
				writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
				return
			}
		}

		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		if err := deleteRemoteTransferFiles(ctx, sc, names); err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "deleted": len(names)})
	})
}

func loadTransferSSHConfig(baseDir string) (transferSSHConfig, error) {
	raw, err := os.ReadFile(filepath.Join(baseDir, "sync.json"))
	if err != nil {
		return transferSSHConfig{}, err
	}
	var sc transferSSHConfig
	if err := json.Unmarshal(raw, &sc); err != nil {
		return transferSSHConfig{}, fmt.Errorf("sync.json 格式错误: %v", err)
	}
	if sc.Port == 0 {
		sc.Port = 22
	}
	if sc.User == "" {
		sc.User = "root"
	}
	if sc.RemoteDir == "" {
		sc.RemoteDir = "homeserver-sync"
	}
	sc.TransferDir = strings.TrimSpace(sc.TransferDir)
	sc.TransferDir = strings.TrimPrefix(sc.TransferDir, "~/")
	if sc.TransferDir == "" {
		sc.TransferDir = defaultTransferDir
	}
	// 强约束：确保中转目录与日常同步目录完全隔离
	cleanSync := path.Clean(strings.TrimSuffix(sc.RemoteDir, "/"))
	cleanTrans := path.Clean(strings.TrimSuffix(sc.TransferDir, "/"))
	if cleanTrans == cleanSync || strings.HasPrefix(cleanTrans+"/", cleanSync+"/") || strings.HasPrefix(cleanSync+"/", cleanTrans+"/") {
		sc.TransferDir = defaultTransferDir
		if path.Clean(sc.TransferDir) == cleanSync {
			sc.TransferDir = cleanSync + "-transfer"
		}
	}
	sc.IdentityFile = expandTransferHome(sc.IdentityFile)
	if sc.Host == "" || sc.IdentityFile == "" {
		return transferSSHConfig{}, fmt.Errorf("sync.json 缺少 host 或 identity_file")
	}
	return sc, nil
}

func expandTransferHome(p string) string {
	if strings.HasPrefix(p, "~") {
		home, _ := os.UserHomeDir()
		return filepath.Join(home, strings.TrimLeft(p[1:], `/\`))
	}
	return p
}

func transferShq(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

func buildTransferSSHArgs(sc transferSSHConfig, remoteCmd string) []string {
	return []string{
		"-T",
		"-p", strconv.Itoa(sc.Port),
		"-i", sc.IdentityFile,
		"-o", "BatchMode=yes",
		"-o", "IdentitiesOnly=yes",
		"-o", "StrictHostKeyChecking=accept-new",
		"-o", "ConnectTimeout=15",
		"-o", "ServerAliveInterval=15",
		sc.User + "@" + sc.Host,
		remoteCmd,
	}
}

func runTransferSSH(ctx context.Context, sc transferSSHConfig, remoteCmd string, stdin io.Reader, stdout io.Writer) error {
	cmd := exec.CommandContext(ctx, "ssh", buildTransferSSHArgs(sc, remoteCmd)...)
	if stdin == nil {
		// Windows OpenSSH 遇到 nil(NUL) stdin 可能报 GetConsoleMode failed 并卡住
		stdin = strings.NewReader("")
	}
	cmd.Stdin = stdin
	cmd.Stdout = stdout
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg != "" {
			return fmt.Errorf("VPS SSH 执行失败: %s", msg)
		}
		return fmt.Errorf("VPS SSH 执行失败: %v", err)
	}
	return nil
}

// sanitizeTransferFilename 清洗上传文件名，禁止路径穿越、控制字符与隐藏文件前缀。
func sanitizeTransferFilename(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", fmt.Errorf("文件名不能为空")
	}
	// 同时兼容 Windows / Unix 路径分隔符，仅保留文件名本身
	raw = strings.ReplaceAll(raw, "\\", "/")
	name := path.Base(raw)
	name = strings.TrimSpace(name)

	var b strings.Builder
	for _, r := range name {
		if r == 0 || r == '/' || r == '\\' || unicode.IsControl(r) {
			continue
		}
		b.WriteRune(r)
	}
	name = strings.TrimSpace(b.String())
	if name == "" || name == "." || name == ".." {
		return "", fmt.Errorf("文件名不合法")
	}
	for strings.HasPrefix(name, ".") {
		name = "_" + strings.TrimLeft(name, ".")
	}
	if name == "_" {
		return "", fmt.Errorf("文件名不合法")
	}
	// 限制文件名最大长度（按字节 <= 200，保留扩展名）
	if len(name) > 200 {
		ext := path.Ext(name)
		if len(ext) > 32 {
			ext = ""
		}
		stem := strings.TrimSuffix(name, ext)
		maxStem := 200 - len(ext)
		if maxStem < 16 {
			maxStem = 16
		}
		for len(stem) > maxStem {
			runes := []rune(stem)
			stem = string(runes[:len(runes)-1])
		}
		name = stem + ext
	}
	return name, nil
}

func validateExistingTransferFilename(name string) error {
	if name == "" || name == "." || name == ".." {
		return fmt.Errorf("文件名不合法")
	}
	if strings.HasPrefix(name, ".") {
		return fmt.Errorf("不允许访问隐藏文件")
	}
	if strings.ContainsAny(name, "/\\\x00\r\n") {
		return fmt.Errorf("文件名包含非法字符")
	}
	return nil
}

func splitStemExt(name string) (string, string) {
	lower := strings.ToLower(name)
	for _, compound := range []string{".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst"} {
		if strings.HasSuffix(lower, compound) && len(name) > len(compound) {
			return name[:len(name)-len(compound)], name[len(name)-len(compound):]
		}
	}
	ext := path.Ext(name)
	if ext != "" && ext != name {
		return strings.TrimSuffix(name, ext), ext
	}
	return name, ""
}

func listRemoteTransferFiles(ctx context.Context, sc transferSSHConfig) ([]transferFileItem, *transferDiskInfo, error) {
	remoteScript := fmt.Sprintf(`d=%s
mkdir -p "$d"
printf '===DF===\n'
df -k -P "$d" 2>/dev/null | tail -n 1 || true
printf '===FILES===\n'
for f in "$d"/*; do
  [ -f "$f" ] || continue
  name="${f##*/}"
  sz_mt=$(stat -c '%%s %%Y' "$f" 2>/dev/null || stat -f '%%z %%m' "$f" 2>/dev/null || printf '0 0')
  meta=""
  if [ -f "$d/.meta/$name.json" ]; then
    meta=$(tr '\r\n\0' '   ' < "$d/.meta/$name.json" 2>/dev/null || true)
  fi
  printf '%%s\t%%s\t%%s\0' "$sz_mt" "$name" "$meta"
done
`, transferShq(sc.TransferDir))

	var out bytes.Buffer
	if err := runTransferSSH(ctx, sc, remoteScript, nil, &out); err != nil {
		return nil, nil, err
	}

	return parseRemoteTransferList(out.Bytes())
}

func parseRemoteTransferList(raw []byte) ([]transferFileItem, *transferDiskInfo, error) {
	const dfMarker = "===DF===\n"
	const filesMarker = "===FILES===\n"

	s := string(raw)
	dfIdx := strings.Index(s, dfMarker)
	filesIdx := strings.Index(s, filesMarker)
	if filesIdx < 0 {
		return nil, nil, fmt.Errorf("VPS 返回格式异常")
	}

	var disk *transferDiskInfo
	if dfIdx >= 0 && dfIdx < filesIdx {
		dfLine := strings.TrimSpace(s[dfIdx+len(dfMarker) : filesIdx])
		fields := strings.Fields(dfLine)
		// POSIX df -k -P: Filesystem 1024-blocks Used Available Capacity Mounted-on
		if len(fields) >= 4 {
			totalKB, err1 := strconv.ParseInt(fields[1], 10, 64)
			usedKB, err2 := strconv.ParseInt(fields[2], 10, 64)
			availKB, err3 := strconv.ParseInt(fields[3], 10, 64)
			if err1 == nil && err2 == nil && err3 == nil {
				disk = &transferDiskInfo{
					TotalBytes: totalKB * 1024,
					UsedBytes:  usedKB * 1024,
					AvailBytes: availKB * 1024,
				}
			}
		}
	}

	filesRaw := raw[filesIdx+len(filesMarker):]
	records := bytes.Split(filesRaw, []byte{0})
	files := make([]transferFileItem, 0, len(records))
	for _, rec := range records {
		if len(rec) == 0 {
			continue
		}
		parts := strings.SplitN(string(rec), "\t", 3)
		if len(parts) < 2 {
			continue
		}
		nums := strings.Fields(parts[0])
		if len(nums) < 2 {
			continue
		}
		size, _ := strconv.ParseInt(nums[0], 10, 64)
		mtime, _ := strconv.ParseInt(nums[1], 10, 64)
		name := parts[1]
		if name == "" || strings.HasPrefix(name, ".") {
			continue
		}
		item := transferFileItem{
			Name:    name,
			Size:    size,
			ModTime: mtime,
		}
		if len(parts) == 3 && strings.TrimSpace(parts[2]) != "" {
			var meta transferFileMeta
			if json.Unmarshal([]byte(parts[2]), &meta) == nil {
				item.Uploader = meta.Uploader
				item.Note = meta.Note
			}
		}
		files = append(files, item)
	}

	sort.Slice(files, func(i, j int) bool {
		if files[i].ModTime != files[j].ModTime {
			return files[i].ModTime > files[j].ModTime
		}
		return files[i].Name < files[j].Name
	})

	return files, disk, nil
}

func randomHex8() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func uploadRemoteTransferFile(
	ctx context.Context,
	sc transferSSHConfig,
	safeName string,
	expectedSize int64,
	overwrite bool,
	meta transferFileMeta,
	body io.Reader,
) (string, int64, error) {
	stem, ext := splitStemExt(safeName)
	metaBytes, _ := json.Marshal(meta)
	tmpToken := randomHex8()

	overwriteFlag := "0"
	if overwrite {
		overwriteFlag = "1"
	}

	// 流式写入临时隐藏文件 -> 校验字节数（防止中断产生残缺文件）-> 原子重命名（同名自动加序号避免覆盖）
	remoteScript := fmt.Sprintf(`set -e
d=%s
mkdir -p "$d" "$d/.meta"
tmp="$d/.uploading.%s.tmp"
trap 'rm -f "$tmp"' EXIT
cat > "$tmp"
actual=$(stat -c '%%s' "$tmp" 2>/dev/null || stat -f '%%z' "$tmp" 2>/dev/null || wc -c < "$tmp" | tr -d ' ')
expected=%d
if [ "$expected" -ge 0 ] && [ "$actual" -ne "$expected" ]; then
  echo "UPLOAD_INCOMPLETE:$actual/$expected" >&2
  exit 42
fi
stem=%s
ext=%s
final="${stem}${ext}"
if [ %s != "1" ] && [ -e "$d/$final" ]; then
  i=1
  while [ -e "$d/${stem} (${i})${ext}" ]; do
    i=$((i + 1))
  done
  final="${stem} (${i})${ext}"
fi
mv -f "$tmp" "$d/$final"
trap - EXIT
printf '%%s' %s > "$d/.meta/$final.json"
printf '%%s\t%%s' "$final" "$actual"
`, transferShq(sc.TransferDir), tmpToken, expectedSize, transferShq(stem), transferShq(ext), transferShq(overwriteFlag), transferShq(string(metaBytes)))

	var out bytes.Buffer
	if err := runTransferSSH(ctx, sc, remoteScript, body, &out); err != nil {
		return "", 0, err
	}
	parts := strings.SplitN(strings.TrimSpace(out.String()), "\t", 2)
	if len(parts) == 0 || parts[0] == "" {
		return safeName, expectedSize, nil
	}
	finalName := parts[0]
	var written int64
	if len(parts) == 2 {
		written, _ = strconv.ParseInt(parts[1], 10, 64)
	}
	return finalName, written, nil
}

func streamRemoteTransferFile(ctx context.Context, w http.ResponseWriter, r *http.Request, sc transferSSHConfig, name string) {
	remotePath := strings.TrimSuffix(sc.TransferDir, "/") + "/" + name
	var remoteScript string
	if r.Method == http.MethodHead {
		remoteScript = fmt.Sprintf(`f=%s
if [ ! -f "$f" ]; then printf 'ERR:NOTFOUND\n'; exit 0; fi
sz=$(stat -c '%%s' "$f" 2>/dev/null || stat -f '%%z' "$f" 2>/dev/null || wc -c < "$f" | tr -d ' ')
printf 'OK:%%s\n' "$sz"
`, transferShq(remotePath))
	} else {
		remoteScript = fmt.Sprintf(`f=%s
if [ ! -f "$f" ]; then printf 'ERR:NOTFOUND\n'; exit 0; fi
sz=$(stat -c '%%s' "$f" 2>/dev/null || stat -f '%%z' "$f" 2>/dev/null || wc -c < "$f" | tr -d ' ')
printf 'OK:%%s\n' "$sz"
cat "$f"
`, transferShq(remotePath))
	}

	cmd := exec.CommandContext(ctx, "ssh", buildTransferSSHArgs(sc, remoteScript)...)
	cmd.Stdin = strings.NewReader("")
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	if err := cmd.Start(); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": "启动 SSH 失败: " + err.Error()})
		return
	}

	br := bufio.NewReaderSize(stdout, 64*1024)
	headerLine, err := br.ReadString('\n')
	if err != nil {
		_ = cmd.Wait()
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": "从 VPS 读取文件失败: " + msg})
		return
	}
	headerLine = strings.TrimSpace(headerLine)
	if headerLine == "ERR:NOTFOUND" {
		_ = cmd.Wait()
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "文件不存在或已被删除"})
		return
	}
	if !strings.HasPrefix(headerLine, "OK:") {
		_ = cmd.Wait()
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": "VPS 返回异常响应: " + headerLine})
		return
	}

	sizeStr := strings.TrimSpace(strings.TrimPrefix(headerLine, "OK:"))
	if sz, err := strconv.ParseInt(sizeStr, 10, 64); err == nil && sz >= 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(sz, 10))
	}

	// RFC 5987 Content-Disposition，兼容中文与特殊字符文件名
	fallbackASCII := buildASCIIFilename(name)
	encodedName := url.PathEscape(name)
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"; filename*=UTF-8''%s`, fallbackASCII, encodedName))
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)

	if r.Method != http.MethodHead {
		_, _ = io.Copy(w, br)
	}
	_ = cmd.Wait()
}

func buildASCIIFilename(name string) string {
	var b strings.Builder
	for _, r := range name {
		if r >= 0x20 && r <= 0x7e && r != '"' && r != '\\' && r != ';' {
			b.WriteRune(r)
		} else {
			b.WriteByte('_')
		}
	}
	res := strings.TrimSpace(b.String())
	if res == "" {
		return "download"
	}
	return res
}

func deleteRemoteTransferFiles(ctx context.Context, sc transferSSHConfig, names []string) error {
	var sb strings.Builder
	sb.WriteString("set -e\nd=")
	sb.WriteString(transferShq(sc.TransferDir))
	sb.WriteString("\n")
	for _, n := range names {
		qn := transferShq(n)
		sb.WriteString(fmt.Sprintf("rm -f -- \"$d/\"%s \"$d/.meta/\"%s\".json\"\n", qn, qn))
	}
	return runTransferSSH(ctx, sc, sb.String(), nil, io.Discard)
}

func clearRemoteTransferDir(ctx context.Context, sc transferSSHConfig) error {
	remoteScript := fmt.Sprintf(`d=%s
mkdir -p "$d"
for f in "$d"/*; do
  [ -f "$f" ] || continue
  rm -f -- "$f"
done
rm -rf -- "$d/.meta"
`, transferShq(sc.TransferDir))
	return runTransferSSH(ctx, sc, remoteScript, nil, io.Discard)
}
