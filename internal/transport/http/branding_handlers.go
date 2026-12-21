package httpx

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"carp/internal/domain/access"
	domainfiles "carp/internal/domain/files"
	domainidentity "carp/internal/domain/identity"
	sqlstore "carp/internal/infra/sql"
	"carp/internal/platform/apperr"
)

// M6.8 branding: logo replaces the default wordmark in the sidebar and login
// page; login copy and the global footer are root-editable plain text. Every
// asset lives in the existing blobs table and every text key in settings, so
// there is no new table and nothing to migrate beyond users.avatar_*.
const (
	defaultLoginTitle    = "你的文件，\n放在自己的服务器。"
	defaultLoginSubtitle = "自托管网盘 · 数据始终在你自己手里。支持离线下载、分享、组空间与媒体播放。"

	maxLoginTitleRunes    = 120
	maxLoginSubtitleRunes = 160
	maxFooterTextRunes    = 200
	maxFooterLinks        = 3
	maxFooterLabelRunes   = 40

	maxLogoBytes   = 512 << 10
	maxAvatarBytes = 2 << 20
)

// isRootUser reloads the account so the root flag (users.is_root) decides,
// not the role code: an ordinary admin is not root.
func (s *Server) isRootUser(r *http.Request, p access.Principal) bool {
	u, err := s.identity.User(r.Context(), p.UserID)
	if err != nil {
		return false
	}
	return u.IsRoot
}

// lockAssetMutation shares the files service tree lock with the filesystem
// synchronizer. Asset uploads rewrite a deterministic path and a DB pointer, so
// an unsynchronized scan could otherwise observe only one half of the change.
func (s *Server) lockAssetMutation() func() {
	if s.files == nil {
		return func() {}
	}
	s.files.LockTree()
	return s.files.UnlockTree
}

type siteLink struct {
	Label string `json:"label"`
	URL   string `json:"url"`
}

type brandingView struct {
	SiteName      string
	LoginTitle    string
	LoginSubtitle string
	FooterText    string
	FooterLinks   []siteLink
	LogoBlobID    int64
	LogoMime      string
	LogoAsset     *sqlstore.SystemAsset
}

func (b brandingView) logoVersion() int64 {
	if b.LogoAsset != nil {
		return b.LogoAsset.Revision
	}
	return b.LogoBlobID
}

func (b brandingView) logoIsSet() bool { return b.logoVersion() > 0 }

// loadBranding reads every branding key in one pass. Unset keys stay empty so
// the caller can decide whether to expose defaults (public config) or the raw
// value (admin form).
func (s *Server) loadBranding(r *http.Request) (brandingView, error) {
	ctx := r.Context()
	read := func(key string) (string, error) {
		v, ok, err := s.db.Setting(ctx, key)
		if err != nil || !ok {
			return "", err
		}
		return v, nil
	}
	var b brandingView
	var err error
	if b.SiteName, err = read(sqlstore.SettingSiteName); err != nil {
		return b, err
	}
	if b.LoginTitle, err = read(sqlstore.SettingLoginTitle); err != nil {
		return b, err
	}
	if b.LoginSubtitle, err = read(sqlstore.SettingLoginSubtitle); err != nil {
		return b, err
	}
	if b.FooterText, err = read(sqlstore.SettingFooterText); err != nil {
		return b, err
	}
	if raw, err := read(sqlstore.SettingFooterLinks); err == nil && raw != "" {
		_ = json.Unmarshal([]byte(raw), &b.FooterLinks)
	} else if err != nil {
		return b, err
	}
	if id, err := read(sqlstore.SettingSiteLogoBlobID); err == nil && id != "" {
		b.LogoBlobID, _ = strconv.ParseInt(id, 10, 64)
	} else if err != nil {
		return b, err
	}
	if b.LogoMime, err = read(sqlstore.SettingSiteLogoMime); err != nil {
		return b, err
	}
	if asset, aerr := s.db.SystemAsset(ctx, "logo", 0); aerr == nil {
		b.LogoAsset = &asset
		b.LogoMime = asset.Mime
	} else if apperr.CodeOf(aerr) != apperr.CodeNotFound {
		return b, aerr
	}
	return b, nil
}

func logoURLFor(blobID int64) string {
	if blobID <= 0 {
		return ""
	}
	return fmt.Sprintf("/api/v1/public/site/logo?v=%d", blobID)
}

