// Package config holds runtime configuration for the carp binary.
//
// M0 deliberately keeps configuration to flags plus CARP_* environment
// variables: no config file format is frozen yet (see docs/07-known-issues.md).
// M1 adds the low/high memory profile, an optional loopback-only pprof
// listener and an explicit cookie Secure policy (see docs/09-m1-plan.md §3).
package config

import (
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Profile names. low targets a 512 MB machine; high is for 4 GB+ hosts.
const (
	ProfileLow  = "low"
	ProfileHigh = "high"

	// WorkerInternal runs the worker loop inside `serve` (default, single
	// process); WorkerExternal is a separate `carp worker` process.
	WorkerInternal = "internal"
	WorkerExternal = "external"
)

// CookieSecurePolicy decides whether auth cookies carry the Secure flag.
// auto follows the request TLS state; always is required behind a TLS
// terminating reverse proxy; never is for plain HTTP development.
const (
	CookieSecureAuto   = "auto"
	CookieSecureAlways = "always"
	CookieSecureNever  = "never"
)

// Config is the resolved runtime configuration.
type Config struct {
	// Addr is the HTTP listen address, e.g. "127.0.0.1:50011".
	Addr string
	// DataDir holds the database, object storage and bootstrap material.
	DataDir string
	// ConfDir holds runtime configuration, logs, pid files and temporary
	// files. It is kept separate from the user's data and the program.
	ConfDir string
	// AllowOrigins lists extra browser origins allowed to send mutating
	// requests. The dev Vite server (http://127.0.0.1:5173) needs one entry;
	// in production same-origin requests are always accepted.
	AllowOrigins []string
	// LogLevel is one of debug|info|warn|error.
	LogLevel string
	// Profile is low|high and selects the memory budget.
	Profile string
	// PProf is an optional loopback listen address for net/http/pprof.
	PProf string
	// CookieSecure is auto|always|never and drives the Secure cookie flag.
	CookieSecure string
	// WorkerMode is internal|external. internal (default) runs the worker loop
	// inside `serve`; external leaves it to a separate `carp worker` process.
	WorkerMode string
	// AllowPrivateDownloads permits offline downloads from private/loopback
	// addresses (unsafe; only for trusted LAN sources and acceptance tests).
	AllowPrivateDownloads bool
	// TrustedProxies lists peer IPs or CIDRs whose X-Real-IP header is
	// trusted. Loopback peers are trusted by default for the bundled nginx
	// deployment; additional reverse proxies must be listed explicitly.
	TrustedProxies []string
	// QBURL is the qBittorrent WebUI base URL (for example
	// "http://127.0.0.1:8080"). An empty value disables qBittorrent offline
	// downloads.
	QBURL string
	// QBUsername is the qBittorrent WebUI user. Credentials live in memory
	// only and are never persisted or logged.
	QBUsername string
	// QBPassword is the qBittorrent WebUI password.
	QBPassword string
	// GUIControl keeps `serve` resident and listens on stdin for START/STOP
	// commands instead of binding the HTTP port immediately. The Windows
	// control panel uses it to make start/stop instant.
	GUIControl bool
}

// Budget is the concrete memory/IO envelope derived from Profile. It is the
// single place where low/high numbers live so docs and tests can assert them.
type Budget struct {
	Profile             string
	DBMaxConns          int
	DBCacheKiB          int
	GOGC                int
	MemLimitBytes       int64
	UploadConcurrency   int
	DownloadConcurrency int
	CopyBufferBytes     int
}

// Budget returns the preset for the configured profile.
func (c Config) Budget() Budget {
	if c.Profile == ProfileHigh {
		return Budget{
			Profile:             ProfileHigh,
			DBMaxConns:          8,
			DBCacheKiB:          65536,
			GOGC:                100,
			MemLimitBytes:       3 << 30, // 3 GiB
			UploadConcurrency:   8,
			DownloadConcurrency: 4,
			CopyBufferBytes:     64 << 10,
		}
	}
	return Budget{
		Profile:             ProfileLow,
		DBMaxConns:          2,
		DBCacheKiB:          8192,
		GOGC:                50,
		MemLimitBytes:       280 << 20, // 280 MiB
		UploadConcurrency:   2,
		DownloadConcurrency: 2,
		CopyBufferBytes:     64 << 10,
	}
}

type stringList []string

func (l *stringList) String() string { return strings.Join(*l, ",") }

func (l *stringList) Set(v string) error {
	for _, p := range strings.Split(v, ",") {
		p = strings.TrimSpace(p)
		if p != "" {
			*l = append(*l, p)
		}
	}
	return nil
}

// DefaultDataDir returns <executable dir>/date. Data always sits next to the
// binary, not in the current working directory or in an operating-system
// profile directory, so a systemd unit or a double-clicked exe resolves the
// same files every time.
func DefaultDataDir() string {
	return filepath.Join(executableDir(), "date")
}

// DefaultConfDir returns <executable dir>/conf. Configuration, logs, pid
// files and temporary files live together in this directory.
func DefaultConfDir() string {
	return filepath.Join(executableDir(), "conf")
}

func executableDir() string {
	exe, err := os.Executable()
	if err != nil {
		return "."
	}
	if abs, err := filepath.Abs(exe); err == nil {
		exe = abs
	}
	return filepath.Dir(exe)
}

// Load resolves configuration from environment defaults and then flags.
// args must not include the program name or the subcommand.
func Load(args []string) (Config, error) {
	c := Config{
		Addr:                  envOr("CARP_ADDR", "127.0.0.1:50011"),
		DataDir:               envOr("CARP_DATA_DIR", DefaultDataDir()),
		ConfDir:               envOr("CARP_CONF_DIR", DefaultConfDir()),
		LogLevel:              envOr("CARP_LOG_LEVEL", "info"),
		Profile:               envOr("CARP_PROFILE", ProfileLow),
		PProf:                 envOr("CARP_PPROF", ""),
		CookieSecure:          envOr("CARP_COOKIE_SECURE", CookieSecureAuto),
		WorkerMode:            envOr("CARP_WORKER", WorkerInternal),
		AllowPrivateDownloads: envBool("CARP_ALLOW_PRIVATE_DOWNLOADS"),
		QBURL:                 envOr("CARP_QB_URL", ""),
		QBUsername:            os.Getenv("CARP_QB_USERNAME"),
		QBPassword:            os.Getenv("CARP_QB_PASSWORD"),
		TrustedProxies:        []string{"127.0.0.1", "::1"},
	}
	var origins stringList
	var trustedProxies stringList
	if v := os.Getenv("CARP_ALLOW_ORIGINS"); v != "" {
		if err := origins.Set(v); err != nil {
			return Config{}, err
		}
	}
	if v := os.Getenv("CARP_TRUSTED_PROXIES"); v != "" {
		if err := trustedProxies.Set(v); err != nil {
			return Config{}, err
		}
	}

	fs := flag.NewFlagSet("carp", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	fs.StringVar(&c.Addr, "addr", c.Addr, "HTTP listen address")
	fs.StringVar(&c.DataDir, "data", c.DataDir, "data directory")
	fs.StringVar(&c.ConfDir, "conf", c.ConfDir, "runtime configuration, log and temporary directory")
	fs.StringVar(&c.LogLevel, "log-level", c.LogLevel, "debug|info|warn|error")
	fs.Var(&origins, "allow-origin", "extra allowed browser origin (repeatable / comma separated)")
	fs.Var(&trustedProxies, "trusted-proxy", "reverse-proxy IP/CIDR allowed to set X-Real-IP (repeatable / comma separated)")
	fs.StringVar(&c.Profile, "profile", c.Profile, "low|high memory profile")
	fs.StringVar(&c.PProf, "pprof", c.PProf, "loopback address for pprof (empty disables)")
	fs.StringVar(&c.CookieSecure, "cookie-secure", c.CookieSecure, "auto|always|never")
	fs.StringVar(&c.WorkerMode, "worker", c.WorkerMode, "internal|external background worker")
	fs.BoolVar(&c.AllowPrivateDownloads, "allow-private-downloads", c.AllowPrivateDownloads, "allow offline downloads from private addresses (unsafe)")
	fs.StringVar(&c.QBURL, "qb-url", c.QBURL, "qBittorrent WebUI base URL (empty disables offline torrents)")
	fs.StringVar(&c.QBUsername, "qb-username", c.QBUsername, "qBittorrent WebUI username")
	fs.Var(secretFlag{&c.QBPassword}, "qb-password", "qBittorrent WebUI password")
	fs.BoolVar(&c.GUIControl, "gui-control", c.GUIControl, "stay resident and control the HTTP listener over stdin (Windows control panel)")
	if err := fs.Parse(args); err != nil {
		return Config{}, err
	}
	c.AllowOrigins = append(c.AllowOrigins, origins...)
	c.TrustedProxies = append(c.TrustedProxies, trustedProxies...)
	c.Profile = strings.ToLower(strings.TrimSpace(c.Profile))
	c.CookieSecure = strings.ToLower(strings.TrimSpace(c.CookieSecure))
	c.WorkerMode = strings.ToLower(strings.TrimSpace(c.WorkerMode))
	c.QBURL = strings.TrimSpace(c.QBURL)
	return c, c.validate()
}

// secretFlag hides its value from flag defaults and error messages so a
// password supplied as a flag is never echoed by -h.
type secretFlag struct{ target *string }

func (s secretFlag) String() string { return "" }

func (s secretFlag) Set(v string) error {
	*s.target = v
	return nil
}

func (c Config) validate() error {
	if strings.TrimSpace(c.Addr) == "" {
		return fmt.Errorf("config: -addr must not be empty")
	}
	if strings.TrimSpace(c.DataDir) == "" {
		return fmt.Errorf("config: -data must not be empty")
	}
	if strings.TrimSpace(c.ConfDir) == "" {
		return fmt.Errorf("config: -conf must not be empty")
	}
	switch c.Profile {
	case ProfileLow, ProfileHigh:
	default:
		return fmt.Errorf("config: -profile must be low or high, got %q", c.Profile)
	}
	switch c.CookieSecure {
	case CookieSecureAuto, CookieSecureAlways, CookieSecureNever:
	default:
		return fmt.Errorf("config: -cookie-secure must be auto, always or never, got %q", c.CookieSecure)
	}
	switch c.WorkerMode {
	case WorkerInternal, WorkerExternal:
	default:
		return fmt.Errorf("config: -worker must be internal or external, got %q", c.WorkerMode)
	}
	for _, raw := range c.TrustedProxies {
		if net.ParseIP(raw) != nil {
			continue
		}
		if _, _, err := net.ParseCIDR(raw); err != nil {
			return fmt.Errorf("config: -trusted-proxy must be an IP or CIDR, got %q", raw)
		}
	}
	return validateLoopback(c.PProf)
}

// envBool reads a boolean env var (1/true/yes/on).
func envBool(key string) bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(key))) {
	case "1", "true", "yes", "on":
		return true
	}
	return false
}

