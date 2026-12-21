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
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	domainfiles "carp/internal/domain/files"
	sqlstore "carp/internal/infra/sql"
	"carp/internal/infra/storage/local"
	"carp/internal/platform/apperr"
)

// systemAssetKey identifies one visible avatar or the singleton logo.
type systemAssetKey struct {
	kind    string
	ownerID int64
}

// systemAssetCandidate is a well-formed image found in one policy's visible
// system directory. Badly named files and unknown extensions are ignored.
type systemAssetCandidate struct {
	kind     string
	ownerID  int64
	policyID int64
	diskPath string
	mime     string
	sha256   string
	size     int64
	mtimeNS  int64
}

// scanSystemAssets walks system/avatars/<id>/avatar.<ext> and
// system/logo/logo.<ext> in one policy root. Symlinks are never followed.
func scanSystemAssets(st *local.Store, policyID int64) ([]systemAssetCandidate, error) {
	rootAbs, err := st.Abs("system")
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(rootAbs)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("inspect system directory: %w", err)
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return nil, nil
	}
	var out []systemAssetCandidate
	err = filepath.WalkDir(rootAbs, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.Type()&os.ModeSymlink != 0 {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if d.IsDir() {
			return nil
		}
		if !d.Type().IsRegular() {
			return nil
		}
		relOS, err := filepath.Rel(rootAbs, p)
		if err != nil {
			return err
		}
		rel := "system/" + filepath.ToSlash(relOS)
		kind, ownerID, m, ok := parseSystemAssetPath(rel)
		if !ok {
			return nil
		}
		f, err := st.OpenPath(rel)
		if err != nil {
			return err
		}
		fi, serr := f.Stat()
		if serr != nil {
			_ = f.Close()
			return serr
		}
		if !fi.Mode().IsRegular() {
			_ = f.Close()
			return nil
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
		if n != fi.Size() {
			return fmt.Errorf("image changed while scanning %q", rel)
		}
		out = append(out, systemAssetCandidate{
			kind: kind, ownerID: ownerID, policyID: policyID, diskPath: rel,
			mime: m, sha256: hex.EncodeToString(h.Sum(nil)), size: n,
			mtimeNS: fi.ModTime().UnixNano(),
		})
		return nil
	})
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("scan system assets: %w", err)
	}
	return out, nil
}

// parseSystemAssetPath recognizes only the documented visible layout. The
// extension chooses the served MIME type; bytes never come from the filename
// for any other purpose.
func parseSystemAssetPath(rel string) (kind string, ownerID int64, m string, ok bool) {
	parts := strings.Split(rel, "/")
	if len(parts) < 3 || parts[0] != "system" {
		return "", 0, "", false
	}
	switch parts[1] {
	case "avatars":
		if len(parts) != 4 {
			return "", 0, "", false
		}
		id, err := strconv.ParseInt(parts[2], 10, 64)
		if err != nil || id <= 0 || strconv.FormatInt(id, 10) != parts[2] {
			return "", 0, "", false
		}
		base := strings.ToLower(parts[3])
		if !strings.HasPrefix(base, "avatar.") {
			return "", 0, "", false
		}
		switch domainfiles.SafeExt(base) {
		case ".png":
			return "avatar", id, "image/png", true
		case ".jpg", ".jpeg":
			return "avatar", id, "image/jpeg", true
		case ".webp":
			return "avatar", id, "image/webp", true
		case ".gif":
			return "avatar", id, "image/gif", true
		}
	case "logo":
		if len(parts) != 3 {
			return "", 0, "", false
		}
		base := strings.ToLower(parts[2])
		if !strings.HasPrefix(base, "logo.") {
			return "", 0, "", false
		}
		switch domainfiles.SafeExt(base) {
		case ".png":
			return "logo", 0, "image/png", true
		case ".jpg", ".jpeg":
			return "logo", 0, "image/jpeg", true
		}
	}
	return "", 0, "", false
}

