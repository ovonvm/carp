package httpx

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	sqlstore "carp/internal/infra/sql"
)

func TestSPABootCarriesCompleteBranding(t *testing.T) {
	env := newTestEnv(t)
	ctx := context.Background()
	settings := map[string]string{
		sqlstore.SettingSiteName:          "我的网盘",
		sqlstore.SettingLoginTitle:        "欢迎回来",
		sqlstore.SettingLoginSubtitle:     "自托管文件服务",
		sqlstore.SettingFooterText:        "页脚文字",
		sqlstore.SettingFooterLinks:       `[{"label":"帮助","url":"https://example.com/?a=1&b=2"}]`,
		sqlstore.SettingAvatarGifEnabled:  "0",
		sqlstore.SettingAvatarGifMaxBytes: "409600",
	}
	for key, value := range settings {
		if err := env.db.SetSetting(ctx, key, value); err != nil {
			t.Fatalf("set %s: %v", key, err)
		}
	}

	resp, body := env.client().do(http.MethodGet, "/login", nil, false)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /login = %d %s", resp.StatusCode, body)
	}
	html := string(body)
	const prefix = "var b = "
	start := strings.Index(html, prefix)
	end := strings.Index(html, `<script type="module"`)
	if start < 0 || end < 0 || start >= end {
		t.Fatalf("boot or module script missing in index: %s", body)
	}

	// Decode exactly the object the early inline script receives, then check it
	// appears before the application bundle so it can hydrate the first render.
	var boot siteBoot
	if err := json.NewDecoder(strings.NewReader(html[start+len(prefix):])).Decode(&boot); err != nil {
		t.Fatalf("decode boot: %v\n%s", err, body)
	}
	if boot.SiteName != "我的网盘" || boot.LoginTitle != "欢迎回来" ||
		boot.LoginSubtitle != "自托管文件服务" || boot.FooterText != "页脚文字" {
		t.Fatalf("incomplete boot branding: %+v", boot)
	}
	if boot.PageTitle != "登录" || boot.Title != "登录 · 我的网盘" {
		t.Fatalf("boot page title = %q / %q", boot.PageTitle, boot.Title)
	}
	if boot.AvatarGifEnabled || boot.AvatarGifMaxBytes != 409600 {
		t.Fatalf("boot GIF settings = %v / %d", boot.AvatarGifEnabled, boot.AvatarGifMaxBytes)
	}
	if len(boot.FooterLinks) != 1 || boot.FooterLinks[0].Label != "帮助" ||
		boot.FooterLinks[0].URL != "https://example.com/?a=1&b=2" {
		t.Fatalf("boot footer links = %+v", boot.FooterLinks)
	}
	if got := resp.Header.Get("Cache-Control"); !strings.Contains(got, "private") {
		t.Fatalf("HTML with per-user theme must be private, got Cache-Control %q", got)
	}
}
