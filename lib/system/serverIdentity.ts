/**
 * Which server is answering this request, for the small badge in the top bar. It follows the machine the app runs
 * on, so it changes by itself when MailFlow moves between the laptop, the Oracle server and the cloud.
 * MAILFLOW_SERVER_LABEL (app.env) overrides the name shown.
 */
export type ServerKind = 'laptop' | 'oracle' | 'cloud' | 'server';

export interface ServerIdentity {
  kind: ServerKind;
  label: string;
}

export function serverIdentity(env: Record<string, string | undefined> = process.env, platform: string = process.platform): ServerIdentity {
  const custom = env.MAILFLOW_SERVER_LABEL?.trim().slice(0, 24);
  const kind: ServerKind = env.VERCEL ? 'cloud' : platform === 'win32' ? 'laptop' : platform === 'linux' ? 'oracle' : 'server';
  const label = custom || { laptop: 'Laptop', oracle: 'Oracle server', cloud: 'Cloud', server: 'Server' }[kind];
  return { kind, label };
}
