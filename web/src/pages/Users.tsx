import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Company } from '../lib/api';
import { fmtTime } from '../lib/status';
import { useSession } from '../App';
import { ErrorBox, Notice, PageTitle } from '../components/ui';
import { BrandsCard } from './Brands';

interface U { id: string; email: string; name: string; role: string; authType: string; mfaEnabled: boolean; disabled: boolean; lockedUntil: string | null; lastLoginAt: string | null; company: string; siteId: string | null }

const ROLES = [
  ['ADMIN', 'Admin'],
  ['MANAGER', 'AHM/AFM manager'],
  ['STAFF', 'AHM/AFM staff'],
  ['OPERATOR', '3PL operator'],
  ['TRANSPORTER', 'Transporter'],
] as const;

export function UsersPage() {
  const { sites, user: me } = useSession();
  const qc = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<U[]>('/users') });
  const companies = useQuery({ queryKey: ['companies'], queryFn: () => api<Company[]>('/companies') });
  const [f, setF] = useState({ email: '', name: '', phone: '', role: 'OPERATOR', companyId: '', siteId: '', authType: 'LOCAL', initialPassword: '' });

  const create = useMutation({
    mutationFn: () =>
      api('/users', {
        method: 'POST',
        body: {
          email: f.email,
          name: f.name,
          ...(f.phone && { phone: f.phone }),
          role: f.role,
          companyId: f.companyId,
          ...(f.siteId && { siteId: f.siteId }),
          authType: f.authType,
          ...(f.authType === 'LOCAL' && { initialPassword: f.initialPassword }),
        },
      }),
    onSuccess: () => {
      setNotice(`${f.email} created.${f.authType === 'LOCAL' ? ' Share the initial password by a separate channel; they set up the authenticator at first sign-in.' : ''}`);
      setF({ ...f, email: '', name: '', phone: '', initialPassword: '' });
      void qc.invalidateQueries({ queryKey: ['users'] });
    },
  });
  const action = useMutation({
    mutationFn: (a: { path: string; method: 'POST' | 'PATCH'; body?: unknown; label: string }) => api(a.path, { method: a.method, body: a.body ?? {} }).then(() => a.label),
    onSuccess: (label) => {
      setNotice(label);
      void qc.invalidateQueries({ queryKey: ['users'] });
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  const siteName = (id: string | null) => sites.find((s) => s.id === id)?.name ?? '—';

  return (
    <>
      <PageTitle title="Users, brands & access" />
      {notice && <Notice onClose={() => setNotice(null)}>{notice}</Notice>}
      <ErrorBox error={users.error ?? create.error ?? action.error} />
      <form className="card form" onSubmit={submit}>
        <label className="field">E-mail<input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required /></label>
        <label className="field">Name<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required minLength={2} /></label>
        <label className="field">Phone<input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></label>
        <label className="field">Role<select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{ROLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="field">Company<select value={f.companyId} onChange={(e) => setF({ ...f, companyId: e.target.value })} required><option value="">Choose…</option>{companies.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label className="field">Site<select value={f.siteId} onChange={(e) => setF({ ...f, siteId: e.target.value })} required={f.role === 'OPERATOR'}><option value="">All / none</option>{sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label className="field">Sign-in<select value={f.authType} onChange={(e) => setF({ ...f, authType: e.target.value })}><option value="LOCAL">E-mail + password + authenticator</option><option value="SSO">Company account (SSO)</option></select></label>
        {f.authType === 'LOCAL' && <label className="field">Initial password (12+ chars)<input type="password" autoComplete="new-password" value={f.initialPassword} onChange={(e) => setF({ ...f, initialPassword: e.target.value })} required minLength={12} /></label>}
        <button className="btn primary" disabled={create.isPending} style={{ flex: '0 0 auto' }}>Add user</button>
      </form>

      <div className="table-wrap">
        <table>
          <thead><tr><th>Name</th><th>E-mail</th><th>Role</th><th>Company</th><th>Site</th><th>Sign-in</th><th>Last sign-in</th><th>State</th><th></th></tr></thead>
          <tbody>
            {users.data?.map((u) => {
              const locked = u.lockedUntil && new Date(u.lockedUntil) > new Date();
              return (
                <tr key={u.id}>
                  <td>{u.name}</td>
                  <td>{u.email}</td>
                  <td>
                    <select aria-label={`Role of ${u.name}`} value={u.role} disabled={u.id === me.id} onChange={(e) => action.mutate({ path: `/users/${u.id}`, method: 'PATCH', body: { role: e.target.value }, label: `${u.email} is now ${e.target.value.toLowerCase()}; their sessions were ended.` })}>
                      {ROLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                    </select>
                  </td>
                  <td>{u.company}</td>
                  <td>{siteName(u.siteId)}</td>
                  <td>{u.authType === 'SSO' ? 'Company SSO' : u.mfaEnabled ? 'Password + MFA' : 'MFA not set up'}</td>
                  <td>{u.lastLoginAt ? fmtTime(u.lastLoginAt) : 'Never'}</td>
                  <td>{u.disabled ? 'Disabled' : locked ? 'Locked' : 'Active'}</td>
                  <td className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                    {locked && <button className="btn" onClick={() => action.mutate({ path: `/users/${u.id}/unlock`, method: 'POST', label: `${u.email} unlocked.` })}>Unlock</button>}
                    {u.authType === 'LOCAL' && u.mfaEnabled && <button className="btn" onClick={() => action.mutate({ path: `/users/${u.id}/reset-mfa`, method: 'POST', label: `${u.email} will set up a new authenticator at next sign-in.` })}>Reset MFA</button>}
                    {u.id !== me.id && (
                      <button className={`btn${u.disabled ? '' : ' danger'}`} onClick={() => action.mutate({ path: `/users/${u.id}`, method: 'PATCH', body: { disabled: !u.disabled }, label: `${u.email} ${u.disabled ? 'enabled' : 'disabled and signed out everywhere'}.` })}>
                        {u.disabled ? 'Enable' : 'Disable'}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <BrandsCard />
    </>
  );
}
