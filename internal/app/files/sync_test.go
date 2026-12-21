package files

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"

	"carp/internal/domain/access"
	domainfiles "carp/internal/domain/files"
	"carp/internal/domain/groups"
	sqlstore "carp/internal/infra/sql"
	"carp/internal/platform/apperr"
)

func usedBytes(t *testing.T, e *policyEnv) int64 {
	t.Helper()
	var used int64
	if err := e.db.QueryRowContext(context.Background(),
		`SELECT used_bytes FROM users WHERE id = ?`, e.userID).Scan(&used); err != nil {
		t.Fatalf("read used_bytes: %v", err)
	}
	return used
}

func childNamed(t *testing.T, e *policyEnv, parent domainfiles.Node, name string) domainfiles.Node {
	t.Helper()
	items, _, err := e.svc.Children(context.Background(), e.p, parent, 100, 0)
	if err != nil {
		t.Fatalf("children: %v", err)
	}
	for _, n := range items {
		if n.Name == name {
			return n
		}
	}
	t.Fatalf("child %q not found below %q", name, parent.Path)
	return domainfiles.Node{}
}

func TestSyncImportsUpdatesAndDeletesDirectTree(t *testing.T) {
	ctx := context.Background()
	e := newPolicyEnv(t)
	st, err := e.svc.Store(ctx, e.root)
	if err != nil {
		t.Fatalf("store: %v", err)
	}
	dirRel := domainfiles.DiskRoot(e.userID, nil) + "/docs"
	dirAbs, err := st.Abs(dirRel)
	if err != nil {
		t.Fatalf("abs dir: %v", err)
	}
	if err := os.MkdirAll(dirAbs, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	noteRel := dirRel + "/note.txt"
	noteAbs, err := st.Abs(noteRel)
	if err != nil {
		t.Fatalf("abs note: %v", err)
	}
	if err := os.WriteFile(noteAbs, []byte("hello"), 0o644); err != nil {
		t.Fatalf("write note: %v", err)
	}

	rep, err := e.svc.SyncOnce(ctx)
	if err != nil {
		t.Fatalf("sync import: %v", err)
	}
	if rep.AddedDirs != 1 || rep.AddedFiles != 1 {
		t.Fatalf("import report = %+v, want one dir and one file", rep)
	}
	docs := childNamed(t, e, e.root, "docs")
	note := childNamed(t, e, docs, "note.txt")
	if note.BlobID != nil || note.Size != 5 || note.StoragePolicyID == nil || *note.StoragePolicyID != e.first {
		t.Fatalf("imported note = %+v", note)
	}
	obj, err := e.db.FileObject(ctx, note.ID)
	if err != nil {
		t.Fatalf("file object: %v", err)
	}
	if obj.DiskPath != noteRel || obj.SHA256 == "" {
		t.Fatalf("file object = %+v", obj)
	}
	f, err := e.svc.OpenFile(ctx, note, obj.SHA256)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	got, _ := io.ReadAll(f)
	_ = f.Close()
	if string(got) != "hello" {
		t.Fatalf("content = %q", got)
	}
	if used := usedBytes(t, e); used != 5 {
		t.Fatalf("used after import = %d, want 5", used)
	}

	// A same-size edit with a restored timestamp must still be detected by the
	// content hash and bump the node revision.
	info, err := os.Stat(noteAbs)
	if err != nil {
		t.Fatalf("stat: %v", err)
	}
	oldMtime := info.ModTime()
	if err := os.WriteFile(noteAbs, []byte("HELLO"), 0o644); err != nil {
		t.Fatalf("rewrite: %v", err)
	}
	if err := os.Chtimes(noteAbs, oldMtime, oldMtime); err != nil {
		t.Fatalf("chtimes: %v", err)
	}
	rep, err = e.svc.SyncOnce(ctx)
	if err != nil {
		t.Fatalf("sync update: %v", err)
	}
	if rep.UpdatedFiles != 1 {
		t.Fatalf("update report = %+v, want one updated file", rep)
	}
	updated, err := e.svc.Node(ctx, e.p, note.ID)
	if err != nil {
		t.Fatalf("node after update: %v", err)
	}
	if updated.Rev <= note.Rev {
		t.Fatalf("revision did not advance: before %d after %d", note.Rev, updated.Rev)
	}
	obj2, _ := e.db.FileObject(ctx, note.ID)
	if obj2.SHA256 == obj.SHA256 || obj2.Size != 5 {
		t.Fatalf("file object after update = %+v", obj2)
	}

	// Delete one file and add another from outside the application.
	if err := os.Remove(noteAbs); err != nil {
		t.Fatalf("remove: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dirAbs, "added.bin"), []byte{1, 2, 3}, 0o644); err != nil {
		t.Fatalf("write added: %v", err)
	}
	rep, err = e.svc.SyncOnce(ctx)
	if err != nil {
		t.Fatalf("sync delete/add: %v", err)
	}
	if rep.Removed != 1 || rep.AddedFiles != 1 {
		t.Fatalf("delete/add report = %+v", rep)
	}
	if _, err := e.svc.Node(ctx, e.p, note.ID); apperr.CodeOf(err) != apperr.CodeNotFound {
		t.Fatalf("removed node error = %v, want not found", err)
	}
	added := childNamed(t, e, docs, "added.bin")
	if added.Size != 3 {
		t.Fatalf("added size = %d", added.Size)
	}
	if used := usedBytes(t, e); used != 3 {
		t.Fatalf("used after delete/add = %d, want 3", used)
	}
	if _, total, err := e.svc.TrashList(ctx, e.p, 10, 0); err != nil || total != 0 {
		t.Fatalf("external delete created trash entries: total=%d err=%v", total, err)
	}

	// Removing the physical directory removes its still-present direct child and
	// then the directory itself, without leaving trash behind.
	if err := os.RemoveAll(dirAbs); err != nil {
		t.Fatalf("removeall: %v", err)
	}
	rep, err = e.svc.SyncOnce(ctx)
	if err != nil {
		t.Fatalf("sync remove dir: %v", err)
	}
	if rep.Removed != 1 {
		t.Fatalf("remove dir report = %+v, want one top-level removal", rep)
	}
	if items, total, err := e.svc.Children(ctx, e.p, e.root, 100, 0); err != nil || total != 0 || len(items) != 0 {
		t.Fatalf("root children after remove: total=%d items=%d err=%v", total, len(items), err)
	}
	if used := usedBytes(t, e); used != 0 {
		t.Fatalf("used after remove = %d, want 0", used)
	}
}

func TestSyncGroupFileOwnedByCreator(t *testing.T) {
	ctx := context.Background()
	e := newPolicyEnv(t)
	createdBy := e.userID
	g, rootID, err := e.db.CreateGroup(ctx, groups.Group{
		Name: "team", NameFolded: "team", CreatedBy: &createdBy,
		MemberPerms: []access.Action{access.ActionRead}, CreatedAt: time.Now().UTC(),
	}, e.userID)
	if err != nil {
		t.Fatalf("create group: %v", err)
	}
	st, err := e.svc.Store(ctx, e.root)
	if err != nil {
		t.Fatalf("store: %v", err)
	}
	rel := fmt.Sprintf("files/groups/%d/team.txt", g.ID)
	abs, err := st.Abs(rel)
	if err != nil {
		t.Fatalf("abs: %v", err)
	}
	if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(abs, []byte("group"), 0o644); err != nil {
		t.Fatalf("write: %v", err)
	}
	rep, err := e.svc.SyncOnce(ctx)
	if err != nil {
		t.Fatalf("sync: %v", err)
	}
	if rep.AddedFiles != 1 {
		t.Fatalf("group report = %+v", rep)
	}
	snap, err := e.db.DirectSnapshot(ctx)
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	var found *sqlstore.DirectNode
	for i := range snap {
		if snap[i].Path == "team.txt" && snap[i].GroupID != nil && *snap[i].GroupID == g.ID {
			found = &snap[i]
		}
	}
	if found == nil {
		t.Fatalf("group file not imported; root %d snapshot %+v", rootID, snap)
	}
	if found.OwnerID != e.userID || found.ParentID == nil || *found.ParentID != rootID || !found.DirectFile {
		t.Fatalf("group file node = %+v", found)
	}
	if used := usedBytes(t, e); used != 5 {
		t.Fatalf("group file used = %d, want 5", used)
	}
}
