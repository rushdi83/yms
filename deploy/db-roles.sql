-- Run once as the database administrator, BEFORE the first migration.
-- yms_owner runs migrations; yms_app is what the API uses (read/write data, no schema changes).
-- Replace the passwords with values from the secret manager.

CREATE ROLE yms_owner LOGIN PASSWORD 'REPLACE_OWNER_PASSWORD';
CREATE ROLE yms_app   LOGIN PASSWORD 'REPLACE_APP_PASSWORD';

CREATE DATABASE yms OWNER yms_owner;
\connect yms

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO yms_app;

-- Tables created later by yms_owner become usable by the app automatically.
ALTER DEFAULT PRIVILEGES FOR ROLE yms_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO yms_app;
ALTER DEFAULT PRIVILEGES FOR ROLE yms_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO yms_app;

-- Migration 002 then removes UPDATE/DELETE/TRUNCATE on audit_log from yms_app automatically.
