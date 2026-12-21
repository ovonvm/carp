package files

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	sqlstore "carp/internal/infra/sql"
	"carp/internal/platform/apperr"
)

func writeAssetFile(t *testing.T, e *policyEnv, rel string, data []byte) {
	t.Helper()
	st, err := e.svc.Store(context.Background(), e.root)
	if err != nil {
		t.Fatalf("store: %v", err)
	}
	abs, err := st.Abs(rel)
	if err != nil {
		t.Fatalf("abs asset: %v", err)
	}
	if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
		t.Fatalf("mkdir asset: %v", err)
	}
	if err := os.WriteFile(abs, data, 0o644); err != nil {
		t.Fatalf("write asset: %v", err)
	}
}

func avatarState(t *testing.T, e *policyEnv) (rev int64, blob sql.NullInt64, mime string) {
	t.Helper()
	if err := e.db.QueryRowContext(context.Background(),
		`SELECT COALESCE(avatar_rev, 0), avatar_blob_id, COALESCE(avatar_mime, '') FROM users WHERE id = ?`,
		e.userID).Scan(&rev, &blob, &mime); err != nil {
		t.Fatalf("read avatar state: %v", err)
	}
	return rev, blob, mime
}

func TestSyncSystemAvatarLifecycle(t *testing.T) {
	ctx := context.Background()
	e := newPolicyEnv(t)
	avatarRel := "system/avatars/" + itoa(e.userID) + "/avatar.png"
	writeAssetFile(t, e, avatarRel, []byte("first-avatar"))

	rep, err := e.svc.SyncOnce(ctx)
	if err != nil {
		t.Fatalf("sync add: %v", err)
	}
	if rep.AddedAssets != 1 {
		t.Fatalf("add assets = %d, want 1: %+v", rep.AddedAssets, rep)
	}
	a, err := e.db.SystemAsset(ctx, "avatar", e.userID)
	if err != nil {
		t.Fatalf("asset: %v", err)
	}
	if a.PolicyID != e.first || a.DiskPath != avatarRel || a.Mime != "image/png" || a.Size != int64(len("first-avatar")) || a.SHA256 == "" {
		t.Fatalf("asset = %+v", a)
	}
	rev, blob, mime := avatarState(t, e)
	if rev <= 0 || blob.Valid || mime != "" {
		t.Fatalf("linked avatar state rev=%d blob=%v mime=%q", rev, blob, mime)
	}
	firstRev := rev

	// Another pass is a no-op, including keeping the cache token stable.
	rep, err = e.svc.SyncOnce(ctx)
	if err != nil || rep.AddedAssets+rep.UpdatedAssets+rep.RemovedAssets != 0 {
		t.Fatalf("idle sync report=%+v err=%v", rep, err)
	}
	rev, _, _ = avatarState(t, e)
	if rev != firstRev {
		t.Fatalf("idle sync changed avatar rev from %d to %d", firstRev, rev)
	}

	// A same-path content replacement updates metadata and the cache token.
	writeAssetFile(t, e, avatarRel, []byte("second-avatar-is-longer"))
	rep, err = e.svc.SyncOnce(ctx)
	if err != nil {
		t.Fatalf("sync update: %v", err)
	}
	if rep.UpdatedAssets != 1 {
		t.Fatalf("update assets = %d, want 1: %+v", rep.UpdatedAssets, rep)
	}
	a2, _ := e.db.SystemAsset(ctx, "avatar", e.userID)
	if a2.SHA256 == a.SHA256 || a2.Revision <= a.Revision || a2.Size != int64(len("second-avatar-is-longer")) {
		t.Fatalf("asset after edit = %+v, old = %+v", a2, a)
	}
	rev2, _, _ := avatarState(t, e)
	if rev2 <= rev {
		t.Fatalf("avatar rev did not advance: %d -> %d", rev, rev2)
	}

	// An external removal is permanent: no row and no legacy fallback link.
	if err := os.Remove(mustAbs(t, e, avatarRel)); err != nil {
		t.Fatalf("remove: %v", err)
	}
	rep, err = e.svc.SyncOnce(ctx)
	if err != nil || rep.RemovedAssets != 1 {
		t.Fatalf("remove assets report=%+v err=%v", rep, err)
	}
	if _, err := e.db.SystemAsset(ctx, "avatar", e.userID); apperr.CodeOf(err) != apperr.CodeNotFound {
		t.Fatalf("asset after remove err=%v, want not found", err)
	}
	rev3, blob3, mime3 := avatarState(t, e)
	if rev3 != 0 || blob3.Valid || mime3 != "" {
		t.Fatalf("avatar state after removal rev=%d blob=%v mime=%q", rev3, blob3, mime3)
	}
}

