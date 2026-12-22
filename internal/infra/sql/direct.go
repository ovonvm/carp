package sqlstore

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"carp/internal/domain/access"
	"carp/internal/domain/files"
	"carp/internal/platform/apperr"
)

// FileObject is the on-disk state of one file node stored directly under the
// visible tree. The file name is derived from the logical node path; DiskPath
// is kept in the row so a node can also live in the recycle-bin quarantine.
type FileObject struct {
	NodeID    int64
	DiskPath  string
	SHA256    string
	Size      int64
	MtimeNS   int64
	UpdatedAt time.Time
}

// FileObject loads the direct-storage metadata of a node.
func (d *DB) FileObject(ctx context.Context, nodeID int64) (FileObject, error) {
	var (
		o       FileObject
		updated int64
	)
	err := d.QueryRowContext(ctx,
		`SELECT node_id, disk_path, sha256, size, mtime_ns, updated_at
		   FROM file_objects WHERE node_id = ?`, nodeID).
		Scan(&o.NodeID, &o.DiskPath, &o.SHA256, &o.Size, &o.MtimeNS, &updated)
	if err == sql.ErrNoRows {
		return FileObject{}, apperr.ErrNotFound
	}
	if err != nil {
		return FileObject{}, fmt.Errorf("sqlstore: load file object: %w", err)
	}
	o.UpdatedAt = unixUTC(updated)
	return o, nil
}

// FileObjects lists all direct-storage rows, optionally limited to one policy.
func (d *DB) FileObjects(ctx context.Context, policyID *int64) ([]FileObject, error) {
	q := `SELECT fo.node_id, fo.disk_path, fo.sha256, fo.size, fo.mtime_ns, fo.updated_at
		FROM file_objects fo JOIN nodes n ON n.id = fo.node_id`
	args := []any{}
	if policyID != nil {
		q += ` WHERE n.storage_policy_id = ?`
		args = append(args, *policyID)
	}
	q += ` ORDER BY fo.node_id`
	rows, err := d.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, fmt.Errorf("sqlstore: list file objects: %w", err)
	}
	defer rows.Close()
	var out []FileObject
	for rows.Next() {
		var (
			o       FileObject
			updated int64
		)
		if err := rows.Scan(&o.NodeID, &o.DiskPath, &o.SHA256, &o.Size, &o.MtimeNS, &updated); err != nil {
			return nil, fmt.Errorf("sqlstore: scan file object: %w", err)
		}
		o.UpdatedAt = unixUTC(updated)
		out = append(out, o)
	}
	return out, rows.Err()
}

// FileObjectWithPath is a direct file together with its logical node path. It
// lets the copy service map every source file onto the copied subtree.
type FileObjectWithPath struct {
	FileObject
	Path string
}

// FileObjectsUnder lists the active direct-storage files at root or below it.
func (d *DB) FileObjectsUnder(ctx context.Context, root files.Node) ([]FileObjectWithPath, error) {
	scopeCol, scopeArg := "owner_id", any(root.OwnerID)
	if root.GroupID != nil {
		scopeCol, scopeArg = "group_id", any(*root.GroupID)
	}
	rows, err := d.QueryContext(ctx,
		`SELECT fo.node_id, fo.disk_path, fo.sha256, fo.size, fo.mtime_ns, fo.updated_at, n.path
		   FROM file_objects fo JOIN nodes n ON n.id = fo.node_id
		  WHERE n.`+scopeCol+` = ? AND n.state = 'active'
		    AND (n.id = ? OR n.path LIKE ? ESCAPE '\')
		  ORDER BY n.path`, scopeArg, root.ID, escapeLike(root.Path)+"/%")
	if err != nil {
		return nil, fmt.Errorf("sqlstore: list file objects under node: %w", err)
	}
	defer rows.Close()
	var out []FileObjectWithPath
	for rows.Next() {
		var (
			o       FileObjectWithPath
			updated int64
		)
		if err := rows.Scan(&o.NodeID, &o.DiskPath, &o.SHA256, &o.Size, &o.MtimeNS, &updated, &o.Path); err != nil {
			return nil, fmt.Errorf("sqlstore: scan file object under node: %w", err)
		}
		o.UpdatedAt = unixUTC(updated)
		out = append(out, o)
	}
	return out, rows.Err()
}

