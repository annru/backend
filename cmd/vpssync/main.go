// vpssync：通过 VPS（SSH）在两台电脑之间增量同步 storage 数据。
//
//	vpssync setup             首次配置：生成专用 SSH 密钥并装到 VPS（只需输一次 root 密码）
//	vpssync push [--dry-run]  离开电脑前：上传本机变化（数据库用 VACUUM INTO 安全快照）
//	vpssync pull [--dry-run]  到另一台电脑：拉取 VPS 上的新版本（被覆盖的本地文件自动备份）
//	vpssync status            查看两边版本情况
//
// 设计要点：
//   - 只用系统自带的 ssh.exe + VPS 上的 tar，不需要 rsync / rclone。
//   - VPS 上 <remote_dir>/manifest.json 记录每个文件的 sha256 和「版本号」generation，
//     本机 .vpssync/state.json 记录上次同步到的版本号，用来防止两台电脑互相覆盖。
//   - 不同步删除操作（只增改，不删），更安全。
package main

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

// ───────────────────────── 配置 / 状态 ─────────────────────────

type SyncConfig struct {
	Host         string   `json:"host"`
	Port         int      `json:"port"`
	User         string   `json:"user"`
	IdentityFile string   `json:"identity_file"`
	RemoteDir    string   `json:"remote_dir"`   // VPS 上的目录（相对路径 = 相对 SSH 用户的 home）
	StorageRoot  string   `json:"storage_root"` // 留空 = 读 config.json 的 storage_root，再不行用 storage
	Exclude      []string `json:"exclude"`      // 以 / 结尾表示目录；含 / 的按相对路径匹配，否则按文件/目录名匹配
	KeepBackups  int      `json:"keep_backups"` // 本地 / VPS 各保留多少份备份
}

var defaultExcludes = []string{
	"tennislog/videos/",    // 网球视频（GB 级，不走 VPS）
	"snapshots/",           // 各模块历史同步快照
	"temp_backup_*.zip",    // 饮食临时备份压缩包
	"models/",              // 模型文件
	".thumbs/",             // 缩略图缓存（可重建）
	"*_work/",              // analysis_work / highlights_work / smartcut_work 临时目录
	"aaa/.vault.key",       // 加密账单的密钥：绝不和密文一起放到 VPS，请用 U 盘手动拷一次
	"*-wal", "*-shm", "*-journal",
	"*.tmp", "Thumbs.db", "desktop.ini",
	".vpssync/",
}

type Entry struct {
	Size  int64  `json:"size"`
	MTime int64  `json:"mtime"`
	Sha   string `json:"sha256"`
}

type Manifest struct {
	Generation int64            `json:"generation"`
	PushedBy   string           `json:"pushed_by"`
	PushedAt   string           `json:"pushed_at"`
	Files      map[string]Entry `json:"files"`
}

type State struct {
	LastGeneration int64  `json:"last_generation"`
	LastAction     string `json:"last_action"`
	LastAt         string `json:"last_at"`
}

type app struct {
	base    string // backend 目录
	root    string // storage 根目录
	workDir string // base/.vpssync
	cfg     SyncConfig
}

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	cmd := os.Args[1]
	fset := flag.NewFlagSet(cmd, flag.ExitOnError)
	force := fset.Bool("force", false, "跳过版本保护（谨慎使用）")
	dry := fset.Bool("dry-run", false, "只列出会传哪些文件，不真正传输")
	_ = fset.Parse(os.Args[2:])

	base := findBaseDir()
	var err error
	switch cmd {
	case "setup":
		err = runSetup(base)
	case "push", "pull", "status":
		var a *app
		a, err = newApp(base)
		if err == nil {
			switch cmd {
			case "push":
				err = a.push(*force, *dry)
			case "pull":
				err = a.pull(*force, *dry)
			case "status":
				err = a.status()
			}
		}
	default:
		usage()
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "\n❌", err)
		os.Exit(1)
	}
}

