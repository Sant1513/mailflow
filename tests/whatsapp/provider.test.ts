import { describe, expect, it } from 'vitest';
import { AiSensyProvider, classifyResponse, providerMode, redact, redactOutcome, requestBody, type SendRequest } from '@/lib/whatsapp/provider';
import { MockProvider } from '@/lib/whatsapp/mockProvider';

// A made-up key: long enough to be found by redact(), shaped like a token, belongs to nobody.
const FAKE_KEY = 'eyJfakeHeader123.fakePayload4567.fakeSig89';

const req = (over: Partial<SendRequest> = {}): SendRequest => ({
  endpoint: 'https://provider.example.com/api/v2',
  apiKey: FAKE_KEY,
  campaignName: 'prepcall_1',
  destination: '+919000000001',
  userName: 'Hire From Us',
  templateParams: ['Asha', 'Acme'],
  ...over,
});

describe('classifyResponse: every documented answer (DESIGN 6.3)', () => {
  it('200 with success is accepted, with the message id', () => {
    expect(classifyResponse(200, '{"success":"true","submitted_message_id":"abc-123"}')).toEqual({ kind: 'OK', messageId: 'abc-123' });
    expect(classifyResponse(200, '{"success":true}')).toEqual({ kind: 'OK', messageId: null });
  });

  it('a 200 that does not say success is unclear, never a success', () => {
    expect(classifyResponse(200, '{"success":"false"}').kind).toBe('UNCERTAIN');
    expect(classifyResponse(200, '').kind).toBe('UNCERTAIN');
  });

  it('wrong data of one person fails that row only', () => {
    expect(classifyResponse(400, '{"message":"Invalid Number"}').kind).toBe('BAD_ROW');
    expect(classifyResponse(400, '{"message":"Invalid userName"}').kind).toBe('BAD_ROW');
  });

  it('an opted-out contact is skipped and learned', () => expect(classifyResponse(400, '{"message":"This Contact is Opted-out"}').kind).toBe('OPTED_OUT'));

  it('template and campaign problems pause the whole send, not every row', () => {
    expect(classifyResponse(400, '{"message":"Template params does not match the campaign"}').kind).toBe('PAUSE_CAMPAIGN');
    expect(classifyResponse(400, '{"message":"Your template status is REJECTED"}').kind).toBe('PAUSE_CAMPAIGN');
    expect(classifyResponse(406, '{"message":"Campaign doesn\'t exist!"}').kind).toBe('PAUSE_CAMPAIGN');
    expect(classifyResponse(406, '{"message":"Campaign is Not Live"}').kind).toBe('PAUSE_CAMPAIGN');
  });

  it('401 pauses with a key message, 402 with a wallet message', () => {
    const k = classifyResponse(401, '{"message":"Unauthorized"}');
    expect(k.kind).toBe('PAUSE_KEY');
    expect('message' in k && k.message).toMatch(/key was refused/i);
    const w = classifyResponse(402, '{"message":"Insufficient WCC"}');
    expect(w.kind).toBe('PAUSE_WALLET');
    expect('message' in w && w.message).toMatch(/wallet/i);
  });

  it('account-level problems pause with AiSensy\'s own words', () => {
    const a = classifyResponse(403, '{"message":"Marketing messaging is disabled"}');
    expect(a.kind).toBe('PAUSE_ACCOUNT');
    expect('message' in a && a.message).toMatch(/Marketing messaging is disabled/);
    expect(classifyResponse(400, '{"message":"No Plan active"}').kind).toBe('PAUSE_ACCOUNT');
    expect(classifyResponse(400, '{"message":"WABA is not verified"}').kind).toBe('PAUSE_ACCOUNT');
  });

  it('AiSensy\'s own 500 is the one answer that is safe to retry', () => {
    expect(classifyResponse(500, '{"message":"Some error ocurred"}').kind).toBe('RETRY');
    expect(classifyResponse(429, '').kind).toBe('RETRY');
  });

  it('no answer, or an answer from the tunnel, means we cannot know: never retried by itself', () => {
    for (const s of [0, 502, 503, 504, 408]) expect(classifyResponse(s, '').kind, String(s)).toBe('UNCERTAIN');
  });

  it('an unknown refusal fails the row with the words kept', () => {
    const o = classifyResponse(400, '{"message":"Something nobody documented"}');
    expect(o).toMatchObject({ kind: 'FAILED', message: 'Something nobody documented' });
    expect(classifyResponse(418, 'teapot').kind).toBe('FAILED');
  });

  it('survives an answer that is not JSON', () => expect(classifyResponse(400, '<html>bad gateway</html>').kind).toBe('FAILED'));
});

