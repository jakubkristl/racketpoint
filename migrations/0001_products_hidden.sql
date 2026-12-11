-- Products hidden from the storefront. Existing rows stay visible.
-- Apply on production D1 (racketpoint-db) before the worker that writes `hidden` is relied on.
-- Do not apply this from the app deploy; Jakub runs it separately.
ALTER TABLE products ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
