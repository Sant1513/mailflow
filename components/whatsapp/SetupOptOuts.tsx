'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/components/whatsapp/SendsConfirm';
import { INPUT } from '@/components/whatsapp/SetupField';
import { waFetch, istShort, plural } from '@/lib/whatsapp/client';
import type { listOptOuts } from '@/lib/whatsapp/sends';

export type OptOut = Awaited<ReturnType<typeof listOptOuts>>[number];

const WHY: Record<string, string> = {
  STOP_REPLY: 'Replied STOP',
  PROVIDER: 'AiSensy reported it',
  BLOCKED: 'Blocked the number',
  MANUAL: 'Added by hand',
  IMPORTED: 'Imported',
};

/** Setup 4: the numbers that must never be messaged (one list for the whole company, skipped in every send). Adding is open to anyone with access; removing is here, for a Super Admin. */
export function SetupOptOuts({ optOuts, onList }: { optOuts: OptOut[]; onList: (list: OptOut[]) => void }) {
  const [phone, setPhone] = useState('');
  const [detail, setDetail] = useState('');
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [find, setFind] = useState('');
  const [removing, setRemoving] = useState<OptOut | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);

  const shown = useMemo(() => {
    const q = find.trim().toLowerCase();
    if (!q) return optOuts;
    const digits = q.replace(/\D/g, '');
    return optOuts.filter((o) => (digits && o.phone.replace(/\D/g, '').includes(digits)) || (o.detail ?? '').toLowerCase().includes(q));
  }, [optOuts, find]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!phone.trim() || adding) return;
    setAdding(true);
    setAddError(null);
    try {
      const r = await waFetch<{ optOuts: OptOut[] }>('/api/whatsapp/opt-outs', { method: 'POST', json: { phone, ...(detail.trim() ? { detail: detail.trim() } : {}) } });
      onList(r.optOuts);
      setPhone('');
      setDetail('');
      toast.success('Number added. It is skipped in every send from now on.');
    } catch (err) {
      setAddError(err instanceof Error ? err.message : 'The number could not be added.');
    } finally {
      setAdding(false);
    }
  }

  async function remove() {
    if (!removing) return;
    setRemoveBusy(true);
    try {
      const r = await waFetch<{ optOuts: OptOut[] }>(`/api/whatsapp/opt-outs/${removing.id}`, { method: 'DELETE' });
      onList(r.optOuts);
      toast.success(`${removing.phone} is off the list.`);
      setRemoving(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'The number could not be removed.');
    } finally {
      setRemoveBusy(false);
    }
  }

  return (
    <section className="panel p-4" aria-label="Opted-out numbers">
      <h2 className="font-heading text-base font-semibold text-foreground">4. Opted-out numbers</h2>
      <p className="mt-2 text-sm text-muted-foreground">One list for the whole company. Anyone who replies STOP, or whom AiSensy reports as opted out, lands here. These numbers are skipped in every send, including tests.</p>

      <form onSubmit={add} className="mt-3 flex flex-wrap items-start gap-2">
        <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Add a number by hand" inputMode="tel" autoComplete="off" aria-label="Number to add" className={`${INPUT} sm:w-44`} />
        <input value={detail} onChange={(e) => setDetail(e.target.value)} placeholder="Why (optional)" maxLength={200} autoComplete="off" aria-label="Why this number is on the list" className={`${INPUT} min-w-0 flex-1 sm:w-48`} />
        <button type="submit" className="btn-secondary !py-1.5 text-xs" disabled={!phone.trim() || adding}>{adding ? 'Adding…' : 'Add'}</button>
      </form>
      {addError && <p className="mt-1 text-xs text-primary" role="alert">{addError}</p>}

      <div className="mt-4 flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{plural(optOuts.length, 'number')} on the list</span>
        {optOuts.length > 8 && <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a number" aria-label="Find a number on the list" className="w-40 rounded border bg-background px-2 py-1 text-xs" />}
      </div>

      {optOuts.length === 0 ? (
        <p className="mt-2 rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">No one has opted out yet.</p>
      ) : shown.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">No number on the list matches.</p>
      ) : (
        <div className="mt-2 max-h-80 overflow-auto rounded-lg border bg-card">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-muted text-left text-xs uppercase text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Number</th>
                <th className="px-3 py-2 font-medium">Why</th>
                <th className="px-3 py-2 font-medium">Added</th>
                <th className="w-10 px-2 py-2" aria-label="Remove" />
              </tr>
            </thead>
            <tbody>
              {shown.map((o) => (
                <tr key={o.id} className="border-t border-border-subtle align-top">
                  <td className="whitespace-nowrap px-3 py-2">{o.phone}</td>
                  <td className="px-3 py-2">
                    <span className="text-foreground">{WHY[o.reason] ?? o.reason}</span>
                    {o.detail && <div className="max-w-[16rem] break-words text-xs text-muted-foreground">{o.detail}</div>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{istShort(o.at)}</td>
                  <td className="px-2 py-2 text-right">
                    <button type="button" className="rounded p-1 text-faint hover:text-primary" aria-label={`Take ${o.phone} off the list`} title="Take off the list" onClick={() => setRemoving(o)}>
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {removing && (
        <ConfirmDialog title={`Take ${removing.phone} off the list?`} confirmLabel="Take it off" cancelLabel="Keep it on" danger busy={removeBusy} onConfirm={() => void remove()} onClose={() => setRemoving(null)}>
          <p>MailFlow will message this number again in future sends. Only do this if the person asked to get messages again. The change is written to the audit trail.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}