func avatarURLFor(u domainidentity.User) string {
	token := u.AvatarRev
	if token <= 0 {
		token = u.AvatarBlobID
	}
	if token <= 0 {
		return ""
	}
	// The query parameter doubles as a cache bust: a new upload produces a new
	// blob id, so the browser can keep the old avatar cached forever.
	return fmt.Sprintf("/api/v1/users/%d/avatar?v=%d", u.ID, token)
}

func (s *Server) handleSiteConfig(w http.ResponseWriter, r *http.Request) {
	b, err := s.loadBranding(r)
	if err != nil {
		s.writeError(w, r, err)
		return
	}
	title := b.LoginTitle
	subtitle := b.LoginSubtitle
	if title == "" {
		title = defaultLoginTitle
	}
	if subtitle == "" {
		subtitle = defaultLoginSubtitle
	}
	links := b.FooterLinks
	if links == nil {
		links = []siteLink{}
	}
	gifEnabled, gifMax := s.avatarGifConfig(r.Context())
	s.writeJSON(w, http.StatusOK, map[string]any{
		"site_name":            b.SiteName,
		"logo_url":             logoURLFor(b.logoVersion()),
		"avatar_gif_enabled":   gifEnabled,
		"avatar_gif_max_bytes": gifMax,
		"login":                map[string]string{"title": title, "subtitle": subtitle},
		"footer":               map[string]any{"text": b.FooterText, "links": links},
		"login_default":        map[string]string{"title": defaultLoginTitle, "subtitle": defaultLoginSubtitle},
	})
}

func (s *Server) handleSiteLogo(w http.ResponseWriter, r *http.Request) {
	b, err := s.loadBranding(r)
	if err != nil {
		s.writeError(w, r, err)
		return
	}
	if b.LogoAsset != nil {
		s.serveAsset(w, r, *b.LogoAsset, "public, max-age=86400")
		return
	}
	if b.LogoBlobID <= 0 {
		http.NotFound(w, r)
		return
	}
	s.serveBlob(w, r, b.LogoBlobID, b.LogoMime, "public, max-age=86400")
}

// serveAsset streams a directly stored system image with the same ETag
// contract as serveBlob.
func (s *Server) serveAsset(w http.ResponseWriter, r *http.Request, asset sqlstore.SystemAsset, cacheControl string) {
	ctx := r.Context()
	etag := `"` + asset.SHA256 + `"`
	if match := r.Header.Get("If-None-Match"); match != "" && strings.Contains(match, etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	st, err := s.registry.Get(ctx, asset.PolicyID)
	if err != nil {
		s.log.Warn("branding: storage policy unavailable", "err", err, "asset", asset.Kind)
		http.NotFound(w, r)
		return
	}
	f, err := st.OpenPath(asset.DiskPath)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	size := asset.Size
	if info, serr := f.Stat(); serr == nil {
		size = info.Size()
	}
	mime := asset.Mime
	if mime == "" {
		mime = "application/octet-stream"
	}
	w.Header().Set("Content-Type", mime)
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Set("ETag", etag)
	w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, f)
}

// serveBlob streams one content-addressed object with a strong ETag. It is
// shared by the site logo and user avatars.
func (s *Server) serveBlob(w http.ResponseWriter, r *http.Request, blobID int64, mime, cacheControl string) {
	ctx := r.Context()
	blob, err := s.db.BlobByID(ctx, blobID)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	etag := `"` + blob.SHA256 + `"`
	if match := r.Header.Get("If-None-Match"); match != "" && strings.Contains(match, etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	st, err := s.registry.Get(ctx, blob.StoragePolicyID)
	if err != nil {
		s.log.Warn("branding: storage policy unavailable", "err", err, "blob", blob.ID)
		http.NotFound(w, r)
		return
	}
	f, err := st.Open(blob.SHA256)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	if mime == "" {
		mime = "application/octet-stream"
	}
	w.Header().Set("Content-Type", mime)
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Set("ETag", etag)
	w.Header().Set("Content-Length", strconv.FormatInt(blob.Size, 10))
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, f)
}

