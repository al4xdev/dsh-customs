import { mkdir, lstat, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';

export const name = 'companion-private-connection-link';
export const inject = ['webServer'];

/**
 * The startup login URL for `baseUrl`. Since DSH 0.2.2-rc.2 Connection has no `authenticatedUrl`: the token
 * provider (@deepseek-ai/dsh-host-authentication-token) contributes its signed `?token=` URL to the
 * `webserver/entry-url` event (guide v0.2.2-rc.2/connection-page-peer, step 4). Ask it the way the SDK
 * itself does (dsh-client-remote-connection src/index.ts `tokenLoginUrl`): emit with the WebServer as
 * thisArg and accept only the entry for this same origin and path carrying exactly one token.
 */
export function tokenLoginUrl(ctx, baseUrl) {
  const entries = [];
  ctx.emit(ctx.webServer, 'webserver/entry-url', baseUrl, entries);
  const root = new URL(baseUrl);
  const entry = entries.find(candidate => {
    try {
      const url = new URL(candidate?.url);
      return url.origin === root.origin && url.pathname === root.pathname &&
        url.searchParams.getAll('token').length === 1 && Boolean(url.searchParams.get('token'));
    } catch { return false; }
  });
  if (!entry) throw new Error('Companion login URL unavailable: no token provider answered webserver/entry-url');
  return entry.url;
}

async function writeLink(ctx) {
  const root = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'session-companion');
  await mkdir(root, { recursive: true, mode: 0o700 });
  const stat = await lstat(root);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) || stat.uid !== process.getuid()) throw new Error('Companion connection directory must be private and owned by the current user');
  const target = join(root, 'connection.json');
  const previous = await lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (previous && (!previous.isFile() || previous.isSymbolicLink() || (previous.mode & 0o077) || previous.uid !== process.getuid())) throw new Error('Unsafe private connection file');
  const externalOrigin = process.env.DSH_COMPANION_ORIGIN ?? 'https://dsh.tail37b3d7.ts.net:8443';
  // Credentials remain in a private file, never stdout, journal or the model prompt.
  const link = { local: tokenLoginUrl(ctx, `http://127.0.0.1:${ctx.webServer.port}`), tailscale: tokenLoginUrl(ctx, externalOrigin), createdAt: new Date().toISOString() };
  const temporary = join(root, `connection-${randomUUID()}.tmp`);
  await writeFile(temporary, JSON.stringify(link), { mode: 0o600, flag: 'wx' });
  await rename(temporary, target);
}

export async function apply(ctx) {
  const loader = ctx.get('loader');
  if (!loader) return writeLink(ctx);
  // The token provider is a sibling row that may activate after this one, and awaiting the Loader from
  // this row's own activation would deadlock. Write once startup settles, as dsh-web-app announces its
  // entry URLs (dsh-web-app src/index.ts announceReady); a failure is logged, never printed with a token.
  let active = true;
  ctx.effect(() => () => { active = false; }, 'companion private link');
  void loader.await().then(() => active ? writeLink(ctx) : undefined).catch(error => {
    if (active) ctx.logger.error(`companion private link not written: ${error?.message ?? error}`);
  });
}
