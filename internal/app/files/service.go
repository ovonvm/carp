// Package files implements the file tree application service. It resolves
// parents inside the caller's scope, writes through the scoped repository and
// maps node storage policies to object stores through the storage registry
// (M5.3); policy checks stay in the transport layer.
package files

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"carp/internal/domain/access"
	domainfiles "carp/internal/domain/files"
	"carp/internal/infra/sql"
	storagereg "carp/internal/infra/storage"
	"carp/internal/infra/storage/local"
	"carp/internal/platform/apperr"
)

// Service is the file tree application service.
type Service struct {
	db       *sqlstore.DB
	registry *storagereg.Registry
	log      *slog.Logger
	mu       sync.Mutex

	// Manual synchronisation state. The API is single-flight across all users,
	// then applies a one-minute global cooldown and per-user backoff.
	manualMu          sync.Mutex
	manualRunning     bool
	manualRunningUser int64
	manualGlobalUntil time.Time
	manualCooldowns   map[int64]manualSyncCooldown
}

// LockTree and UnlockTree let uploads, transfers and imports share the tree
// mutation lock held by uploads, copies, moves, trash and the filesystem
// synchronizer. Callers must not invoke another Service method that takes the
// same lock while holding it.
func (s *Service) LockTree()   { s.mu.Lock() }
func (s *Service) UnlockTree() { s.mu.Unlock() }

// NewService builds the file service over the storage policy registry. The
// default policy is resolved per request, so changing is_default takes effect
// without a restart.
func NewService(db *sqlstore.DB, registry *storagereg.Registry, log *slog.Logger) *Service {
	return &Service{db: db, registry: registry, log: log}
}

// Parent resolves a parent reference inside the caller's scope. ref == 0
// means the caller's root ("my files"). Any foreign or missing node maps to
// apperr.ErrParentNotFound, which the transport renders as 404.
func (s *Service) Parent(ctx context.Context, p access.Principal, ref int64) (domainfiles.Node, error) {
	sc := access.ScopeFor(p)
	if err := sc.Validate(); err != nil {
		return domainfiles.Node{}, err
	}
	if ref == 0 {
		n, err := s.db.RootNode(ctx, sc)
		if err == nil {
			return n, nil
		}
		if e, ok := apperr.From(err); !ok || e.Code != apperr.CodeNotFound {
			return domainfiles.Node{}, err
		}
		policyID, err := s.DefaultPolicyID(ctx)
		if err != nil {
			return domainfiles.Node{}, err
		}
		return s.db.EnsureRoot(ctx, p.UserID, policyID)
	}
	n, err := s.db.NodeByID(ctx, sc, ref)
	if err != nil {
		if e, ok := apperr.From(err); ok && e.Code == apperr.CodeNotFound {
			return domainfiles.Node{}, apperr.ErrParentNotFound
		}
		return domainfiles.Node{}, err
	}
	if n.State != domainfiles.StateActive || n.Kind != domainfiles.KindDir {
		return domainfiles.Node{}, apperr.ErrParentNotFound
	}
	return n, nil
}

// DefaultPolicyID returns the policy new root-level entries land in.
func (s *Service) DefaultPolicyID(ctx context.Context) (int64, error) {
	id, _, err := s.registry.Default(ctx)
	if err != nil {
		if s.log != nil {
			s.log.Error("default storage policy unavailable", "err", err)
		}
		return 0, apperr.ErrInternal.WithCause(err)
	}
	return id, nil
}

// PolicyFor resolves the storage policy a child of parent belongs to: the
// parent's own policy (the tree inherits it down to the leaves), falling back to
// the default policy for a root that predates M5.3.
func (s *Service) PolicyFor(ctx context.Context, parent domainfiles.Node) (int64, error) {
	if parent.StoragePolicyID != nil {
		return *parent.StoragePolicyID, nil
	}
	return s.DefaultPolicyID(ctx)
}

// WritablePolicy checks that a policy exists and accepts new content, mapping a
// disabled policy to 507 insufficient_storage and a missing one to 400
// invalid_target. Callers use it before accepting an explicit policy id.
func (s *Service) WritablePolicy(ctx context.Context, policyID int64) error {
	if _, err := s.registry.Writable(ctx, policyID); err != nil {
		return s.policyWriteError(err)
	}
	return nil
}

// policyWriteError maps registry policy errors onto the API contract.
func (s *Service) policyWriteError(err error) error {
	switch {
	case errors.Is(err, storagereg.ErrPolicyNotFound):
		return apperr.ErrInvalidTarget.WithReason(apperr.ReasonInvalidValue).WithCause(err)
	case errors.Is(err, storagereg.ErrPolicyDisabled):
		return apperr.ErrInsufficientStorage.WithReason(apperr.ReasonStoragePolicyDisabled).WithCause(err)
	default:
		if s.log != nil {
			s.log.Error("storage policy write check failed", "err", err)
		}
		return apperr.ErrInternal.WithCause(err)
	}
}

