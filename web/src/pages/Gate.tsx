import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Brand, type Company } from '../lib/api';
import { fmtTime } from '../lib/status';
import { can, useSession } from '../App';
import { ErrorBox, Notice, PageTitle } from '../components/ui';

interface GateEvent { id: string; at: string; direction: 'IN' | 'OUT'; condition: 'OK' | 'DAMAGE'; notes: string | null; truckPlate: string | null; vin: string; brand: string; model: string; transporter: string | null; recordedBy: string }

const empty = { vin: '', direction: 'IN' as 'IN' | 'OUT', condition: 'OK' as 'OK' | 'DAMAGE', toBay: '', transporterCompanyId: '', truckPlate: '', driverName: '', notes: '', overrideReason: '', entity: 'AHM', brand: '', model: '' };

export function GatePage() {
  const { siteId, user } = useSession();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState(empty);
  const [needsDetails, setNeedsDetails] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const canRecord = can(user, 'ADMIN', 'MANAGER', 'OPERATOR');
  const events = useQuery({ queryKey: ['gate', siteId], queryFn: () => api<GateEvent[]>(`/gate-events?siteId=${siteId}&limit=100`), refetchInterval: 30_000 });
  const brands = useQuery({ queryKey: ['brands'], queryFn: () => api<Brand[]>('/brands'), enabled: canRecord });
  const companies = useQuery({ queryKey: ['companies'], queryFn: () => api<Company[]>('/companies'), enabled: canRecord });

  const save = useMutation({
    mutationFn: () =>
      api<{ vin: string; status: string; bay?: string }>('/gate-events', {
        method: 'POST',
        body: {
          siteId,
          vin: f.vin.trim().toUpperCase(),
          direction: f.direction,
          condition: f.condition,
          ...(f.toBay && f.direction === 'IN' && { toBay: f.toBay.trim().toUpperCase() }),
          ...(f.transporterCompanyId && { transporterCompanyId: f.transporterCompanyId }),
          ...(f.truckPlate && { truckPlate: f.truckPlate }),
          ...(f.driverName && { driverName: f.driverName }),
          ...(f.notes && { notes: f.notes }),
          ...(f.overrideReason && f.direction === 'OUT' && { overrideReason: f.overrideReason }),
          ...(needsDetails && f.direction === 'IN' && { vehicle: { entity: f.entity, brand: f.brand, model: f.model } }),
        },
      }),
    onSuccess: (r) => {
      setNotice(`${f.direction === 'IN' ? 'Gate-in' : 'Gate-out'} recorded for ${r.vin} — status ${r.status}${r.bay ? `, bay ${r.bay}` : ''}.`);
      setF(empty);
      setNeedsDetails(false);
      setOpen(false);
      void qc.invalidateQueries();
    },
    onError: (e) => {
      if (String((e as Error).message).startsWith('Unknown VIN')) setNeedsDetails(true);
    },
  });

  const set = (k: keyof typeof empty) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };

  return (
    <>
      <PageTitle title="Gate in / out">
        {canRecord && (
          <button className="btn dark" onClick={() => setOpen(!open)}>
            {open ? 'Close' : 'Record gate movement'}
          </button>
        )}
      </PageTitle>
      <p className="muted" style={{ margin: 0 }}>Inbound from port and outbound to dealers. Damage at gate-in puts the car on hold automatically.</p>
      {notice && <Notice onClose={() => setNotice(null)}>{notice}</Notice>}
      <ErrorBox error={events.error ?? save.error} />

      {open && (
        <form className="card form" onSubmit={submit}>
          <label className="field">VIN<input value={f.vin} onChange={set('vin')} required minLength={17} maxLength={17} className="mono" placeholder="17 characters" /></label>
          <label className="field">Direction<select value={f.direction} onChange={set('direction')}><option value="IN">Gate-in</option><option value="OUT">Gate-out</option></select></label>
          <label className="field">Condition<select value={f.condition} onChange={set('condition')}><option value="OK">No damage</option><option value="DAMAGE">Damage found</option></select></label>
          {f.direction === 'IN' && <label className="field">Park in bay (optional)<input value={f.toBay} onChange={set('toBay')} placeholder="e.g. A-01-1" /></label>}
          <label className="field">
            Transporter
            <select value={f.transporterCompanyId} onChange={set('transporterCompanyId')}>
              <option value="">—</option>
              {companies.data?.filter((c) => c.kind === 'TRANSPORTER').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label className="field">Truck plate<input value={f.truckPlate} onChange={set('truckPlate')} maxLength={20} /></label>
          <label className="field">Driver<input value={f.driverName} onChange={set('driverName')} maxLength={80} /></label>
          {needsDetails && f.direction === 'IN' && (
            <>
              <label className="field">Entity<select value={f.entity} onChange={set('entity')}><option>AHM</option><option>AFM</option></select></label>
              <label className="field">Brand<select value={f.brand} onChange={set('brand')} required><option value="">Choose…</option>{brands.data?.map((b) => <option key={b.id}>{b.name}</option>)}</select></label>
              <label className="field">Model<input value={f.model} onChange={set('model')} required maxLength={40} /></label>
            </>
          )}
          <label className="field" style={{ flexBasis: '100%' }}>
            {f.condition === 'DAMAGE' ? 'Damage description (required)' : 'Notes'}
            <textarea value={f.notes} onChange={set('notes')} required={f.condition === 'DAMAGE'} maxLength={500} />
          </label>
          {f.direction === 'OUT' && can(user, 'ADMIN', 'MANAGER') && (
            <label className="field" style={{ flexBasis: '100%' }}>Override reason (only if the car is not marked ready)<input value={f.overrideReason} onChange={set('overrideReason')} maxLength={300} /></label>
          )}
          <button className="btn primary" disabled={save.isPending} style={{ flex: '0 0 auto' }}>Save</button>
        </form>
      )}

      <div className="table-wrap">
        <table>
          <thead><tr><th>Time</th><th>Direction</th><th>VIN</th><th>Model</th><th>Transporter</th><th>Truck</th><th>Condition</th><th>Recorded by</th></tr></thead>
          <tbody>
            {events.data?.map((e) => (
              <tr key={e.id}>
                <td>{fmtTime(e.at)}</td>
                <td>{e.direction === 'IN' ? 'Gate-in' : 'Gate-out'}</td>
                <td className="mono">{e.vin}</td>
                <td>{e.brand} {e.model}</td>
                <td>{e.transporter ?? '—'}</td>
                <td>{e.truckPlate ?? '—'}</td>
                <td className="wrap" style={{ color: e.condition === 'OK' ? '#166534' : '#9b1c1c', fontWeight: 600 }}>{e.condition === 'OK' ? 'OK' : `Damage: ${e.notes ?? ''}`}</td>
                <td>{e.recordedBy}</td>
              </tr>
            ))}
            {events.data?.length === 0 && <tr><td colSpan={8} className="muted">No gate movements yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