// UpdateFileObject records a changed file on disk (content hash/size/mtime).
func (d *DB) UpdateFileObject(ctx context.Context, o FileObject) error {
	_, err := d.ExecContext(ctx,
		`UPDATE file_objects SET sha256 = ?, size = ?, mtime_ns = ?, updated_at = ?
		  WHERE node_id = ?`, o.SHA256, o.Size, o.MtimeNS, time.Now().UTC().Unix(), o.NodeID)
	if err != nil {
		return fmt.Errorf("sqlstore: update file object: %w", err)
	}
	return nil
}

// ReindexFileObjectPaths points every file below node back at the visible tree.
// It is used after RestoreNode (nodes.path already holds the restored logical
// path while the file was in quarantine) and is safe on legacy nodes.
func (d *DB) ReindexFileObjectPaths(ctx context.Context, sc access.Scope, nodeID int64) error {
	if err := sc.Validate(); err != nil {
		return err
	}
	n, err := d.NodeByID(ctx, sc, nodeID)
	if err != nil {
		return err
	}
	prefix := files.DiskRoot(n.OwnerID, n.GroupID) + "/"
	accessSQL, accessArgs := nodeAccessSQL(sc)
	scopeCol, scopeArg := "owner_id", any(n.OwnerID)
	if n.GroupID != nil {
		scopeCol, scopeArg = "group_id", any(*n.GroupID)
	}
	args := []any{prefix, time.Now().UTC().Unix(), scopeArg, n.ID, escapeLike(n.Path) + "/%"}
	args = append(args, accessArgs...)
	_, err = d.ExecContext(ctx,
		`UPDATE file_objects SET disk_path = ? || (SELECT path FROM nodes WHERE nodes.id = file_objects.node_id), updated_at = ?
		  WHERE node_id IN (SELECT id FROM nodes WHERE `+scopeCol+` = ?
		      AND (id = ? OR path LIKE ? ESCAPE '\') AND `+accessSQL+`)`, args...)
	if err != nil {
		return fmt.Errorf("sqlstore: reindex file objects: %w", err)
	}
	return nil
}

// rewriteFileObjectPathsTx points direct files in one logical subtree at
// diskPrefix + nodes.path. Callers use it inside the same transaction that
// rewrites nodes.path (move) or moves a subtree into/out of quarantine.
func rewriteFileObjectPathsTx(ctx context.Context, tx *sql.Tx, ownerID int64, groupID *int64, nodeID int64, logicalRoot, diskPrefix string, now int64) error {
	scopeCol, scopeArg := "owner_id", any(ownerID)
	if groupID != nil {
		scopeCol, scopeArg = "group_id", any(*groupID)
	}
	_, err := tx.ExecContext(ctx,
		`UPDATE file_objects SET disk_path = ? || (SELECT path FROM nodes WHERE nodes.id = file_objects.node_id), updated_at = ?
		  WHERE node_id IN (SELECT id FROM nodes WHERE `+scopeCol+` = ?
		      AND (id = ? OR path LIKE ? ESCAPE '\'))`,
		diskPrefix, now, scopeArg, nodeID, escapeLike(logicalRoot)+"/%")
	if err != nil {
		return fmt.Errorf("sqlstore: rewrite file object paths: %w", err)
	}
	return nil
}

// SystemAsset is one visible avatar or the singleton logo.
type SystemAsset struct {
	Kind      string
	OwnerID   int64
	PolicyID  int64
	DiskPath  string
	SHA256    string
	Size      int64
	Mime      string
	MtimeNS   int64
	Revision  int64
	UpdatedAt time.Time
}

