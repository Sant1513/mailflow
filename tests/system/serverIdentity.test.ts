import { describe, expect, it } from 'vitest';
import { serverIdentity } from '@/lib/system/serverIdentity';

describe('serverIdentity', () => {
  it('names the machine the app runs on', () => {
    expect(serverIdentity({}, 'win32')).toEqual({ kind: 'laptop', label: 'Laptop' });
    expect(serverIdentity({}, 'linux')).toEqual({ kind: 'oracle', label: 'Oracle server' });
    expect(serverIdentity({}, 'darwin')).toEqual({ kind: 'server', label: 'Server' });
  });

  it('says Cloud on Vercel, whatever the platform', () => {
    expect(serverIdentity({ VERCEL: '1' }, 'linux')).toEqual({ kind: 'cloud', label: 'Cloud' });
  });

  it('lets MAILFLOW_SERVER_LABEL rename it, trimmed and short, without changing the kind', () => {
    expect(serverIdentity({ MAILFLOW_SERVER_LABEL: '  Home laptop  ' }, 'win32')).toEqual({ kind: 'laptop', label: 'Home laptop' });
    expect(serverIdentity({ MAILFLOW_SERVER_LABEL: 'x'.repeat(60) }, 'linux').label).toHaveLength(24);
    expect(serverIdentity({ MAILFLOW_SERVER_LABEL: '   ' }, 'linux').label).toBe('Oracle server');
  });
});
