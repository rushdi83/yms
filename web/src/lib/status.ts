import type { VehicleStatus } from './api';

export const STATUS: Record<VehicleStatus | 'FREE', { label: string; bg: string; fg: string }> = {
  FREE: { label: 'Free', bg: '#eef0f3', fg: '#3a414c' },
  EXPECTED: { label: 'Expected', bg: '#e2e5ea', fg: '#3a414c' },
  IN_YARD: { label: 'In storage', bg: '#5f6b7c', fg: '#ffffff' },
  PDI: { label: 'Awaiting PDI', bg: '#c2560b', fg: '#ffffff' },
  READY: { label: 'Ready for delivery', bg: '#1f5fd1', fg: '#ffffff' },
  ON_HOLD: { label: 'On hold / damage', bg: '#9b1c1c', fg: '#ffffff' },
  DELIVERED: { label: 'Delivered', bg: '#dcfce7', fg: '#166534' },
};

export const TASK_STATUS: Record<string, { label: string; bg: string; fg: string }> = {
  OPEN: { label: 'Open', bg: '#e2e5ea', fg: '#3a414c' },
  IN_PROGRESS: { label: 'In progress', bg: '#fdecd8', fg: '#9a4409' },
  DONE: { label: 'Done', bg: '#dcfce7', fg: '#166534' },
  CANCELLED: { label: 'Cancelled', bg: '#f3f4f6', fg: '#5b6472' },
  BOOKED: { label: 'Booked', bg: '#e8f0fd', fg: '#123e8f' },
  ARRIVED: { label: 'Arrived', bg: '#fdecd8', fg: '#9a4409' },
  COMPLETED: { label: 'Completed', bg: '#dcfce7', fg: '#166534' },
};

export const fmtTime = (d: string | Date) => new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
