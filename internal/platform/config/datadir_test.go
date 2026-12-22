package config

import (
	"os"
	"path/filepath"
	"testing"
)

// The user decided (2026-10-27) that the data directory is always a sibling
// "data" folder of the executable, independent of the current working
// directory. These tests pin that contract.
func TestDefaultDataDirIsNextToExecutable(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	if abs, err := filepath.Abs(exe); err == nil {
		exe = abs
	}
	want := filepath.Join(filepath.Dir(exe), "date")
	if got := DefaultDataDir(); got != want {
		t.Fatalf("DefaultDataDir() = %q, want %q", got, want)
	}
}

func TestLoadDefaultDataDirIgnoresWorkdir(t *testing.T) {
	t.Setenv("CARP_DATA_DIR", "")
	t.Setenv("CARP_ADDR", "")

	exe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	if abs, err := filepath.Abs(exe); err == nil {
		exe = abs
	}
	cwd, err := os.Getwd()
	if err != nil {
		t.Fatalf("Getwd: %v", err)
	}
	tmp := t.TempDir()
	if err := os.Chdir(tmp); err != nil {
		t.Fatalf("Chdir: %v", err)
	}
	t.Cleanup(func() { _ = os.Chdir(cwd) })

	cfg, err := Load(nil)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.DataDir != DefaultDataDir() {
		t.Fatalf("DataDir = %q, want executable-relative %q (cwd was %q)", cfg.DataDir, DefaultDataDir(), tmp)
	}
	if filepath.Base(cfg.DataDir) != "date" {
		t.Fatalf("DataDir = %q, want a directory named date", cfg.DataDir)
	}
	if cfg.ConfDir != filepath.Join(filepath.Dir(exe), "conf") {
		t.Fatalf("ConfDir = %q, want executable-relative conf", cfg.ConfDir)
	}
}

func TestLoadExplicitDataDirWins(t *testing.T) {
	t.Setenv("CARP_DATA_DIR", "")
	cfg, err := Load([]string{"-data", "/tmp/carp-explicit"})
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.DataDir != "/tmp/carp-explicit" {
		t.Fatalf("DataDir = %q, want explicit flag value", cfg.DataDir)
	}
}

func TestLoadExplicitConfDirWins(t *testing.T) {
	t.Setenv("CARP_CONF_DIR", "")
	cfg, err := Load([]string{"-conf", "/tmp/carp-conf", "-data", "/tmp/carp-date"})
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.ConfDir != "/tmp/carp-conf" {
		t.Fatalf("ConfDir = %q, want explicit flag value", cfg.ConfDir)
	}
	if cfg.LogDir() != filepath.Join("/tmp/carp-conf", "logs") {
		t.Fatalf("LogDir = %q, want conf/logs", cfg.LogDir())
	}
	if cfg.RunDir() != filepath.Join("/tmp/carp-conf", "run") {
		t.Fatalf("RunDir = %q, want conf/run", cfg.RunDir())
	}
	if cfg.TempDir() != filepath.Join("/tmp/carp-conf", "tmp") {
		t.Fatalf("TempDir = %q, want conf/tmp", cfg.TempDir())
	}
}

func TestPrepareProcessMovesTempIntoConf(t *testing.T) {
	conf := t.TempDir()
	cfg, err := Load([]string{"-conf", conf, "-data", filepath.Join(conf, "..", "date")})
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if err := cfg.PrepareProcess(); err != nil {
		t.Fatalf("PrepareProcess: %v", err)
	}
	want := filepath.Join(conf, "tmp")
	if info, err := os.Stat(want); err != nil || !info.IsDir() {
		t.Fatalf("temp directory %q not created: %v", want, err)
	}
	for _, key := range []string{"TMP", "TEMP", "TMPDIR"} {
		if got := os.Getenv(key); got != want {
			t.Fatalf("%s = %q, want %q", key, got, want)
		}
	}
}
