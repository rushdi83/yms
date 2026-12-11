import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { TASK_STATUS, fmtTime } from '../lib/status';
import { can, useSession } from '../App';
import { Badge, ErrorBox, Notice, PageTitle } from '../components/ui';

interface Task { id: string; ref: string; type: 'PDI' | 'MAINTENANCE' | 'MOVE'; title: string; status: string; dueAt: string | null; vin: string; brand: string; model: string; fromBay: string | null; toBay: string | null; assignee: string | null }

const FILTERS = [
  ['ACTIVE', 'Open & in progress'],
  ['DONE', 'Done'],
  ['CANCELLED', 'Cancelled'],
] as const;

export function TasksPage() {
  const { siteId, user } = useSession();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>('ACTIVE');
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState({ vin: '', type: 'PDI', title: 'Pre-delivery inspection', toBay: '', dueAt: '' });
  const tasks = useQuery({ queryKey: ['tasks', siteId, filter], queryFn: () => api<Task[]>(`/tasks?siteId=${siteId}&status=${filter}`), refetchInterval: 30_000 });

  const change = useMutation({
    mutationFn: (a: { id: string; status: string }) => api<{ ref: string; status: string; movedTo: string | null }>(`/tasks/${a.id}`, { method: 'PATCH', body: { status: a.status } }),
    onSuccess: (r) => {
      setNotice(`${r.ref} set to ${TASK_STATUS[r.status]?.label ?? r.status}${r.movedTo ? `; vehicle moved to ${r.movedTo}` : ''}.`);
      void qc.invalidateQueries();
    },
  });
  const create = useMutation({
    mutationFn: () =>
      api<{ ref: string }>('/tasks', {
        method: 'POST',
        body: { vin: form.vin.trim().toUpperCase(), type: form.type, title: form.title, ...(form.type === 'MOVE' && { toBay: form.toBay.trim().toUpperCase() }), ...(form.dueAt && { dueAt: new Date(form.dueAt).toISOString() }) },
      }),
    onSuccess: (r) => {
      setNotice(`${r.ref} created.`);
      setForm({ ...form, vin: '', toBay: '' });
      void qc.invalidateQueries();
    },
  });

  const canCreate = can(user, 'ADMIN', 'MANAGER');
  const canWork = can(user, 'ADMIN', 'MANAGER', 'OPERATOR');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  return (
    <>
      <PageTitle title="PDI & maintenance" />
      {notice && <Notice onClose={() => setNotice(null)}>{notice}</Notice>}
      <ErrorBox error={tasks.error ?? change.error ?? create.error} />

      {canCreate && (
        <form className="card form" onSubmit={submit}>
          <label className="field">VIN<input className="mono" value={form.vin} onChange={(e) => setForm({ ...form, vin: e.target.value })} required minLength={17} maxLength={17} /></label>
          <label className="field">
            Type
            <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value, title: { PDI: 'Pre-delivery inspection', MAINTENANCE: 'Battery check', MOVE: 'Move vehicle' }[e.target.value] ?? '' })}>
              <option value="PDI">PDI</option>
              <option value="MAINTENANCE">Maintenance</option>
              <option value="MOVE">Move</option>
            </select>
          </label>
          <label className="field">Title<input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required minLength={3} maxLength={120} /></label>
          {form.type === 'MOVE' && <label className="field">Target bay<input value={form.toBay} onChange={(e) => setForm({ ...form, toBay: e.target.value })} required placeholder="e.g. C-02-1" /></label>}
          <label className="field">Due<input type="datetime-local" value={form.dueAt} onChange={(e) => setForm({ ...form, dueAt: e.target.value })} /></label>
          <button className="btn primary" disabled={create.isPending} style={{ flex: '0 0 auto' }}>Create task</button>
        </form>
      )}

      <div className="row">
        {FILTERS.map(([k, label]) => (
          <button key={k} type="button" className={`pill${filter === k ? ' on' : ''}`} aria-pressed={filter === k} onClick={() => setFilter(k)}>{label}</button>
        ))}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {tasks.data?.map((t) => (
          <div key={t.id} className="card row" style={{ gap: 16 }}>
            <div style={{ flex: '2 1 260px', minWidth: 0 }}>
              <div style={{ fontWeight: 600 }}>{t.ref} · {t.title}</div>
              <div className="muted">
                {t.brand} {t.model} · <span className="mono">{t.vin}</span> · {t.fromBay ?? 'no bay'}{t.toBay ? ` → ${t.toBay}` : ''}
              </div>
            </div>
            <div style={{ flex: '1 1 140px', fontSize: 13 }}>{t.assignee ?? '—'}</div>
            <div style={{ flex: '1 1 140px', fontSize: 13 }}>{t.dueAt ? `Due ${fmtTime(t.dueAt)}` : 'No due date'}</div>
            <Badge meta={TASK_STATUS[t.status]} />
            {canWork && t.status === 'OPEN' && <button className="btn" disabled={change.isPending} onClick={() => change.mutate({ id: t.id, status: 'IN_PROGRESS' })}>Start</button>}
            {canWork && (t.status === 'OPEN' || t.status === 'IN_PROGRESS') && <button className="btn primary" disabled={change.isPending} onClick={() => change.mutate({ id: t.id, status: 'DONE' })}>Complete</button>}
            {canCreate && (t.status === 'OPEN' || t.status === 'IN_PROGRESS') && <button className="btn danger" disabled={change.isPending} onClick={() => change.mutate({ id: t.id, status: 'CANCELLED' })}>Cancel</button>}
          </div>
        ))}
        {tasks.data?.length === 0 && <p className="muted">No tasks here.</p>}
      </div>
    </>
  );
}
