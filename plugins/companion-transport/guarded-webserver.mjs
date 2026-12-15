import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { PUBLIC_ORIGIN, classifyRequest } from './origin-policy.mjs';
import { classifyRequestBudget } from './request-budget.mjs';
import { DSH_CLI_PACKAGE } from '../session/host-paths.mjs';

const sdk = createRequire(DSH_CLI_PACKAGE);
const { WebServer: NativeWebServer } = await import(pathToFileURL(sdk.resolve('@deepseek-ai/dsh-host-webserver')).href);
// The guard below hangs on 0.3 seams (`webserver/request`, route `auth`) that a
// 0.2 carrier never calls: there it would serve unguarded. `readResource`
// shipped with them, so its absence marks a carrier this module cannot fence.
if (typeof NativeWebServer?.prototype?.readResource !== 'function') throw new Error('companion-transport/admission-carrier-required');

export { NativeWebServer };
export const name = 'companion-guarded-webserver';

function foreignProfile(ctx) {
  const profile = ctx.get('profileContext');
  return profile !== undefined && profile?.name !== 'companion';
}

function rejectHttp(res, rejection) {
  const body = rejection.code;
  res.writeHead(rejection.status, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  res.end(body);
}

// A 0.3 route `auth` selector receives WebAuthRequest, not the IncomingMessage
// (dsh-host-webserver/src/index.ts WebAuthRequest, upgrade dispatch ~L700-728):
// `headers` is the same Node object, but rawHeaders and the raw request target
// are gone. Node keeps the first of duplicate Host lines, so the upgrade fence
// cannot count them, and the path check sees the target as native routing
// parsed it. The HTTP fence below still reads the real IncomingMessage.
function upgradeView(request) {
  return { headers: request.headers, method: request.method, url: request.url.pathname + request.url.search };
}

/** Native provider replacement, not an additional listener or authentication owner. */
export class GuardedWebServer extends NativeWebServer {
  constructor(ctx, config) {
    if (foreignProfile(ctx)) throw new Error('companion-profile-required');
    super(ctx, config);
    const provider = this;
    // 0.3 admits a request (route `auth` -> `webserver/authorize` bail -> Token)
    // before it calls a route or fallback handler, so wrapping handlers can no
    // longer refuse first. The `webserver/request` waterfall runs before named
    // routing, the fallback, admission and Token's own `/?token=` exchange
    // (dsh-host-webserver/src/index.ts ~L609-664,
    // dsh-host-authentication-token/src/index.ts ~L96-106). `prepend` puts this
    // listener ahead of every listener already registered; it is registered
    // with the provider itself, before any plugin that injects `webServer`
    // (cordis/src/events.ts register/waterfall). No SDK package prepends here.
    ctx.on('webserver/request', (req, res, next) => {
      const rejection = provider.rejection(req);
      if (rejection) return rejectHttp(res, rejection);
      return next();
    }, { prepend: true });
  }

  rejection(req, upgrade = false) {
    if (foreignProfile(this.ctx)) return { status: 403, code: 'profile_mismatch' };
    // Resolve the bound port at request time: configured port zero is not an origin.
    return classifyRequest(req, {
      publicOrigin: PUBLIC_ORIGIN,
      localOrigins: [`http://127.0.0.1:${this.port}`, `http://localhost:${this.port}`],
      upgrade,
    }) ?? classifyRequestBudget(req);
  }

  registerUpgrade(route) {
    const provider = this;
    const declared = route.auth ?? 'required';
    // Upgrade admission precedes both the `webserver/upgrade` waterfall and the
    // handler; the route's own selector is the only public step before it
    // (`authPolicy` runs before the bail). A selector can only answer `deny`,
    // which native writes as a fixed 403 "forbidden" with Cache-Control:
    // no-store, so every upgrade refusal, budget ones included, is that 403.
    // An admitted request keeps the route's declared policy, never anonymous.
    return super.registerUpgrade({ ...route, auth(request) {
      if (provider.rejection(upgradeView(request), true)) return 'deny';
      return typeof declared === 'function' ? declared(request) : declared;
    } });
  }
}

export default GuardedWebServer;
