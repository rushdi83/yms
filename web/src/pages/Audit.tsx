import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { fmtTime } from '../lib/status';
import { useSession } from '../App';
import { ErrorBox, PageTitle } from '../components/ui';

interface Row { id: string; at: string; user: string | null; role: string | null; action: string; entity: string | null; entityId: string | null; before: unknown; after: unknown; ip: string | null; device: string | null }

const short = (v: unknown) => (v == null ? '' : JSON.stringify(v).slice(0, 160));

export function AuditPage() {
  const { siteId, user } = useSession();
  const [action, setAction] = useState('');
  const [email, setEmail] = useState('');
  const [allSites, setAllSites] = useState(false);
  const params = new URLSearchParams({ limit: '200' });
  if (!allSites || user.role === 'OPERATOR') params.set('siteId', siteId);
  if (action) params.set('action', action);
  if (email) params.set('email', email);
  const rows = useQuery({ queryKey: ['audit', params.toString()], queryFn: () => api<Row[]>(`/audit?${params}`) });

  return (
    <>
      <PageTitle title="Audit log" />
      <p className="muted" style={{ margin: 0 }}>Every change, sign-in and failed attempt. Entries cannot be edited or deleted.</p>
      <div className="card form">
        <label className="field">
          Action
          <select value={action} onChange={(e) => setAction(e.target.value)}>
            <option value="">All</option>
            <option value="auth.">Sign-ins and failures</option>
            <option value="gate.">Gate movements</option>
            <option value="vehicle.">Vehicle changes</option>
            <option value="task.">Tasks</option>
            <option value="appointment.">Appointments</option>
            <option value="user.">User administration</option>
            <option value="layout.">Yard layout</option>
          </select>
        </label>
        <label className="field">User e-mail<input value={email} onChange={(e) => setEmail(e.target.value.trim())} /></label>
        {user.role !== 'OPERATOR' && (
          <label className="row" style={{ fontSize: 13, flex: '0 0 auto', minHeight: 40 }}>
            <input type="checkbox" checked={allSites} onChange={(e) => setAllSites(e.target.checked)} /> Include sign-ins and other sites
          </label>
        )}
      </div>
      <ErrorBox error={rows.error} />
      <div className="table-wrap">
        <table>
          <thead><tr><th>Time</th><th>User</th><th>Action</th><th>Record</th><th>Change</th><th>Device</th></tr></thead>
          <tbody>
            {rows.data?.map((r) => (
              <tr key={r.id}>
                <td>{fmtTime(r.at)}</td>
                <td>{r.user ?? 'system'}{r.role ? ` (${r.role.toLowerCase()})` : ''}</td>
                <td>{r.action}</td>
                <td className="mono">{r.entity ? `${r.entity} ${r.entityId?.slice(0, 8) ?? ''}` : ''}</td>
                <td className="wrap mono" style={{ fontSize: 12, maxWidth: 420 }}>{r.before ? `${short(r.before)} → ` : ''}{short(r.after)}</td>
                <td className="wrap" style={{ fontSize: 12, maxWidth: 240 }}>{r.device} · {r.ip}</td>
              </tr>
            ))}
            {rows.data?.length === 0 && <tr><td colSpan={6} className="muted">No entries.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
