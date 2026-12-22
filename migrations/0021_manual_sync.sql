-- Manual filesystem synchronisation is opt-in: the switch defaults to off and
-- no account is allowed until an administrator adds it to the list.
INSERT OR IGNORE INTO settings (key, value, updated_at)
    VALUES ('manual_sync_enabled', '0', CAST(strftime('%s', 'now') AS INTEGER));
INSERT OR IGNORE INTO settings (key, value, updated_at)
    VALUES ('manual_sync_user_ids', '[]', CAST(strftime('%s', 'now') AS INTEGER));