func usage() {
	fmt.Println(`用法:
  vpssync setup              首次配置（生成密钥、装到 VPS、写 sync.json）
  vpssync push [--dry-run]   上传本机变化到 VPS
  vpssync pull [--dry-run]   从 VPS 拉取新版本（需先关闭 homeserver.exe）
  vpssync status             查看同步状态
  --force                    跳过版本保护`)
}

func findBaseDir() string {
	cwd, _ := os.Getwd()
	for _, marker := range []string{"sync.json", "storage", "config.json"} {
		if _, err := os.Stat(filepath.Join(cwd, marker)); err == nil {
			return cwd
		}
	}
	if exe, err := os.Executable(); err == nil {
		return filepath.Dir(exe)
	}
	return cwd
}

func expandHome(p string) string {
	if strings.HasPrefix(p, "~") {
		home, _ := os.UserHomeDir()
		return filepath.Join(home, strings.TrimLeft(p[1:], `/\`))
	}
	return p
}

func newApp(base string) (*app, error) {
	raw, err := os.ReadFile(filepath.Join(base, "sync.json"))
	if err != nil {
		return nil, fmt.Errorf("找不到 %s，请先运行 vpssync setup", filepath.Join(base, "sync.json"))
	}
	var cfg SyncConfig
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return nil, fmt.Errorf("sync.json 格式错误: %v", err)
	}
	if cfg.Port == 0 {
		cfg.Port = 22
	}
	if cfg.User == "" {
		cfg.User = "root"
	}
	if cfg.RemoteDir == "" {
		cfg.RemoteDir = "homeserver-sync"
	}
	if cfg.KeepBackups <= 0 {
		cfg.KeepBackups = 10
	}
	if cfg.Exclude == nil {
		cfg.Exclude = defaultExcludes
	}
	cfg.IdentityFile = expandHome(cfg.IdentityFile)
	if cfg.Host == "" || cfg.IdentityFile == "" {
		return nil, errors.New("sync.json 缺少 host / identity_file，请重新运行 vpssync setup")
	}

	root := cfg.StorageRoot
	if root == "" {
		var hc struct {
			StorageRoot string `json:"storage_root"`
		}
		if b, err := os.ReadFile(filepath.Join(base, "config.json")); err == nil {
			_ = json.Unmarshal(b, &hc)
		}
		root = hc.StorageRoot
	}
	if root == "" {
		root = "storage"
	}
	if !filepath.IsAbs(root) {
		root = filepath.Join(base, root)
	}
	if _, err := os.Stat(root); err != nil {
		return nil, fmt.Errorf("storage 目录不存在: %s", root)
	}
	a := &app{base: base, root: root, workDir: filepath.Join(base, ".vpssync"), cfg: cfg}
	return a, os.MkdirAll(a.workDir, 0o755)
}

func (a *app) loadState() State {
	var st State
	if b, err := os.ReadFile(filepath.Join(a.workDir, "state.json")); err == nil {
		_ = json.Unmarshal(b, &st)
	}
	return st
}

func (a *app) saveState(st State, action string) error {
	st.LastAction = action
	st.LastAt = time.Now().Format("2006-01-02 15:04:05")
	b, _ := json.MarshalIndent(st, "", "  ")
	return os.WriteFile(filepath.Join(a.workDir, "state.json"), b, 0o644)
}

// ───────────────────────── SSH ─────────────────────────

func shq(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

func (a *app) sshArgs() []string {
	return []string{
		"-T", "-p", strconv.Itoa(a.cfg.Port), "-i", a.cfg.IdentityFile,
		"-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes",
		"-o", "StrictHostKeyChecking=accept-new",
		"-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=15",
		a.cfg.User + "@" + a.cfg.Host,
	}
}

func (a *app) ssh(remoteCmd string, stdin io.Reader, stdout io.Writer) error {
	cmd := exec.Command("ssh", append(a.sshArgs(), remoteCmd)...)
	if stdin == nil {
		// Windows 版 ssh 遇到 NUL 设备作 stdin 会报 GetConsoleMode failed 并卡住，改用空管道
		stdin = strings.NewReader("")
	}
	cmd.Stdin = stdin
	cmd.Stdout = stdout
	var stderr bytes.Buffer
	cmd.Stderr = io.MultiWriter(os.Stderr, &stderr)
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("SSH 命令失败: %v %s", err, strings.TrimSpace(stderr.String()))
	}
	return nil
}

func (a *app) remoteDir() string { return shq(a.cfg.RemoteDir) }

func (a *app) fetchManifest() (*Manifest, error) {
	var out bytes.Buffer
	if err := a.ssh(fmt.Sprintf(`cat %s/manifest.json 2>/dev/null || true`, a.remoteDir()), nil, &out); err != nil {
		return nil, err
	}
	m := &Manifest{Files: map[string]Entry{}}
	if strings.TrimSpace(out.String()) == "" {
		return m, nil
	}
	if err := json.Unmarshal(out.Bytes(), m); err != nil {
		return nil, fmt.Errorf("VPS 上的 manifest.json 损坏: %v", err)
	}
	if m.Files == nil {
		m.Files = map[string]Entry{}
	}
	return m, nil
}

// ───────────────────────── 本地扫描 / 哈希 ─────────────────────────

func excluded(pats []string, rel string, isDir bool) bool {
	base := path.Base(rel)
	for _, p := range pats {
		dirOnly := strings.HasSuffix(p, "/")
		p = strings.TrimSuffix(p, "/")
		if dirOnly && !isDir {
			continue
		}
		target := base
		if strings.Contains(p, "/") {
			target = rel
		}
		if ok, _ := path.Match(p, target); ok {
			return true
		}
	}
	return false
}

// excludedPath 判断一个文件相对路径是否被排除（包括它的任一上级目录被排除）。
func excludedPath(pats []string, rel string) bool {
	parts := strings.Split(rel, "/")
	for i := 1; i < len(parts); i++ {
		if excluded(pats, strings.Join(parts[:i], "/"), true) {
			return true
		}
	}
	return excluded(pats, rel, false)
}

func (a *app) scanLocal() ([]string, error) {
	var out []string
	err := filepath.WalkDir(a.root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if p == a.root {
			return nil
		}
		rel, _ := filepath.Rel(a.root, p)
		rel = filepath.ToSlash(rel)
		if d.IsDir() {
			if excluded(a.cfg.Exclude, rel, true) {
				return filepath.SkipDir
			}
			return nil
		}
		if !d.Type().IsRegular() || excluded(a.cfg.Exclude, rel, false) {
			return nil
		}
		out = append(out, rel)
		return nil
	})
	sort.Strings(out)
	return out, err
}

func sha256File(p string) (string, error) {
	f, err := os.Open(p)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

type hashCache struct {
	file string
	m    map[string]Entry
}

func (a *app) openCache() *hashCache {
	c := &hashCache{file: filepath.Join(a.workDir, "hashcache.json"), m: map[string]Entry{}}
	if b, err := os.ReadFile(c.file); err == nil {
		_ = json.Unmarshal(b, &c.m)
	}
	return c
}

func (c *hashCache) entry(abs string) (Entry, error) {
	info, err := os.Stat(abs)
	if err != nil {
		return Entry{}, err
	}
	mt := info.ModTime().UnixNano()
	if e, ok := c.m[abs]; ok && e.Size == info.Size() && e.MTime == mt {
		return e, nil
	}
	sum, err := sha256File(abs)
	if err != nil {
		return Entry{}, err
	}
	e := Entry{Size: info.Size(), MTime: mt, Sha: sum}
	c.m[abs] = e
	return e, nil
}

func (c *hashCache) save() {
	b, _ := json.Marshal(c.m)
	_ = os.WriteFile(c.file, b, 0o644)
}

func isDB(rel string) bool { return strings.HasSuffix(strings.ToLower(rel), ".db") }

// snapshotDB 用 VACUUM INTO 生成一致性快照，homeserver 运行中也安全。
func snapshotDB(src, dst string) error {
	_ = os.Remove(dst)
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	dsn := "file:///" + filepath.ToSlash(src) + "?mode=ro&_pragma=busy_timeout(15000)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return err
	}
	defer db.Close()
	_, err = db.Exec("VACUUM INTO '" + strings.ReplaceAll(dst, "'", "''") + "'")
	return err
}

func human(n int64) string {
	switch {
	case n >= 1<<30:
		return fmt.Sprintf("%.2f GB", float64(n)/(1<<30))
	case n >= 1<<20:
		return fmt.Sprintf("%.1f MB", float64(n)/(1<<20))
	case n >= 1<<10:
		return fmt.Sprintf("%.1f KB", float64(n)/(1<<10))
	}
	return fmt.Sprintf("%d B", n)
}

func printList(arrow string, rels []string, entries map[string]Entry) int64 {
	var total int64
	for i, rel := range rels {
		total += entries[rel].Size
		if i < 40 {
			fmt.Printf("   %s %s (%s)\n", arrow, rel, human(entries[rel].Size))
		}
	}
	if len(rels) > 40 {
		fmt.Printf("   … 以及另外 %d 个文件\n", len(rels)-40)
	}
	fmt.Printf("   共 %d 个文件，%s\n", len(rels), human(total))
	return total
}

// ───────────────────────── push ─────────────────────────

type pushItem struct {
	rel string
	src string // 实际读取的文件（数据库为快照）
	e   Entry
}

func (a *app) buildLocal() ([]pushItem, func(), error) {
	files, err := a.scanLocal()
	if err != nil {
		return nil, nil, err
	}
	snapDir := filepath.Join(a.workDir, "snap")
	_ = os.RemoveAll(snapDir)
	cleanup := func() { _ = os.RemoveAll(snapDir) }
	cache := a.openCache()
	defer cache.save()

	items := make([]pushItem, 0, len(files))
	for _, rel := range files {
		abs := filepath.Join(a.root, filepath.FromSlash(rel))
		src := abs
		if isDB(rel) {
			if info, err := os.Stat(abs); err == nil && info.Size() > 0 {
				dst := filepath.Join(snapDir, filepath.FromSlash(rel))
				if err := snapshotDB(abs, dst); err != nil {
					fmt.Printf("   ⚠️  %s 快照失败（%v），改为直接读取原文件\n", rel, err)
				} else {
					src = dst
				}
			}
			info, err := os.Stat(src)
			if err != nil {
				cleanup()
				return nil, nil, err
			}
			sum, err := sha256File(src)
			if err != nil {
				cleanup()
				return nil, nil, err
			}
			orig, _ := os.Stat(abs)
			mt := info.ModTime().Unix()
			if orig != nil {
				mt = orig.ModTime().Unix()
			}
			items = append(items, pushItem{rel, src, Entry{Size: info.Size(), MTime: mt, Sha: sum}})
			continue
		}
		e, err := cache.entry(abs)
		if err != nil {
			cleanup()
			return nil, nil, err
		}
		items = append(items, pushItem{rel, src, Entry{Size: e.Size, MTime: e.MTime / 1e9, Sha: e.Sha}})
	}
	return items, cleanup, nil
}

func (a *app) push(force, dry bool) error {
	st := a.loadState()
	fmt.Printf("🔗 连接 %s@%s:%d …\n", a.cfg.User, a.cfg.Host, a.cfg.Port)
	remote, err := a.fetchManifest()
	if err != nil {
		return err
	}
	if remote.Generation > st.LastGeneration && !force {
		return fmt.Errorf("VPS 上有更新的数据（第 %d 版，%s 于 %s 上传），本机上次同步的是第 %d 版。\n"+
			"   为避免覆盖另一台电脑的修改，请先运行 pull；确认要用本机数据强制覆盖请加 --force",
			remote.Generation, remote.PushedBy, remote.PushedAt, st.LastGeneration)
	}

	fmt.Println("🔍 扫描本地文件并生成数据库安全快照 …")
	items, cleanup, err := a.buildLocal()
	if err != nil {
		return err
	}
	defer cleanup()

	var changed []pushItem
	entries := map[string]Entry{}
	var rels []string
	for _, it := range items {
		if r, ok := remote.Files[it.rel]; !ok || r.Sha != it.e.Sha {
			changed = append(changed, it)
			entries[it.rel] = it.e
			rels = append(rels, it.rel)
		}
	}
	if len(changed) == 0 {
		fmt.Println("✅ 没有需要上传的变化，VPS 已是最新")
		if !dry && remote.Generation > st.LastGeneration {
			st.LastGeneration = remote.Generation
			return a.saveState(st, "push")
		}
		return nil
	}
	fmt.Println("📤 需要上传:")
	total := printList("↑", rels, entries)
	if dry {
		fmt.Println("（--dry-run，未实际上传）")
		return nil
	}

	ts := time.Now().Format("20060102-150405")
	remoteCmd := fmt.Sprintf(`set -e; D=%s; mkdir -p "$D/storage" "$D/backups"
if [ -n "$(find "$D/storage" -name '*.db' -print -quit)" ]; then
  B="$D/backups/%s"; mkdir -p "$B"; (cd "$D/storage" && find . -name '*.db' -exec cp --parents {} "$B/" \;)
  ls -1dt "$D"/backups/*/ 2>/dev/null | tail -n +%d | xargs -r rm -rf
fi
tar -xzf - -C "$D/storage" --no-same-owner`, a.remoteDir(), ts, a.cfg.KeepBackups+1)

	pr, pw := io.Pipe()
	go func() { pw.CloseWithError(writeTarGz(pw, changed, total)) }()
	start := time.Now()
	if err := a.ssh(remoteCmd, pr, os.Stdout); err != nil {
		return err
	}
	fmt.Printf("\r   上传完成，用时 %s                    \n", time.Since(start).Round(time.Second))

	host, _ := os.Hostname()
	newM := Manifest{
		Generation: remote.Generation + 1,
		PushedBy:   host,
		PushedAt:   time.Now().Format("2006-01-02 15:04:05"),
		Files:      map[string]Entry{},
	}
	for k, v := range remote.Files {
		newM.Files[k] = v
	}
	for _, it := range items {
		newM.Files[it.rel] = it.e
	}
	mb, _ := json.MarshalIndent(newM, "", " ")
	if err := a.ssh(fmt.Sprintf(`set -e; D=%s; cat > "$D/manifest.json.tmp"; mv "$D/manifest.json.tmp" "$D/manifest.json"`, a.remoteDir()),
		bytes.NewReader(mb), nil); err != nil {
		return err
	}
	st.LastGeneration = newM.Generation
	if err := a.saveState(st, "push"); err != nil {
		return err
	}
	fmt.Printf("✅ 上传成功，VPS 现在是第 %d 版\n", newM.Generation)
	return nil
}

type progressReader struct {
	r           io.Reader
	done, total int64
	last        time.Time
}

func (p *progressReader) Read(b []byte) (int, error) {
	n, err := p.r.Read(b)
	p.done += int64(n)
	if time.Since(p.last) > 500*time.Millisecond && p.total > 0 {
		p.last = time.Now()
		fmt.Printf("\r   进度 %5.1f%%  %s / %s", float64(p.done)*100/float64(p.total), human(p.done), human(p.total))
	}
	return n, err
}

func writeTarGz(w io.Writer, items []pushItem, total int64) error {
	gz, _ := gzip.NewWriterLevel(w, gzip.BestSpeed)
	tw := tar.NewWriter(gz)
	prog := &progressReader{total: total}
	for _, it := range items {
		f, err := os.Open(it.src)
		if err != nil {
			return err
		}
		info, err := f.Stat()
		if err != nil {
			f.Close()
			return err
		}
		hdr := &tar.Header{
			Typeflag: tar.TypeReg,
			Name:     it.rel,
			Size:     info.Size(),
			Mode:     0o644,
			ModTime:  time.Unix(it.e.MTime, 0),
			Format:   tar.FormatPAX,
		}
		if err := tw.WriteHeader(hdr); err != nil {
			f.Close()
			return err
		}
		prog.r = f
		_, err = io.CopyN(tw, prog, info.Size())
		f.Close()
		if err != nil {
			return fmt.Errorf("打包 %s 失败: %v", it.rel, err)
		}
	}
	if err := tw.Close(); err != nil {
		return err
	}
	return gz.Close()
}

// ───────────────────────── pull ─────────────────────────

func homeserverRunning() bool {
	out, err := exec.Command("tasklist", "/FI", "IMAGENAME eq homeserver.exe", "/NH").Output()
	return err == nil && bytes.Contains(bytes.ToLower(out), []byte("homeserver.exe"))
}

func moveFile(src, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	if err := os.Rename(src, dst); err == nil {
		return nil
	}
	// 跨盘时回退为复制 + 删除
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	out, err := os.Create(dst)
	if err != nil {
		in.Close()
		return err
	}
	_, err = io.Copy(out, in)
	in.Close()
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	if info, e := os.Stat(src); e == nil {
		_ = os.Chtimes(dst, info.ModTime(), info.ModTime())
	}
	return os.Remove(src)
}

func pruneDirs(dir string, keep int) {
	ents, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	var names []string
	for _, e := range ents {
		if e.IsDir() {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names) // 名称是时间戳，字典序 = 时间序
	for i := 0; i < len(names)-keep; i++ {
		_ = os.RemoveAll(filepath.Join(dir, names[i]))
	}
}

func (a *app) pull(force, dry bool) error {
	st := a.loadState()
	fmt.Printf("🔗 连接 %s@%s:%d …\n", a.cfg.User, a.cfg.Host, a.cfg.Port)
	remote, err := a.fetchManifest()
	if err != nil {
		return err
	}
	if len(remote.Files) == 0 {
		return errors.New("VPS 上还没有同步数据，请先在另一台电脑上运行 push")
	}
	fmt.Printf("ℹ️  VPS 第 %d 版（%s 于 %s 上传），本机上次同步第 %d 版\n",
		remote.Generation, remote.PushedBy, remote.PushedAt, st.LastGeneration)
	if remote.Generation <= st.LastGeneration && !force {
		fmt.Println("✅ VPS 没有比本机更新的版本，无需拉取（本机若有新改动请用 push 上传）")
		return nil
	}
	if !dry && homeserverRunning() {
		return errors.New("homeserver.exe 正在运行，拉取会替换数据库文件，请先关闭它（sync_pull.bat 会自动处理）")
	}

	cache := a.openCache()
	var need []string
	for rel, e := range remote.Files {
		if excludedPath(a.cfg.Exclude, rel) {
			continue
		}
		abs := filepath.Join(a.root, filepath.FromSlash(rel))
		if le, err := cache.entry(abs); err == nil && le.Sha == e.Sha {
			continue
		}
		need = append(need, rel)
	}
	cache.save()
	sort.Strings(need)

	if len(need) == 0 {
		fmt.Println("✅ 本地文件与 VPS 一致")
		if !dry {
			st.LastGeneration = remote.Generation
			return a.saveState(st, "pull")
		}
		return nil
	}
	fmt.Println("📥 需要下载:")
	total := printList("↓", need, remote.Files)
	if dry {
		fmt.Println("（--dry-run，未实际下载）")
		return nil
	}

	incoming := filepath.Join(a.workDir, "incoming")
	_ = os.RemoveAll(incoming)
	if err := os.MkdirAll(incoming, 0o755); err != nil {
		return err
	}
	defer os.RemoveAll(incoming)

	list := strings.Join(need, "\x00") + "\x00"
	pr, pw := io.Pipe()
	go func() {
		pw.CloseWithError(a.ssh(fmt.Sprintf(`set -e; cd %s/storage; tar -czf - --null -T -`, a.remoteDir()),
			strings.NewReader(list), pw))
	}()
	start := time.Now()
	if err := extractTarGz(&progressReader{r: pr, total: total}, incoming); err != nil {
		pr.CloseWithError(err)
		return err
	}
	fmt.Printf("\r   下载完成，用时 %s                    \n", time.Since(start).Round(time.Second))

	// 全部校验通过后才动本地文件
	for _, rel := range need {
		p := filepath.Join(incoming, filepath.FromSlash(rel))
		sum, err := sha256File(p)
		if err != nil {
			return fmt.Errorf("下载结果缺少 %s: %v", rel, err)
		}
		if sum != remote.Files[rel].Sha {
			return fmt.Errorf("%s 校验失败（VPS 上的文件可能被改动过），已中止，本地数据未改变", rel)
		}
	}

	ts := time.Now().Format("20060102-150405")
	backupRoot := filepath.Join(a.workDir, "backups")
	backup := filepath.Join(backupRoot, ts)
	backed := 0
	for _, rel := range need {
		target := filepath.Join(a.root, filepath.FromSlash(rel))
		bdst := filepath.Join(backup, filepath.FromSlash(rel))
		if _, err := os.Stat(target); err == nil {
			if err := moveFile(target, bdst); err != nil {
				return fmt.Errorf("备份 %s 失败: %v", rel, err)
			}
			backed++
		}
		if isDB(rel) {
			for _, suf := range []string{"-wal", "-shm", "-journal"} {
				if _, err := os.Stat(target + suf); err == nil {
					_ = moveFile(target+suf, bdst+suf)
				}
			}
		}
		if err := moveFile(filepath.Join(incoming, filepath.FromSlash(rel)), target); err != nil {
			return fmt.Errorf("写入 %s 失败: %v（原文件在 %s）", rel, err, backup)
		}
	}
	pruneDirs(backupRoot, a.cfg.KeepBackups)

	st.LastGeneration = remote.Generation
	if err := a.saveState(st, "pull"); err != nil {
		return err
	}
	fmt.Printf("✅ 拉取成功，本机已更新到第 %d 版\n", remote.Generation)
	if backed > 0 {
		fmt.Printf("   被覆盖的 %d 个旧文件已备份到 %s\n", backed, backup)
	}
	return nil
}

func extractTarGz(r io.Reader, dest string) error {
	gz, err := gzip.NewReader(r)
	if err != nil {
		return fmt.Errorf("读取 VPS 数据失败: %v", err)
	}
	tr := tar.NewReader(gz)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return fmt.Errorf("解包失败: %v", err)
		}
		if hdr.Typeflag != tar.TypeReg {
			continue
		}
		name := path.Clean(strings.TrimPrefix(hdr.Name, "./"))
		if name == "." || name == ".." || strings.HasPrefix(name, "../") || path.IsAbs(name) || strings.Contains(name, ":") {
			return fmt.Errorf("拒绝可疑路径: %q", hdr.Name)
		}
		dst := filepath.Join(dest, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			return err
		}
		f, err := os.Create(dst)
		if err != nil {
			return err
		}
		_, err = io.Copy(f, tr)
		if cerr := f.Close(); err == nil {
			err = cerr
		}
		if err != nil {
			return err
		}
		_ = os.Chtimes(dst, hdr.ModTime, hdr.ModTime)
	}
}

// ───────────────────────── status ─────────────────────────

func (a *app) status() error {
	st := a.loadState()
	remote, err := a.fetchManifest()
	if err != nil {
		return err
	}
	fmt.Printf("VPS:  第 %d 版  上传者 %s  时间 %s  文件数 %d\n", remote.Generation, orDash(remote.PushedBy), orDash(remote.PushedAt), len(remote.Files))
	fmt.Printf("本机: 上次同步到第 %d 版（%s %s）\n", st.LastGeneration, orDash(st.LastAction), orDash(st.LastAt))
	if remote.Generation > st.LastGeneration {
		fmt.Println("👉 VPS 有更新的数据，建议先 pull")
		return nil
	}
	fmt.Println("\n检查本机待上传的变化：")
	return a.push(false, true)
}

func orDash(s string) string {
	if s == "" {
		return "-"
	}
	return s
}

// ───────────────────────── setup ─────────────────────────

func runSetup(base string) error {
	in := bufio.NewReader(os.Stdin)
	ask := func(q, def string) string {
		if def != "" {
			fmt.Printf("%s [%s]: ", q, def)
		} else {
			fmt.Printf("%s: ", q)
		}
		line, _ := in.ReadString('\n')
		line = strings.TrimSpace(line)
		if line == "" {
			return def
		}
		return line
	}

	var old SyncConfig
	if b, err := os.ReadFile(filepath.Join(base, "sync.json")); err == nil {
		_ = json.Unmarshal(b, &old)
	}
	defPort := "22"
	if old.Port != 0 {
		defPort = strconv.Itoa(old.Port)
	}
	defUser := "root"
	if old.User != "" {
		defUser = old.User
	}
	defDir := "homeserver-sync"
	if old.RemoteDir != "" {
		defDir = old.RemoteDir
	}

	fmt.Println("=== VPS 同步首次配置（密码不会被保存）===")
	host := ask("VPS 的 IP 或域名", old.Host)
	if host == "" {
		return errors.New("必须填写 VPS 地址")
	}
	port, err := strconv.Atoi(ask("SSH 端口", defPort))
	if err != nil {
		return errors.New("端口必须是数字")
	}
	user := ask("SSH 用户名", defUser)
	rdir := ask("VPS 上存放同步数据的目录", defDir)

	home, _ := os.UserHomeDir()
	key := filepath.Join(home, ".ssh", "homeserver_sync_ed25519")
	if _, err := os.Stat(key); err != nil {
		_ = os.MkdirAll(filepath.Dir(key), 0o700)
		hn, _ := os.Hostname()
		fmt.Println("🔑 生成专用 SSH 密钥:", key)
		c := exec.Command("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "homeserver-sync@"+hn, "-f", key)
		c.Stdout, c.Stderr = os.Stdout, os.Stderr
		if err := c.Run(); err != nil {
			return fmt.Errorf("ssh-keygen 失败: %v", err)
		}
	} else {
		fmt.Println("🔑 使用已有密钥:", key)
	}
	pub, err := os.ReadFile(key + ".pub")
	if err != nil {
		return err
	}
	pubKey := strings.TrimSpace(string(pub))

	cfg := SyncConfig{Host: host, Port: port, User: user, IdentityFile: key, RemoteDir: rdir,
		StorageRoot: old.StorageRoot, Exclude: old.Exclude, KeepBackups: old.KeepBackups}
	if cfg.Exclude == nil {
		cfg.Exclude = defaultExcludes
	}
	if cfg.KeepBackups == 0 {
		cfg.KeepBackups = 10
	}
	a := &app{base: base, cfg: cfg}

	if err := a.ssh("echo ok", nil, io.Discard); err != nil {
		fmt.Println("\n📮 把公钥安装到 VPS —— 下面会提示输入一次 VPS 的 SSH 密码（输入时不显示字符，输完回车）")
		install := fmt.Sprintf(`umask 077; mkdir -p ~/.ssh; touch ~/.ssh/authorized_keys; k=%s; grep -qxF "$k" ~/.ssh/authorized_keys || echo "$k" >> ~/.ssh/authorized_keys; echo 公钥已安装`, shq(pubKey))
		c := exec.Command("ssh", "-p", strconv.Itoa(port), "-o", "StrictHostKeyChecking=accept-new", user+"@"+host, install)
		c.Stdin, c.Stdout, c.Stderr = os.Stdin, os.Stdout, os.Stderr
		if err := c.Run(); err != nil {
			return fmt.Errorf("安装公钥失败: %v", err)
		}
		if err := a.ssh("echo ok", nil, io.Discard); err != nil {
			return errors.New("公钥已安装但免密登录仍失败，请检查 VPS 的 sshd 是否允许 PubkeyAuthentication")
		}
	}
	fmt.Println("✅ 免密 SSH 连接正常")

	var tv bytes.Buffer
	if err := a.ssh(fmt.Sprintf(`tar --version | head -1; mkdir -p %s/storage`, shq(rdir)), nil, &tv); err != nil {
		return err
	}
	fmt.Println("✅ VPS 环境:", strings.TrimSpace(tv.String()))

	b, _ := json.MarshalIndent(cfg, "", "  ")
	if err := os.WriteFile(filepath.Join(base, "sync.json"), b, 0o644); err != nil {
		return err
	}
	fmt.Println("✅ 配置已写入", filepath.Join(base, "sync.json"))
	fmt.Println("\n下一步：在数据最全的那台电脑上运行 sync_push.bat；另一台电脑运行 sync_pull.bat")
	return nil
}
