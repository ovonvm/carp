package files

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"testing"
	"time"

	"carp/internal/domain/access"
	domainfiles "carp/internal/domain/files"
	"carp/internal/domain/groups"
	domainidentity "carp/internal/domain/identity"
	sqlstore "carp/internal/infra/sql"
	"carp/internal/platform/apperr"
)

func enableManualSyncFor(t *testing.T, e *policyEnv, ids ...int64) {
	t.Helper()
	ctx := context.Background()
	if err := e.db.SetSetting(ctx, sqlstore.SettingManualSyncEnabled, "1"); err != nil {
		t.Fatalf("enable manual sync: %v", err)
	}
	raw, err := json.Marshal(ids)
	if err != nil {
		t.Fatalf("marshal manual sync users: %v", err)
	}
	if err := e.db.SetSetting(ctx, sqlstore.SettingManualSyncUserIDs, string(raw)); err != nil {
		t.Fatalf("set manual sync users: %v", err)
	}
}

func resetManualSyncGate(e *policyEnv) {
	e.svc.manualMu.Lock()
	e.svc.manualRunning = false
	e.svc.manualRunningUser = 0
	e.svc.manualGlobalUntil = time.Time{}
	e.svc.manualCooldowns = make(map[int64]manualSyncCooldown)
	e.svc.manualMu.Unlock()
}

// requestManualSyncNow clears the cooldown gate so a test can exercise several
// passes without sleeping. Cooldown behaviour itself is covered separately.
func requestManualSyncNow(t *testing.T, e *policyEnv, userID int64) SyncReport {
	t.Helper()
	resetManualSyncGate(e)
	rep, err := e.svc.RequestManualSync(context.Background(), userID)
	if err != nil {
		t.Fatalf("manual sync user %d: %v", userID, err)
	}
	return rep
}

func addManualUser(t *testing.T, e *policyEnv, name string) (int64, access.Principal) {
	t.Helper()
	ctx := context.Background()
	roleID, err := e.db.RoleIDByCode(ctx, "user")
	if err != nil {
		t.Fatalf("role: %v", err)
	}
	user, err := e.db.CreateUser(ctx, domainidentity.User{
		Username: name, UsernameFolded: name, DisplayName: name,
		PasswordHash: "x", RoleID: roleID, Status: domainidentity.StatusActive,
	})
	if err != nil {
		t.Fatalf("create user %q: %v", name, err)
	}
	p := access.Principal{
		UserID: user.ID, Username: name, Role: "user",
		Perms: access.NewPermSet(access.AllActions...),
	}
	if _, err := e.svc.Parent(ctx, p, 0); err != nil {
		t.Fatalf("root for %q: %v", name, err)
	}
	return user.ID, p
}

func manualDirectNode(t *testing.T, e *policyEnv, ownerID int64, path string) *sqlstore.DirectNode {
	t.Helper()
	snap, err := e.db.DirectSnapshot(context.Background())
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	for i := range snap {
		n := &snap[i]
		if n.OwnerID == ownerID && n.GroupID == nil && n.Path == path {
			return n
		}
	}
	return nil
}

func manualUsedBytes(t *testing.T, e *policyEnv, userID int64) int64 {
	t.Helper()
	var used int64
	if err := e.db.QueryRowContext(context.Background(),
		`SELECT used_bytes FROM users WHERE id = ?`, userID).Scan(&used); err != nil {
		t.Fatalf("read used_bytes for %d: %v", userID, err)
	}
	return used
}

