import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Brand, type Layout, type VehicleStatus } from '../lib/api';
import { STATUS, fmtTime } from '../lib/status';
import { can, useSession } from '../App';
import { Badge, ErrorBox, Notice, PageTitle } from '../components/ui';

interface VehicleDetail {
  id: string;
  vin: string;
  entity: string;
  brand: string;
  model: string;
  status: VehicleStatus;
  bay: string | null;
  arrivedAt: string | null;
  movements: { at: string; from: string | null; to: string | null; by: string }[];
  tasks: { id: string; ref: string; type: string; title: string; status: string }[];
}

export function YardPage() {
  const { siteId, user } = useSession();
  const qc = useQueryClient();
  const [brand, setBrand] = useState('All');
  const brands = useQuery({ queryKey: ['brands'], queryFn: () => api<Brand[]>('/brands') });
  const [selected, setSelected] = useState<string | null>(null); // bay code
  const [notice, setNotice] = useState<string | null>(null);
  const layout = useQuery({ queryKey: ['layout', siteId], queryFn: () => api<Layout>(`/sites/${siteId}/layout`), refetchInterval: 30_000 });

  const bays = useMemo(() => layout.data?.zones.flatMap((z) => z.rows.flatMap((r) => r.bays.map((b) => ({ ...b, rowLabel: `${z.code}-${String(r.number).padStart(2, '0')}` })))) ?? [], [layout.data]);
  const bay = bays.find((b) => b.code === selected) ?? null;
  const rowBays = bay ? bays.filter((b) => b.rowLabel === bay.rowLabel) : [];

  const detail = useQuery({
    queryKey: ['vehicle', bay?.vehicle?.id],
    queryFn: () => api<VehicleDetail>(`/vehicles/${bay!.vehicle!.id}`),
    enabled: Boolean(bay?.vehicle),
  });

  const act = useMutation({
    mutationFn: async (a: { path: string; body: unknown; label: string }) => {
      await api(a.path, { method: 'POST', body: a.body });
      return a.label;
    },
    onSuccess: (label) => {
      setNotice(`${label} — recorded in the audit log.`);
      void qc.invalidateQueries({ queryKey: ['layout'] });
      void qc.invalidateQueries({ queryKey: ['vehicle'] });
      void qc.invalidateQueries({ queryKey: ['tasks'] });
    },
  });

  const [moveTo, setMoveTo] = useState('');
  const [holdReason, setHoldReason] = useState('');
  const s = layout.data?.summary;
  const v = detail.data;
  const isOperator = can(user, 'ADMIN', 'MANAGER', 'OPERATOR');
  const isManager = can(user, 'ADMIN', 'MANAGER');

  return (
    <>
      <PageTitle title={`Yard map${layout.data ? ` — ${layout.data.site.name}` : ''}`} />
      {notice && <Notice onClose={() => setNotice(null)}>{notice}</Notice>}
      <ErrorBox error={layout.error ?? act.error} />
      {s && (
        <div className="kpis">
          <div className="card kpi"><div className="label">Vehicles in yard</div><div className="value">{s.used} / {s.bays}</div></div>
          <div className="card kpi"><div className="label">Free bays</div><div className="value">{s.free}</div></div>
          <div className="card kpi"><div className="label">Awaiting PDI</div><div className="value">{s.byStatus.PDI ?? 0}</div></div>
          <div className="card kpi"><div className="label">Stored over 30 days</div><div className="value">{s.storedOver30Days}</div></div>
        </div>
      )}
      <div className="row">
        <span className="muted">Brand</span>
        {['All', ...(brands.data?.map((x) => x.name) ?? [])].map((b) => (
          <button key={b} type="button" className={`pill${brand === b ? ' on' : ''}`} aria-pressed={brand === b} onClick={() => setBrand(b)}>
            {b}
          </button>
        ))}
        <span className="grow" />
        <div className="legend" aria-label="Legend">
          {(['FREE', 'IN_YARD', 'PDI', 'READY', 'ON_HOLD'] as const).map((k) => (
            <span key={k}>
              <i style={{ background: STATUS[k].bg, border: '1px solid #c9ced6' }} />
              {STATUS[k].label}
            </span>
          ))}
        </div>
      </div>

      <div className="row" style={{ alignItems: 'flex-start', gap: 16 }}>
        <div className="zones">
          {layout.data?.zones.map((z) => (
            <section key={z.code} className="card" style={{ padding: 14 }}>
              <div className="row" style={{ marginBottom: 10 }}>
                <h2 className="grow">Zone {z.code}</h2>
                <span className="muted">{z.used} / {z.capacity} units</span>
              </div>
              <div className="rows">
                {z.rows.map((r) => {
                  const label = `${z.code}-${String(r.number).padStart(2, '0')}`;
                  const used = r.bays.filter((b) => b.vehicle).length;
                  const first = r.bays.find((b) => b.vehicle) ?? r.bays[0];
                  return (
                    <button
                      key={r.id}
                      type="button"
                      title={`Row ${label}`}
                      aria-label={`Row ${label}, ${used} of ${r.bays.length} bays used`}
                      className={`yardrow${bay?.rowLabel === label ? ' selected' : ''}`}
                      onClick={() => first && setSelected(first.code)}
                    >
                      {r.bays.map((b) => {
                        const meta = STATUS[b.vehicle?.status ?? 'FREE'];
                        const dim = brand !== 'All' && b.vehicle?.brand !== brand;
                        return <span key={b.id} style={{ background: meta.bg, opacity: dim ? 0.2 : 1 }} />;
                      })}
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </div>

        <aside className="detail card">
          {!bay ? (
            <p className="muted">Select a row on the map to see its vehicles.</p>
          ) : (
            <>
              <div className="muted">Selected row</div>
              <div className="row">
                <strong style={{ fontSize: 24 }}>{bay.rowLabel}</strong>
                <span className="muted">{rowBays.length === 1 ? 'Single-bay row' : `${rowBays.length}-bay row`}</span>
              </div>
              <div className="row" style={{ gap: 8 }}>
                {rowBays.map((b) => (
                  <button key={b.id} type="button" className={`pill${b.code === bay.code ? ' on' : ''}`} onClick={() => setSelected(b.code)}>
                    Bay {b.position}
                    {b.vehicle ? '' : ' · free'}
                  </button>
                ))}
              </div>
              <Badge meta={STATUS[bay.vehicle?.status ?? 'FREE']} />
              {bay.vehicle && v && (
                <>
                  <dl className="facts">
                    <dt>VIN</dt>
                    <dd className="mono">{v.vin}</dd>
                    <dt>Model</dt>
                    <dd>{v.brand} {v.model} ({v.entity})</dd>
                    <dt>Bay</dt>
                    <dd>{v.bay}</dd>
                    <dt>Arrived</dt>
                    <dd>{v.arrivedAt ? `${fmtTime(v.arrivedAt)} · ${bay.vehicle.daysInYard} days` : '—'}</dd>
                    <dt>Open tasks</dt>
                    <dd>{v.tasks.filter((t) => t.status === 'OPEN' || t.status === 'IN_PROGRESS').map((t) => t.ref).join(', ') || 'None'}</dd>
                  </dl>

                  <form
                    className="row"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const path = isOperator ? `/vehicles/${v.id}/move` : `/vehicles/${v.id}/move-request`;
                      act.mutate({ path, body: { toBay: moveTo.trim().toUpperCase() }, label: isOperator ? `Moved ${v.vin} to ${moveTo.toUpperCase()}` : `Move request raised for ${v.vin}` });
                      setMoveTo('');
                      setSelected(null);
                    }}
                  >
                    <label className="field grow">
                      {isOperator ? 'Move to bay' : 'Request move to bay'}
                      <input placeholder="e.g. C-02-1" value={moveTo} onChange={(e) => setMoveTo(e.target.value)} required pattern="[A-Za-z]-\d{2}-\d{1,2}" />
                    </label>
                    <button className="btn dark" disabled={act.isPending}>{isOperator ? 'Move' : 'Request'}</button>
                  </form>

                  {isManager && v.status !== 'PDI' && (
                    <button className="btn warn" disabled={act.isPending} onClick={() => act.mutate({ path: '/tasks', body: { vin: v.vin, type: 'PDI', title: 'Pre-delivery inspection' }, label: `PDI task created for ${v.vin}` })}>
                      Create PDI task
                    </button>
                  )}
                  {isManager && v.status !== 'READY' && (
                    <button className="btn primary" disabled={act.isPending} onClick={() => act.mutate({ path: `/vehicles/${v.id}/status`, body: { status: 'READY' }, label: `${v.vin} marked ready for delivery` })}>
                      Mark ready for delivery
                    </button>
                  )}
                  {isManager && v.status === 'ON_HOLD' && (
                    <button className="btn" disabled={act.isPending} onClick={() => act.mutate({ path: `/vehicles/${v.id}/status`, body: { status: 'IN_YARD' }, label: `${v.vin} released from hold` })}>
                      Release hold
                    </button>
                  )}
                  {isOperator && v.status !== 'ON_HOLD' && (
                    <form
                      className="row"
                      onSubmit={(e) => {
                        e.preventDefault();
                        act.mutate({ path: `/vehicles/${v.id}/status`, body: { status: 'ON_HOLD', reason: holdReason }, label: `${v.vin} placed on hold` });
                        setHoldReason('');
                      }}
                    >
                      <label className="field grow">
                        Hold reason
                        <input value={holdReason} onChange={(e) => setHoldReason(e.target.value)} required maxLength={300} />
                      </label>
                      <button className="btn danger" disabled={act.isPending}>Place on hold</button>
                    </form>
                  )}
                  {v.movements.length > 0 && (
                    <div>
                      <div className="muted" style={{ marginBottom: 6 }}>Recent moves</div>
                      {v.movements.slice(0, 5).map((m, i) => (
                        <div key={i} style={{ fontSize: 13 }}>
                          {fmtTime(m.at)} · {m.from ?? 'gate'} → {m.to ?? 'gate'} · {m.by}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
              <p className="muted" style={{ margin: 0 }}>Every action is written to the audit log with your name, time and device.</p>
            </>
          )}
        </aside>
      </div>
    </>
  );
}
