'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Info } from 'lucide-react';
import { PageHeader } from '@/components/ui/PageHeader';
import { SetupConnection } from '@/components/whatsapp/SetupConnection';
import { SetupDefaults } from '@/components/whatsapp/SetupDefaults';
import { SetupOptOuts, type OptOut } from '@/components/whatsapp/SetupOptOuts';
import { SetupWebhook } from '@/components/whatsapp/SetupWebhook';
import { waFetch } from '@/lib/whatsapp/client';
import type { ProviderSummary } from '@/lib/whatsapp/providerConfig';

interface SetupData {
  provider: ProviderSummary;
  webhook: { count: number; lastAt: string | null; matched: number };
  optOuts: OptOut[];
}

/** The WhatsApp Setup page: connection, defaults and costs, delivery results, opted-out numbers. For a Super Admin only (the API refuses others too). */
export function SetupPanel({ isSuperAdmin }: { isSuperAdmin: boolean }) {
  if (!isSuperAdmin) {
    return (
      <div className="space-y-6 p-4 sm:p-6">
        <PageHeader eyebrow="WhatsApp Sender" title="Setup" />
        <div className="panel max-w-xl p-4 text-sm">
          <p className="font-medium text-foreground">Only a Super Admin can change the WhatsApp setup.</p>
          <p className="mt-1 text-muted-foreground">The AiSensy key, the rates and the opted-out list are kept by a Super Admin because they decide what messages cost and who is messaged. Ask one to make the change.</p>
        </div>
      </div>
    );
  }
  return <SetupLoaded />;
}

function SetupLoaded() {
  const [data, setData] = useState<SetupData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async () => {
    try {
      const d = await waFetch<SetupData>('/api/whatsapp/setup');
      if (!mounted.current) return;
      setData(d);
      setError(null);
    } catch (err) {
      if (!mounted.current) return;
      setError(err instanceof Error ? err.message : 'The setup could not be loaded.');
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const header = (
    <PageHeader
      eyebrow="WhatsApp Sender"
      title="Setup"
      description="The one AiSensy connection for the whole company, the rates used for cost estimates, and the numbers that must never be messaged. Super Admin only."
    />
  );

  if (error && !data) {
    return (
      <div className="space-y-6 p-4 sm:p-6">
        {header}
        <div className="max-w-xl rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-primary" role="alert">
          <p>{error}</p>
          <button type="button" onClick={() => { setError(null); void load(); }} className="mt-2 font-medium underline">Try again</button>
        </div>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="space-y-6 p-4 sm:p-6">
        {header}
        <div className="grid gap-4 lg:grid-cols-2"><div className="skeleton h-64" /><div className="skeleton h-64" /></div>
      </div>
    );
  }

  const setProvider = (provider: ProviderSummary) => setData((d) => (d ? { ...d, provider } : d));

  return (
    <div className="space-y-6 p-4 sm:p-6">
      {header}

      {data.provider.mode === 'mock' && (
        <div className="flex gap-2 rounded-lg border border-info/40 bg-info/10 p-3 text-sm text-foreground" role="status">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-info" aria-hidden />
          <p><b>Test mode: nothing is ever sent to anyone.</b> Sends and tests run against a pretend AiSensy, so no message leaves MailFlow and no key is needed.</p>
        </div>
      )}

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <SetupConnection provider={data.provider} onProvider={setProvider} />
        <SetupDefaults provider={data.provider} onProvider={setProvider} />
        <SetupWebhook provider={data.provider} webhook={data.webhook} onChanged={() => void load()} />
        <SetupOptOuts optOuts={data.optOuts} onList={(optOuts) => setData((d) => (d ? { ...d, optOuts } : d))} />
      </div>
    </div>
  );
}
