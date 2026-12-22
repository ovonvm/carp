package files

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"carp/internal/domain/access"
	domainfiles "carp/internal/domain/files"
	sqlstore "carp/internal/infra/sql"
	"carp/internal/infra/storage/local"
)

// SyncReport summarizes one pass of the direct-storage filesystem reconciler.
// Counts are top-level mutations: removing a directory counts once for the
// directory, not once per descendant.
type SyncReport struct {
	Scopes        int `json:"scopes"`
	AddedDirs     int `json:"added_dirs"`
	AddedFiles    int `json:"added_files"`
	UpdatedFiles  int `json:"updated_files"`
	Removed       int `json:"removed"`
	AddedAssets   int `json:"added_assets"`
	UpdatedAssets int `json:"updated_assets"`
	RemovedAssets int `json:"removed_assets"`
}

type syncedScope struct {
	key     string
	ownerID int64
	groupID int64
	root    *sqlstore.DirectNode
	nodes   map[string]*sqlstore.DirectNode
	store   *local.Store
	baseRel string
}

type syncedEntry struct {
	isDir   bool
	sha256  string
	size    int64
	mtimeNS int64
}

type syncedLive struct {
	id   int64
	kind domainfiles.Kind
}

type syncDeleteCandidate struct {
	path string
	n    *sqlstore.DirectNode
}