func TestManualSyncPermissionAndCooldown(t *testing.T) {
	ctx := context.Background()
	e := newPolicyEnv(t)

	status, err := e.svc.ManualSyncStatus(ctx, e.userID)
	if err != nil || status.Enabled {
		t.Fatalf("default status = %+v err=%v, want disabled", status, err)
	}
	if _, err := e.svc.RequestManualSync(ctx, e.userID); err == nil {
		t.Fatal("disabled user was allowed to sync")
	} else if ae, ok := apperr.From(err); !ok || ae.Code != apperr.CodeForbidden ||
		ae.HTTPStatus != 403 || ae.Reason != "manual_sync_disabled" || ae.Message != "当前账号未开启手动同步" {
		t.Fatalf("disabled request err = %#v", err)
	}

	bobID, _ := addManualUser(t, e, "bob")
	enableManualSyncFor(t, e, e.userID)
	if st, err := e.svc.ManualSyncStatus(ctx, bobID); err != nil || st.Enabled {
		t.Fatalf("non-whitelisted bob status = %+v err=%v", st, err)
	}
	if _, err := e.svc.RequestManualSync(ctx, bobID); apperr.CodeOf(err) != apperr.CodeForbidden {
		t.Fatalf("non-whitelisted bob request err = %v", err)
	}
	enableManualSyncFor(t, e, e.userID, bobID)

	rep, err := e.svc.RequestManualSync(ctx, e.userID)
	if err != nil {
		t.Fatalf("first manual sync: %v", err)
	}
	if rep.Scopes != 1 {
		t.Fatalf("first report = %+v, want one personal scope", rep)
	}
	status, err = e.svc.ManualSyncStatus(ctx, e.userID)
	if err != nil || !status.Enabled || status.Locked || status.Running || status.RunningByMe ||
		status.CooldownSeconds <= 0 || status.CooldownSeconds > 60 {
		t.Fatalf("status after first sync = %+v err=%v", status, err)
	}

	// A click during the personal cooldown doubles it until 600 seconds, at
	// which point it locks. Additional clicks must not extend beyond 600.
	for _, want := range []int{120, 240, 480, 600, 600} {
		_, err := e.svc.RequestManualSync(ctx, e.userID)
		ae, ok := apperr.From(err)
		if !ok || ae.Code != apperr.CodeTooManyAttempts || ae.HTTPStatus != 429 || ae.RetryAfter != want {
			t.Fatalf("cooldown click want retry-after %d, got %#v", want, err)
		}
		wantReason := "manual_sync_cooldown"
		if want == 600 {
			wantReason = "manual_sync_locked"
		}
		if ae.Reason != wantReason {
			t.Fatalf("cooldown click retry-after %d reason = %q, want %q", want, ae.Reason, wantReason)
		}
	}
	status, err = e.svc.ManualSyncStatus(ctx, e.userID)
	if err != nil || !status.Locked || status.CooldownSeconds <= 0 || status.CooldownSeconds > 600 {
		t.Fatalf("locked status = %+v err=%v", status, err)
	}

	// Expire the simulated cooldown: the account unlocks and a fresh pass
	// starts again at 60 seconds.
	e.svc.manualMu.Lock()
	cd := e.svc.manualCooldowns[e.userID]
	cd.Until = time.Now().Add(-time.Second)
	e.svc.manualCooldowns[e.userID] = cd
	e.svc.manualGlobalUntil = time.Now().Add(-time.Second)
	e.svc.manualMu.Unlock()
	status, _ = e.svc.ManualSyncStatus(ctx, e.userID)
	if status.Locked || status.CooldownSeconds != 0 {
		t.Fatalf("status after expiry = %+v", status)
	}
	if _, err := e.svc.RequestManualSync(ctx, e.userID); err != nil {
		t.Fatalf("sync after expiry: %v", err)
	}
	status, _ = e.svc.ManualSyncStatus(ctx, e.userID)
	if status.Locked || status.CooldownSeconds <= 0 || status.CooldownSeconds > 60 {
		t.Fatalf("status after fresh pass = %+v", status)
	}

	// Another user hits the global cooldown without receiving a personal
	// penalty of their own.
	_, err = e.svc.RequestManualSync(ctx, bobID)
	ae, ok := apperr.From(err)
	if !ok || ae.Code != apperr.CodeTooManyAttempts || ae.Reason != "manual_sync_cooldown" ||
		ae.Message != "同步任务冷却中，请稍后再试" || ae.RetryAfter <= 0 {
		t.Fatalf("bob during global cooldown err = %#v", err)
	}
	bobStatus, _ := e.svc.ManualSyncStatus(ctx, bobID)
	if bobStatus.CooldownSeconds != 0 || bobStatus.GlobalCooldownSeconds <= 0 {
		t.Fatalf("bob status after global rejection = %+v", bobStatus)
	}

	// Single-flight: another account's running flag block a new request with
	// the API message and without creating a penalty.
	resetManualSyncGate(e)
	e.svc.manualMu.Lock()
	e.svc.manualRunning = true
	e.svc.manualRunningUser = bobID
	e.svc.manualMu.Unlock()
	if st, _ := e.svc.ManualSyncStatus(ctx, e.userID); !st.Running || st.RunningByMe {
		t.Fatalf("alice status while bob runs = %+v", st)
	}
	_, err = e.svc.RequestManualSync(ctx, e.userID)
	ae, ok = apperr.From(err)
	if !ok || ae.Code != apperr.CodeInvalidState || ae.HTTPStatus != 409 || ae.Reason != "manual_sync_running" ||
		ae.Message != "已有同步任务正在进行，请稍后再试" {
		t.Fatalf("single-flight err = %#v", err)
	}
	if st, _ := e.svc.ManualSyncStatus(ctx, bobID); !st.Running || !st.RunningByMe {
		t.Fatalf("bob status while bob runs = %+v", st)
	}
	resetManualSyncGate(e)
}