func (s *Server) requireRootPanel(w http.ResponseWriter, r *http.Request) (access.Principal, bool) {
	p, err := requireUser(r)
	if err != nil {
		s.writeError(w, r, err)
		return access.Principal{}, false
	}
	if err := s.authz.Require(p, access.ActionAdminSettings, access.SystemResource()); err != nil {
		s.writeError(w, r, err)
		return access.Principal{}, false
	}
	if p.Role != "root" {
		s.writeError(w, r, apperr.ErrForbidden.WithReason(apperr.ReasonRootAdminRequired))
		return access.Principal{}, false
	}
	return p, true
}

type brandingPatch struct {
	LoginTitle    *string     `json:"login_title"`
	LoginSubtitle *string     `json:"login_subtitle"`
	FooterText    *string     `json:"footer_text"`
	FooterLinks   *[]siteLink `json:"footer_links"`
}

func (s *Server) handleAdminGetBranding(w http.ResponseWriter, r *http.Request) {
	p, err := requireUser(r)
	if err != nil {
		s.writeError(w, r, err)
		return
	}
	if err := s.authz.Require(p, access.ActionAdminSettings, access.SystemResource()); err != nil {
		s.writeError(w, r, err)
		return
	}
	if !s.isRootUser(r, p) {
		s.writeError(w, r, apperr.ErrForbidden.WithReason(apperr.ReasonRootAdminRequired))
		return
	}
	_ = p
	b, err := s.loadBranding(r)
	if err != nil {
		s.writeError(w, r, err)
		return
	}
	links := b.FooterLinks
	if links == nil {
		links = []siteLink{}
	}
	s.writeJSON(w, http.StatusOK, map[string]any{
		"site_name":      b.SiteName,
		"login_title":    b.LoginTitle,
		"login_subtitle": b.LoginSubtitle,
		"footer_text":    b.FooterText,
		"footer_links":   links,
		"logo_url":       logoURLFor(b.logoVersion()),
		"logo_set":       b.logoIsSet(),
		"max_links":      maxFooterLinks,
		"default_login":  map[string]string{"title": defaultLoginTitle, "subtitle": defaultLoginSubtitle},
	})
}

func (s *Server) handleAdminPutBranding(w http.ResponseWriter, r *http.Request) {
	p, err := requireUser(r)
	if err != nil {
		s.writeError(w, r, err)
		return
	}
	if err := s.authz.Require(p, access.ActionAdminSettings, access.SystemResource()); err != nil {
		s.writeError(w, r, err)
		return
	}
	if !s.isRootUser(r, p) {
		s.writeError(w, r, apperr.ErrForbidden.WithReason(apperr.ReasonRootAdminRequired))
		return
	}
	var patch brandingPatch
	if err := decodeJSON(w, r, &patch); err != nil {
		s.writeError(w, r, err)
		return
	}
	type kv struct{ key, value string }
	var writes []kv
	validateText := func(name string, v *string, max int) (string, error) {
		if v == nil {
			return "", nil
		}
		t := strings.TrimSpace(*v)
		if utf8.RuneCountInString(t) > max {
			return "", apperr.ErrBadRequest.WithReason(apperr.ReasonInvalidValue)
		}
		return t, nil
	}
	if patch.LoginTitle != nil {
		v, err := validateText("login_title", patch.LoginTitle, maxLoginTitleRunes)
		if err != nil {
			s.writeError(w, r, err)
			return
		}
		writes = append(writes, kv{sqlstore.SettingLoginTitle, v})
	}
	if patch.LoginSubtitle != nil {
		v, err := validateText("login_subtitle", patch.LoginSubtitle, maxLoginSubtitleRunes)
		if err != nil {
			s.writeError(w, r, err)
			return
		}
		writes = append(writes, kv{sqlstore.SettingLoginSubtitle, v})
	}
	if patch.FooterText != nil {
		v, err := validateText("footer_text", patch.FooterText, maxFooterTextRunes)
		if err != nil {
			s.writeError(w, r, err)
			return
		}
		writes = append(writes, kv{sqlstore.SettingFooterText, v})
	}
	if patch.FooterLinks != nil {
		links := *patch.FooterLinks
		if len(links) > maxFooterLinks {
			s.writeError(w, r, apperr.ErrBadRequest.WithReason(apperr.ReasonInvalidValue))
			return
		}
		cleaned := make([]siteLink, 0, len(links))
		for _, l := range links {
			label := strings.TrimSpace(l.Label)
			raw := strings.TrimSpace(l.URL)
			if label == "" || utf8.RuneCountInString(label) > maxFooterLabelRunes {
				s.writeError(w, r, apperr.ErrBadRequest.WithReason(apperr.ReasonInvalidValue))
				return
			}
			if !validFooterURL(raw) {
				s.writeError(w, r, apperr.ErrBadRequest.WithReason(apperr.ReasonInvalidValue))
				return
			}
			cleaned = append(cleaned, siteLink{Label: label, URL: raw})
		}
		raw, err := json.Marshal(cleaned)
		if err != nil {
			s.writeError(w, r, err)
			return
		}
		writes = append(writes, kv{sqlstore.SettingFooterLinks, string(raw)})
	}
	for _, wv := range writes {
		if err := s.db.SetSetting(r.Context(), wv.key, wv.value); err != nil {
			s.writeError(w, r, err)
			return
		}
	}
	s.log.Info("branding updated", "by", p.UserID, "keys", len(writes))
	s.respondBranding(w, r)
}

