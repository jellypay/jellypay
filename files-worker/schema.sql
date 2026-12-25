CREATE TABLE IF NOT EXISTS list (id INTEGER PRIMARY KEY CHECK (id = 1), body TEXT NOT NULL, version INTEGER NOT NULL);
-- key is where the file is in KV: empty until the upload finishes, and again once it is removed.
CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, tries INTEGER NOT NULL, key TEXT NOT NULL DEFAULT '', type TEXT NOT NULL DEFAULT '', size INTEGER NOT NULL DEFAULT 0, head TEXT NOT NULL DEFAULT '');
