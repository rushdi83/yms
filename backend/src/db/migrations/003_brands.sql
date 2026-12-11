-- Brands are data, not code: admins add, rename or retire them in the app.
-- Renaming a brand renames it on every vehicle (ON UPDATE CASCADE).
CREATE TABLE brand (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL UNIQUE CHECK (length(trim(name)) BETWEEN 1 AND 40),
  active      boolean NOT NULL DEFAULT true,
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now()
);

INSERT INTO brand (name)
SELECT DISTINCT brand FROM vehicle
ON CONFLICT (name) DO NOTHING;

ALTER TABLE vehicle
  ADD CONSTRAINT vehicle_brand_fk FOREIGN KEY (brand) REFERENCES brand (name) ON UPDATE CASCADE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'yms_app') THEN
    GRANT SELECT, INSERT, UPDATE ON brand TO yms_app;
  END IF;
END
$$;