// validFooterURL accepts absolute http(s) links and site-relative paths. The
// footer renders in the SPA, so javascript:/data: must never get through.
func validFooterURL(raw string) bool {
	if raw == "" {
		return false
	}
	if strings.HasPrefix(raw, "/") && !strings.HasPrefix(raw, "//") {
		return true
	}
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	return (u.Scheme == "http" || u.Scheme == "https") && u.Host != ""
}

func (s *Server) handleAdminPutLogo(w http.ResponseWriter, r *http.Request) {
	p, err := requireUser(r)
	if err != nil {
		s.writeError(w, r, err)
		return
	}
	if err := s.authz.Require(p, access.ActionAdminSettings, access.SystemResource()); err != nil {
		s.writeError(w, r, err)
		return
	}
	if !s.isRootUser(r, p) {
		s.writeError(w, r, apperr.ErrForbidden.WithReason(apperr.ReasonRootAdminRequired))
		return
	}
	_ = p
	data, mime, err := s.readImageUpload(w, r, maxLogoBytes, "image/png", "image/jpeg")
	if err != nil {
		s.writeError(w, r, err)
		return
	}
	unlock := s.lockAssetMutation()
	defer unlock()
	b, err := s.loadBranding(r)
	if err != nil {
		s.writeError(w, r, err)
		return
	}
	ext := imageExtForMime(mime)
	asset, err := s.storeSystemAsset(r.Context(), "logo", 0,
		domainfiles.LogoDiskPath(ext), data, mime)
	if err != nil {
		s.writeError(w, r, err)
		return
	}
	// The new visible logo lives in system_assets. The legacy blob settings are
	// cleared so there is exactly one active source of truth.
	if err := s.db.SetSetting(r.Context(), sqlstore.SettingSiteLogoBlobID, ""); err != nil {
		s.writeError(w, r, err)
		return
	}
	if err := s.db.SetSetting(r.Context(), sqlstore.SettingSiteLogoMime, ""); err != nil {
		s.writeError(w, r, err)
		return
	}
	if b.LogoAsset != nil &&
		(b.LogoAsset.PolicyID != asset.PolicyID || b.LogoAsset.DiskPath != asset.DiskPath) {
		s.removeSystemAssetFile(r.Context(), *b.LogoAsset)
	}
	s.releaseBlob(r, b.LogoBlobID)
	s.log.Info("branding logo updated", "path", asset.DiskPath, "mime", mime)
	s.respondBranding(w, r)
}

func (s *Server) handleAdminDeleteLogo(w http.ResponseWriter, r *http.Request) {
	p, err := requireUser(r)
	if err != nil {
		s.writeError(w, r, err)
		return
	}
	if err := s.authz.Require(p, access.ActionAdminSettings, access.SystemResource()); err != nil {
		s.writeError(w, r, err)
		return
	}
	if !s.isRootUser(r, p) {
		s.writeError(w, r, apperr.ErrForbidden.WithReason(apperr.ReasonRootAdminRequired))
		return
	}
	_ = p
	unlock := s.lockAssetMutation()
	defer unlock()
	b, err := s.loadBranding(r)
	if err != nil {
		s.writeError(w, r, err)
		return
	}
	if err := s.db.SetSetting(r.Context(), sqlstore.SettingSiteLogoBlobID, ""); err != nil {
		s.writeError(w, r, err)
		return
	}
	_ = s.db.SetSetting(r.Context(), sqlstore.SettingSiteLogoMime, "")
	if b.LogoAsset != nil {
		if err := s.db.DeleteSystemAsset(r.Context(), "logo", 0); err != nil {
			s.writeError(w, r, err)
			return
		}
		s.removeSystemAssetFile(r.Context(), *b.LogoAsset)
	}
	s.releaseBlob(r, b.LogoBlobID)
	s.respondBranding(w, r)
}

