package files

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"carp/internal/domain/access"
	domainfiles "carp/internal/domain/files"
	sqlstore "carp/internal/infra/sql"
	"carp/internal/infra/storage/local"
	"carp/internal/platform/apperr"
)

const (
	manualSyncCooldownSeconds    = 60
	manualSyncMaxCooldownSeconds = 600
)

// ManualSyncStatus is the public state used by the "我的文件" header. The
// per-user cooldown may be shorter than the global cooldown left by another
// account's run; the UI waits for both.
type ManualSyncStatus struct {
	Enabled               bool `json:"enabled"`
	Running               bool `json:"running"`
	RunningByMe           bool `json:"running_by_me"`
	GlobalCooldownSeconds int  `json:"global_cooldown_seconds"`
	CooldownSeconds       int  `json:"cooldown_seconds"`
	Locked                bool `json:"locked"`
}

type manualSyncCooldown struct {
	Until   time.Time
	Seconds int
	Locked  bool
}

func manualSyncSettingAllowed(ctx context.Context, db *sqlstore.DB, userID int64) (bool, error) {
	v, ok, err := db.Setting(ctx, sqlstore.SettingManualSyncEnabled)
	if err != nil {
		return false, err
	}
	if !ok || !(v == "1" || strings.EqualFold(v, "true")) {
		return false, nil
	}
	raw, ok, err := db.Setting(ctx, sqlstore.SettingManualSyncUserIDs)
	if err != nil {
		return false, err
	}
	if !ok || strings.TrimSpace(raw) == "" {
		return false, nil
	}
	var ids []int64
	if err := json.Unmarshal([]byte(raw), &ids); err != nil {
		return false, nil
	}
	for _, id := range ids {
		if id == userID {
			return true, nil
		}
	}
	return false, nil
}

func secondsUntil(until, now time.Time) int {
	if !now.Before(until) {
		return 0
	}
	return int(math.Ceil(until.Sub(now).Seconds()))
}

// ManualSyncStatus reports the caller's switch, the single-flight run state and
// cooldowns. Unauthorised callers only learn that the feature is disabled.
func (s *Service) ManualSyncStatus(ctx context.Context, userID int64) (ManualSyncStatus, error) {
	allowed, err := manualSyncSettingAllowed(ctx, s.db, userID)
	if err != nil {
		return ManualSyncStatus{}, err
	}
	if !allowed {
		return ManualSyncStatus{Enabled: false}, nil
	}
	s.manualMu.Lock()
	defer s.manualMu.Unlock()
	now := time.Now()
	out := ManualSyncStatus{
		Enabled:               true,
		Running:               s.manualRunning,
		RunningByMe:           s.manualRunning && s.manualRunningUser == userID,
		GlobalCooldownSeconds: secondsUntil(s.manualGlobalUntil, now),
	}
	if cd, ok := s.manualCooldowns[userID]; ok {
		out.CooldownSeconds = secondsUntil(cd.Until, now)
		out.Locked = out.CooldownSeconds > 0 && cd.Locked
	}
	return out, nil
}