// SyncOnce reconciles visible direct-storage files and directories with the
// filesystem. It never touches legacy blob-backed file nodes and never removes
// a scope root. The mutex is the same one used by uploads, copies and tree
// mutations, so a pass sees a stable tree snapshot.
func (s *Service) SyncOnce(ctx context.Context) (SyncReport, error) {
	var report SyncReport
	s.mu.Lock()
	defer s.mu.Unlock()

	snap, err := s.db.DirectSnapshot(ctx)
	if err != nil {
		return report, err
	}
	policies, err := s.db.ListStoragePolicies(ctx, true)
	if err != nil {
		return report, err
	}
	stores := make(map[int64]*local.Store, len(policies))
	for _, p := range policies {
		st, gerr := s.registry.Get(ctx, p.ID)
		if gerr != nil {
			if s.log != nil {
				s.log.Warn("sync: storage policy unavailable", "policy_id", p.ID, "err", gerr)
			}
			continue
		}
		stores[p.ID] = st
	}

	scopes := make(map[string]*syncedScope)
	for i := range snap {
		n := &snap[i]
		if n.PolicyID == 0 {
			continue
		}
		key := fmt.Sprintf("u:%d", n.OwnerID)
		if n.GroupID != nil {
			key = fmt.Sprintf("g:%d", *n.GroupID)
		}
		sc := scopes[key]
		if sc == nil {
			sc = &syncedScope{key: key, nodes: make(map[string]*sqlstore.DirectNode)}
			scopes[key] = sc
		}
		sc.nodes[n.Path] = n
		if n.ParentID == nil {
			sc.root = n
		}
	}
	keys := make([]string, 0, len(scopes))
	for k := range scopes {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	var errs []string
	for _, key := range keys {
		sc := scopes[key]
		if sc.root == nil {
			continue
		}
		sc.store = stores[sc.root.PolicyID]
		if sc.store == nil {
			continue
		}
		if sc.root.GroupID != nil {
			sc.groupID = *sc.root.GroupID
		} else {
			sc.ownerID = sc.root.OwnerID
		}
		sc.baseRel = domainfiles.DiskRoot(sc.ownerID, sc.root.GroupID)
		report.Scopes++
		if serr := s.syncScope(ctx, sc, &report); serr != nil {
			if s.log != nil {
				s.log.Warn("filesystem sync failed for scope", "scope", sc.key, "err", serr)
			}
			errs = append(errs, fmt.Sprintf("%s: %v", sc.key, serr))
		}
	}
	aa, au, ar, aerr := s.syncSystemAssets(ctx)
	report.AddedAssets += aa
	report.UpdatedAssets += au
	report.RemovedAssets += ar
	if aerr != nil {
		if s.log != nil {
			s.log.Warn("system asset sync failed", "err", aerr)
		}
		errs = append(errs, "system assets: "+aerr.Error())
	}
	if len(errs) > 0 {
		return report, errors.New("filesystem sync: " + strings.Join(errs, "; "))
	}
	return report, nil
}

// groupActor returns a user id that can own nodes created in a group: the
// creator when still present, otherwise a manager/member. Group spaces charge
// quota to the uploader, so externally added files need some user to charge.
func (s *Service) groupActor(ctx context.Context, groupID int64) (int64, error) {
	var actor int64
	err := s.db.QueryRowContext(ctx,
		`SELECT COALESCE(
		   (SELECT created_by FROM groups WHERE id = ?),
		   (SELECT user_id FROM group_members WHERE group_id = ?
		     ORDER BY CASE role WHEN 'manager' THEN 0 ELSE 1 END, user_id LIMIT 1), 0)`,
		groupID, groupID).Scan(&actor)
	if err != nil {
		return 0, fmt.Errorf("group %d actor: %w", groupID, err)
	}
	return actor, nil
}

func (s *Service) syncScope(ctx context.Context, sc *syncedScope, report *SyncReport) error {
	managed := false
	for _, n := range sc.nodes {
		if n.DirectFile || n.DirectDir {
			managed = true
			break
		}
	}
	if !managed {
		return nil
	}

	found, err := scanSyncedTree(sc.store, sc.baseRel)
	if err != nil {
		return err
	}
	var actor int64
	if sc.groupID != 0 {
		actor, err = s.groupActor(ctx, sc.groupID)
		if err != nil {
			return err
		}
		if actor == 0 {
			return fmt.Errorf("group %d has no member to own synced entries", sc.groupID)
		}
	}
	now := time.Now().UTC()
	nowUnix := now.Unix()

	var candidates []syncDeleteCandidate
	for _, n := range sc.nodes {
		if n.ParentID == nil {
			continue // a scope root is never removed by the synchronizer
		}
		e, ok := found[n.Path]
		if n.DirectFile && (!ok || e.isDir) {
			candidates = append(candidates, syncDeleteCandidate{path: n.Path, n: n})
		} else if n.DirectDir && (!ok || !e.isDir) {
			candidates = append(candidates, syncDeleteCandidate{path: n.Path, n: n})
		}
	}
	sort.Slice(candidates, func(i, j int) bool {
		di, dj := strings.Count(candidates[i].path, "/"), strings.Count(candidates[j].path, "/")
		if di != dj {
			return di < dj
		}
		return candidates[i].path < candidates[j].path
	})
	var deletes []syncDeleteCandidate
	for _, c := range candidates {
		covered := false
		for _, p := range deletes {
			if c.path == p.path || strings.HasPrefix(c.path, p.path+"/") {
				covered = true
				break
			}
		}
		if !covered {
			deletes = append(deletes, c)
		}
	}
	for _, d := range deletes {
		var orphans []sqlstore.OrphanObject
		if sc.groupID != 0 {
			orphans, err = s.db.PurgeGroupNode(ctx,
				access.UserGroupScope(actor, false, []int64{sc.groupID}), d.n.ID, time.Now().UTC())
		} else {
			orphans, err = s.db.PurgeNode(ctx, access.UserScope(sc.ownerID, false), d.n.ID, time.Now().UTC())
		}
		if err != nil {
			return fmt.Errorf("remove %q: %w", d.path, err)
		}
		s.removeObjects(orphans)
		report.Removed++
	}

	// Build the live view after deletions. New entries are added to it as they
	// are imported so parents always precede children.
	live := make(map[string]syncedLive)
	for p, n := range sc.nodes {
		if pathCovered(p, deletes) {
			continue
		}
		live[p] = syncedLive{id: n.ID, kind: n.Kind}
	}

	type fileUpdate struct {
		n          *sqlstore.DirectNode
		e          syncedEntry
		mime       string
		contentNew bool
	}
	var updates []fileUpdate
	for p, n := range sc.nodes {
		if !n.DirectFile {
			continue
		}
		if _, ok := live[p]; !ok {
			continue
		}
		e, ok := found[p]
		if !ok || e.isDir {
			continue
		}
		mt := syncMime(n.Name)
		if e.sha256 == n.SHA256 && e.size == n.Size && mt == n.Mime && e.mtimeNS == n.MtimeNS {
			continue
		}
		updates = append(updates, fileUpdate{
			n:          n,
			e:          e,
			mime:       mt,
			contentNew: e.sha256 != n.SHA256 || e.size != n.Size || mt != n.Mime,
		})
	}
	sort.Slice(updates, func(i, j int) bool { return updates[i].n.Path < updates[j].n.Path })
	if len(updates) > 0 {
		err = s.db.WithTx(ctx, func(tx *sql.Tx) error {
			for _, u := range updates {
				if u.contentNew {
					if _, xerr := tx.ExecContext(ctx,
						`UPDATE nodes SET size = ?, mime = ?, rev = rev + 1, updated_at = ?
						  WHERE id = ? AND state = 'active'`,
						u.e.size, u.mime, nowUnix, u.n.ID); xerr != nil {
						return xerr
					}
					if _, xerr := tx.ExecContext(ctx,
						`UPDATE file_objects SET sha256 = ?, size = ?, mtime_ns = ?, updated_at = ?
						  WHERE node_id = ?`,
						u.e.sha256, u.e.size, u.e.mtimeNS, nowUnix, u.n.ID); xerr != nil {
						return xerr
					}
					report.UpdatedFiles++
				} else if _, xerr := tx.ExecContext(ctx,
					`UPDATE file_objects SET mtime_ns = ?, updated_at = ? WHERE node_id = ?`,
					u.e.mtimeNS, nowUnix, u.n.ID); xerr != nil {
					return xerr
				}
			}
			return nil
		})
		if err != nil {
			return fmt.Errorf("update files: %w", err)
		}
	}

	// Import entries that exist only on disk. Sorting by depth guarantees every
	// directory is considered before its children.
	paths := make([]string, 0, len(found))
	for p := range found {
		paths = append(paths, p)
	}
	sort.Slice(paths, func(i, j int) bool {
		di, dj := strings.Count(paths[i], "/"), strings.Count(paths[j], "/")
		if di != dj {
			return di < dj
		}
		return paths[i] < paths[j]
	})
	folded := make(map[string]bool)
	for p := range live {
		n := sc.nodes[p]
		if n == nil || n.ParentID == nil {
			continue
		}
		folded[fmt.Sprintf("%d|%s", *n.ParentID, domainfiles.FoldName(n.Name))] = true
	}
	added := 0
	err = s.db.WithTx(ctx, func(tx *sql.Tx) error {
		for _, p := range paths {
			e := found[p]
			if _, ok := live[p]; ok {
				continue
			}
			parentPath := ""
			name := p
			if i := strings.LastIndexByte(p, '/'); i >= 0 {
				parentPath, name = p[:i], p[i+1:]
			}
			parent, ok := live[parentPath]
			if !ok || parent.kind != domainfiles.KindDir {
				continue
			}
			owner := sc.ownerID
			if sc.groupID != 0 {
				owner = actor
			}
			kind := domainfiles.KindFile
			size := e.size
			mimeType := syncMime(name)
			if e.isDir {
				kind, size, mimeType = domainfiles.KindDir, 0, ""
			}
			foldKey := fmt.Sprintf("%d|%s", parent.id, domainfiles.FoldName(name))
			if folded[foldKey] {
				// A legacy cached node occupies this name (possibly in a
				// different case). It wins; for a directory we skip the whole
				// subtree because children will lack a live directory parent.
				continue
			}
			var groupID any
			if sc.groupID != 0 {
				groupID = sc.groupID
			}
			res, xerr := tx.ExecContext(ctx,
				`INSERT INTO nodes (owner_id, parent_id, group_id, kind, name, name_folded, path,
				   blob_id, size, storage_policy_id, state, rev, created_at, updated_at, mime)
				 VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 'active', 1, ?, ?, ?)`,
				owner, parent.id, groupID, string(kind), name, domainfiles.FoldName(name), p,
				size, sc.root.PolicyID, nowUnix, nowUnix, mimeType)
			if xerr != nil {
				return fmt.Errorf("insert node %q: %w", p, xerr)
			}
			id, xerr := res.LastInsertId()
			if xerr != nil {
				return xerr
			}
			if e.isDir {
				if _, xerr = tx.ExecContext(ctx, `INSERT OR IGNORE INTO direct_dirs (node_id) VALUES (?)`, id); xerr != nil {
					return xerr
				}
			} else {
				if _, xerr = tx.ExecContext(ctx,
					`INSERT INTO file_objects (node_id, disk_path, sha256, size, mtime_ns, updated_at)
					 VALUES (?, ?, ?, ?, ?, ?)`,
					id, sc.baseRel+"/"+p, e.sha256, e.size, e.mtimeNS, nowUnix); xerr != nil {
					return fmt.Errorf("insert file object %q: %w", p, xerr)
				}
			}
			live[p] = syncedLive{id: id, kind: kind}
			folded[foldKey] = true
			if e.isDir {
				report.AddedDirs++
			} else {
				report.AddedFiles++
			}
			added++
		}
		return nil
	})
	if err != nil {
		return fmt.Errorf("import files: %w", err)
	}

	if len(deletes) > 0 || len(updates) > 0 || added > 0 {
		if qerr := s.db.WithTx(ctx, func(tx *sql.Tx) error {
			_, xerr := tx.ExecContext(ctx,
				`UPDATE users SET used_bytes = COALESCE((
				     SELECT SUM(size) FROM nodes WHERE owner_id = users.id AND state != 'purged'
				 ), 0)`)
			return xerr
		}); qerr != nil {
			return fmt.Errorf("refresh quota: %w", qerr)
		}
	}
	return nil
}

func pathCovered(path string, deletes []syncDeleteCandidate) bool {
	for _, d := range deletes {
		if path == d.path || strings.HasPrefix(path, d.path+"/") {
			return true
		}
	}
	return false
}

func syncMime(name string) string {
	mt := mime.TypeByExtension(domainfiles.SafeExt(name))
	if i := strings.IndexByte(mt, ';'); i >= 0 {
		mt = strings.TrimSpace(mt[:i])
	}
	if mt == "" {
		mt = "application/octet-stream"
	}
	return mt
}

// scanSyncedTree returns every regular file and directory below baseRel. A
// missing base directory is an empty tree so the caller can purge direct file
// rows there. Symlinks, invalid names and special files are ignored. Every
// regular file is hashed on every pass: size and mtime alone cannot detect a
// same-size in-place edit with a preserved timestamp.
func scanSyncedTree(st *local.Store, baseRel string) (map[string]syncedEntry, error) {
	out := make(map[string]syncedEntry)
	abs, err := st.Abs(baseRel)
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(abs)
	if errors.Is(err, fs.ErrNotExist) {
		return out, nil
	}
	if err != nil {
		return nil, err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return nil, fmt.Errorf("storage root %q is a symlink", baseRel)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("storage root %q is not a directory", baseRel)
	}
	err = filepath.WalkDir(abs, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if p == abs {
			return nil
		}
		relOS, rerr := filepath.Rel(abs, p)
		if rerr != nil {
			return rerr
		}
		rel := filepath.ToSlash(relOS)
		for _, part := range strings.Split(rel, "/") {
			if domainfiles.ValidateName(part) != nil {
				if d.IsDir() {
					return fs.SkipDir
				}
				return nil
			}
		}
		if d.Type()&os.ModeSymlink != 0 {
			return nil
		}
		fi, ierr := d.Info()
		if ierr != nil {
			return ierr
		}
		if d.IsDir() {
			out[rel] = syncedEntry{isDir: true}
			return nil
		}
		if !fi.Mode().IsRegular() {
			return nil
		}
		f, oerr := os.Open(p)
		if oerr != nil {
			return oerr
		}
		h := sha256.New()
		_, cerr := io.Copy(h, f)
		_ = f.Close()
		if cerr != nil {
			return cerr
		}
		out[rel] = syncedEntry{
			sha256:  hex.EncodeToString(h.Sum(nil)),
			size:    fi.Size(),
			mtimeNS: fi.ModTime().UnixNano(),
		}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("scan %q: %w", baseRel, err)
	}
	return out, nil
}
