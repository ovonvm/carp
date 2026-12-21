package sqlstore

import (
	"context"
	"database/sql"
	"fmt"

	"carp/internal/domain/files"
)

// DirectNode is one visible, active node plus the direct-storage metadata the
// filesystem synchronizer compares against. PolicyID is resolved to the default
// policy for legacy roots that predate multi-policy storage.
type DirectNode struct {
	ID         int64
	OwnerID    int64
	ParentID   *int64
	GroupID    *int64
	Kind       files.Kind
	Name       string
	Path       string
	Size       int64
	Mime       string
	PolicyID   int64
	DirectFile bool
	DirectDir  bool
	SHA256     string
	MtimeNS    int64
	DiskPath   string
}

// DirectSnapshot returns every active node that is visible in a normal file
// listing (trashed subtrees are excluded). File rows without a file_objects row
// are legacy blob nodes and are marked DirectFile=false; the synchronizer must
// leave those untouched.
func (d *DB) DirectSnapshot(ctx context.Context) ([]DirectNode, error) {
	rows, err := d.QueryContext(ctx,
		`SELECT n.id, n.owner_id, n.parent_id, n.group_id, n.kind, n.name, n.path, n.size, COALESCE(n.mime, ''),
		        COALESCE(n.storage_policy_id, (SELECT id FROM storage_policies WHERE is_default = 1), 0),
		        CASE WHEN fo.node_id IS NULL THEN 0 ELSE 1 END,
		        CASE WHEN dd.node_id IS NULL THEN 0 ELSE 1 END,
		        COALESCE(fo.sha256, ''), COALESCE(fo.mtime_ns, 0), COALESCE(fo.disk_path, '')
		   FROM nodes n
		   LEFT JOIN file_objects fo ON fo.node_id = n.id
		   LEFT JOIN direct_dirs dd ON dd.node_id = n.id
		  WHERE n.state = 'active' AND NOT `+trashedAncestorSQL("n.")+`
		  ORDER BY n.id`)
	if err != nil {
		return nil, fmt.Errorf("sqlstore: direct snapshot: %w", err)
	}
	defer rows.Close()
	var out []DirectNode
	for rows.Next() {
		var (
			n        DirectNode
			parent   sql.NullInt64
			groupID  sql.NullInt64
			kindText string
			directF  int
			directD  int
		)
		if err := rows.Scan(&n.ID, &n.OwnerID, &parent, &groupID, &kindText, &n.Name, &n.Path, &n.Size,
			&n.Mime, &n.PolicyID, &directF, &directD, &n.SHA256, &n.MtimeNS, &n.DiskPath); err != nil {
			return nil, fmt.Errorf("sqlstore: scan direct snapshot: %w", err)
		}
		n.Kind = files.Kind(kindText)
		n.DirectFile = directF != 0
		n.DirectDir = directD != 0
		if parent.Valid {
			v := parent.Int64
			n.ParentID = &v
		}
		if groupID.Valid {
			v := groupID.Int64
			n.GroupID = &v
		}
		out = append(out, n)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlstore: direct snapshot rows: %w", err)
	}
	return out, nil
}