// RequestManualSync starts a manual pass for the logged-in user. A click during
// that user's cooldown doubles it; the tenth minute locks the button until the
// cooldown has fully elapsed. Clicks while another account is running (or
// during the global 60-second cooldown) are rejected without changing backoff.
func (s *Service) RequestManualSync(ctx context.Context, userID int64) (SyncReport, error) {
	allowed, err := manualSyncSettingAllowed(ctx, s.db, userID)
	if err != nil {
		return SyncReport{}, err
	}
	if !allowed {
		return SyncReport{}, apperr.New(apperr.CodeForbidden, http.StatusForbidden, "当前账号未开启手动同步").
			WithReason("manual_sync_disabled")
	}

	s.manualMu.Lock()
	now := time.Now()
	if s.manualRunning {
		s.manualMu.Unlock()
		return SyncReport{}, apperr.New(apperr.CodeInvalidState, http.StatusConflict, "已有同步任务正在进行，请稍后再试").
			WithReason("manual_sync_running")
	}
	if cd, ok := s.manualCooldowns[userID]; ok && now.Before(cd.Until) {
		if cd.Locked {
			remaining := secondsUntil(cd.Until, now)
			s.manualMu.Unlock()
			return SyncReport{}, apperr.New(apperr.CodeTooManyAttempts, 429, "操作频繁已禁用").
				WithReason("manual_sync_locked").WithRetryAfter(remaining)
		}
		seconds := cd.Seconds * 2
		if seconds >= manualSyncMaxCooldownSeconds {
			seconds = manualSyncMaxCooldownSeconds
			cd.Locked = true
		}
		cd.Seconds = seconds
		cd.Until = now.Add(time.Duration(seconds) * time.Second)
		s.manualCooldowns[userID] = cd
		message := "操作过于频繁，请稍后再试"
		reason := "manual_sync_cooldown"
		if cd.Locked {
			message = "操作频繁已禁用"
			reason = "manual_sync_locked"
		}
		s.manualMu.Unlock()
		return SyncReport{}, apperr.New(apperr.CodeTooManyAttempts, 429, message).
			WithReason(reason).WithRetryAfter(seconds)
	} else if ok && !now.Before(cd.Until) {
		delete(s.manualCooldowns, userID)
	}
	if now.Before(s.manualGlobalUntil) {
		remaining := secondsUntil(s.manualGlobalUntil, now)
		s.manualMu.Unlock()
		return SyncReport{}, apperr.New(apperr.CodeTooManyAttempts, 429, "同步任务冷却中，请稍后再试").
			WithReason("manual_sync_cooldown").WithRetryAfter(remaining)
	}

	s.manualRunning = true
	s.manualRunningUser = userID
	s.manualMu.Unlock()

	report, runErr := s.runManualSync(ctx, userID)

	s.manualMu.Lock()
	s.manualRunning = false
	s.manualRunningUser = 0
	if s.manualCooldowns == nil {
		s.manualCooldowns = make(map[int64]manualSyncCooldown)
	}
	until := time.Now().Add(manualSyncCooldownSeconds * time.Second)
	s.manualGlobalUntil = until
	s.manualCooldowns[userID] = manualSyncCooldown{Until: until, Seconds: manualSyncCooldownSeconds}
	s.manualMu.Unlock()
	return report, runErr
}