// validateLoopback rejects pprof listeners that are reachable off the machine.
// An empty address disables pprof.
func validateLoopback(addr string) error {
	addr = strings.TrimSpace(addr)
	if addr == "" {
		return nil
	}
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return fmt.Errorf("config: -pprof must be host:port: %w", err)
	}
	if port == "" {
		return fmt.Errorf("config: -pprof must include a port")
	}
	if n, err := strconv.Atoi(port); err != nil || n < 1 || n > 65535 {
		return fmt.Errorf("config: -pprof port %q is invalid", port)
	}
	if host == "" {
		return fmt.Errorf("config: -pprof must bind a loopback address, empty host is rejected")
	}
	ip := net.ParseIP(host)
	if host == "localhost" || (ip != nil && ip.IsLoopback()) {
		return nil
	}
	return fmt.Errorf("config: -pprof must bind a loopback address, got %q", host)
}

// DBDir is where the SQLite database lives.
func (c Config) DBDir() string { return filepath.Join(c.DataDir, "db") }

// DBPath is the SQLite database file.
func (c Config) DBPath() string { return filepath.Join(c.DBDir(), "carp.db") }

// StorageDir is the root of content addressed blob storage.
func (c Config) StorageDir() string { return filepath.Join(c.DataDir, "storage") }

