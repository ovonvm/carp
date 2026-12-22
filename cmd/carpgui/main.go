// Command carpgui is the small launcher that ships as Carp.exe in the Windows
// GUI package. It prepares the confined directory layout and starts the WPF
// panel (Carp.Gui.exe) with the .NET single-file extraction directory pointed
// at <exe>/conf, so the panel leaves no cache or temp files outside its own
// directory.
package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
)

func main() {
	exe, err := os.Executable()
	if err != nil {
		fail(err)
	}
	exe, err = filepath.Abs(exe)
	if err != nil {
		fail(err)
	}
	base := filepath.Dir(exe)
	conf := filepath.Join(base, "conf")
	tmp := filepath.Join(conf, "tmp")
	dotnetExtract := filepath.Join(conf, "dotnet")
	logs := filepath.Join(conf, "logs")
	for _, dir := range []string{conf, tmp, dotnetExtract, logs, filepath.Join(conf, "run")} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			fail(err)
		}
	}
	tempEnv := map[string]string{
		"TMP":                            tmp,
		"TEMP":                           tmp,
		"TMPDIR":                         tmp,
		"DOTNET_BUNDLE_EXTRACT_BASE_DIR": dotnetExtract,
		"CARP_CONF_DIR":                  conf,
		"CARP_LOG_DIR":                   logs,
	}
	for key, value := range tempEnv {
		if err := os.Setenv(key, value); err != nil {
			fail(err)
		}
	}
	gui := filepath.Join(base, "Carp.Gui.exe")
	if _, err := os.Stat(gui); err != nil {
		fail(fmt.Errorf("Carp.Gui.exe not found next to Carp.exe: %w", err))
	}
	cmd := exec.Command(gui, os.Args[1:]...)
	cmd.Dir = base
	cmd.Stdin = os.Stdin
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if err := cmd.Run(); err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			os.Exit(exitErr.ExitCode())
		}
		fail(err)
	}
}

func fail(err error) {
	// Built with -H=windowsgui there is no console; keep a short breadcrumb in
	// conf next to the application without writing outside the program folder.
	if exe, exErr := os.Executable(); exErr == nil {
		conf := filepath.Join(filepath.Dir(exe), "conf")
		_ = os.MkdirAll(conf, 0o755)
		_ = os.WriteFile(filepath.Join(conf, "launcher-error.log"), []byte(err.Error()+"\n"), 0o600)
	}
	fmt.Fprintln(os.Stderr, "carp:", err)
	os.Exit(1)
}
