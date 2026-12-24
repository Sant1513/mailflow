'use client';

import { useEffect, useState } from 'react';
import { ListPager, useClientPaging } from '@/components/ui/ListPager';
import { toast } from 'sonner';
import { LoadGate } from '@/components/loading/LoadingScreen';

const ROLES = ['SUPER_ADMIN', 'ADMIN', 'OPERATOR', 'VIEWER'];
const DAY_PRESETS = [7, 30, 90];

interface AdminUser {
  id: string;
  name: string;
  email: string;
  role: string;
  status: string;
  lastLoginAt: string | null;
  slackUserId: string | null;
  whatsapp: 'always' | 'never' | 'on' | 'off';
  reports: 'always' | 'on' | 'off';
  workspace: { id: string; name: string; contacts: number; campaigns: number } | null;
}

interface ResponseTimeRow {
  userId: string;
  userName: string | null;
  userEmail: string;
  /** Conversations assigned to this person in which a person wrote in the window. */
  withHumanInbound: number;
  answered: number;
  medianMinutes: number | null;
  p90Minutes: number | null;
}

function fmtDuration(minutes: number | null): string {
  if (minutes === null) return '—';
  if (minutes < 60) return `${minutes}m`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h < 24) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  const d = Math.floor(h / 24);
  const rh = h % 24;
  return rh > 0 ? `${d}d ${rh}h` : `${d}d`;
}