// runManualSync reconciles only the caller's personal tree. The tree lock makes
// the snapshot stable against uploads, moves, deletes and legacy sync callers.
func (s *Service) runManualSync(ctx context.Context, userID int64) (SyncReport, error) {
	var report SyncReport
	s.mu.Lock()
	defer s.mu.Unlock()

	snap, err := s.db.DirectSnapshot(ctx)
	if err != nil {
		return report, err
	}
	nodes := make(map[string]*sqlstore.DirectNode)
	var root *sqlstore.DirectNode
	for i := range snap {
		n := &snap[i]
		if n.GroupID != nil || n.OwnerID != userID {
			continue
		}
		nodes[n.Path] = n
		if n.ParentID == nil {
			root = n
		}
	}
	if root == nil {
		return report, fmt.Errorf("manual sync: user %d has no personal root", userID)
	}
	store, err := s.registry.Get(ctx, root.PolicyID)
	if err != nil {
		return report, fmt.Errorf("manual sync: storage policy unavailable: %w", err)
	}
	baseRel := domainfiles.DiskRoot(userID, nil)
	found, err := scanManualTree(store, baseRel, nodes)
	if err != nil {
		return report, err
	}
	report.Scopes = 1
	now := time.Now().UTC()
	nowUnix := now.Unix()

	var candidates []syncDeleteCandidate
	for _, n := range nodes {
		if n.ParentID == nil {
			continue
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
		orphans, derr := s.db.PurgeNode(ctx, access.UserScope(userID, false), d.n.ID, now)
		if derr != nil {
			return report, fmt.Errorf("manual sync: remove %q: %w", d.path, derr)
		}
		// A type change means the disk entry at this exact path is now the
		// replacement (for example a directory became a regular file). The
		// old PurgeNode orphans still name the old path, including a Tree
		// orphan for the old directory; deleting those would erase the new
		// entry we are about to import. Missing paths are safe to clean up.
		if _, replaced := found[d.path]; !replaced {
			s.removeObjects(orphans)
		}
		report.Removed++
	}

	live := make(map[string]syncedLive)
	for p, n := range nodes {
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
	for p, n := range nodes {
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
			n: n, e: e, mime: mt,
			contentNew: e.sha256 != n.SHA256 || e.size != n.Size || mt != n.Mime,
		})
	}
	sort.Slice(updates, func(i, j int) bool { return updates[i].n.Path < updates[j].n.Path })
	contentUpdates := 0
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
					contentUpdates++
				} else if _, xerr := tx.ExecContext(ctx,
					`UPDATE file_objects SET mtime_ns = ?, updated_at = ? WHERE node_id = ?`,
					u.e.mtimeNS, nowUnix, u.n.ID); xerr != nil {
					return xerr
				}
			}
			return nil
		})
		if err != nil {
			return report, fmt.Errorf("manual sync: update files: %w", err)
		}
		report.UpdatedFiles = contentUpdates
	}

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
		n := nodes[p]
		if n == nil || n.ParentID == nil {
			continue
		}
		folded[fmt.Sprintf("%d|%s", *n.ParentID, domainfiles.FoldName(n.Name))] = true
	}
	added := 0
	var addedDirs, addedFiles int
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
			kind := domainfiles.KindFile
			size := e.size
			mimeType := syncMime(name)
			if e.isDir {
				kind, size, mimeType = domainfiles.KindDir, 0, ""
			}
			foldKey := fmt.Sprintf("%d|%s", parent.id, domainfiles.FoldName(name))
			if folded[foldKey] {
				continue
			}
			res, xerr := tx.ExecContext(ctx,
				`INSERT INTO nodes (owner_id, parent_id, group_id, kind, name, name_folded, path,
				   blob_id, size, storage_policy_id, state, rev, created_at, updated_at, mime)
				 VALUES (?, ?, NULL, ?, ?, ?, ?, NULL, ?, ?, 'active', 1, ?, ?, ?)`,
				userID, parent.id, string(kind), name, domainfiles.FoldName(name), p,
				size, root.PolicyID, nowUnix, nowUnix, mimeType)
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
					id, baseRel+"/"+p, e.sha256, e.size, e.mtimeNS, nowUnix); xerr != nil {
					return fmt.Errorf("insert file object %q: %w", p, xerr)
				}
			}
			live[p] = syncedLive{id: id, kind: kind}
			folded[foldKey] = true
			added++
			if e.isDir {
				addedDirs++
			} else {
				addedFiles++
			}
		}
		return nil
	})
	if err != nil {
		return report, fmt.Errorf("manual sync: import files: %w", err)
	}
	report.AddedDirs = addedDirs
	report.AddedFiles = addedFiles

	if len(deletes) > 0 || len(updates) > 0 || added > 0 {
		if qerr := s.db.WithTx(ctx, func(tx *sql.Tx) error {
			_, xerr := tx.ExecContext(ctx,
				`UPDATE users SET used_bytes = COALESCE((
				     SELECT SUM(size) FROM nodes WHERE owner_id = users.id AND state != 'purged'
				 ), 0) WHERE id = ?`, userID)
			return xerr
		}); qerr != nil {
			return report, fmt.Errorf("manual sync: refresh quota: %w", qerr)
		}
	}
	if aerr := s.syncManualSystemAssets(ctx, userID, &report); aerr != nil {
		return report, aerr
	}
	return report, nil
}

