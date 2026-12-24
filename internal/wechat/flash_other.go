//go:build !windows

package wechat

func flashBrowserTaskbarWindow() bool {
	return false
}
