package files

import (
	"context"
	"strconv"
	"time"

	"carp/internal/domain/access"
	domainfiles "carp/internal/domain/files"
	"carp/internal/infra/sql"
	"carp/internal/platform/apperr"
)

// TrashEntry is one top-level item in the recycle bin.
type TrashEntry struct {
	Node      domainfiles.Node
	ExpiresAt time.Time
}

// TrashRetentionDays reads settings.trash_retention_days with the M2 default.
func (s *Service) TrashRetentionDays(ctx context.Context) int {
	fallback := sqlstore.DefaultTrashRetentionDays
	raw, ok, err := s.db.Setting(ctx, sqlstore.SettingTrashRetentionDays)
	if err != nil || !ok || raw == "" {
		return fallback
	}
	days, err := strconv.Atoi(raw)
	if err != nil || days < 1 || days > 3650 {
		return fallback
	}
	return days
}

// Trash moves a node (and, for directories, its subtree by parentage) to the
// recycle bin. Quota stays reserved until purge.
func (s *Service) Trash(ctx context.Context, p access.Principal, node domainfiles.Node) (domainfiles.Node, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	sc := access.ScopeFor(p)
	if err := sc.Validate(); err != nil {
		return domainfiles.Node{}, err
	}
	cur, err := s.db.NodeByID(ctx, sc, node.ID)
	if err != nil {
		return domainfiles.Node{}, err
	}
	store, err := s.Store(ctx, cur)
	if err != nil {
		return domainfiles.Node{}, err
	}
	src := s.physicalPath(ctx, cur)
	dst := domainfiles.TrashDiskPath(sc.UserID, cur.ID, cur.Path)
	moved := false
	if src != "" && src != dst {
		exists, xerr := store.Exists(src)
		if xerr != nil {
			return domainfiles.Node{}, apperr.ErrInternal.WithCause(xerr)
		}
		if exists {
			if err := store.MovePath(src, dst); err != nil {
				return domainfiles.Node{}, apperr.ErrInternal.WithCause(err)
			}
			moved = true
		}
	}
	out, err := s.db.TrashNode(ctx, sc, cur.ID, time.Now())
	if err != nil {
		if moved {
			if rerr := store.MovePath(dst, src); rerr != nil && s.log != nil {
				s.log.Error("rollback trash move failed", "node_id", cur.ID, "err", rerr)
			}
		}
		return domainfiles.Node{}, err
	}
	return out, nil
}

// TrashList returns top-level recycle bin entries plus the total count.
func (s *Service) TrashList(ctx context.Context, p access.Principal, limit, offset int) ([]TrashEntry, int, error) {
	sc := access.ScopeFor(p)
	if err := sc.Validate(); err != nil {
		return nil, 0, err
	}
	nodes, total, err := s.db.ListTrash(ctx, sc, limit, offset)
	if err != nil {
		return nil, 0, err
	}
	days := s.TrashRetentionDays(ctx)
	out := make([]TrashEntry, 0, len(nodes))
	for _, n := range nodes {
		e := TrashEntry{Node: n}
		if n.TrashedAt != nil {
			e.ExpiresAt = n.TrashedAt.Add(time.Duration(days) * 24 * time.Hour)
		}
		out = append(out, e)
	}
	return out, total, nil
}

// Restore puts a trashed node back, renaming on conflict.
func (s *Service) Restore(ctx context.Context, p access.Principal, node domainfiles.Node) (domainfiles.Node, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	sc := access.ScopeFor(p)
	if err := sc.Validate(); err != nil {
		return domainfiles.Node{}, err
	}
	cur, err := s.db.NodeByID(ctx, sc, node.ID)
	if err != nil {
		return domainfiles.Node{}, err
	}
	store, err := s.Store(ctx, cur)
	if err != nil {
		return domainfiles.Node{}, err
	}
	src := s.physicalPath(ctx, cur)
	if src == "" {
		src = domainfiles.TrashDiskPath(cur.OwnerID, cur.ID, cur.Path)
	}
	srcExists := false
	if cur.State == domainfiles.StateTrashed {
		if exists, xerr := store.Exists(src); xerr == nil {
			srcExists = exists
		}
	}
	nn, err := s.db.RestoreNode(ctx, sc, cur.ID, time.Now())
	if err != nil {
		return domainfiles.Node{}, err
	}
	if srcExists {
		dst := domainfiles.DiskPath(nn.OwnerID, nn.GroupID, nn.Path)
		if err := store.MovePath(src, dst); err != nil {
			if s.log != nil {
				s.log.Error("restore file move failed", "node_id", nn.ID, "from", src, "to", dst, "err", err)
			}
			return domainfiles.Node{}, apperr.ErrInternal.WithCause(err)
		}
		// The quarantine folder may still hold now-empty parent directories.
		_ = store.RemoveTree(domainfiles.TrashDiskRoot(cur.OwnerID, cur.ID))
	}
	return nn, nil
}

// PurgeGroup permanently deletes a node inside a group space. 组共享空间没有
// 回收站：DELETE 语义就是永久删除，需要 delete 权限（由 transport 层判定）。
// 个人空间的 Purge 走回收站清理，两者共用底层子树删除与配额清算。
func (s *Service) PurgeGroup(ctx context.Context, p access.Principal, node domainfiles.Node) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	sc := access.ScopeFor(p)
	if err := sc.Validate(); err != nil {
		return err
	}
	orphans, err := s.db.PurgeGroupNode(ctx, sc, node.ID, time.Now())
	if err != nil {
		return err
	}
	s.removeObjects(orphans)
	return nil
}

