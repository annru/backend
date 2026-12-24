//go:build windows

package wechat

import (
	"strings"
	"syscall"
	"unsafe"
)

var (
	user32                  = syscall.NewLazyDLL("user32.dll")
	procEnumWindows         = user32.NewProc("EnumWindows")
	procIsWindowVisible     = user32.NewProc("IsWindowVisible")
	procGetWindowTextW      = user32.NewProc("GetWindowTextW")
	procGetClassNameW       = user32.NewProc("GetClassNameW")
	procGetForegroundWindow = user32.NewProc("GetForegroundWindow")
	procFlashWindowEx       = user32.NewProc("FlashWindowEx")
)

const (
	flashwAll        = 0x00000003
	flashwTimerNoFg  = 0x0000000C
)

type flashWInfo struct {
	cbSize    uint32
	hwnd      uintptr
	dwFlags   uint32
	uCount    uint32
	dwTimeout uint32
}

// flashBrowserTaskbarWindow 闪烁包含「人生系统」的浏览器任务栏图标（若在后台标签则回退到 Chrome/Edge 窗口）。
func flashBrowserTaskbarWindow() bool {
	fg, _, _ := procGetForegroundWindow.Call()

	var exact []uintptr
	var browsers []uintptr

	cb := syscall.NewCallback(func(hwnd, lparam uintptr) uintptr {
		vis, _, _ := procIsWindowVisible.Call(hwnd)
		if vis == 0 {
			return 1
		}
		var titleBuf [256]uint16
		n, _, _ := procGetWindowTextW.Call(hwnd, uintptr(unsafe.Pointer(&titleBuf[0])), uintptr(len(titleBuf)))
		if n == 0 {
			return 1
		}
		title := syscall.UTF16ToString(titleBuf[:n])
		if strings.Contains(title, "人生系统") {
			exact = append(exact, hwnd)
			return 1
		}
		var clsBuf [64]uint16
		cn, _, _ := procGetClassNameW.Call(hwnd, uintptr(unsafe.Pointer(&clsBuf[0])), uintptr(len(clsBuf)))
		if cn > 0 && syscall.UTF16ToString(clsBuf[:cn]) == "Chrome_WidgetWin_1" {
			browsers = append(browsers, hwnd)
		}
		return 1
	})
	_, _, _ = procEnumWindows.Call(cb, 0)

	targets := exact
	if len(targets) == 0 {
		targets = browsers
	}

	flashed := false
	for _, hwnd := range targets {
		if hwnd == fg {
			continue
		}
		info := flashWInfo{
			cbSize:  uint32(unsafe.Sizeof(flashWInfo{})),
			hwnd:    hwnd,
			dwFlags: flashwAll | flashwTimerNoFg,
			uCount:  5,
		}
		_, _, _ = procFlashWindowEx.Call(uintptr(unsafe.Pointer(&info)))
		flashed = true
	}
	return flashed
}