// Store resolves the object store of a node's storage policy. Reads stay
// allowed for a disabled policy: disabling only stops new writes. A policy that
// no longer exists is a server error (the tree now points at a lost root).
func (s *Service) Store(ctx context.Context, n domainfiles.Node) (*local.Store, error) {
	var policyID int64
	if n.StoragePolicyID != nil {
		policyID = *n.StoragePolicyID
	}
	store, err := s.registry.Get(ctx, policyID)
	if err != nil {
		if s.log != nil {
			s.log.Error("node storage policy unavailable",
				"node_id", n.ID, "storage_policy_id", policyID, "err", err)
		}
		return nil, apperr.ErrInternal.WithCause(err)
	}
	return store, nil
}

// Content loads a file node's content metadata together with the store its
// bytes live in, so a download never reads the wrong root.
func (s *Service) Content(ctx context.Context, p access.Principal, id int64) (domainfiles.Node, string, string, *local.Store, error) {
	sc := access.ScopeFor(p)
	if err := sc.Validate(); err != nil {
		return domainfiles.Node{}, "", "", nil, err
	}
	n, sha, mime, err := s.db.FileContent(ctx, sc, id)
	if err != nil {
		return domainfiles.Node{}, "", "", nil, err
	}
	store, err := s.Store(ctx, n)
	if err != nil {
		return domainfiles.Node{}, "", "", nil, err
	}
	return n, sha, mime, store, nil
}

// OpenFile opens the bytes behind a file node. Direct-storage nodes are opened
// at their visible on-disk path; legacy blob nodes keep hash addressing. The
// caller is responsible for authorization before reading from the handle.
func (s *Service) OpenFile(ctx context.Context, n domainfiles.Node, sha string) (*os.File, error) {
	store, err := s.Store(ctx, n)
	if err != nil {
		return nil, err
	}
	if obj, ferr := s.db.FileObject(ctx, n.ID); ferr == nil {
		f, oerr := store.OpenPath(obj.DiskPath)
		if oerr != nil {
			if s.log != nil {
				s.log.Warn("direct file missing", "node_id", n.ID, "disk_path", obj.DiskPath, "error", oerr)
			}
			return nil, apperr.ErrNotFound.WithReason(apperr.ReasonMissingAsset).WithCause(oerr)
		}
		return f, nil
	} else if apperr.CodeOf(ferr) != apperr.CodeNotFound {
		return nil, ferr
	}
	f, err := store.OpenFile(sha)
	if err != nil {
		if s.log != nil {
			s.log.Warn("download: object missing", "node_id", n.ID, "sha256", sha, "error", err)
		}
		return nil, apperr.ErrNotFound.WithReason(apperr.ReasonMissingAsset).WithCause(err)
	}
	return f, nil
}

// Children lists a directory's active children.
func (s *Service) Children(ctx context.Context, p access.Principal, parent domainfiles.Node, limit, offset int) ([]domainfiles.Node, int, error) {
	sc := access.ScopeFor(p)
	if err := sc.Validate(); err != nil {
		return nil, 0, err
	}
	return s.db.ListChildren(ctx, sc, parent.ID, limit, offset)
}

// Search finds the caller's active nodes by filename. kind is "" (all),
// domainfiles.KindFile or domainfiles.KindDir; recent orders by modification
// time instead of relevance.
func (s *Service) Search(ctx context.Context, p access.Principal, query, kind string, recent bool, limit, offset int) ([]domainfiles.Node, int, error) {
	sc := access.ScopeFor(p)
	if err := sc.Validate(); err != nil {
		return nil, 0, err
	}
	return s.db.SearchNodes(ctx, sc, query, kind, recent, limit, offset)
}

// SearchGroup finds active nodes inside one group space. The transport layer
// checks read permission on the group first; the repository additionally
// confines the scan to groups inside the caller's scope, so a bug cannot widen
// it. Personal nodes never appear in the result.
func (s *Service) SearchGroup(ctx context.Context, p access.Principal, groupID int64, query, kind string, recent bool, limit, offset int) ([]domainfiles.Node, int, error) {
	sc := access.ScopeFor(p)
	if err := sc.Validate(); err != nil {
		return nil, 0, err
	}
	return s.db.SearchGroupNodes(ctx, sc, groupID, query, kind, recent, limit, offset)
}

