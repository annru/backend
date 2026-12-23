package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

var vpsSyncMu sync.Mutex

func registerVPSSyncRoutes(mux *http.ServeMux, cfg Config) {
	baseDir := resolveSyncBaseDir(cfg)

	mux.HandleFunc("/api/vpssync/info", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			writeSyncJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
			return
		}
		writeSyncJSON(w, http.StatusOK, readSyncInfo(baseDir))
	})

	mux.HandleFunc("/api/vpssync/check", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeSyncJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
			return
		}
		runVPSSyncAction(w, baseDir, 2*time.Minute, "status")
	})

	mux.HandleFunc("/api/vpssync/push", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeSyncJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
			return
		}
		args := []string{"push"}
		if r.URL.Query().Get("force") == "1" {
			args = append(args, "--force")
		}
		runVPSSyncAction(w, baseDir, 20*time.Minute, args...)
	})

	mux.HandleFunc("/api/vpssync/pull", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeSyncJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
			return
		}
		if runtime.GOOS != "windows" {
			writeSyncJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "网页端自动重启拉取目前仅支持 Windows"})
			return
		}
		force := r.URL.Query().Get("force") == "1"
		if err := launchDetachedPull(baseDir, force); err != nil {
			writeSyncJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		writeSyncJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"message": "正在停止服务、从 VPS 拉取并重启 HomeServer…",
		})
	})
}

func resolveSyncBaseDir(cfg Config) string {
	if cfg.ConfigPath != "" {
		return filepath.Dir(cfg.ConfigPath)
	}
	if cwd, err := os.Getwd(); err == nil {
		return cwd
	}
	if exe, err := os.Executable(); err == nil {
		return filepath.Dir(exe)
	}
	return "."
}

func writeSyncJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func readSyncInfo(baseDir string) map[string]any {
	res := map[string]any{
		"configured": false,
		"base_dir":   baseDir,
	}
	cfgBytes, err := os.ReadFile(filepath.Join(baseDir, "sync.json"))
	if err != nil {
		return res
	}
	var sc struct {
		Host        string   `json:"host"`
		Port        int      `json:"port"`
		User        string   `json:"user"`
		RemoteDir   string   `json:"remote_dir"`
		Exclude     []string `json:"exclude"`
		KeepBackups int      `json:"keep_backups"`
	}
	if err := json.Unmarshal(cfgBytes, &sc); err != nil {
		res["config_error"] = err.Error()
		return res
	}
	res["configured"] = true
	res["host"] = sc.Host
	res["port"] = sc.Port
	res["user"] = sc.User
	res["remote_dir"] = sc.RemoteDir
	res["exclude"] = sc.Exclude

	var st struct {
		LastGeneration int64  `json:"last_generation"`
		LastAction     string `json:"last_action"`
		LastAt         string `json:"last_at"`
	}
	if sb, err := os.ReadFile(filepath.Join(baseDir, ".vpssync", "state.json")); err == nil {
		if json.Unmarshal(sb, &st) == nil {
			res["last_generation"] = st.LastGeneration
			res["last_action"] = st.LastAction
			res["last_at"] = st.LastAt
		}
	}

	logPath := filepath.Join(baseDir, ".vpssync", "web_pull.log")
	if lb, err := os.ReadFile(logPath); err == nil {
		if info, err := os.Stat(logPath); err == nil {
			res["last_pull_log_at"] = info.ModTime().Format("2006-01-02 15:04:05")
		}
		res["last_pull_log"] = strings.TrimSpace(string(lb))
	}
	return res
}

func ensureVPSSyncExe(baseDir string) (string, error) {
	exeName := "vpssync.exe"
	if runtime.GOOS != "windows" {
		exeName = "vpssync"
	}
	exePath := filepath.Join(baseDir, exeName)
	if _, err := os.Stat(exePath); err == nil {
		return exePath, nil
	}
	if _, err := exec.LookPath("go"); err == nil {
		cmd := exec.Command("go", "build", "-o", exePath, "./cmd/vpssync")
		cmd.Dir = baseDir
		if out, berr := cmd.CombinedOutput(); berr != nil {
			return "", fmt.Errorf("编译 %s 失败: %v\n%s", exeName, berr, string(out))
		}
		return exePath, nil
	}
	return "", fmt.Errorf("找不到 %s，请先在项目目录运行一次 sync_push.bat 或编译它", exePath)
}

func runVPSSyncAction(w http.ResponseWriter, baseDir string, timeout time.Duration, args ...string) {
	if !vpsSyncMu.TryLock() {
		writeSyncJSON(w, http.StatusConflict, map[string]any{"ok": false, "error": "已有同步任务正在运行，请稍候"})
		return
	}
	defer vpsSyncMu.Unlock()

	if _, err := os.Stat(filepath.Join(baseDir, "sync.json")); err != nil {
		writeSyncJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "尚未配置 sync.json，请先在电脑终端运行 .\\vpssync.exe setup"})
		return
	}
	exePath, err := ensureVPSSyncExe(baseDir)
	if err != nil {
		writeSyncJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, exePath, args...)
	cmd.Dir = baseDir
	cmd.Stdin = strings.NewReader("")
	out, err := cmd.CombinedOutput()
	output := strings.TrimSpace(string(out))

	if err != nil {
		writeSyncJSON(w, http.StatusOK, map[string]any{
			"ok":     false,
			"error":  err.Error(),
			"output": output,
		})
		return
	}
	writeSyncJSON(w, http.StatusOK, map[string]any{
		"ok":     true,
		"output": output,
		"info":   readSyncInfo(baseDir),
	})
}

func launchDetachedPull(baseDir string, force bool) error {
	if !vpsSyncMu.TryLock() {
		return fmt.Errorf("已有同步任务正在运行，请稍候")
	}
	defer vpsSyncMu.Unlock()

	if _, err := os.Stat(filepath.Join(baseDir, "sync.json")); err != nil {
		return fmt.Errorf("尚未配置 sync.json，请先在电脑终端运行 .\\vpssync.exe setup")
	}
	exePath, err := ensureVPSSyncExe(baseDir)
	if err != nil {
		return err
	}
	workDir := filepath.Join(baseDir, ".vpssync")
	if err := os.MkdirAll(workDir, 0o755); err != nil {
		return err
	}

	forceArg := ""
	if force {
		forceArg = " --force"
	}
	logFile := filepath.Join(workDir, "web_pull.log")
	scriptPath := filepath.Join(workDir, "web_pull.bat")
	hsExe := filepath.Join(baseDir, "homeserver.exe")

	// 先等 1 秒让 HTTP 响应发回浏览器，再杀进程 -> 拉取 -> 重启 homeserver.exe
	script := fmt.Sprintf("@echo off\r\n"+
		"chcp 65001 >nul\r\n"+
		"cd /d \"%s\"\r\n"+
		"timeout /t 1 /nobreak >nul\r\n"+
		"taskkill /F /IM homeserver.exe >nul 2>&1\r\n"+
		"timeout /t 2 /nobreak >nul\r\n"+
		"\"%s\" pull%s > \"%s\" 2>&1\r\n"+
		"start \"HomeServer\" \"%s\"\r\n",
		baseDir, exePath, forceArg, logFile, hsExe)

	if err := os.WriteFile(scriptPath, []byte(script), 0o644); err != nil {
		return err
	}

	cmd := exec.Command("cmd", "/c", "start", "/min", "HomeServer Sync Pull", "cmd", "/c", scriptPath)
	cmd.Dir = baseDir
	return cmd.Start()
}
