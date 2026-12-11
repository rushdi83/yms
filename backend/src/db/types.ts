import type { ColumnType, Generated } from 'kysely';

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type CreatedAt = ColumnType<Date, Date | string | undefined, never>;

export type Role = 'ADMIN' | 'MANAGER' | 'STAFF' | 'OPERATOR' | 'TRANSPORTER';
export type VehicleStatus = 'EXPECTED' | 'IN_YARD' | 'PDI' | 'READY' | 'ON_HOLD' | 'DELIVERED';
export type TaskStatus = 'OPEN' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED';
export type TaskType = 'PDI' | 'MAINTENANCE' | 'MOVE';
export type ApptStatus = 'BOOKED' | 'ARRIVED' | 'COMPLETED' | 'CANCELLED';

export interface CompanyTable {
  id: Generated<string>;
  name: string;
  kind: 'DISTRIBUTOR' | 'THREE_PL' | 'TRANSPORTER';
  created_at: CreatedAt;
}

export interface SiteTable {
  id: Generated<string>;
  code: string;
  name: string;
  city: string;
  capacity: number;
  operator_company_id: string | null;
  dock_count: ColumnType<number, number | undefined, number>;
  created_at: CreatedAt;
}

export interface ZoneTable { id: Generated<string>; site_id: string; code: string }
export interface YardRowTable { id: Generated<string>; zone_id: string; number: number; bay_count: number }
export interface BayTable {
  id: Generated<string>;
  site_id: string;
  row_id: string;
  position: number;
  code: string;
  active: ColumnType<boolean, boolean | undefined, boolean>;
}

export interface UserTable {
  id: Generated<string>;
  email: string;
  name: string;
  phone: string | null;
  role: Role;
  company_id: string;
  site_id: string | null;
  auth_type: 'SSO' | 'LOCAL';
  password_hash: string | null;
  totp_secret_enc: string | null;
  mfa_enabled: ColumnType<boolean, boolean | undefined, boolean>;
  totp_last_step: ColumnType<string | null, number | null | undefined, number | null>;
  failed_attempts: ColumnType<number, number | undefined, number>;
  locked_until: Timestamp | null;
  disabled: ColumnType<boolean, boolean | undefined, boolean>;
  last_login_at: Timestamp | null;
  created_at: CreatedAt;
  updated_at: Timestamp;
}

export interface SessionTable {
  id: Generated<string>;
  user_id: string;
  family_id: string;
  refresh_hash: string;
  expires_at: Timestamp;
  revoked_at: Timestamp | null;
  rotated_at: Timestamp | null;
  client: 'web' | 'mobile';
  ip: string | null;
  user_agent: string | null;
  created_at: CreatedAt;
}

export interface SsoHandoffTable { code_hash: string; user_id: string; expires_at: Timestamp; used_at: Timestamp | null }

export interface VehicleTable {
  id: Generated<string>;
  vin: string;
  entity: 'AHM' | 'AFM';
  brand: string;
  model: string;
  colour: string | null;
  status: VehicleStatus;
  site_id: string | null;
  bay_id: string | null;
  arrived_at: Timestamp | null;
  created_at: CreatedAt;
  updated_at: Timestamp;
}

export interface MovementTable {
  id: Generated<string>;
  vehicle_id: string;
  site_id: string;
  from_bay_id: string | null;
  to_bay_id: string | null;
  by_user_id: string;
  at: CreatedAt;
}

export interface GateEventTable {
  id: Generated<string>;
  site_id: string;
  vehicle_id: string;
  direction: 'IN' | 'OUT';
  transporter_company_id: string | null;
  truck_plate: string | null;
  driver_name: string | null;
  condition: 'OK' | 'DAMAGE';
  notes: string | null;
  recorded_by: string;
  at: CreatedAt;
}

export interface DamagePhotoTable {
  id: Generated<string>;
  vehicle_id: string;
  gate_event_id: string | null;
  object_key: string;
  content_type: 'image/jpeg' | 'image/png' | 'image/heic';
  uploaded_by: string;
  created_at: CreatedAt;
}

export interface TaskTable {
  id: Generated<string>;
  ref: string;
  site_id: string;
  vehicle_id: string;
  type: TaskType;
  title: string;
  to_bay_id: string | null;
  assignee_company_id: string | null;
  status: TaskStatus;
  due_at: Timestamp | null;
  created_by: string;
  completed_by: string | null;
  completed_at: Timestamp | null;
  created_at: CreatedAt;
  updated_at: Timestamp;
}

export interface AppointmentTable {
  id: Generated<string>;
  site_id: string;
  dock: number;
  starts_at: Timestamp;
  ends_at: Timestamp;
  direction: 'IN' | 'OUT';
  transporter_company_id: string;
  units: number;
  truck_plate: string | null;
  status: ApptStatus;
  created_by: string;
  created_at: CreatedAt;
}

export interface AuditLogTable {
  id: Generated<string>;
  at: CreatedAt;
  user_id: string | null;
  user_email: string | null;
  role: string | null;
  site_id: string | null;
  action: string;
  entity: string | null;
  entity_id: string | null;
  before: ColumnType<unknown, string | null, never>;
  after: ColumnType<unknown, string | null, never>;
  ip: string | null;
  device: string | null;
  request_id: string | null;
}

export interface BrandTable {
  id: Generated<string>;
  name: string;
  active: ColumnType<boolean, boolean | undefined, boolean>;
  sort_order: ColumnType<number, number | undefined, number>;
  created_at: CreatedAt;
}

export interface Database {
  brand: BrandTable;
  company: CompanyTable;
  site: SiteTable;
  zone: ZoneTable;
  yard_row: YardRowTable;
  bay: BayTable;
  app_user: UserTable;
  session: SessionTable;
  sso_handoff: SsoHandoffTable;
  vehicle: VehicleTable;
  movement: MovementTable;
  gate_event: GateEventTable;
  damage_photo: DamagePhotoTable;
  task: TaskTable;
  appointment: AppointmentTable;
  audit_log: AuditLogTable;
}