// RootOf returns the root of the space n lives in: the caller's personal root,
// or the root of the group space n belongs to. The API reports "the root" as
// parent 0, which therefore has to mean the root of the node's own space.
func (s *Service) RootOf(ctx context.Context, p access.Principal, n domainfiles.Node) (domainfiles.Node, error) {
	sc := access.ScopeFor(p)
	if err := sc.Validate(); err != nil {
		return domainfiles.Node{}, err
	}
	return s.db.RootForNode(ctx, sc, n)
}

// GroupRoot returns the root node of one group space. Membership is enforced by
// the repository's access predicate; non-members get apperr.ErrNotFound.
func (s *Service) GroupRoot(ctx context.Context, p access.Principal, groupID int64) (domainfiles.Node, error) {
	sc := access.ScopeFor(p)
	if err := sc.Validate(); err != nil {
		return domainfiles.Node{}, err
	}
	if groupID <= 0 {
		return domainfiles.Node{}, apperr.ErrNotFound
	}
	return s.db.GroupRootNode(ctx, sc, groupID)
}

// CreateDir creates a directory under parent. The new node inherits the
// parent's storage policy. policyID may only be set for a directory created
// directly under the owner's root ("my files"); it must exist and be enabled.
func (s *Service) CreateDir(ctx context.Context, p access.Principal, parent domainfiles.Node, name string, policyID *int64) (domainfiles.Node, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	sc := access.ScopeFor(p)
	if err := sc.Validate(); err != nil {
		return domainfiles.Node{}, err
	}
	if err := domainfiles.ValidateName(name); err != nil {
		return domainfiles.Node{}, err
	}
	if parent.Kind != domainfiles.KindDir {
		return domainfiles.Node{}, apperr.ErrParentNotFound
	}
	target := parent
	if policyID != nil {
		if !parent.IsRoot() {
			return domainfiles.Node{}, apperr.ErrInvalidTarget.WithReason(apperr.ReasonInvalidValue).WithCause(
				errors.New("storage_policy_id is only allowed directly under the root"))
		}
		policy, err := s.registry.Policy(ctx, *policyID)
		if err != nil {
			return domainfiles.Node{}, apperr.ErrInvalidTarget.WithReason(apperr.ReasonInvalidValue).WithCause(err)
		}
		if !policy.Enabled {
			return domainfiles.Node{}, apperr.ErrInvalidTarget.WithReason(apperr.ReasonStoragePolicyDisabled)
		}
		// A directory created in another policy hangs off the root of the
		// caller's tree but its descendants stay in that policy. The parent id
		// is still the root node: the tree shape does not change, only the
		// policy the subtree stores into.
		chosen := *policyID
		target.StoragePolicyID = &chosen
	}
	nodePolicy, err := s.PolicyFor(ctx, target)
	if err != nil {
		return domainfiles.Node{}, err
	}
	if _, err := s.registry.Writable(ctx, nodePolicy); err != nil {
		return domainfiles.Node{}, s.policyWriteError(err)
	}
	rel := domainfiles.ChildPath(parent.Path, name)
	var n domainfiles.Node
	if policyID != nil {
		n, err = s.db.CreateDirInPolicy(ctx, sc, parent.ID, name, rel, nodePolicy)
	} else {
		n, err = s.db.CreateDir(ctx, sc, parent.ID, name, rel)
	}
	if err != nil {
		if errors.Is(err, apperr.ErrNameConflict) {
			return domainfiles.Node{}, apperr.ErrNameConflict
		}
		return domainfiles.Node{}, err
	}
	if store, serr := s.Store(ctx, n); serr != nil {
		return domainfiles.Node{}, serr
	} else if merr := store.EnsureDir(domainfiles.DiskPath(sc.UserID, n.GroupID, n.Path)); merr != nil {
		if s.log != nil {
			s.log.Error("create visible directory", "node_id", n.ID, "err", merr)
		}
		return domainfiles.Node{}, apperr.ErrInternal.WithCause(merr)
	}
	return n, nil
}

// Node loads one node inside the caller's scope. Trashed nodes are returned so
// the recycle-bin handlers can restore or purge them; foreign and purged nodes
// map to apperr.ErrNotFound.
func (s *Service) Node(ctx context.Context, p access.Principal, id int64) (domainfiles.Node, error) {
	sc := access.ScopeFor(p)
	if err := sc.Validate(); err != nil {
		return domainfiles.Node{}, err
	}
	return s.db.NodeByID(ctx, sc, id)
}