func TestManualSyncPersonalTreeMetadataAndQuota(t *testing.T) {
	ctx := context.Background()
	e := newPolicyEnv(t)
	enableManualSyncFor(t, e, e.userID)

	baseRel := domainfiles.DiskRoot(e.userID, nil)
	noteRel := baseRel + "/docs/note.txt"
	noteAbs := mustAbs(t, e, noteRel)
	writeAssetFile(t, e, noteRel, []byte("hello"))
	info, err := os.Stat(noteAbs)
	if err != nil {
		t.Fatalf("stat note: %v", err)
	}
	oldMtime := info.ModTime()

	rep := requestManualSyncNow(t, e, e.userID)
	if rep.Scopes != 1 || rep.AddedDirs != 1 || rep.AddedFiles != 1 || rep.UpdatedFiles != 0 {
		t.Fatalf("import report = %+v", rep)
	}
	note := manualDirectNode(t, e, e.userID, "docs/note.txt")
	if note == nil || note.SHA256 == "" || note.Size != 5 || !note.DirectFile {
		t.Fatalf("imported note = %+v", note)
	}
	before, err := e.svc.Node(ctx, e.p, note.ID)
	if err != nil {
		t.Fatalf("node before edits: %v", err)
	}
	obj, err := e.db.FileObject(ctx, note.ID)
	if err != nil {
		t.Fatalf("file object before edits: %v", err)
	}
	if got := usedBytes(t, e); got != 5 {
		t.Fatalf("used after import = %d, want 5", got)
	}

	// A touch makes it re-hash. Content is unchanged, so the node revision is
	// kept while the new mtime is stored for the next fast path.
	touched := oldMtime.Add(2 * time.Second)
	if err := os.Chtimes(noteAbs, touched, touched); err != nil {
		t.Fatalf("touch: %v", err)
	}
	fi, _ := os.Stat(noteAbs)
	touchedNS := fi.ModTime().UnixNano()
	rep = requestManualSyncNow(t, e, e.userID)
	if rep.UpdatedFiles != 0 {
		t.Fatalf("touch-only report = %+v, want no content update", rep)
	}
	obj, _ = e.db.FileObject(ctx, note.ID)
	afterTouch, _ := e.svc.Node(ctx, e.p, note.ID)
	if obj.SHA256 != note.SHA256 || obj.MtimeNS != touchedNS || afterTouch.Rev != before.Rev {
		t.Fatalf("touch-only state: obj=%+v rev=%d (old %d, mtime want %d)", obj, afterTouch.Rev, before.Rev, touchedNS)
	}

	// A real content change bumps node revision, MIME/size/SHA and quota.
	writeAssetFile(t, e, noteRel, []byte("HELLO2"))
	rep = requestManualSyncNow(t, e, e.userID)
	if rep.UpdatedFiles != 1 {
		t.Fatalf("content-change report = %+v", rep)
	}
	afterChange, _ := e.svc.Node(ctx, e.p, note.ID)
	obj2, _ := e.db.FileObject(ctx, note.ID)
	if afterChange.Rev <= before.Rev || afterChange.Size != 6 || obj2.Size != 6 || obj2.SHA256 == obj.SHA256 {
		t.Fatalf("content-change state: node=%+v obj=%+v old=%+v", afterChange, obj2, obj)
	}
	if got := usedBytes(t, e); got != 6 {
		t.Fatalf("used after content change = %d, want 6", got)
	}

	// Same size and mtime are trusted: changing the bytes behind the app's back
	// is not noticed until metadata changes (the explicit manual-sync tradeoff).
	writeAssetFile(t, e, noteRel, []byte("HELLO!"))
	restored := time.Unix(0, obj2.MtimeNS)
	if err := os.Chtimes(noteAbs, restored, restored); err != nil {
		t.Fatalf("restore mtime: %v", err)
	}
	rep = requestManualSyncNow(t, e, e.userID)
	if rep.UpdatedFiles != 0 {
		t.Fatalf("same-metadata report = %+v, want no update", rep)
	}
	objAfterSkip, _ := e.db.FileObject(ctx, note.ID)
	if objAfterSkip.SHA256 != obj2.SHA256 || objAfterSkip.MtimeNS != obj2.MtimeNS {
		t.Fatalf("same-metadata pass changed file object: %+v", objAfterSkip)
	}
	afterSkip, _ := e.svc.Node(ctx, e.p, note.ID)
	if afterSkip.Rev != afterChange.Rev {
		t.Fatalf("same-metadata pass bumped rev: %d -> %d", afterChange.Rev, afterSkip.Rev)
	}

	// A directory replaced by a regular file at the same path is a permanent
	// removal of the old subtree plus a new file node, not a type edit.
	docsRel := baseRel + "/docs"
	if err := os.RemoveAll(mustAbs(t, e, docsRel)); err != nil {
		t.Fatalf("remove docs: %v", err)
	}
	writeAssetFile(t, e, docsRel, []byte("file"))
	rep = requestManualSyncNow(t, e, e.userID)
	if rep.Removed != 1 || rep.AddedFiles != 1 || rep.AddedDirs != 0 {
		t.Fatalf("type-change report = %+v", rep)
	}
	nowFile := manualDirectNode(t, e, e.userID, "docs")
	if nowFile == nil || nowFile.Kind != domainfiles.KindFile || nowFile.Size != 4 || !nowFile.DirectFile {
		t.Fatalf("node after dir->file = %+v", nowFile)
	}
	if got := usedBytes(t, e); got != 4 {
		t.Fatalf("used after type change = %d, want 4", got)
	}

	// A missing direct file is removed, never trashed, and frees quota.
	if err := os.Remove(mustAbs(t, e, docsRel)); err != nil {
		t.Fatalf("remove file: %v", err)
	}
	rep = requestManualSyncNow(t, e, e.userID)
	if rep.Removed != 1 {
		t.Fatalf("delete report = %+v", rep)
	}
	if got := usedBytes(t, e); got != 0 {
		t.Fatalf("used after delete = %d, want 0", got)
	}
	if _, total, err := e.svc.TrashList(ctx, e.p, 10, 0); err != nil || total != 0 {
		t.Fatalf("manual sync created trash entries: total=%d err=%v", total, err)
	}
}

