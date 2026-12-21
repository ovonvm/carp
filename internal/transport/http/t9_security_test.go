package httpx

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"carp/internal/platform/config"
)

func TestPreviewInlineTypeRejectsActiveContent(t *testing.T) {
	denied := []string{
		"image/svg+xml",
		"text/html; charset=utf-8",
		"application/xhtml+xml",
		"text/xml",
		"application/javascript",
		"",
	}
	for _, ct := range denied {
		if previewInlineType(ct) {
			t.Errorf("previewInlineType(%q) = true, want false", ct)
		}
	}
	allowed := []string{
		"image/png", "image/jpeg", "image/gif", "image/webp",
		"video/mp4", "application/pdf", "text/plain",
	}
	for _, ct := range allowed {
		if !previewInlineType(ct) {
			t.Errorf("previewInlineType(%q) = false, want true", ct)
		}
	}
}

func TestClientIPUsesRealIPOnlyFromTrustedProxy(t *testing.T) {
	srv := &Server{cfg: &config.Config{TrustedProxies: []string{"127.0.0.1", "10.0.0.0/8"}}}
	cases := []struct {
		remote, realIP, want string
	}{
		{"127.0.0.1:4321", "203.0.113.9", "203.0.113.9"},
		{"10.1.2.3:4321", "203.0.113.10", "203.0.113.10"},
		{"198.51.100.7:4321", "203.0.113.9", "198.51.100.7"},
		{"127.0.0.1:4321", "not-an-ip", "127.0.0.1"},
	}
	for _, c := range cases {
		req := httptest.NewRequest(http.MethodGet, "http://carp.invalid/", nil)
		req.RemoteAddr = c.remote
		req.Header.Set("X-Real-IP", c.realIP)
		if got := srv.clientIP(req); got != c.want {
			t.Errorf("clientIP(remote=%s, X-Real-IP=%s) = %q, want %q", c.remote, c.realIP, got, c.want)
		}
	}
}

func TestSecurityHeadersOnResponses(t *testing.T) {
	env := newTestEnv(t)
	resp, err := http.Get(env.server.URL + "/health")
	if err != nil {
		t.Fatalf("GET /health: %v", err)
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, resp.Body)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /health = %d", resp.StatusCode)
	}
	want := map[string]string{
		"X-Content-Type-Options": "nosniff",
		"X-Frame-Options":        "DENY",
		"Referrer-Policy":        "strict-origin-when-cross-origin",
	}
	for name, value := range want {
		if got := resp.Header.Get(name); got != value {
			t.Errorf("%s = %q, want %q", name, got, value)
		}
	}
	if csp := resp.Header.Get("Content-Security-Policy"); !strings.Contains(csp, "frame-ancestors 'none'") {
		t.Errorf("Content-Security-Policy = %q, want frame-ancestors restriction", csp)
	}
}
