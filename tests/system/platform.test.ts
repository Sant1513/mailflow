import { describe, expect, it } from 'vitest';
import path from 'node:path';
// @ts-expect-error plain JavaScript module of the laptop server, no type declarations
import { npmCliPath, parseNetstat, parseSs, pgBinDir, pgCtlName, tailscalePath } from '../../laptop-server/platform.mjs';

describe('laptop server on Windows and Linux: platform differences', () => {
  it('finds the Postgres programs for each platform', () => {
    expect(pgBinDir('/app/laptop-server', 'win32', 'x64')).toBe(path.join('/app/laptop-server', 'node_modules', '@embedded-postgres', 'windows-x64', 'native', 'bin'));
    expect(pgBinDir('/srv/laptop-server', 'linux', 'arm64')).toBe(path.join('/srv/laptop-server', 'node_modules', '@embedded-postgres', 'linux-arm64', 'native', 'bin'));
    expect(pgBinDir('/srv/laptop-server', 'linux', 'x64')).toContain('linux-x64');
    expect(() => pgBinDir('/x', 'freebsd', 'x64')).toThrow(/Unsupported platform/);
  });

  it('names pg_ctl per platform', () => {
    expect(pgCtlName('win32')).toBe('pg_ctl.exe');
    expect(pgCtlName('linux')).toBe('pg_ctl');
  });

  it('reads the listener on the app port from Windows netstat, ignoring other ports and states', () => {
    const out = [
      '  Proto  Local Address          Foreign Address        State           PID',
      '  TCP    127.0.0.1:3100         0.0.0.0:0              LISTENING       12345',
      '  TCP    127.0.0.1:3100         127.0.0.1:50000        ESTABLISHED     12345',
      '  TCP    127.0.0.1:31000        0.0.0.0:0              LISTENING       777',
      '  TCP    0.0.0.0:3100           0.0.0.0:0              LISTENING       888',
    ].join('\r\n');
    expect(parseNetstat(out, 3100)).toEqual([12345]);
  });

  it('reads the listener on the app port from Linux ss, IPv4 and IPv6, and not look-alike ports', () => {
    const out = [
      'LISTEN 0      511        127.0.0.1:3100       0.0.0.0:*    users:(("next-server (v1",pid=4242,fd=19))',
      'LISTEN 0      511            [::1]:3100          [::]:*    users:(("next-server (v1",pid=4242,fd=20))',
      'LISTEN 0      511        127.0.0.1:13100      0.0.0.0:*    users:(("other",pid=999,fd=3))',
      'LISTEN 0      200        127.0.0.1:5433       0.0.0.0:*    users:(("postgres",pid=555,fd=6))',
      'ESTAB  0      0          127.0.0.1:3100    127.0.0.1:50000 users:(("node",pid=1,fd=9))',
    ].join('\n');
    expect(parseSs(out, 3100)).toEqual([4242]);
    expect(parseSs('', 3100)).toEqual([]);
  });

  it('keeps the Windows Tailscale location the laptop has always used', () => {
    expect(tailscalePath('win32', { ProgramFiles: 'D:\\Programs' })).toBe(path.join('D:\\Programs', 'Tailscale', 'tailscale.exe'));
    expect(tailscalePath('win32', {})).toBe(path.join('C:\\Program Files', 'Tailscale', 'tailscale.exe'));
  });

  it('keeps the Windows npm location, and falls back to the first candidate when none exists', () => {
    const p = npmCliPath('C:\\Program Files\\nodejs\\node.exe', 'win32');
    expect(p.endsWith(path.join('node_modules', 'npm', 'bin', 'npm-cli.js'))).toBe(true);
    expect(npmCliPath('/nonexistent/bin/node', 'linux')).toBe(path.normalize('/nonexistent/lib/node_modules/npm/bin/npm-cli.js'));
  });
});