func TestManualSyncOnlyOwnedPersonalFiles(t *testing.T) {
	e := newPolicyEnv(t)
	bobID, _ := addManualUser(t, e, "bob")
	enableManualSyncFor(t, e, e.userID, bobID)

	aliceRel := domainfiles.DiskRoot(e.userID, nil) + "/docs/alice.txt"
	bobRel := domainfiles.DiskRoot(bobID, nil) + "/docs/bob.txt"
	writeAssetFile(t, e, aliceRel, []byte("alice"))
	writeAssetFile(t, e, bobRel, []byte("bob"))

	rep := requestManualSyncNow(t, e, e.userID)
	if rep.AddedDirs != 1 || rep.AddedFiles != 1 {
		t.Fatalf("alice report = %+v", rep)
	}
	if manualDirectNode(t, e, e.userID, "docs/alice.txt") == nil {
		t.Fatal("alice file was not imported")
	}
	if manualDirectNode(t, e, bobID, "docs") != nil || manualDirectNode(t, e, bobID, "docs/bob.txt") != nil {
		t.Fatal("alice's sync imported bob's personal directory")
	}
	if got := manualUsedBytes(t, e, bobID); got != 0 {
		t.Fatalf("bob used bytes after alice sync = %d, want 0", got)
	}

	rep = requestManualSyncNow(t, e, bobID)
	if rep.AddedDirs != 1 || rep.AddedFiles != 1 {
		t.Fatalf("bob report = %+v", rep)
	}
	bobNote := manualDirectNode(t, e, bobID, "docs/bob.txt")
	if bobNote == nil || bobNote.SHA256 == "" || bobNote.Size != 3 {
		t.Fatalf("bob imported note = %+v", bobNote)
	}
	if got := manualUsedBytes(t, e, bobID); got != 3 {
		t.Fatalf("bob used bytes after own sync = %d, want 3", got)
	}

	// Modify only bob's file; an alice pass must leave it alone, and bob's own
	// pass must update it including his quota.
	writeAssetFile(t, e, bobRel, []byte("bob-updated!"))
	rep = requestManualSyncNow(t, e, e.userID)
	if rep.AddedFiles != 0 || rep.UpdatedFiles != 0 || rep.Removed != 0 {
		t.Fatalf("alice report with bob edit = %+v, want no file changes", rep)
	}
	stillOld := manualDirectNode(t, e, bobID, "docs/bob.txt")
	if stillOld == nil || stillOld.SHA256 != bobNote.SHA256 || manualUsedBytes(t, e, bobID) != 3 {
		t.Fatalf("alice sync touched bob's file: %+v used=%d", stillOld, manualUsedBytes(t, e, bobID))
	}
	rep = requestManualSyncNow(t, e, bobID)
	if rep.UpdatedFiles != 1 {
		t.Fatalf("bob update report = %+v", rep)
	}
	if got := manualUsedBytes(t, e, bobID); got != int64(len("bob-updated!")) {
		t.Fatalf("bob used after own update = %d", got)
	}
}