func (s *Server) handlePutMyAvatar(w http.ResponseWriter, r *http.Request) {
	p, err := requireUser(r)
	if err != nil {
		s.writeError(w, r, err)
		return
	}
	ctx := r.Context()
	gifEnabled, gifMax := s.avatarGifConfig(ctx)
	allowed := []string{"image/png", "image/jpeg", "image/webp"}
	readMax := int64(maxAvatarBytes)
	if gifEnabled {
		allowed = append(allowed, "image/gif")
		if gifMax > readMax {
			readMax = gifMax
		}
	}
	data, mime, err := s.readImageUpload(w, r, readMax, allowed...)
	if err != nil {
		s.writeError(w, r, err)
		return
	}
	if mime == "image/gif" {
		if !gifEnabled || int64(len(data)) > gifMax {
			s.writeError(w, r, apperr.ErrBadRequest.WithReason(apperr.ReasonInvalidValue))
			return
		}
	} else if int64(len(data)) > maxAvatarBytes {
		s.writeError(w, r, apperr.ErrBadRequest.WithReason(apperr.ReasonInvalidValue))
		return
	}
	unlock := s.lockAssetMutation()
	defer unlock()
	oldAsset, aerr := s.db.SystemAsset(ctx, "avatar", p.UserID)
	if aerr != nil && apperr.CodeOf(aerr) != apperr.CodeNotFound {
		s.writeError(w, r, aerr)
		return
	}
	oldBlobID, err := s.currentAvatarID(r, p.UserID)
	if err != nil {
		s.writeError(w, r, err)
		return
	}
	ext := imageExtForMime(mime)
	asset, err := s.storeSystemAsset(ctx, "avatar", p.UserID,
		domainfiles.AvatarDiskPath(p.UserID, ext), data, mime)
	if err != nil {
		s.writeError(w, r, err)
		return
	}
	rev := time.Now().UTC().UnixNano()
	if _, err := s.db.ExecContext(ctx,
		`UPDATE users SET avatar_blob_id = NULL, avatar_mime = '', avatar_rev = ? WHERE id = ?`,
		rev, p.UserID); err != nil {
		s.writeError(w, r, err)
		return
	}
	if aerr == nil && (oldAsset.PolicyID != asset.PolicyID || oldAsset.DiskPath != asset.DiskPath) {
		s.removeSystemAssetFile(ctx, oldAsset)
	}
	s.releaseBlob(r, oldBlobID)
	u, err := s.identity.User(ctx, p.UserID)
	if err != nil {
		s.writeError(w, r, err)
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{"avatar_url": avatarURLFor(u)})
}

