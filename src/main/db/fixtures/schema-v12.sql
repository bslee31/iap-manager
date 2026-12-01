-- Historical schema before project-scoped product cache keys. Test fixture only.
CREATE TABLE migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT DEFAULT (datetime('now')));

        CREATE TABLE projects (
          id          TEXT PRIMARY KEY,
          name        TEXT NOT NULL,
          description TEXT,
          created_at  TEXT DEFAULT (datetime('now')),
          updated_at  TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE project_credentials (
          project_id  TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
          has_apple   INTEGER NOT NULL DEFAULT 0,
          has_google  INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE apple_products (
          id              TEXT PRIMARY KEY,
          project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          product_id      TEXT,
          reference_name  TEXT,
          product_type    TEXT,
          state           TEXT,
          synced_at       TEXT
        );

        CREATE TABLE google_products (
          id              TEXT PRIMARY KEY,
          project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          product_id      TEXT,
          name            TEXT,
          description     TEXT,
          status          TEXT,
          synced_at       TEXT
        );

INSERT INTO migrations (name) VALUES ('001-init');

        ALTER TABLE apple_products ADD COLUMN available INTEGER NOT NULL DEFAULT 1;

INSERT INTO migrations (name) VALUES ('002-apple-available');

        ALTER TABLE apple_products ADD COLUMN territory_count INTEGER NOT NULL DEFAULT 0;

INSERT INTO migrations (name) VALUES ('003-apple-territory-count');

        ALTER TABLE apple_products ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE google_products ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;

INSERT INTO migrations (name) VALUES ('004-sort-order');

        ALTER TABLE google_products ADD COLUMN purchase_option_id TEXT;

INSERT INTO migrations (name) VALUES ('005-google-purchase-option-id');

        ALTER TABLE projects ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
        UPDATE projects SET sort_order = rowid;

INSERT INTO migrations (name) VALUES ('006-project-sort-order');

        ALTER TABLE apple_products ADD COLUMN base_price TEXT;
        ALTER TABLE apple_products ADD COLUMN base_currency TEXT;

INSERT INTO migrations (name) VALUES ('007-apple-base-price');

        ALTER TABLE project_credentials ADD COLUMN google_default_language TEXT;

INSERT INTO migrations (name) VALUES ('008-google-default-language');

        ALTER TABLE project_credentials ADD COLUMN google_base_region TEXT;

INSERT INTO migrations (name) VALUES ('009-google-base-region');

        ALTER TABLE google_products ADD COLUMN purchase_option_count INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE google_products ADD COLUMN active_purchase_option_count INTEGER NOT NULL DEFAULT 0;

INSERT INTO migrations (name) VALUES ('010-google-purchase-option-counts');

        ALTER TABLE google_products ADD COLUMN base_price TEXT;
        ALTER TABLE google_products ADD COLUMN base_currency TEXT;

INSERT INTO migrations (name) VALUES ('011-google-base-price');

        ALTER TABLE projects ADD COLUMN archived_at TEXT;

INSERT INTO migrations (name) VALUES ('012-project-archive');
