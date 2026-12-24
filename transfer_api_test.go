package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSanitizeTransferFilename(t *testing.T) {
	cases := []struct {
		in      string
		want    string
		wantErr bool
	}{
		{"报销单 2026.xlsx", "报销单 2026.xlsx", false},
		{`C:\Users\me\Desktop\demo.zip`, "demo.zip", false},
		{"../../etc/passwd", "passwd", false},
		{".env", "_env", false},
		{"..hidden.txt", "_hidden.txt", false},
		{"   ", "", true},
		{"..", "", true},
		{".", "", true},
		{"foo\x00bar\n.txt", "foobar.txt", false},
	}
	for _, tc := range cases {
		got, err := sanitizeTransferFilename(tc.in)
		if tc.wantErr {
			if err == nil {
				t.Fatalf("sanitize(%q): expected error, got %q", tc.in, got)
			}
			continue
		}
		if err != nil {
			t.Fatalf("sanitize(%q): unexpected error: %v", tc.in, err)
		}
		if got != tc.want {
			t.Fatalf("sanitize(%q): got %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestValidateExistingTransferFilename(t *testing.T) {
	bad := []string{"", ".", "..", ".meta", "../a", "a/b", `a\b`, "a\nb", "a\x00b"}
	for _, b := range bad {
		if err := validateExistingTransferFilename(b); err == nil {
			t.Fatalf("expected error for %q", b)
		}
	}
	good := []string{"report.pdf", "公司 资料 (1).tar.gz", "test'quote.txt"}
	for _, g := range good {
		if err := validateExistingTransferFilename(g); err != nil {
			t.Fatalf("unexpected error for %q: %v", g, err)
		}
	}
}

func TestSplitStemExt(t *testing.T) {
	stem, ext := splitStemExt("backup.tar.gz")
	if stem != "backup" || ext != ".tar.gz" {
		t.Fatalf("got (%q, %q)", stem, ext)
	}
	stem, ext = splitStemExt("report.xlsx")
	if stem != "report" || ext != ".xlsx" {
		t.Fatalf("got (%q, %q)", stem, ext)
	}
	stem, ext = splitStemExt("README")
	if stem != "README" || ext != "" {
		t.Fatalf("got (%q, %q)", stem, ext)
	}
}

func TestParseRemoteTransferList(t *testing.T) {
	raw := []byte(
		"===DF===\n" +
			"/dev/vda1 41943040 10485760 31457280 25% /\n" +
			"===FILES===\n" +
			"1024 1700000100\t报告.xlsx\t{\"uploader\":\"OFFICE-PC\",\"note\":\"财务表格\"}\x00" +
			"2048 1700000200\tphoto 1.png\t\x00" +
			"99 1700000300\t.hidden\t\x00",
	)
	files, disk, err := parseRemoteTransferList(raw)
	if err != nil {
		t.Fatalf("parse error: %v", err)
	}
	if disk == nil || disk.AvailBytes != 31457280*1024 {
		t.Fatalf("unexpected disk: %+v", disk)
	}
	if len(files) != 2 {
		t.Fatalf("expected 2 files, got %d: %+v", len(files), files)
	}
	// Sorted by mtime desc
	if files[0].Name != "photo 1.png" || files[0].Size != 2048 {
		t.Fatalf("unexpected first file: %+v", files[0])
	}
	if files[1].Name != "报告.xlsx" || files[1].Uploader != "OFFICE-PC" || files[1].Note != "财务表格" {
		t.Fatalf("unexpected second file: %+v", files[1])
	}
}

func TestLoadTransferSSHConfigIsolation(t *testing.T) {
	dir := t.TempDir()
	// 故意将 transfer_dir 配成和 remote_dir 一样，验证会被强制隔离
	cfgJSON := `{"host":"1.2.3.4","port":22,"user":"root","identity_file":"/tmp/key","remote_dir":"homeserver-sync","transfer_dir":"homeserver-sync"}`
	if err := os.WriteFile(filepath.Join(dir, "sync.json"), []byte(cfgJSON), 0o644); err != nil {
		t.Fatal(err)
	}
	sc, err := loadTransferSSHConfig(dir)
	if err != nil {
		t.Fatalf("load config failed: %v", err)
	}
	if sc.TransferDir == sc.RemoteDir {
		t.Fatalf("transfer dir must be isolated from sync remote_dir, both are %q", sc.TransferDir)
	}
}
