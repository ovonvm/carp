-- Direct, file-per-node storage. New file nodes keep blob_id NULL and carry
-- their visible path/hash metadata in file_objects. The old blobs table is
-- left untouched for compatibility; it is no longer used for file content and
-- no hashed object is migrated automatically.
CREATE TABLE file_objects (
    node_id INTEGER PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
    disk_path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    size INTEGER NOT NULL CHECK (size >= 0),
    mtime_ns INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX file_objects_disk_path ON file_objects(disk_path);
CREATE INDEX file_objects_sha256 ON file_objects(sha256);

-- Directories created by the new direct-storage flows. Legacy directory nodes
-- keep working as before and are deliberately not marked: the filesystem
-- synchronizer may only remove trees that it knows are mirrored directly.
CREATE TABLE direct_dirs (
    node_id INTEGER PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE
);
-- Roots are the entry points scanned by the synchronizer. Marking existing
-- roots does not convert legacy blob files: only direct file_objects and
-- directly-created directories are ever reconciled or removed.
INSERT OR IGNORE INTO direct_dirs (node_id)
    SELECT id FROM nodes WHERE parent_id IS NULL;

-- Visible system images (avatars and the site logo). owner_id is the user id
-- for avatars and 0 for the singleton logo. revision is the cache-busting
-- token exposed by the API.
CREATE TABLE system_assets (
    kind TEXT NOT NULL CHECK (kind IN ('avatar', 'logo')),
    owner_id INTEGER NOT NULL DEFAULT 0,
    storage_policy_id INTEGER NOT NULL REFERENCES storage_policies(id),
    disk_path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    size INTEGER NOT NULL CHECK (size >= 0),
    mime TEXT NOT NULL DEFAULT '',
    mtime_ns INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (kind, owner_id)
);
CREATE UNIQUE INDEX system_assets_disk_path ON system_assets(disk_path);

-- Cache-busting token for the new file-backed avatars. Old blob-backed
-- avatars are intentionally not migrated.
ALTER TABLE users ADD COLUMN avatar_rev INTEGER NOT NULL DEFAULT 0;

-- GIF avatar settings. Their defaults preserve the previous 2 MiB limit while
-- making the feature switch independent from the other avatar formats.
INSERT OR IGNORE INTO settings (key, value, updated_at)
    VALUES ('avatar_gif_enabled', '1', CAST(strftime('%s', 'now') AS INTEGER));
INSERT OR IGNORE INTO settings (key, value, updated_at)
    VALUES ('avatar_gif_max_bytes', '2097152', CAST(strftime('%s', 'now') AS INTEGER));