// BootstrapDir holds one-shot secrets such as the initial admin password.
func (c Config) BootstrapDir() string { return filepath.Join(c.DataDir, "bootstrap") }

// LogDir is reserved for file logging; M0 logs to stdout only.
// CARP_LOG_DIR overrides it so the Windows panel can keep every log under conf\logs
// while the data directory stays purely data.
func (c Config) LogDir() string {
	if dir := strings.TrimSpace(os.Getenv("CARP_LOG_DIR")); dir != "" {
		return dir
	}
	return filepath.Join(c.effectiveConfDir(), "logs")
}

// RunDir holds pid and migration lock files.
func (c Config) RunDir() string { return filepath.Join(c.effectiveConfDir(), "run") }

// TempDir is the process-local scratch directory. Callers set TMP/TEMP to it
// where the operating system supports that (the Windows tray app does so for
// its core child).
func (c Config) TempDir() string { return filepath.Join(c.effectiveConfDir(), "tmp") }

// PrepareProcess points the process temporary-directory variables at
// <conf>/tmp. The core, SQLite and Go's own os.TempDir then keep scratch
// files inside the installation directory instead of /tmp, %TEMP% or the
// user profile. Call it once after Load, before opening the database or
// starting workers.
func (c Config) PrepareProcess() error {
	dir := c.TempDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("config: create temporary directory %s: %w", dir, err)
	}
	for _, key := range []string{"TMP", "TEMP", "TMPDIR"} {
		if err := os.Setenv(key, dir); err != nil {
			return fmt.Errorf("config: set %s: %w", key, err)
		}
	}
	return nil
}

func (c Config) effectiveConfDir() string {
	if dir := strings.TrimSpace(c.ConfDir); dir != "" {
		return dir
	}
	return DefaultConfDir()
}

// EnsureDirs creates the data directories with restrictive permissions for
// bootstrap material.
func (c Config) EnsureDirs() error {
	dirs := []struct {
		path string
		mode os.FileMode
	}{
		{c.effectiveConfDir(), 0o755},
		{c.RunDir(), 0o755},
		{c.TempDir(), 0o700},
		{c.DBDir(), 0o755},
		{c.StorageDir(), 0o755},
		{c.BootstrapDir(), 0o700},
		{c.LogDir(), 0o755},
	}
	for _, d := range dirs {
		if err := os.MkdirAll(d.path, d.mode); err != nil {
			return fmt.Errorf("config: create %s: %w", d.path, err)
		}
	}
	return nil
}

func envOr(key, def string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return def
}
