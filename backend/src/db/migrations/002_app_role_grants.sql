-- If the deployment uses a separate application role (deploy/db-roles.sql), the app may only
-- read and add audit rows — never change or remove them. No-op when the role does not exist.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'yms_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO yms_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO yms_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM yms_app;
    REVOKE ALL ON schema_migration FROM yms_app;
  END IF;
END
$$;