// Purge permanently deletes a node and its subtree, releasing quota and
// deleting objects that lost their last reference.
func (s *Service) Purge(ctx context.Context, p access.Principal, node domainfiles.Node) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	sc := access.ScopeFor(p)
	if err := sc.Validate(); err != nil {
		return err
	}
	orphans, err := s.db.PurgeNode(ctx, sc, node.ID, time.Now())
	if err != nil {
		return err
	}
	s.removeObjects(orphans)
	return nil
}

// EmptyTrash purges every top-level trashed entry of the caller.
func (s *Service) EmptyTrash(ctx context.Context, p access.Principal) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	sc := access.ScopeFor(p)
	if err := sc.Validate(); err != nil {
		return 0, err
	}
	n, orphans, err := s.db.EmptyTrash(ctx, sc, time.Now())
	if err != nil {
		return 0, err
	}
	s.removeObjects(orphans)
	return n, nil
}

// PurgeExpiredTrash removes trash entries older than the configured retention.
// It is maintenance code and runs across all owners.
func (s *Service) PurgeExpiredTrash(ctx context.Context, limit int) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	days := s.TrashRetentionDays(ctx)
	cutoff := time.Now().Add(-time.Duration(days) * 24 * time.Hour)
	n, orphans, err := s.db.PurgeExpiredTrash(ctx, cutoff, limit)
	if err != nil {
		return 0, err
	}
	s.removeObjects(orphans)
	return n, nil
}

// Move renames and/or moves a node, guarded by the revision the client read.
func (s *Service) Move(ctx context.Context, p access.Principal, node domainfiles.Node, parentRef *int64, newName *string, revision string) (domainfiles.Node, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	sc := access.ScopeFor(p)
	if err := sc.Validate(); err != nil {
		return domainfiles.Node{}, err
	}
	cur, err := s.db.NodeByID(ctx, sc, node.ID)
	if err != nil {
		return domainfiles.Node{}, err
	}
	store, err := s.Store(ctx, cur)
	if err != nil {
		return domainfiles.Node{}, err
	}
	src := s.physicalPath(ctx, cur)
	nn, err := s.db.MoveNode(ctx, sc, cur.ID, parentRef, newName, revision, time.Now())
	if err != nil {
		return domainfiles.Node{}, err
	}
	if src == "" {
		return nn, nil
	}
	exists, xerr := store.Exists(src)
	if xerr != nil {
		return domainfiles.Node{}, apperr.ErrInternal.WithCause(xerr)
	}
	if !exists {
		return nn, nil
	}
	dst := domainfiles.DiskPath(nn.OwnerID, nn.GroupID, nn.Path)
	if dst == src {
		return nn, nil
	}
	if err := store.MovePath(src, dst); err != nil {
		// The database move succeeded; put the logical tree back so a filesystem
		// failure cannot make a file appear in the new place in listings while
		// its bytes stayed in the old one.
		if cur.ParentID != nil {
			oldParent, oldName := *cur.ParentID, cur.Name
			_, rerr := s.db.MoveNode(ctx, sc, nn.ID, &oldParent, &oldName,
				strconv.FormatInt(nn.Rev, 10), time.Now())
			if rerr != nil && s.log != nil {
				s.log.Error("rollback move failed", "node_id", nn.ID, "err", rerr)
			}
		}
		if e, ok := store.Exists(dst); ok == nil && e {
			return domainfiles.Node{}, apperr.ErrNameConflict
		}
		return domainfiles.Node{}, apperr.ErrInternal.WithCause(err)
	}
	return nn, nil
}

// physicalPath returns the actual visible/quarantine path for a node. Legacy
// blob nodes have no direct-storage row and return "" (no disk operation is
// needed for them). Directories are mirrored by their logical path.
func (s *Service) physicalPath(ctx context.Context, n domainfiles.Node) string {
	if n.Kind == domainfiles.KindFile {
		obj, err := s.db.FileObject(ctx, n.ID)
		if err == nil {
			return obj.DiskPath
		}
		if apperr.CodeOf(err) != apperr.CodeNotFound && s.log != nil {
			s.log.Warn("load file object path", "node_id", n.ID, "err", err)
		}
		return ""
	}
	if n.State == domainfiles.StateTrashed {
		return domainfiles.TrashDiskPath(n.OwnerID, n.ID, n.Path)
	}
	return domainfiles.DiskPath(n.OwnerID, n.GroupID, n.Path)
}

// removeObjects deletes objects whose last blob reference disappeared. Each
// orphan names the policy it belongs to, so the file is removed from its own
// root. Missing files are fine (idempotent); the error is logged and left to
// `carp gc`.
func (s *Service) removeObjects(orphans []sqlstore.OrphanObject) {
	for _, o := range orphans {
		store, err := s.registry.Get(context.Background(), o.StoragePolicyID)
		if err != nil {
			if s.log != nil {
				s.log.Warn("resolve orphan storage policy failed",
					"policy_id", o.StoragePolicyID, "sha256", o.SHA256, "err", err)
			}
			continue
		}
		var removeErr error
		switch {
		case o.DiskPath != "" && o.Tree:
			removeErr = store.RemoveTree(o.DiskPath)
		case o.DiskPath != "":
			removeErr = store.RemovePath(o.DiskPath)
		default:
			removeErr = store.Remove(o.SHA256)
		}
		if removeErr != nil {
			if s.log != nil {
				s.log.Warn("remove orphan object failed",
					"policy_id", o.StoragePolicyID, "sha256", o.SHA256, "path", o.DiskPath, "err", removeErr)
			}
		}
	}
}