// SystemAsset loads a current visible system image. Missing rows are reported
// as ErrNotFound so callers can fall back to legacy blob-backed images.
func (d *DB) SystemAsset(ctx context.Context, kind string, ownerID int64) (SystemAsset, error) {
	var (
		a       SystemAsset
		updated int64
	)
	err := d.QueryRowContext(ctx,
		`SELECT kind, owner_id, storage_policy_id, disk_path, sha256, size, mime, mtime_ns, revision, updated_at
		   FROM system_assets WHERE kind = ? AND owner_id = ?`, kind, ownerID).
		Scan(&a.Kind, &a.OwnerID, &a.PolicyID, &a.DiskPath, &a.SHA256, &a.Size, &a.Mime, &a.MtimeNS, &a.Revision, &updated)
	if err == sql.ErrNoRows {
		return SystemAsset{}, apperr.ErrNotFound
	}
	if err != nil {
		return SystemAsset{}, fmt.Errorf("sqlstore: load system asset: %w", err)
	}
	a.UpdatedAt = unixUTC(updated)
	return a, nil
}

// UpsertSystemAsset stores a new image and increments its cache revision.
func (d *DB) UpsertSystemAsset(ctx context.Context, a SystemAsset) (SystemAsset, error) {
	now := time.Now().UTC()
	if a.Revision <= 0 {
		a.Revision = 1
	}
	_, err := d.ExecContext(ctx,
		`INSERT INTO system_assets (kind, owner_id, storage_policy_id, disk_path, sha256, size, mime, mtime_ns, revision, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(kind, owner_id) DO UPDATE SET
		   storage_policy_id = excluded.storage_policy_id, disk_path = excluded.disk_path,
		   sha256 = excluded.sha256, size = excluded.size,
		   mime = excluded.mime, mtime_ns = excluded.mtime_ns,
		   revision = system_assets.revision + 1, updated_at = excluded.updated_at`,
		a.Kind, a.OwnerID, a.PolicyID, a.DiskPath, a.SHA256, a.Size, a.Mime, a.MtimeNS, a.Revision, now.Unix())
	if err != nil {
		return SystemAsset{}, fmt.Errorf("sqlstore: upsert system asset: %w", err)
	}
	return d.SystemAsset(ctx, a.Kind, a.OwnerID)
}

// DeleteSystemAsset removes a visible system asset row. Missing rows are fine.
func (d *DB) DeleteSystemAsset(ctx context.Context, kind string, ownerID int64) error {
	_, err := d.ExecContext(ctx, `DELETE FROM system_assets WHERE kind = ? AND owner_id = ?`, kind, ownerID)
	if err != nil {
		return fmt.Errorf("sqlstore: delete system asset: %w", err)
	}
	return nil
}

// SetSystemAssetMtime remembers a metadata-only change without bumping the
// cache revision used by avatar and logo URLs.
func (d *DB) SetSystemAssetMtime(ctx context.Context, kind string, ownerID, mtimeNS int64) error {
	_, err := d.ExecContext(ctx,
		`UPDATE system_assets SET mtime_ns = ?, updated_at = ? WHERE kind = ? AND owner_id = ?`,
		mtimeNS, time.Now().UTC().Unix(), kind, ownerID)
	if err != nil {
		return fmt.Errorf("sqlstore: update system asset mtime: %w", err)
	}
	return nil
}

// SystemAssets lists all new visible system assets.
func (d *DB) SystemAssets(ctx context.Context) ([]SystemAsset, error) {
	rows, err := d.QueryContext(ctx,
		`SELECT kind, owner_id, storage_policy_id, disk_path, sha256, size, mime, mtime_ns, revision, updated_at
		   FROM system_assets ORDER BY kind, owner_id`)
	if err != nil {
		return nil, fmt.Errorf("sqlstore: list system assets: %w", err)
	}
	defer rows.Close()
	var out []SystemAsset
	for rows.Next() {
		var (
			a       SystemAsset
			updated int64
		)
		if err := rows.Scan(&a.Kind, &a.OwnerID, &a.PolicyID, &a.DiskPath, &a.SHA256, &a.Size, &a.Mime, &a.MtimeNS, &a.Revision, &updated); err != nil {
			return nil, fmt.Errorf("sqlstore: scan system asset: %w", err)
		}
		a.UpdatedAt = unixUTC(updated)
		out = append(out, a)
	}
	return out, rows.Err()
}