export default function AdminUsersPage() {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const paged = useClientPaging(users, 25);
  const [loading, setLoading] = useState(true);
  const [rtRows, setRtRows] = useState<ResponseTimeRow[]>([]);
  const [rtLoading, setRtLoading] = useState(true);
  const [rtDays, setRtDays] = useState(30);

  const [error, setError] = useState<string | null>(null);
  const [settled, setSettled] = useState(false);
  const [rtError, setRtError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/users');
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(res.status === 403 ? 'Only Super Admins can manage users.' : json.error ?? `Users could not be loaded (${res.status}).`);
      setError(null);
      setUsers(json.users ?? []);
    } catch (err) {
      setError(err instanceof Error && err.message !== 'Failed to fetch' ? err.message : 'Users could not be loaded. Check your connection and try again.');
    } finally {
      setLoading(false);
      setSettled(true);
    }
  }

  async function loadRt(days: number) {
    setRtLoading(true);
    const res = await fetch(`/api/admin/response-times?days=${days}`).catch(() => null);
    const json = await res?.json().catch(() => ({}));
    if (res?.ok) {
      setRtError(null);
      setRtRows(json.rows ?? []);
    } else setRtError(json?.error ?? 'Response times could not be loaded.');
    setRtLoading(false);
  }

  useEffect(() => { load(); }, []);
  useEffect(() => { loadRt(rtDays); }, [rtDays]);

  async function changeRole(id: string, role: string) {
    const who = users.find((u) => u.id === id);
    if (!confirm(`Change ${who?.name || who?.email || 'this user'}'s role to ${role.replace('_', ' ').toLowerCase()}?`)) { load(); return; }
    setBusyId(id);
    const res = await fetch(`/api/admin/users/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role }),
    }).catch(() => null);
    setBusyId(null);
    if (!res?.ok) {
      const json = await res?.json().catch(() => ({}));
      toast.error(json?.error ?? 'Failed to change role');
      load();
      return;
    }
    toast.success('Role updated');
    load();
  }

  async function setSlackId(id: string, current: string | null) {
    const value = prompt('Slack member ID (U…); leave empty to clear', current ?? '');
    if (value === null) return;
    const res = await fetch(`/api/admin/users/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slackUserId: value.trim().toUpperCase() }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error(json.error ?? json.issues?.[0]?.message ?? 'Failed to update Slack ID');
      return;
    }
    toast.success(value.trim() ? 'Slack ID saved' : 'Slack ID cleared');
    load();
  }

  async function setWhatsApp(id: string, enabled: boolean) {
    setBusyId(id);
    const res = await fetch(`/api/whatsapp/access/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    }).catch(() => null);
    setBusyId(null);
    if (!res?.ok) {
      const json = await res?.json().catch(() => ({}));
      toast.error(json?.error ?? 'Could not change WhatsApp Sender access');
      load();
      return;
    }
    toast.success(enabled ? 'WhatsApp Sender switched on' : 'WhatsApp Sender switched off');
    load();
  }

  async function setReports(id: string, enabled: boolean) {
    setBusyId(id);
    const res = await fetch(`/api/placement-reports/access/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    }).catch(() => null);
    setBusyId(null);
    if (!res?.ok) {
      const json = await res?.json().catch(() => ({}));
      toast.error(json?.error ?? 'Could not change Placement Reports access');
      load();
      return;
    }
    toast.success(enabled ? 'Placement Reports switched on' : 'Placement Reports switched off');
    load();
  }

  async function toggleStatus(id: string, current: string) {
    const status = current === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
    const who = users.find((u) => u.id === id);
    if (status === 'DISABLED' && !confirm(`Disable ${who?.name || who?.email || 'this user'}? They won't be able to sign in until re-enabled.`)) return;
    setBusyId(id);
    const res = await fetch(`/api/admin/users/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    }).catch(() => null);
    setBusyId(null);
    if (!res?.ok) {
      const json = await res?.json().catch(() => ({}));
      toast.error(json?.error ?? 'Failed to update status');
      return;
    }
    load();
  }

  return (
    <LoadGate loading={!settled} context={[`Looking at the last ${rtDays} days of response times…`]}>
    <div className="p-6 space-y-8">
      {/* User management table */}
      <div>
        <h1 className="mb-1 font-heading text-2xl font-bold tracking-tight">Users</h1>
        <p className="mb-4 text-sm text-muted-foreground">Organization-wide user &amp; role management.</p>

        {error ? (
          <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">{error} <button type="button" onClick={load} className="ml-2 underline">Try again</button></div>
        ) : loading ? (
          <div className="text-sm text-muted-foreground">Loading…</div>
        ) : (
          <div className="overflow-hidden rounded-lg border bg-card">
            <table className="w-full text-sm">
              <thead className="bg-muted text-left text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="px-4 py-2">Name</th>
                  <th className="px-4 py-2">Email</th>
                  <th className="px-4 py-2">Role</th>
                  <th className="px-4 py-2">Workspace</th>
                  <th className="px-4 py-2">Status</th>
                  <th className="px-4 py-2" title="WhatsApp Sender: a separate product, off unless a Super Admin switches it on">WhatsApp Sender</th>
                  <th className="px-4 py-2" title="Placement Reports: a separate product with student-level data, off unless a Super Admin switches it on">Placement Reports</th>
                  <th className="px-4 py-2">Slack</th>
                  <th className="px-4 py-2">Last Login</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {paged.rows.map((u) => (
                  <tr key={u.id} className="border-t">
                    <td className="px-4 py-2">{u.name}</td>
                    <td className="px-4 py-2">{u.email}</td>
                    <td className="px-4 py-2">
                      <select
                        value={u.role}
                        onChange={(e) => changeRole(u.id, e.target.value)}
                        disabled={busyId === u.id}
                        className="rounded border px-1.5 py-0.5 text-xs disabled:opacity-50"
                      >
                        {ROLES.map((r) => (
                          <option key={r} value={r}>{r}</option>
                        ))}
                      </select>
                    </td>
                    <td className="px-4 py-2">
                      {u.workspace ? `${u.workspace.contacts} contacts · ${u.workspace.campaigns} campaigns` : '—'}
                    </td>
                    <td className="px-4 py-2">{u.status}</td>
                    <td className="px-4 py-2">
                      {u.whatsapp === 'always' ? (
                        <span className="text-xs text-muted-foreground" title="A Super Admin always has WhatsApp Sender">Always</span>
                      ) : u.whatsapp === 'never' ? (
                        <span className="text-xs text-faint" title="A Viewer cannot use WhatsApp Sender">—</span>
                      ) : (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={u.whatsapp === 'on'}
                          aria-label={`WhatsApp Sender for ${u.name || u.email}`}
                          disabled={busyId === u.id}
                          onClick={() => setWhatsApp(u.id, u.whatsapp !== 'on')}
                          className={`relative h-5 w-9 rounded-full border transition disabled:opacity-50 ${u.whatsapp === 'on' ? 'border-primary bg-primary' : 'border-border bg-muted'}`}
                        >
                          <span className={`absolute top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow transition-all ${u.whatsapp === 'on' ? 'left-[18px]' : 'left-0.5'}`} />
                        </button>
                      )}
                    </td>
                    <td className="px-4 py-2">
                      {u.reports === 'always' ? (
                        <span className="text-xs text-muted-foreground" title="A Super Admin always has Placement Reports">Always</span>
                      ) : (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={u.reports === 'on'}
                          aria-label={`Placement Reports for ${u.name || u.email}`}
                          disabled={busyId === u.id}
                          onClick={() => setReports(u.id, u.reports !== 'on')}
                          className={`relative h-5 w-9 rounded-full border transition disabled:opacity-50 ${u.reports === 'on' ? 'border-primary bg-primary' : 'border-border bg-muted'}`}
                        >
                          <span className={`absolute top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow transition-all ${u.reports === 'on' ? 'left-[18px]' : 'left-0.5'}`} />
                        </button>
                      )}
                    </td>
                    <td className="px-4 py-2">
                      <button onClick={() => setSlackId(u.id, u.slackUserId)} className="font-mono text-xs text-muted-foreground hover:text-primary" title="Set Slack member ID">
                        {u.slackUserId ?? '— set'}
                      </button>
                    </td>
                    <td className="px-4 py-2 text-muted-foreground">
                      {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }) : 'never'}
                    </td>
                    <td className="px-4 py-2">
                      <button
                        onClick={() => toggleStatus(u.id, u.status)}
                        disabled={busyId === u.id}
                        className="text-xs text-muted-foreground hover:text-destructive disabled:opacity-50"
                      >
                        {u.status === 'ACTIVE' ? 'Disable' : 'Enable'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ListPager {...paged.pager} noun="users" className="border-t px-3" />
          </div>
        )}
      </div>

      {/* Per-user response times */}
      <div>
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Response Times by User</h2>
            <p className="text-sm text-muted-foreground">
              First response for the conversations assigned to each user in which a person wrote in. Bounces, out-of-office and auto-replies do not count as a person writing.
            </p>
          </div>
          <div className="flex items-center gap-1 rounded-lg border border-border bg-card p-1">
            {DAY_PRESETS.map((d) => (
              <button
                key={d}
                onClick={() => setRtDays(d)}
                className={`rounded-md px-3 py-1 text-sm font-medium transition ${
                  rtDays === d
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'text-muted-foreground hover:bg-elevated hover:text-foreground'
                }`}
              >
                {d}d
              </button>
            ))}
          </div>
        </div>

        {rtLoading ? (
          <div className="text-sm text-muted-foreground">Loading…</div>
        ) : rtError ? (
          <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">{rtError} <button type="button" onClick={() => loadRt(rtDays)} className="ml-2 underline">Try again</button></div>
        ) : rtRows.length === 0 ? (
          <div className="rounded-lg border bg-card px-4 py-8 text-center text-sm text-muted-foreground">
            No assigned conversation had a reply from a person in the last {rtDays} days.
          </div>
        ) : (
          <div className="overflow-hidden rounded-lg border bg-card">
            <table className="w-full text-sm">
              <thead className="bg-muted text-left text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="px-4 py-2">User</th>
                  <th className="px-4 py-2 text-right">People who wrote</th>
                  <th className="px-4 py-2 text-right">Answered</th>
                  <th className="px-4 py-2 text-right">First response (median)</th>
                  <th className="px-4 py-2 text-right">P90</th>
                </tr>
              </thead>
              <tbody>
                {rtRows
                  .sort((a, b) => (a.medianMinutes ?? Infinity) - (b.medianMinutes ?? Infinity))
                  .map((r) => (
                    <tr key={r.userId} className="border-t">
                      <td className="px-4 py-2">
                        <div className="font-medium">{r.userName ?? '—'}</div>
                        <div className="text-xs text-faint">{r.userEmail}</div>
                      </td>
                      <td className="px-4 py-2 text-right">{r.withHumanInbound}</td>
                      <td className="px-4 py-2 text-right">
                        {r.answered}
                        {r.withHumanInbound > 0 && (
                          <span className="ml-1 text-xs text-muted-foreground">
                            ({Math.round((r.answered / r.withHumanInbound) * 100)}%)
                          </span>
                        )}
                      </td>
                      <td className={`px-4 py-2 text-right font-medium ${r.medianMinutes !== null && r.medianMinutes > 240 ? 'text-warning' : 'text-primary'}`}>
                        {fmtDuration(r.medianMinutes)}
                      </td>
                      <td className="px-4 py-2 text-right text-muted-foreground">{fmtDuration(r.p90Minutes)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
            <div className="border-t border-border px-4 py-2 text-[11px] text-faint">
              First response = minutes from the person&apos;s first reply to our next message after it (median; P90 = the slowest tenth). Answered = of the people who wrote, how many we answered. Sorted by median ascending. Changed definition on 14 Dec 2026: it used to measure the time to our own first (campaign) email and showed almost nothing.
            </div>
          </div>
        )}
      </div>
    </div>
    </LoadGate>
  );
}
