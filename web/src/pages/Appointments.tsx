import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Company } from '../lib/api';
import { TASK_STATUS } from '../lib/status';
import { can, useSession } from '../App';
import { Badge, ErrorBox, Notice, PageTitle } from '../components/ui';

interface Appt { id: string; dock: number; startsAt: string; endsAt: string; direction: 'IN' | 'OUT'; units: number; truckPlate: string | null; status: string; site: string; transporter: string; transporterId: string }

const today = () => new Date().toISOString().slice(0, 10);
const hhmm = (d: string) => new Date(d).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

export function AppointmentsPage() {
  const { siteId, user, sites } = useSession();
  const qc = useQueryClient();
  const [day, setDay] = useState(today());
  const [notice, setNotice] = useState<string | null>(null);
  const site = sites.find((s) => s.id === siteId);
  const from = new Date(`${day}T00:00:00`);
  const to = new Date(from.getTime() + 86_400_000);
  const appts = useQuery({
    queryKey: ['appts', siteId, day],
    queryFn: () => api<Appt[]>(`/appointments?siteId=${siteId}&from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`),
  });
  const isTransporter = user.role === 'TRANSPORTER';
  const companies = useQuery({ queryKey: ['companies'], queryFn: () => api<Company[]>('/companies'), enabled: !isTransporter && can(user, 'ADMIN', 'MANAGER', 'OPERATOR') });
  const [f, setF] = useState({ dock: 1, time: '08:00', minutes: 60, direction: 'IN', units: 8, truckPlate: '', transporterCompanyId: '' });

  const book = useMutation({
    mutationFn: () => {
      const start = new Date(`${day}T${f.time}:00`);
      return api('/appointments', {
        method: 'POST',
        body: {
          siteId,
          dock: Number(f.dock),
          startsAt: start.toISOString(),
          endsAt: new Date(start.getTime() + f.minutes * 60_000).toISOString(),
          direction: f.direction,
          units: Number(f.units),
          ...(f.truckPlate && { truckPlate: f.truckPlate }),
          ...(!isTransporter && { transporterCompanyId: f.transporterCompanyId }),
        },
      });
    },
    onSuccess: () => {
      setNotice(`Dock ${f.dock} booked at ${f.time}.`);
      void qc.invalidateQueries({ queryKey: ['appts'] });
    },
  });
  const change = useMutation({
    mutationFn: (a: { id: string; status: string }) => api(`/appointments/${a.id}`, { method: 'PATCH', body: { status: a.status } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['appts'] }),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    book.mutate();
  };
  const docks = Array.from({ length: site?.dockCount ?? 2 }, (_, i) => i + 1);

  return (
    <>
      <PageTitle title="Truck appointments">
        <label className="field" style={{ flexDirection: 'row', alignItems: 'center' }}>
          Day
          <input type="date" value={day} onChange={(e) => setDay(e.target.value)} />
        </label>
      </PageTitle>
      {notice && <Notice onClose={() => setNotice(null)}>{notice}</Notice>}
      <ErrorBox error={appts.error ?? book.error ?? change.error} />

      {can(user, 'ADMIN', 'MANAGER', 'OPERATOR', 'TRANSPORTER') && (
        <form className="card form" onSubmit={submit}>
          <label className="field">Dock<select value={f.dock} onChange={(e) => setF({ ...f, dock: Number(e.target.value) })}>{docks.map((d) => <option key={d} value={d}>Dock {d}</option>)}</select></label>
          <label className="field">Start<input type="time" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} required /></label>
          <label className="field">Length<select value={f.minutes} onChange={(e) => setF({ ...f, minutes: Number(e.target.value) })}><option value={30}>30 min</option><option value={60}>1 hour</option><option value={90}>1.5 hours</option><option value={120}>2 hours</option></select></label>
          <label className="field">Direction<select value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value })}><option value="IN">Inbound</option><option value="OUT">Outbound</option></select></label>
          <label className="field">Units<input type="number" min={1} max={20} value={f.units} onChange={(e) => setF({ ...f, units: Number(e.target.value) })} /></label>
          <label className="field">Truck plate<input value={f.truckPlate} onChange={(e) => setF({ ...f, truckPlate: e.target.value })} maxLength={20} /></label>
          {!isTransporter && (
            <label className="field">
              Transporter
              <select value={f.transporterCompanyId} onChange={(e) => setF({ ...f, transporterCompanyId: e.target.value })} required>
                <option value="">Choose…</option>
                {companies.data?.filter((c) => c.kind === 'TRANSPORTER').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
          )}
          <button className="btn primary" disabled={book.isPending} style={{ flex: '0 0 auto' }}>Book slot</button>
        </form>
      )}

      <div className="slots">
        {appts.data?.map((a) => (
          <div key={a.id} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="row muted"><span className="grow">{hhmm(a.startsAt)}–{hhmm(a.endsAt)}</span><span>Dock {a.dock}</span></div>
            <div style={{ fontWeight: 600 }}>{a.transporter}</div>
            <div style={{ fontSize: 13 }}>{a.direction === 'IN' ? 'Inbound' : 'Outbound'} · {a.units} units{a.truckPlate ? ` · ${a.truckPlate}` : ''}</div>
            <Badge meta={TASK_STATUS[a.status]} />
            <div className="row" style={{ gap: 8 }}>
              {!isTransporter && a.status === 'BOOKED' && <button className="btn" onClick={() => change.mutate({ id: a.id, status: 'ARRIVED' })}>Arrived</button>}
              {!isTransporter && a.status === 'ARRIVED' && <button className="btn primary" onClick={() => change.mutate({ id: a.id, status: 'COMPLETED' })}>Completed</button>}
              {a.status === 'BOOKED' && <button className="btn danger" onClick={() => change.mutate({ id: a.id, status: 'CANCELLED' })}>Cancel</button>}
            </div>
          </div>
        ))}
        {appts.data?.length === 0 && <p className="muted">No bookings on this day.</p>}
      </div>
    </>
  );
}