describe('requestBody', () => {
  it('has exactly the documented fields, and only the optional ones that are set', () => {
    expect(Object.keys(requestBody(req())).sort()).toEqual(['apiKey', 'campaignName', 'destination', 'templateParams', 'userName']);
    const full = requestBody(req({ source: 'drive-list', tags: ['Prep call 21 Dec'] }));
    expect(full).toMatchObject({ source: 'drive-list', tags: ['Prep call 21 Dec'] });
  });

  it('can be shown to a person with the key masked', () => {
    const shown = JSON.stringify(requestBody(req(), { maskKey: true }));
    expect(shown).not.toContain('eyJ');
    expect(shown).toContain('••••');
  });
});

describe('the key never survives', () => {
  it('redact removes the key and anything token-shaped', () => {
    expect(redact(`failed with ${FAKE_KEY} in it`, FAKE_KEY)).toBe('failed with [key] in it');
    expect(redact('token eyJabcdefghij.klmnopqrstu.vwxyz1234 leaked')).toBe('token [key] leaked');
    expect(redact('no secrets here', FAKE_KEY)).toBe('no secrets here');
  });

  it('an answer that echoes the key is cleaned before it is returned', () => {
    const o = redactOutcome({ kind: 'FAILED', message: `bad key ${FAKE_KEY}` }, FAKE_KEY);
    expect(JSON.stringify(o)).not.toContain(FAKE_KEY);
  });

  it('the real adapter returns no key even when the provider echoes it, and when the connection fails', async () => {
    const echo = new AiSensyProvider(async () => new Response(JSON.stringify({ message: `Invalid ${FAKE_KEY}` }), { status: 400 }));
    expect(JSON.stringify(await echo.send(req()))).not.toContain(FAKE_KEY);
    const down = new AiSensyProvider(async () => {
      throw new Error(`connect ECONNRESET while sending ${FAKE_KEY}`);
    });
    const o = await down.send(req());
    expect(o.kind).toBe('UNCERTAIN');
    expect(JSON.stringify(o)).not.toContain(FAKE_KEY);
  });

  it('the real adapter posts JSON with the key in the body, not in the address or a header', async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const p = new AiSensyProvider(async (url, init) => {
      seen = { url: String(url), init: init! };
      return new Response('{"success":"true","submitted_message_id":"m-1"}', { status: 200 });
    });
    expect(await p.send(req())).toEqual({ kind: 'OK', messageId: 'm-1' });
    expect(seen!.url).toBe('https://provider.example.com/api/v2');
    expect(seen!.url).not.toContain('eyJ');
    expect(JSON.stringify(seen!.init.headers)).not.toContain('eyJ');
    expect(JSON.parse(String(seen!.init.body))).toMatchObject({ apiKey: FAKE_KEY, campaignName: 'prepcall_1', destination: '+919000000001' });
  });
});

describe('MockProvider and mode', () => {
  it('records calls, numbers its ids, and follows a script', async () => {
    const m = new MockProvider((_r, n) => (n === 2 ? { kind: 'BAD_ROW', message: 'Invalid Number' } : { kind: 'OK', messageId: null }));
    expect(await m.send(req())).toEqual({ kind: 'OK', messageId: 'mock-1' });
    expect((await m.send(req())).kind).toBe('BAD_ROW');
    expect(m.calls).toHaveLength(2);
  });

  it('is live unless WHATSAPP_PROVIDER=mock', () => {
    expect(providerMode({})).toBe('live');
    expect(providerMode({ WHATSAPP_PROVIDER: 'mock' })).toBe('mock');
    expect(providerMode({ WHATSAPP_PROVIDER: 'anything else' })).toBe('live');
  });
});