// scanManualTree reads only metadata first. Existing direct files whose size
// and mtime are unchanged reuse their recorded SHA-256 without opening them;
// new or changed files are hashed from disk.
func scanManualTree(st *local.Store, baseRel string, existing map[string]*sqlstore.DirectNode) (map[string]syncedEntry, error) {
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
		return nil, fmt.Errorf("manual sync: storage root %q is a symlink", baseRel)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("manual sync: storage root %q is not a directory", baseRel)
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
		mtimeNS := fi.ModTime().UnixNano()
		if old := existing[rel]; old != nil && old.DirectFile && old.SHA256 != "" &&
			old.Size == fi.Size() && old.MtimeNS == mtimeNS {
			out[rel] = syncedEntry{sha256: old.SHA256, size: old.Size, mtimeNS: mtimeNS}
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
		out[rel] = syncedEntry{sha256: hex.EncodeToString(h.Sum(nil)), size: fi.Size(), mtimeNS: mtimeNS}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("manual sync: scan %q: %w", baseRel, err)
	}
	return out, nil
}

// manualAssetCandidates lists only the visible files for the selected asset.
// It stops before hashing; the chosen candidate is read only when its recorded
// size/mtime changed.
func manualAssetCandidates(st *local.Store, policyID int64, kind string, ownerID int64) ([]systemAssetCandidate, error) {
	relDir := "system/logo"
	if kind == "avatar" {
		relDir = "system/avatars/" + strconv.FormatInt(ownerID, 10)
	}
	// Walk every component with Lstat. WalkDir in the full asset scanner never
	// follows directory links; direct Lstat on the leaf alone would still
	// follow a linked "system" or "avatars" ancestor.
	parts := strings.Split(relDir, "/")
	for i := range parts {
		abs, err := st.Abs(strings.Join(parts[:i+1], "/"))
		if err != nil {
			return nil, err
		}
		info, err := os.Lstat(abs)
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
			return nil, nil
		}
	}
	abs, err := st.Abs(relDir)
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(abs)
	if err != nil {
		return nil, err
	}
	var out []systemAssetCandidate
	for _, de := range entries {
		if de.Type()&os.ModeSymlink != 0 || !de.Type().IsRegular() {
			continue
		}
		rel := relDir + "/" + de.Name()
		k, oid, m, ok := parseSystemAssetPath(rel)
		if !ok || k != kind || oid != ownerID {
			continue
		}
		fi, ierr := de.Info()
		if ierr != nil {
			return nil, ierr
		}
		if !fi.Mode().IsRegular() {
			continue
		}
		out = append(out, systemAssetCandidate{
			kind: k, ownerID: oid, policyID: policyID, diskPath: rel, mime: m,
			size: fi.Size(), mtimeNS: fi.ModTime().UnixNano(),
		})
	}
	return out, nil
}

func hashManualAsset(st *local.Store, c *systemAssetCandidate) error {
	f, err := st.OpenPath(c.diskPath)
	if err != nil {
		return err
	}
	h := sha256.New()
	n, cerr := io.Copy(h, f)
	closeErr := f.Close()
	if cerr != nil {
		return cerr
	}
	if closeErr != nil {
		return closeErr
	}
	if n != c.size {
		return fmt.Errorf("manual sync: image changed while scanning %q", c.diskPath)
	}
	c.sha256 = hex.EncodeToString(h.Sum(nil))
	return nil
}

