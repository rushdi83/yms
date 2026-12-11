-- AHM Yard Management System — initial schema
-- Applied by src/db/migrate.ts inside a single transaction.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------- companies & sites
CREATE TABLE company (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL UNIQUE,
  kind        text NOT NULL CHECK (kind IN ('DISTRIBUTOR', 'THREE_PL', 'TRANSPORTER')),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE site (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                  text NOT NULL UNIQUE,
  name                  text NOT NULL,
  city                  text NOT NULL,
  capacity              integer NOT NULL CHECK (capacity > 0),
  operator_company_id   uuid REFERENCES company(id),
  dock_count            integer NOT NULL DEFAULT 2 CHECK (dock_count > 0),
  created_at            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE zone (
  id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id  uuid NOT NULL REFERENCES site(id) ON DELETE CASCADE,
  code     text NOT NULL,
  UNIQUE (site_id, code)
);

CREATE TABLE yard_row (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  zone_id    uuid NOT NULL REFERENCES zone(id) ON DELETE CASCADE,
  number     integer NOT NULL CHECK (number > 0),
  bay_count  integer NOT NULL CHECK (bay_count BETWEEN 1 AND 50),
  UNIQUE (zone_id, number)
);

-- One bay = one parking position for one vehicle. code like "A-03-1".
CREATE TABLE bay (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id   uuid NOT NULL REFERENCES site(id) ON DELETE CASCADE,
  row_id    uuid NOT NULL REFERENCES yard_row(id) ON DELETE CASCADE,
  position  integer NOT NULL CHECK (position > 0),
  code      text NOT NULL,
  active    boolean NOT NULL DEFAULT true,
  UNIQUE (site_id, code),
  UNIQUE (row_id, position)
);

-- ---------------------------------------------------------------- users & sessions
CREATE TABLE app_user (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email             text NOT NULL UNIQUE CHECK (email = lower(email)),
  name              text NOT NULL,
  phone             text,
  role              text NOT NULL CHECK (role IN ('ADMIN', 'MANAGER', 'STAFF', 'OPERATOR', 'TRANSPORTER')),
  company_id        uuid NOT NULL REFERENCES company(id),
  site_id           uuid REFERENCES site(id),
  auth_type         text NOT NULL CHECK (auth_type IN ('SSO', 'LOCAL')),
  password_hash     text,
  totp_secret_enc   text,
  mfa_enabled       boolean NOT NULL DEFAULT false,
  totp_last_step    bigint,
  failed_attempts   integer NOT NULL DEFAULT 0,
  locked_until      timestamptz,
  disabled          boolean NOT NULL DEFAULT false,
  last_login_at     timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT operator_needs_site CHECK (role <> 'OPERATOR' OR site_id IS NOT NULL),
  CONSTRAINT local_needs_password CHECK (auth_type <> 'LOCAL' OR password_hash IS NOT NULL)
);

CREATE TABLE session (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  family_id     uuid NOT NULL,
  refresh_hash  text NOT NULL UNIQUE,
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  rotated_at    timestamptz,
  client        text NOT NULL CHECK (client IN ('web', 'mobile')),
  ip            text,
  user_agent    text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX session_family_idx ON session (family_id);
CREATE INDEX session_user_idx ON session (user_id);

-- One-time codes handed from the SSO callback to the mobile app (60 s lifetime).
CREATE TABLE sso_handoff (
  code_hash   text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);

-- ---------------------------------------------------------------- vehicles
CREATE TABLE vehicle (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vin          text NOT NULL UNIQUE CHECK (vin ~ '^[A-HJ-NPR-Z0-9]{17}$'),
  entity       text NOT NULL CHECK (entity IN ('AHM', 'AFM')),
  brand        text NOT NULL,
  model        text NOT NULL,
  colour       text,
  status       text NOT NULL CHECK (status IN ('EXPECTED', 'IN_YARD', 'PDI', 'READY', 'ON_HOLD', 'DELIVERED')),
  site_id      uuid REFERENCES site(id),
  bay_id       uuid UNIQUE REFERENCES bay(id),
  arrived_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT parked_needs_site CHECK (bay_id IS NULL OR site_id IS NOT NULL)
);
CREATE INDEX vehicle_site_status_idx ON vehicle (site_id, status);

CREATE TABLE movement (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id    uuid NOT NULL REFERENCES vehicle(id),
  site_id       uuid NOT NULL REFERENCES site(id),
  from_bay_id   uuid REFERENCES bay(id),
  to_bay_id     uuid REFERENCES bay(id),
  by_user_id    uuid NOT NULL REFERENCES app_user(id),
  at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX movement_vehicle_idx ON movement (vehicle_id, at DESC);

CREATE TABLE gate_event (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id                  uuid NOT NULL REFERENCES site(id),
  vehicle_id               uuid NOT NULL REFERENCES vehicle(id),
  direction                text NOT NULL CHECK (direction IN ('IN', 'OUT')),
  transporter_company_id   uuid REFERENCES company(id),
  truck_plate              text,
  driver_name              text,
  condition                text NOT NULL CHECK (condition IN ('OK', 'DAMAGE')),
  notes                    text,
  recorded_by              uuid NOT NULL REFERENCES app_user(id),
  at                       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX gate_event_site_idx ON gate_event (site_id, at DESC);

CREATE TABLE damage_photo (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id     uuid NOT NULL REFERENCES vehicle(id),
  gate_event_id  uuid REFERENCES gate_event(id),
  object_key     text NOT NULL UNIQUE,
  content_type   text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/heic')),
  uploaded_by    uuid NOT NULL REFERENCES app_user(id),
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- tasks & appointments
CREATE TABLE task (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref                   text NOT NULL UNIQUE,
  site_id               uuid NOT NULL REFERENCES site(id),
  vehicle_id            uuid NOT NULL REFERENCES vehicle(id),
  type                  text NOT NULL CHECK (type IN ('PDI', 'MAINTENANCE', 'MOVE')),
  title                 text NOT NULL,
  to_bay_id             uuid REFERENCES bay(id),
  assignee_company_id   uuid REFERENCES company(id),
  status                text NOT NULL CHECK (status IN ('OPEN', 'IN_PROGRESS', 'DONE', 'CANCELLED')),
  due_at                timestamptz,
  created_by            uuid NOT NULL REFERENCES app_user(id),
  completed_by          uuid REFERENCES app_user(id),
  completed_at          timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT move_needs_target CHECK (type <> 'MOVE' OR to_bay_id IS NOT NULL)
);
CREATE SEQUENCE task_ref_seq START 1000;
CREATE INDEX task_site_status_idx ON task (site_id, status);

CREATE TABLE appointment (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id                  uuid NOT NULL REFERENCES site(id),
  dock                     integer NOT NULL CHECK (dock > 0),
  starts_at                timestamptz NOT NULL,
  ends_at                  timestamptz NOT NULL,
  direction                text NOT NULL CHECK (direction IN ('IN', 'OUT')),
  transporter_company_id   uuid NOT NULL REFERENCES company(id),
  units                    integer NOT NULL CHECK (units BETWEEN 1 AND 20),
  truck_plate              text,
  status                   text NOT NULL CHECK (status IN ('BOOKED', 'ARRIVED', 'COMPLETED', 'CANCELLED')),
  created_by               uuid NOT NULL REFERENCES app_user(id),
  created_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX appointment_site_time_idx ON appointment (site_id, starts_at);
-- No two live bookings may overlap on the same dock.
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE appointment ADD CONSTRAINT appointment_no_overlap
  EXCLUDE USING gist (site_id WITH =, dock WITH =, tstzrange(starts_at, ends_at) WITH &&)
  WHERE (status <> 'CANCELLED');

-- ---------------------------------------------------------------- audit log (append-only)
CREATE TABLE audit_log (
  id          bigserial PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  user_id     uuid,
  user_email  text,
  role        text,
  site_id     uuid,
  action      text NOT NULL,
  entity      text,
  entity_id   text,
  before      jsonb,
  after       jsonb,
  ip          text,
  device      text,
  request_id  text
);
CREATE INDEX audit_log_at_idx ON audit_log (at DESC);
CREATE INDEX audit_log_site_idx ON audit_log (site_id, at DESC);

CREATE FUNCTION audit_log_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_immutable();