func TestManualSyncLeavesGroupFilesAlone(t *testing.T) {
	ctx := context.Background()
	e := newPolicyEnv(t)
	createdBy := e.userID
	g, _, err := e.db.CreateGroup(ctx, groups.Group{
		Name: "team", NameFolded: "team", CreatedBy: &createdBy,
		MemberPerms: []access.Action{access.ActionRead}, CreatedAt: time.Now().UTC(),
	}, e.userID)
	if err != nil {
		t.Fatalf("create group: %v", err)
	}
	groupRel := fmt.Sprintf("files/groups/%d/team.txt", g.ID)
	groupAbs := mustAbs(t, e, groupRel)
	writeAssetFile(t, e, groupRel, []byte("group"))
	if _, err := e.svc.SyncOnce(ctx); err != nil {
		t.Fatalf("import group: %v", err)
	}
	snap, err := e.db.DirectSnapshot(ctx)
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	var groupNode *sqlstore.DirectNode
	for i := range snap {
		if snap[i].GroupID != nil && snap[i].DirectFile && snap[i].Path == "team.txt" {
			groupNode = &snap[i]
			break
		}
	}
	if groupNode == nil {
		t.Fatalf("group node missing from snapshot: %+v", snap)
	}
	groupObj, _ := e.db.FileObject(ctx, groupNode.ID)
	var groupRev int64
	if err := e.db.QueryRowContext(ctx, `SELECT rev FROM nodes WHERE id = ?`, groupNode.ID).Scan(&groupRev); err != nil {
		t.Fatalf("group rev: %v", err)
	}

	writeAssetFile(t, e, groupRel, []byte("group-changed"))
	enableManualSyncFor(t, e, e.userID)
	rep := requestManualSyncNow(t, e, e.userID)
	if rep.AddedFiles != 0 || rep.UpdatedFiles != 0 || rep.Removed != 0 {
		t.Fatalf("manual report touched group content: %+v", rep)
	}
	afterObj, _ := e.db.FileObject(ctx, groupNode.ID)
	var afterRev int64
	if err := e.db.QueryRowContext(ctx, `SELECT rev FROM nodes WHERE id = ?`, groupNode.ID).Scan(&afterRev); err != nil {
		t.Fatalf("group rev after: %v", err)
	}
	if afterObj.SHA256 != groupObj.SHA256 || afterRev != groupRev {
		t.Fatalf("manual sync changed group file: sha %q -> %q rev %d -> %d",
			groupObj.SHA256, afterObj.SHA256, groupRev, afterRev)
	}
	if fi, err := os.Stat(groupAbs); err != nil || fi.Size() != int64(len("group-changed")) {
		t.Fatalf("group file on disk changed unexpectedly: stat=%v err=%v", fi, err)
	}
}