func (s *Server) handleDeleteMyAvatar(w http.ResponseWriter, r *http.Request) {
	p, err := requireUser(r)
	if err != nil {
		s.writeError(w, r, err)
		return
	}
	ctx := r.Context()
	unlock := s.lockAssetMutation()
	defer unlock()
	oldAsset, aerr := s.db.SystemAsset(ctx, "avatar", p.UserID)
	if aerr != nil && apperr.CodeOf(aerr) != apperr.CodeNotFound {
		s.writeError(w, r, aerr)
		return
	}
	old, err := s.currentAvatarID(r, p.UserID)
	if err != nil {
		s.writeError(w, r, err)
		return
	}
	if aerr == nil {
		if err := s.db.DeleteSystemAsset(ctx, "avatar", p.UserID); err != nil {
			s.writeError(w, r, err)
			return
		}
	}
	if _, err := s.db.ExecContext(ctx,
		`UPDATE users SET avatar_blob_id = NULL, avatar_mime = '', avatar_rev = 0 WHERE id = ?`, p.UserID); err != nil {
		s.writeError(w, r, err)
		return
	}
	if aerr == nil {
		s.removeSystemAssetFile(ctx, oldAsset)
	}
	s.releaseBlob(r, old)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleUserAvatar(w http.ResponseWriter, r *http.Request) {
	if _, err := requireUser(r); err != nil {
		s.writeError(w, r, err)
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		http.NotFound(w, r)
		return
	}
	if asset, aerr := s.db.SystemAsset(r.Context(), "avatar", id); aerr == nil {
		s.serveAsset(w, r, asset, "private, max-age=86400")
		return
	} else if apperr.CodeOf(aerr) != apperr.CodeNotFound {
		s.log.Warn("branding: load avatar asset", "err", aerr, "user", id)
	}
	blobID, mime, err := s.userAvatar(r, id)
	if err != nil || blobID <= 0 {
		http.NotFound(w, r)
		return
	}
	// Avatars are visible to every logged-in user (they appear in group member
	// lists); the image itself is non-sensitive.
	s.serveBlob(w, r, blobID, mime, "private, max-age=86400")
}

func (s *Server) currentAvatarID(r *http.Request, userID int64) (int64, error) {
	var id int64
	err := s.db.QueryRowContext(r.Context(),
		`SELECT COALESCE(avatar_blob_id, 0) FROM users WHERE id = ?`, userID).Scan(&id)
	if err != nil {
		return 0, err
	}
	return id, nil
}

func (s *Server) userAvatar(r *http.Request, userID int64) (int64, string, error) {
	var id int64
	var mime string
	err := s.db.QueryRowContext(r.Context(),
		`SELECT COALESCE(avatar_blob_id, 0), avatar_mime FROM users WHERE id = ?`, userID).Scan(&id, &mime)
	return id, mime, err
}

// avatarGifConfig returns the independent GIF switch and its per-image size
// ceiling. Missing or malformed values fall back to the documented defaults;
// the admin write path validates the range before storing it.
func (s *Server) avatarGifConfig(ctx context.Context) (bool, int64) {
	enabled := sqlstore.DefaultAvatarGifEnabled
	if v, ok, err := s.db.Setting(ctx, sqlstore.SettingAvatarGifEnabled); err == nil && ok {
		enabled = v == "1" || strings.EqualFold(v, "true")
	}
	maxBytes := int64(sqlstore.DefaultAvatarGifMaxBytes)
	if v, ok, err := s.db.Setting(ctx, sqlstore.SettingAvatarGifMaxBytes); err == nil && ok {
		if n, perr := strconv.ParseInt(v, 10, 64); perr == nil &&
			n >= sqlstore.MinAvatarGifMaxBytes && n <= sqlstore.MaxAvatarGifMaxBytes {
			maxBytes = n
		}
	}
	return enabled, maxBytes
}

func imageExtForMime(mime string) string {
	switch mime {
	case "image/png":
		return ".png"
	case "image/jpeg":
		return ".jpg"
	case "image/webp":
		return ".webp"
	case "image/gif":
		return ".gif"
	default:
		return ".bin"
	}
}

// storeSystemAsset writes a visible avatar/logo at its stable human-readable
// path in the default writable storage policy and records its metadata.
func (s *Server) storeSystemAsset(ctx context.Context, kind string, ownerID int64, diskPath string, data []byte, mime string) (sqlstore.SystemAsset, error) {
	policy, err := s.db.DefaultStoragePolicy(ctx)
	if err != nil {
		return sqlstore.SystemAsset{}, err
	}
	st, err := s.registry.Writable(ctx, policy.ID)
	if err != nil {
		return sqlstore.SystemAsset{}, err
	}
	tmp, err := os.CreateTemp(st.TempDir(), "asset-*")
	if err != nil {
		return sqlstore.SystemAsset{}, err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return sqlstore.SystemAsset{}, err
	}
	if err := tmp.Close(); err != nil {
		return sqlstore.SystemAsset{}, err
	}
	if err := st.WriteFromTemp(tmpName, diskPath); err != nil {
		return sqlstore.SystemAsset{}, err
	}
	info, err := st.StatPath(diskPath)
	if err != nil {
		return sqlstore.SystemAsset{}, err
	}
	sum := sha256.Sum256(data)
	out, err := s.db.UpsertSystemAsset(ctx, sqlstore.SystemAsset{
		Kind: kind, OwnerID: ownerID, PolicyID: policy.ID, DiskPath: diskPath,
		SHA256: fmt.Sprintf("%x", sum[:]), Size: int64(len(data)), Mime: mime,
		MtimeNS: info.ModTime().UnixNano(), Revision: time.Now().UTC().UnixNano(),
	})
	if err != nil {
		return sqlstore.SystemAsset{}, err
	}
	return out, nil
}

func (s *Server) removeSystemAssetFile(ctx context.Context, a sqlstore.SystemAsset) {
	st, err := s.registry.Get(ctx, a.PolicyID)
	if err != nil {
		s.log.Warn("branding: storage policy unavailable for cleanup", "err", err, "asset", a.Kind)
		return
	}
	if err := st.RemovePath(a.DiskPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		s.log.Warn("branding: remove old asset file", "err", err, "path", a.DiskPath)
	}
}

// readImageUpload parses a multipart "file" field and rejects anything larger
// than max bytes or outside the allowed MIME list.
func (s *Server) readImageUpload(w http.ResponseWriter, r *http.Request, max int64, allowed ...string) ([]byte, string, error) {
	r.Body = http.MaxBytesReader(w, r.Body, max+(1<<20))
	if err := r.ParseMultipartForm(max + (1 << 20)); err != nil {
		return nil, "", apperr.ErrBadRequest.WithReason(apperr.ReasonInvalidValue)
	}
	file, _, err := r.FormFile("file")
	if err != nil {
		return nil, "", apperr.ErrBadRequest.WithReason(apperr.ReasonInvalidValue)
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, max+1))
	if err != nil {
		return nil, "", apperr.ErrBadRequest.WithReason(apperr.ReasonInvalidValue)
	}
	if int64(len(data)) > max || len(data) == 0 {
		return nil, "", apperr.ErrBadRequest.WithReason(apperr.ReasonInvalidValue)
	}
	mime := http.DetectContentType(data)
	for _, a := range allowed {
		if mime == a {
			return data, mime, nil
		}
	}
	return nil, "", apperr.ErrBadRequest.WithReason(apperr.ReasonInvalidValue)
}