func TestSyncSystemLogoAndCandidateRules(t *testing.T) {
	ctx := context.Background()
	e := newPolicyEnv(t)
	writeAssetFile(t, e, "system/logo/logo.jpg", []byte("logo-bytes"))
	writeAssetFile(t, e, "system/logo/not-logo.png", []byte("ignored"))
	writeAssetFile(t, e, "system/logo/logo.gif", []byte("gif-logo-ignored"))
	writeAssetFile(t, e, "system/avatars/999999/avatar.gif", []byte("unknown-user"))
	writeAssetFile(t, e, "system/avatars/bad/avatar.png", []byte("bad-id"))
	writeAssetFile(t, e, "system/avatars/"+itoa(e.userID)+"/avatar.png", []byte("avatar"))
	writeAssetFile(t, e, "system/avatars/"+itoa(e.userID)+"/avatar.gif", []byte("gif-avatar"))
	// A file outside the visible layout must not be imported.
	writeAssetFile(t, e, "system/avatars/"+itoa(e.userID)+"/random.png", []byte("not-avatar"))

	rep, err := e.svc.SyncOnce(ctx)
	if err != nil {
		t.Fatalf("sync: %v", err)
	}
	if rep.AddedAssets != 2 {
		t.Fatalf("assets added = %d, want one logo and one avatar: %+v", rep.AddedAssets, rep)
	}
	logo, err := e.db.SystemAsset(ctx, "logo", 0)
	if err != nil || logo.Mime != "image/jpeg" || logo.DiskPath != "system/logo/logo.jpg" {
		t.Fatalf("logo = %+v err=%v", logo, err)
	}
	avatar, err := e.db.SystemAsset(ctx, "avatar", e.userID)
	if err != nil || avatar.Mime != "image/gif" || avatar.DiskPath != "system/avatars/"+itoa(e.userID)+"/avatar.gif" {
		t.Fatalf("avatar = %+v err=%v", avatar, err)
	}
	// Only one logo and one avatar row may exist; the extra candidates were
	// not inserted into system_assets.
	assets, err := e.db.SystemAssets(ctx)
	if err != nil || len(assets) != 2 {
		t.Fatalf("system assets = %+v err=%v", assets, err)
	}

	// Removing the preferred candidate switches to the next valid file.
	if err := os.Remove(mustAbs(t, e, "system/avatars/"+itoa(e.userID)+"/avatar.gif")); err != nil {
		t.Fatalf("remove preferred avatar: %v", err)
	}
	rep, err = e.svc.SyncOnce(ctx)
	if err != nil || rep.UpdatedAssets != 1 {
		t.Fatalf("switch avatar report=%+v err=%v", rep, err)
	}
	avatar, err = e.db.SystemAsset(ctx, "avatar", e.userID)
	if err != nil || avatar.Mime != "image/png" || avatar.DiskPath != avatarRelFor(e.userID) {
		t.Fatalf("fallback avatar = %+v err=%v", avatar, err)
	}

	if err := os.Remove(mustAbs(t, e, "system/logo/logo.jpg")); err != nil {
		t.Fatalf("remove logo: %v", err)
	}
	rep, err = e.svc.SyncOnce(ctx)
	if err != nil || rep.RemovedAssets != 1 {
		t.Fatalf("remove logo report=%+v err=%v", rep, err)
	}
	if _, err := e.db.SystemAsset(ctx, "logo", 0); apperr.CodeOf(err) != apperr.CodeNotFound {
		t.Fatalf("logo row err=%v, want not found", err)
	}
}

func avatarRelFor(userID int64) string {
	return "system/avatars/" + itoa(userID) + "/avatar.png"
}

func itoa(v int64) string { return strconv.FormatInt(v, 10) }

func mustAbs(t *testing.T, e *policyEnv, rel string) string {
	t.Helper()
	st, err := e.svc.Store(context.Background(), e.root)
	if err != nil {
		t.Fatalf("store: %v", err)
	}
	abs, err := st.Abs(rel)
	if err != nil {
		t.Fatalf("abs: %v", err)
	}
	return abs
}

func TestSyncAssetClearsLegacyPointers(t *testing.T) {
	ctx := context.Background()
	e := newPolicyEnv(t)
	blob, _, err := e.db.InsertBlobInPolicy(ctx, e.first, "oldblobsha", 10)
	if err != nil {
		t.Fatalf("insert blob: %v", err)
	}
	if _, err := e.db.ExecContext(ctx,
		`UPDATE users SET avatar_blob_id = ?, avatar_mime = 'image/png', avatar_rev = 0 WHERE id = ?`,
		blob.ID, e.userID); err != nil {
		t.Fatalf("attach legacy avatar: %v", err)
	}
	if err := e.db.SetSetting(ctx, sqlstore.SettingSiteLogoBlobID, "999"); err != nil {
		t.Fatalf("set legacy logo: %v", err)
	}
	if err := e.db.SetSetting(ctx, sqlstore.SettingSiteLogoMime, "image/png"); err != nil {
		t.Fatalf("set legacy logo mime: %v", err)
	}
	writeAssetFile(t, e, avatarRelFor(e.userID), []byte("avatar"))
	writeAssetFile(t, e, "system/logo/logo.png", []byte("logo"))
	if _, err := e.svc.SyncOnce(ctx); err != nil {
		t.Fatalf("sync: %v", err)
	}
	rev, blobID, mime := avatarState(t, e)
	if rev <= 0 || blobID.Valid || mime != "" {
		t.Fatalf("avatar legacy pointer not cleared: rev=%d blob=%v mime=%q", rev, blobID, mime)
	}
	if _, err := e.db.BlobByID(ctx, blob.ID); apperr.CodeOf(err) != apperr.CodeNotFound {
		t.Fatalf("legacy avatar blob err=%v, want released", err)
	}
	if raw, _, err := e.db.Setting(ctx, sqlstore.SettingSiteLogoBlobID); err != nil || raw != "" {
		t.Fatalf("legacy logo setting=%q err=%v, want empty", raw, err)
	}
	if raw, _, err := e.db.Setting(ctx, sqlstore.SettingSiteLogoMime); err != nil || raw != "" {
		t.Fatalf("legacy logo mime=%q err=%v, want empty", raw, err)
	}
}
