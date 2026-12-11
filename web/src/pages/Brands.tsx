import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Brand } from '../lib/api';
import { ErrorBox, Notice } from '../components/ui';

/** Admin list of brands: add, rename (every vehicle follows), retire or restore. */
export function BrandsCard() {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const brands = useQuery({ queryKey: ['brands', 'all'], queryFn: () => api<Brand[]>('/brands?all=true') });
  const done = (msg: string) => {
    setNotice(msg);
    void qc.invalidateQueries({ queryKey: ['brands'] });
    void qc.invalidateQueries({ queryKey: ['layout'] });
  };
  const add = useMutation({ mutationFn: (n: string) => api('/brands', { method: 'POST', body: { name: n } }), onSuccess: () => { done(`Brand ${name.trim()} added.`); setName(''); } });
  const change = useMutation({
    mutationFn: (a: { id: string; body: object; msg: string }) => api(`/brands/${a.id}`, { method: 'PATCH', body: a.body }).then(() => a.msg),
    onSuccess: (msg) => { done(msg); setEditing(null); },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    add.mutate(name.trim());
  };

  return (
    <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <h2>Brands</h2>
      <p className="muted" style={{ margin: 0 }}>Renaming a brand renames it on every vehicle. Retired brands stay on existing vehicles but cannot be given to new ones.</p>
      {notice && <Notice onClose={() => setNotice(null)}>{notice}</Notice>}
      <ErrorBox error={brands.error ?? add.error ?? change.error} />
      <form className="form" onSubmit={submit}>
        <label className="field">New brand<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={40} /></label>
        <button className="btn primary" disabled={add.isPending} style={{ flex: '0 0 auto' }}>Add brand</button>
      </form>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Brand</th><th>State</th><th></th></tr></thead>
          <tbody>
            {brands.data?.map((b) => (
              <tr key={b.id}>
                <td>
                  {editing?.id === b.id ? (
                    <input aria-label={`New name for ${b.name}`} value={editing.name} maxLength={40} onChange={(e) => setEditing({ id: b.id, name: e.target.value })} style={{ minHeight: 36, border: '1px solid #c9ced6', borderRadius: 6, padding: '0 8px' }} />
                  ) : (
                    b.name
                  )}
                </td>
                <td>{b.active ? 'In use' : 'Retired'}</td>
                <td className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                  {editing?.id === b.id ? (
                    <>
                      <button className="btn primary" disabled={!editing.name.trim() || change.isPending} onClick={() => change.mutate({ id: b.id, body: { name: editing.name.trim() }, msg: `${b.name} renamed to ${editing.name.trim()} on every vehicle.` })}>Save</button>
                      <button className="btn" onClick={() => setEditing(null)}>Cancel</button>
                    </>
                  ) : (
                    <button className="btn" onClick={() => setEditing({ id: b.id, name: b.name })}>Rename</button>
                  )}
                  <button className={`btn${b.active ? ' danger' : ''}`} disabled={change.isPending} onClick={() => change.mutate({ id: b.id, body: { active: !b.active }, msg: `${b.name} ${b.active ? 'retired' : 'restored'}.` })}>
                    {b.active ? 'Retire' : 'Restore'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