func TestManualSyncOwnAvatarAndSiteLogo(t *testing.T) {
	ctx := context.Background()
	e := newPolicyEnv(t)
	bobID, _ := addManualUser(t, e, "bob")
	enableManualSyncFor(t, e, e.userID)

	avatarRel := avatarRelFor(e.userID)
	avatarAbs := mustAbs(t, e, avatarRel)
	writeAssetFile(t, e, avatarRel, []byte("first-avatar"))
	writeAssetFile(t, e, "system/logo/logo.jpg", []byte("logo-bytes"))
	bobAvatarRel := avatarRelFor(bobID)
	writeAssetFile(t, e, bobAvatarRel, []byte("bob-avatar"))

	rep := requestManualSyncNow(t, e, e.userID)
	if rep.AddedAssets != 2 {
		t.Fatalf("asset import report = %+v, want avatar and logo", rep)
	}
	avatar, err := e.db.SystemAsset(ctx, "avatar", e.userID)
	if err != nil || avatar.DiskPath != avatarRel || avatar.Mime != "image/png" {
		t.Fatalf("alice avatar = %+v err=%v", avatar, err)
	}
	if _, err := e.db.SystemAsset(ctx, "logo", 0); err != nil {
		t.Fatalf("logo row: %v", err)
	}
	if _, err := e.db.SystemAsset(ctx, "avatar", bobID); apperr.CodeOf(err) != apperr.CodeNotFound {
		t.Fatalf("alice sync imported bob's avatar: %v", err)
	}
	rev, blob, mime := avatarState(t, e)
	if rev <= 0 || blob.Valid || mime != "" {
		t.Fatalf("avatar linked state rev=%d blob=%v mime=%q", rev, blob, mime)
	}

	// A metadata-only touch re-hashes the same bytes without bumping any
	// revision, and records the new mtime so the next pass is fast again.
	info, _ := os.Stat(avatarAbs)
	touched := info.ModTime().Add(3 * time.Second)
	if err := os.Chtimes(avatarAbs, touched, touched); err != nil {
		t.Fatalf("touch avatar: %v", err)
	}
	fi, _ := os.Stat(avatarAbs)
	rep = requestManualSyncNow(t, e, e.userID)
	if rep.UpdatedAssets != 0 || rep.AddedAssets != 0 || rep.RemovedAssets != 0 {
		t.Fatalf("touch-only asset report = %+v", rep)
	}
	touchedAsset, _ := e.db.SystemAsset(ctx, "avatar", e.userID)
	revAfterTouch, _, _ := avatarState(t, e)
	if touchedAsset.SHA256 != avatar.SHA256 || touchedAsset.Revision != avatar.Revision ||
		touchedAsset.MtimeNS != fi.ModTime().UnixNano() || revAfterTouch != rev {
		t.Fatalf("touch-only asset state = %+v (old %+v), avatar rev %d -> %d",
			touchedAsset, avatar, rev, revAfterTouch)
	}

	// Real replacement changes the hash, size, asset revision and avatar token.
	writeAssetFile(t, e, avatarRel, []byte("second-avatar-is-longer"))
	rep = requestManualSyncNow(t, e, e.userID)
	if rep.UpdatedAssets != 1 {
		t.Fatalf("avatar replace report = %+v", rep)
	}
	changed, _ := e.db.SystemAsset(ctx, "avatar", e.userID)
	revAfterChange, _, _ := avatarState(t, e)
	if changed.SHA256 == avatar.SHA256 || changed.Revision <= avatar.Revision || revAfterChange <= revAfterTouch ||
		changed.Size != int64(len("second-avatar-is-longer")) {
		t.Fatalf("changed avatar = %+v revs %d -> %d", changed, revAfterTouch, revAfterChange)
	}

	// Removing the source images permanently removes only alice's avatar and
	// the site logo. Bob's source and any unrelated state stay untouched.
	if err := os.Remove(avatarAbs); err != nil {
		t.Fatalf("remove avatar: %v", err)
	}
	if err := os.Remove(mustAbs(t, e, "system/logo/logo.jpg")); err != nil {
		t.Fatalf("remove logo: %v", err)
	}
	rep = requestManualSyncNow(t, e, e.userID)
	if rep.RemovedAssets != 2 {
		t.Fatalf("asset removal report = %+v", rep)
	}
	if _, err := e.db.SystemAsset(ctx, "avatar", e.userID); apperr.CodeOf(err) != apperr.CodeNotFound {
		t.Fatalf("alice avatar after removal: %v", err)
	}
	if _, err := e.db.SystemAsset(ctx, "logo", 0); apperr.CodeOf(err) != apperr.CodeNotFound {
		t.Fatalf("logo after removal: %v", err)
	}
	revAfterRemove, blobAfterRemove, mimeAfterRemove := avatarState(t, e)
	if revAfterRemove != 0 || blobAfterRemove.Valid || mimeAfterRemove != "" {
		t.Fatalf("avatar state after removal rev=%d blob=%v mime=%q", revAfterRemove, blobAfterRemove, mimeAfterRemove)
	}
	if _, err := os.Stat(mustAbs(t, e, bobAvatarRel)); err != nil {
		t.Fatalf("bob's avatar source was removed by alice sync: %v", err)
	}
	if _, err := e.db.SystemAsset(ctx, "avatar", bobID); apperr.CodeOf(err) != apperr.CodeNotFound {
		t.Fatalf("bob avatar row appeared: %v", err)
	}
}