// Copy duplicates a file or directory subtree under parentRef (0 = root) and
// returns the new copy root. Blob contents are shared; quota is charged by the
// repository inside the same transaction. A copy across storage policies is
// refused by the repository with 409 cross_policy_operation.
func (s *Service) Copy(ctx context.Context, p access.Principal, id int64, parentRef *int64, newName *string) (domainfiles.Node, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	sc := access.ScopeFor(p)
	if err := sc.Validate(); err != nil {
		return domainfiles.Node{}, err
	}
	cur, err := s.db.NodeByID(ctx, sc, id)
	if err != nil {
		return domainfiles.Node{}, err
	}
	objects, err := s.db.FileObjectsUnder(ctx, cur)
	if err != nil {
		return domainfiles.Node{}, err
	}
	nn, err := s.db.CopyNode(ctx, sc, id, parentRef, newName, time.Now().UTC())
	if err != nil {
		return domainfiles.Node{}, err
	}
	if len(objects) == 0 {
		return nn, nil
	}
	store, err := s.Store(ctx, nn)
	if err != nil {
		s.rollbackCopy(ctx, sc, nn)
		return domainfiles.Node{}, err
	}
	var copied []string
	rollback := func(cause error) (domainfiles.Node, error) {
		for i := len(copied) - 1; i >= 0; i-- {
			if rerr := store.RemovePath(copied[i]); rerr != nil && s.log != nil {
				s.log.Warn("remove partial copy failed", "path", copied[i], "err", rerr)
			}
		}
		s.rollbackCopy(ctx, sc, nn)
		return domainfiles.Node{}, cause
	}
	for _, obj := range objects {
		rel := strings.TrimPrefix(obj.Path, cur.Path)
		dst := domainfiles.DiskPath(nn.OwnerID, nn.GroupID, nn.Path+rel)
		exists, xerr := store.Exists(dst)
		if xerr != nil {
			return rollback(apperr.ErrInternal.WithCause(xerr))
		}
		if exists {
			return rollback(apperr.ErrNameConflict)
		}
		// A direct file is always a byte-for-byte copy: no hard links, no
		// shared blob references and no content-addressed store.
		if err := store.CopyFile(obj.DiskPath, dst, time.Unix(0, obj.MtimeNS)); err != nil {
			if s.log != nil {
				s.log.Error("copy visible file failed", "source", obj.DiskPath, "destination", dst, "err", err)
			}
			return rollback(apperr.ErrInternal.WithCause(err))
		}
		copied = append(copied, dst)
	}
	return nn, nil
}

// rollbackCopy removes the database rows of a copied subtree after a physical
// copy failed. The caller removes any destination files it had already written;
// returning orphan objects are deliberately ignored here so an unrelated
// untracked file at the destination can never be deleted by a failed copy.
func (s *Service) rollbackCopy(ctx context.Context, sc access.Scope, n domainfiles.Node) {
	var err error
	if n.GroupID != nil {
		_, err = s.db.PurgeGroupNode(ctx, sc, n.ID, time.Now())
	} else {
		_, err = s.db.PurgeNode(ctx, sc, n.ID, time.Now())
	}
	if err != nil && s.log != nil {
		s.log.Error("rollback copied database subtree failed", "node_id", n.ID, "err", err)
	}
}

// RemoveUserArtifactsLocked removes the visible personal directories and
// avatar directory of a permanently deleted account. The caller must hold the
// tree lock across the database delete and this cleanup. Missing paths are
// ignored, and every policy is visited so abandoned directories on an old
// policy are removed too.
func (s *Service) RemoveUserArtifactsLocked(ctx context.Context, userID int64) error {
	uid := strconv.FormatInt(userID, 10)
	return s.removePolicyTrees(ctx,
		domainfiles.DiskRoot(userID, nil),
		domainfiles.AvatarPrefix+"/"+uid,
		domainfiles.TrashPrefix+"/"+uid,
	)
}

// RemoveGroupArtifactsLocked removes the mirror directory of a permanently
// deleted group. The caller must hold the tree lock across the database delete
// and this cleanup.
func (s *Service) RemoveGroupArtifactsLocked(ctx context.Context, groupID int64) error {
	return s.removePolicyTrees(ctx, domainfiles.DiskRoot(0, &groupID))
}

func (s *Service) removePolicyTrees(ctx context.Context, rels ...string) error {
	policies, err := s.db.ListStoragePolicies(ctx, true)
	if err != nil {
		return err
	}
	var firstErr error
	for _, p := range policies {
		st, gerr := s.registry.Get(ctx, p.ID)
		if gerr != nil {
			if s.log != nil {
				s.log.Warn("purge files: open storage policy", "policy", p.ID, "err", gerr)
			}
			if firstErr == nil {
				firstErr = gerr
			}
			continue
		}
		for _, rel := range rels {
			if rerr := st.RemoveTree(rel); rerr != nil {
				if s.log != nil {
					s.log.Warn("purge files: remove directory", "policy", p.ID, "path", rel, "err", rerr)
				}
				if firstErr == nil {
					firstErr = rerr
				}
			}
		}
	}
	return firstErr
}
