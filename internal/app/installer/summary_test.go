package installer

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPrintBoxWrapsLongLines(t *testing.T) {
	var buf bytes.Buffer
	opts := Options{Stdout: &buf}
	printBox(opts, "安装完成", []string{
		"服务方式    未安装 systemd（--no-service），手动运行 /usr/local/bin/carp serve 并且这是一段特别长的说明文字",
	})
	out := buf.String()
	if !strings.Contains(out, "安装完成") {
		t.Fatalf("missing title: %q", out)
	}
	for _, line := range strings.Split(out, "\n") {
		if w := displayWidth(line); w > 80 {
			t.Fatalf("line too wide (%d): %q", w, line)
		}
	}
}

func TestConfiguredPort(t *testing.T) {
	dir := t.TempDir()
	if got := ConfiguredPort(dir); got != "50011" {
		t.Fatalf("missing env: got %q", got)
	}
	if err := os.MkdirAll(filepath.Join(dir, "conf"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "conf", "carp.env"), []byte("CARP_ADDR=127.0.0.1:18080\nCARP_DATA_DIR=/tmp\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := ConfiguredPort(dir); got != "18080" {
		t.Fatalf("configured env: got %q", got)
	}
}

func TestLayoutUsesInstallDirectory(t *testing.T) {
	opts := Defaults()
	opts.normalize()
	wantData := filepath.Join("/opt/carp", "date")
	if opts.DataDir != wantData {
		t.Fatalf("default data dir = %q, want %s", opts.DataDir, wantData)
	}
	wantEnv := filepath.Join("/opt/carp/conf", "carp.env")
	if opts.envPath() != wantEnv {
		t.Fatalf("env path = %q, want %s", opts.envPath(), wantEnv)
	}
	wantUnit := filepath.Join("/opt/carp/conf", "carp.service")
	if opts.unitPath() != wantUnit {
		t.Fatalf("unit path = %q, want %s", opts.unitPath(), wantUnit)
	}
	unit := GenUnit(opts.Prefix, opts.User, opts.Port, opts.DataDir)
	for _, want := range []string{
		"EnvironmentFile=/opt/carp/conf/carp.env",
		"ExecStart=/opt/carp/carp serve -conf /opt/carp/conf",
		"Environment=CARP_CONF_DIR=/opt/carp/conf",
		"Environment=TMPDIR=/opt/carp/conf/tmp",
	} {
		if !strings.Contains(unit, want) {
			t.Errorf("unit missing %q:\n%s", want, unit)
		}
	}
	if strings.Contains(unit, "PrivateTmp=true") {
		t.Error("PrivateTmp=true puts runtime files outside the installation directory")
	}
}

func TestWrapLine(t *testing.T) {
	line := "局域网 IP   192.168.1.20（默认仅本机监听；局域网/公网请配 nginx 反代）"
	parts := wrapLine(line, 40)
	if len(parts) < 2 {
		t.Fatalf("expected wrapping, got %q", parts)
	}
	for _, p := range parts {
		if w := displayWidth(p); w > 40 {
			t.Fatalf("chunk too wide (%d): %q", w, p)
		}
	}
	if strings.Join(parts, "") != line {
		t.Fatalf("wrap lost characters: %q", parts)
	}
}