// syncSystemAssets reconciles avatars and the site logo with their visible
// files. Avatars owned by unknown user ids are ignored, like stray filenames.
// The current row's path wins when several candidate files exist, avoiding
// policy-order thrash; otherwise the lowest (policy, path) candidate wins.
func (s *Service) syncSystemAssets(ctx context.Context) (added, updated, removed int, err error) {
	assets, err := s.db.SystemAssets(ctx)
	if err != nil {
		return 0, 0, 0, err
	}
	existing := make(map[systemAssetKey]sqlstore.SystemAsset, len(assets))
	for _, a := range assets {
		existing[systemAssetKey{kind: a.Kind, ownerID: a.OwnerID}] = a
	}
	policies, err := s.db.ListStoragePolicies(ctx, true)
	if err != nil {
		return 0, 0, 0, err
	}
	users := make(map[int64]bool)
	rows, err := s.db.QueryContext(ctx, `SELECT id FROM users`)
	if err != nil {
		return 0, 0, 0, fmt.Errorf("list users for system assets: %w", err)
	}
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			_ = rows.Close()
			return 0, 0, 0, err
		}
		users[id] = true
	}
	if err := rows.Close(); err != nil {
		return 0, 0, 0, err
	}
	if err := rows.Err(); err != nil {
		return 0, 0, 0, err
	}

	found := make(map[systemAssetKey][]systemAssetCandidate)
	var errs []string
	for _, p := range policies {
		st, gerr := s.registry.Get(ctx, p.ID)
		if gerr != nil {
			errs = append(errs, fmt.Sprintf("policy %d: %v", p.ID, gerr))
			continue
		}
		cs, serr := scanSystemAssets(st, p.ID)
		if serr != nil {
			errs = append(errs, fmt.Sprintf("policy %d: %v", p.ID, serr))
			continue
		}
		for _, c := range cs {
			if c.kind == "avatar" && !users[c.ownerID] {
				continue
			}
			k := systemAssetKey{kind: c.kind, ownerID: c.ownerID}
			found[k] = append(found[k], c)
		}
	}

	keySet := make(map[systemAssetKey]bool)
	for k := range existing {
		keySet[k] = true
	}
	for k := range found {
		keySet[k] = true
	}
	keys := make([]systemAssetKey, 0, len(keySet))
	for k := range keySet {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool {
		if keys[i].kind != keys[j].kind {
			return keys[i].kind < keys[j].kind
		}
		return keys[i].ownerID < keys[j].ownerID
	})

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
			// An external deletion is permanent, including clearing a legacy
			// blob pointer so the old image cannot reappear as a fallback.
			if k.kind == "avatar" {
				if derr := s.clearAvatarLegacy(ctx, k.ownerID, 0); derr != nil {
					errs = append(errs, fmt.Sprintf("avatar %d: %v", k.ownerID, derr))
					continue
				}
			} else if derr := s.clearLegacyLogo(ctx); derr != nil {
				errs = append(errs, fmt.Sprintf("logo: %v", derr))
				continue
			}
			if derr := s.db.DeleteSystemAsset(ctx, k.kind, k.ownerID); derr != nil {
				errs = append(errs, fmt.Sprintf("%s %d: %v", k.kind, k.ownerID, derr))
				continue
			}
			removed++
			continue
		}

		changed := !hasEx || ex.PolicyID != chosen.policyID || ex.DiskPath != chosen.diskPath ||
			ex.SHA256 != chosen.sha256 || ex.Size != chosen.size || ex.Mime != chosen.mime
		if changed {
			// UnixNano keeps a fresh URL token even if a row was deleted and a
			// file with the same name is added again later. On conflict
			// UpsertSystemAsset increments its existing revision instead.
			token := time.Now().UTC().UnixNano()
			if _, uerr := s.db.UpsertSystemAsset(ctx, sqlstore.SystemAsset{
				Kind: k.kind, OwnerID: k.ownerID, PolicyID: chosen.policyID,
				DiskPath: chosen.diskPath, SHA256: chosen.sha256, Size: chosen.size,
				Mime: chosen.mime, MtimeNS: chosen.mtimeNS, Revision: token,
			}); uerr != nil {
				errs = append(errs, fmt.Sprintf("%s %d: %v", k.kind, k.ownerID, uerr))
				continue
			}
			if hasEx {
				updated++
			} else {
				added++
			}
		}

		if k.kind == "avatar" {
			if changed {
				if derr := s.clearAvatarLegacy(ctx, k.ownerID, time.Now().UTC().UnixNano()); derr != nil {
					errs = append(errs, fmt.Sprintf("avatar %d: %v", k.ownerID, derr))
				}
			} else if derr := s.ensureAvatarLinked(ctx, k.ownerID); derr != nil {
				errs = append(errs, fmt.Sprintf("avatar %d: %v", k.ownerID, derr))
			}
		} else if derr := s.clearLegacyLogo(ctx); derr != nil {
			errs = append(errs, fmt.Sprintf("logo: %v", derr))
		}
	}
	if len(errs) > 0 {
		return added, updated, removed, errors.New(strings.Join(errs, "; "))
	}
	return added, updated, removed, nil
}

