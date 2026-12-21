import type { Outcome, ProviderAdapter, SendRequest } from '@/lib/whatsapp/provider';

/**
 * A provider that never touches the network. Every automated test, and every local preview started with WHATSAPP_PROVIDER=mock, uses it:
 * nothing is ever sent to a real person. `script` decides each answer (default: accepted with a numbered id).
 */
export class MockProvider implements ProviderAdapter {
  readonly name = 'MOCK';
  /** Tests that check "no key saved" pass { requiresKey: true }. */
  readonly requiresKey: boolean;
  /** Every request received, key included (tests assert on it and on what is NOT stored). */
  readonly calls: SendRequest[] = [];
  private n = 0;
  constructor(
    private readonly script: (req: SendRequest, callNo: number) => Outcome | Promise<Outcome> = () => ({ kind: 'OK', messageId: null }),
    opts: { requiresKey?: boolean } = {},
  ) {
    this.requiresKey = opts.requiresKey ?? false;
  }

  async send(req: SendRequest): Promise<Outcome> {
    this.calls.push(req);
    this.n += 1;
    const out = await this.script(req, this.n);
    return out.kind === 'OK' && !out.messageId ? { kind: 'OK', messageId: `mock-${this.n}` } : out;
  }
}