// syncManualSystemAssets limits its work to the caller's avatar and the site
// logo. It mirrors the selection rules of the full system-asset reconciler
// without touching other users' avatars.
func (s *Service) syncManualSystemAssets(ctx context.Context, userID int64, report *SyncReport) error {
	policies, err := s.db.ListStoragePolicies(ctx, true)
	if err != nil {
		return err
	}
	keys := []systemAssetKey{{kind: "avatar", ownerID: userID}, {kind: "logo", ownerID: 0}}
	existing := make(map[systemAssetKey]sqlstore.SystemAsset)
	for _, k := range keys {
		a, aerr := s.db.SystemAsset(ctx, k.kind, k.ownerID)
		if aerr != nil {
			if apperr.CodeOf(aerr) == apperr.CodeNotFound {
				continue
			}
			return aerr
		}
		existing[k] = a
	}
	found := make(map[systemAssetKey][]systemAssetCandidate)
	for _, p := range policies {
		st, gerr := s.registry.Get(ctx, p.ID)
		if gerr != nil {
			return fmt.Errorf("manual sync: asset policy %d: %w", p.ID, gerr)
		}
		for _, k := range keys {
			cs, serr := manualAssetCandidates(st, p.ID, k.kind, k.ownerID)
			if serr != nil {
				return fmt.Errorf("manual sync: scan assets in policy %d: %w", p.ID, serr)
			}
			found[k] = append(found[k], cs...)
		}
	}
	for _, k := range keys {
		cs := found[k]
		sort.Slice(cs, func(i, j int) bool {
			if cs[i].policyID != cs[j].policyID {
				return cs[i].policyID < cs[j].policyID
			}
			return cs[i].diskPath < cs[j].diskPath
		})
		ex, hasEx := existing[k]
		var chosen *systemAssetCandidate
		if hasEx {
			for i := range cs {
				if cs[i].policyID == ex.PolicyID && cs[i].diskPath == ex.DiskPath {
					chosen = &cs[i]
					break
				}
			}
		}
		if chosen == nil && len(cs) > 0 {
			chosen = &cs[0]
		}
		if chosen == nil {
			if !hasEx {
				continue
			}
			if k.kind == "avatar" {
				if derr := s.clearAvatarLegacy(ctx, k.ownerID, 0); derr != nil {
					return fmt.Errorf("manual sync: avatar %d: %w", k.ownerID, derr)
				}
			} else if derr := s.clearLegacyLogo(ctx); derr != nil {
				return fmt.Errorf("manual sync: logo: %w", derr)
			}
			if derr := s.db.DeleteSystemAsset(ctx, k.kind, k.ownerID); derr != nil {
				return derr
			}
			report.RemovedAssets++
			continue
		}
		if !(hasEx && ex.PolicyID == chosen.policyID && ex.DiskPath == chosen.diskPath &&
			ex.Size == chosen.size && ex.MtimeNS == chosen.mtimeNS && ex.SHA256 != "") {
			st, gerr := s.registry.Get(ctx, chosen.policyID)
			if gerr != nil {
				return fmt.Errorf("manual sync: asset policy %d: %w", chosen.policyID, gerr)
			}
			if herr := hashManualAsset(st, chosen); herr != nil {
				return herr
			}
		} else {
			chosen.sha256 = ex.SHA256
		}
		changed := !hasEx || ex.PolicyID != chosen.policyID || ex.DiskPath != chosen.diskPath ||
			ex.SHA256 != chosen.sha256 || ex.Size != chosen.size || ex.Mime != chosen.mime
		token := int64(0)
		if changed {
			token = time.Now().UTC().UnixNano()
			if _, uerr := s.db.UpsertSystemAsset(ctx, sqlstore.SystemAsset{
				Kind: k.kind, OwnerID: k.ownerID, PolicyID: chosen.policyID,
				DiskPath: chosen.diskPath, SHA256: chosen.sha256, Size: chosen.size,
				Mime: chosen.mime, MtimeNS: chosen.mtimeNS, Revision: token,
			}); uerr != nil {
				return uerr
			}
			if hasEx {
				report.UpdatedAssets++
			} else {
				report.AddedAssets++
			}
		} else if hasEx && ex.MtimeNS != chosen.mtimeNS {
			// A touch-only change must not bump the cache revision, but it
			// still has to be remembered or every later click hashes again.
			if terr := s.db.SetSystemAssetMtime(ctx, k.kind, k.ownerID, chosen.mtimeNS); terr != nil {
				return terr
			}
		}
		if k.kind == "avatar" {
			if changed {
				if derr := s.clearAvatarLegacy(ctx, k.ownerID, token); derr != nil {
					return fmt.Errorf("manual sync: avatar %d: %w", k.ownerID, derr)
				}
			} else if derr := s.ensureAvatarLinked(ctx, k.ownerID); derr != nil {
				return fmt.Errorf("manual sync: avatar %d: %w", k.ownerID, derr)
			}
		} else if derr := s.clearLegacyLogo(ctx); derr != nil {
			return fmt.Errorf("manual sync: logo: %w", derr)
		}
	}
	return nil
}