// ensureAvatarLinked only rewrites the user when the direct asset is not yet
// the active avatar source. This keeps the cache-busting URL stable while a
// file is unchanged.
func (s *Service) ensureAvatarLinked(ctx context.Context, userID int64) error {
	var (
		rev  int64
		blob sql.NullInt64
		mime string
	)
	err := s.db.QueryRowContext(ctx,
		`SELECT COALESCE(avatar_rev, 0), avatar_blob_id, COALESCE(avatar_mime, '') FROM users WHERE id = ?`,
		userID).Scan(&rev, &blob, &mime)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read user avatar: %w", err)
	}
	if rev > 0 && !blob.Valid && mime == "" {
		return nil
	}
	return s.clearAvatarLegacy(ctx, userID, time.Now().UTC().UnixNano())
}

// clearAvatarLegacy makes the direct system_assets row the only avatar source.
// rev=0 removes the avatar completely (external deletion). Any old legacy blob
// reference is released; physical garbage collection remains maintenance's
// job, matching the existing avatar upload/delete handlers.
func (s *Service) clearAvatarLegacy(ctx context.Context, userID, rev int64) error {
	var oldBlob sql.NullInt64
	err := s.db.QueryRowContext(ctx,
		`SELECT avatar_blob_id FROM users WHERE id = ?`, userID).Scan(&oldBlob)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read user avatar: %w", err)
	}
	if _, err := s.db.ExecContext(ctx,
		`UPDATE users SET avatar_blob_id = NULL, avatar_mime = '', avatar_rev = ? WHERE id = ?`,
		rev, userID); err != nil {
		return fmt.Errorf("update user avatar: %w", err)
	}
	if oldBlob.Valid && oldBlob.Int64 > 0 {
		if _, derr := s.db.DecRef(ctx, oldBlob.Int64); derr != nil && apperr.CodeOf(derr) != apperr.CodeNotFound {
			if s.log != nil {
				s.log.Warn("avatar sync: release legacy blob", "err", derr, "blob", oldBlob.Int64)
			}
		}
	}
	return nil
}

// clearLegacyLogo drops legacy logo settings after a direct logo exists (or
// after its external deletion). It is a no-op for an already-clean state.
func (s *Service) clearLegacyLogo(ctx context.Context) error {
	rawID, _, err := s.db.Setting(ctx, sqlstore.SettingSiteLogoBlobID)
	if err != nil {
		return err
	}
	rawMime, _, err := s.db.Setting(ctx, sqlstore.SettingSiteLogoMime)
	if err != nil {
		return err
	}
	if rawID == "" && rawMime == "" {
		return nil
	}
	var oldBlob int64
	if rawID != "" {
		oldBlob, _ = strconv.ParseInt(rawID, 10, 64)
	}
	if err := s.db.SetSetting(ctx, sqlstore.SettingSiteLogoBlobID, ""); err != nil {
		return err
	}
	if err := s.db.SetSetting(ctx, sqlstore.SettingSiteLogoMime, ""); err != nil {
		return err
	}
	if oldBlob > 0 {
		if _, derr := s.db.DecRef(ctx, oldBlob); derr != nil && apperr.CodeOf(derr) != apperr.CodeNotFound {
			if s.log != nil {
				s.log.Warn("logo sync: release legacy blob", "err", derr, "blob", oldBlob)
			}
		}
	}
	return nil
}