// storeImage writes the bytes into the default storage policy and records (or
// re-references) the blob row. The returned refcount is owned by the caller.
func (s *Server) storeImage(r *http.Request, data []byte) (int64, error) {
	ctx := r.Context()
	policy, err := s.db.DefaultStoragePolicy(ctx)
	if err != nil {
		return 0, err
	}
	st, err := s.registry.Get(ctx, policy.ID)
	if err != nil {
		return 0, err
	}
	sha, size, err := st.Put(ctx, bytes.NewReader(data))
	if err != nil {
		return 0, err
	}
	blob, created, err := s.db.InsertBlobInPolicy(ctx, policy.ID, sha, size)
	if err != nil {
		return 0, err
	}
	if !created {
		if err := s.db.IncRef(ctx, blob.ID); err != nil {
			return 0, err
		}
	}
	return blob.ID, nil
}

func (s *Server) releaseBlob(r *http.Request, blobID int64) {
	if blobID <= 0 {
		return
	}
	if _, err := s.db.DecRef(r.Context(), blobID); err != nil && apperr.CodeOf(err) != apperr.CodeNotFound {
		s.log.Warn("branding: release blob", "err", err, "blob", blobID)
	}
}

func (s *Server) respondBranding(w http.ResponseWriter, r *http.Request) {
	b, err := s.loadBranding(r)
	if err != nil {
		s.writeError(w, r, err)
		return
	}
	links := b.FooterLinks
	if links == nil {
		links = []siteLink{}
	}
	s.writeJSON(w, http.StatusOK, map[string]any{
		"site_name":      b.SiteName,
		"login_title":    b.LoginTitle,
		"login_subtitle": b.LoginSubtitle,
		"footer_text":    b.FooterText,
		"footer_links":   links,
		"logo_url":       logoURLFor(b.logoVersion()),
		"logo_set":       b.logoIsSet(),
		"max_links":      maxFooterLinks,
		"default_login":  map[string]string{"title": defaultLoginTitle, "subtitle": defaultLoginSubtitle},
	})
}
