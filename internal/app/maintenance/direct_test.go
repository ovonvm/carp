package maintenance

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"testing"
	"time"

	"carp/internal/domain/access"
	domainfiles "carp/internal/domain/files"
	sqlstore "carp/internal/infra/sql"
)

func TestFsckChecksDirectFiles(t *testing.T) {
	ctx := context.Background()
	db, store, registry := newEnv(t)
	userID := ensureUser(t, db)
	policyID := mustPolicy(t, db)
	root, err := db.EnsureRoot(ctx, userID, policyID)
	if err != nil {
		t.Fatalf("root: %v", err)
	}
	content := []byte("direct content")
	sum := sha256.Sum256(content)
	sha := hex.EncodeToString(sum[:])
	diskPath := domainfiles.DiskPath(userID, nil, "direct.txt")
	abs, err := store.Abs(diskPath)
	if err != nil {
		t.Fatalf("abs: %v", err)
	}
	if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(abs, content, 0o644); err != nil {
		t.Fatalf("write: %v", err)
	}
	if _, err := db.CommitCompletedUpload(ctx, access.UserScope(userID, false), sqlstore.CompletedUploadInput{
		ParentID:        root.ID,
		StoragePolicyID: policyID,
		Name:            "direct.txt",
		Path:            "direct.txt",
		Mime:            "text/plain",
		SHA256:          sha,
		Size:            int64(len(content)),
		DiskPath:        diskPath,
		MtimeNS:         time.Now().UnixNano(),
		CreatedAt:       time.Now(),
	}); err != nil {
		t.Fatalf("commit direct node: %v", err)
	}

	rep, err := Fsck(ctx, db, registry, true, false, noLog())
	if err != nil {
		t.Fatalf("fsck: %v", err)
	}
	if rep.DirectFiles != 1 || len(rep.DirectMissing) != 0 || len(rep.DirectSize) != 0 || len(rep.DirectBadContent) != 0 {
		t.Fatalf("healthy direct fsck report: %+v", rep)
	}
	if rep.Issues() != 0 {
		t.Fatalf("healthy direct fsck issues = %d", rep.Issues())
	}

	if err := os.WriteFile(abs, []byte("corrupted!"), 0o644); err != nil {
		t.Fatalf("overwrite: %v", err)
	}
	rep, err = Fsck(ctx, db, registry, true, false, noLog())
	if err != nil {
		t.Fatalf("fsck after corruption: %v", err)
	}
	if len(rep.DirectSize) != 1 || rep.Issues() == 0 {
		t.Fatalf("corrupted direct fsck report: %+v", rep)
	}
}
