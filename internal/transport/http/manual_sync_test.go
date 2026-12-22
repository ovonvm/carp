package httpx

import (
	"net/http"
	"testing"
)

type manualStatusT struct {
	Enabled               bool `json:"enabled"`
	Running               bool `json:"running"`
	RunningByMe           bool `json:"running_by_me"`
	GlobalCooldownSeconds int  `json:"global_cooldown_seconds"`
	CooldownSeconds       int  `json:"cooldown_seconds"`
	Locked                bool `json:"locked"`
}

func TestManualSyncRoutes(t *testing.T) {
	env := newTestEnv(t)
	c := env.client()
	c.login("admin", env.password)

	resp, body := c.do(http.MethodGet, "/api/v1/auth/me", nil, false)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("me: %d %s", resp.StatusCode, body)
	}
	me := decodeJSONT[meResponse](t, body)

	resp, body = c.do(http.MethodGet, "/api/v1/files/sync", nil, false)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("default sync status: %d %s", resp.StatusCode, body)
	}
	status := decodeJSONT[manualStatusT](t, body)
	if status.Enabled {
		t.Fatalf("manual sync should be disabled by default: %+v", status)
	}
	resp, body = c.do(http.MethodPost, "/api/v1/files/sync", nil, true)
	if resp.StatusCode != http.StatusForbidden || errorReasonT(t, body) != "manual_sync_disabled" {
		t.Fatalf("disabled sync POST: %d %s", resp.StatusCode, body)
	}

	resp, body = c.do(http.MethodPut, "/api/v1/admin/settings", map[string]any{
		"manual_sync_enabled":  true,
		"manual_sync_user_ids": []int64{me.User.ID},
	}, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("enable manual sync: %d %s", resp.StatusCode, body)
	}
	settings := decodeJSONT[adminSettingsT](t, body)
	if !settings.ManualSyncEnabled || len(settings.ManualSyncUserIDs) != 1 ||
		settings.ManualSyncUserIDs[0] != me.User.ID {
		t.Fatalf("manual sync settings not applied: %+v", settings)
	}

	resp, body = c.do(http.MethodGet, "/api/v1/files/sync", nil, false)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("enabled sync status: %d %s", resp.StatusCode, body)
	}
	status = decodeJSONT[manualStatusT](t, body)
	if !status.Enabled || status.Running || status.RunningByMe || status.Locked {
		t.Fatalf("unexpected initial enabled status: %+v", status)
	}

	resp, body = c.do(http.MethodPost, "/api/v1/files/sync", nil, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("manual sync POST: %d %s", resp.StatusCode, body)
	}
	var report struct {
		Scopes int `json:"scopes"`
	}
	report = decodeJSONT[struct {
		Scopes int `json:"scopes"`
	}](t, body)
	if report.Scopes != 1 {
		t.Fatalf("manual sync report = %+v, want one personal scope", report)
	}

	resp, body = c.do(http.MethodGet, "/api/v1/files/sync", nil, false)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("sync status after success: %d %s", resp.StatusCode, body)
	}
	status = decodeJSONT[manualStatusT](t, body)
	if !status.Enabled || status.Running || status.CooldownSeconds <= 0 ||
		status.GlobalCooldownSeconds <= 0 || status.GlobalCooldownSeconds > 60 {
		t.Fatalf("unexpected post-run status: %+v", status)
	}

	resp, body = c.do(http.MethodPost, "/api/v1/files/sync", nil, true)
	if resp.StatusCode != http.StatusTooManyRequests || errorReasonT(t, body) != "manual_sync_cooldown" {
		t.Fatalf("cooldown POST: %d %s", resp.StatusCode, body)
	}
	if retry := resp.Header.Get("Retry-After"); retry == "" {
		t.Fatal("cooldown response is missing Retry-After")
	}
	resp, body = c.do(http.MethodGet, "/api/v1/files/sync", nil, false)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("sync status after cooldown click: %d %s", resp.StatusCode, body)
	}
	status = decodeJSONT[manualStatusT](t, body)
	if status.CooldownSeconds <= 60 {
		t.Fatalf("cooldown did not double after another click: %+v", status)
	}
}
