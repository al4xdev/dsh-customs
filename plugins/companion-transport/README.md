# Guarded native carrier (opt-in, not deployed)

`guarded-webserver.mjs` replaces the **existing** public `@deepseek-ai/dsh-host-webserver` provider with a subclass. It inherits the native `WebServer.Config` and Cordis `Service.init` lifecycle; it does not create a second listener, daemon, credential owner, RPC adapter or mux implementation. Imports resolve from the installed CLI's public package entrypoints. Select this provider only through the companion composition's explicit opt-in; never replace the default Web composition.

DSH 0.3 admits every request (the route's `auth` policy, then the `webserver/authorize` bail that Connection answers through Token) before it calls a route, fallback or upgrade handler, so the 0.2 design of wrapping handlers no longer runs first. The provider now fences on two public seams, before native admission, applying the exact Host/Origin/Fetch-Site/path policy, then the HTTP/1 request-framing budget:

- **HTTP** (named routes, the fallback, unmatched paths and Token's own `/?token=` exchange): a `webserver/request` waterfall listener that the provider registers on itself with `prepend: true`. That waterfall runs before routing and admission, and the listener reads the real `IncomingMessage`, so statuses, bodies and refusal headers are unchanged from 0.2. No SDK package prepends to this event; a plugin that later does would run before the guard.
- **Upgrades**: `registerUpgrade` composes the route's `auth` selector, the only public step before upgrade admission. A refusal answers `deny`; otherwise the route's declared policy (default `required`, or its own selector) decides, so no protected route becomes anonymous.

Route `register`/`registerFallback` calls, their declared `auth`, the admitted Peer argument, responses, sockets, upgrade heads and route disposers are native and unchanged. The actual bound `port` is read at request time, including ephemeral-port fixtures. An available launcher `profileContext` must name `companion`, at construction and on every request.

### What 0.3 cannot express for upgrades

- A selector cannot choose the status, body or headers: every upgrade refusal, budget ones included, is native's `403` `forbidden` with `Cache-Control: no-store` and `Content-Type: text/plain; charset=utf-8`, without `X-Content-Type-Options`/`Referrer-Policy` (0.2: 403/413/411/400 with the guard's code and those headers). Ordering is preserved: a refusal is never 401 and never reaches Token.
- A selector receives `WebAuthRequest`, not the `IncomingMessage`: `headers` is the same Node object, but `rawHeaders` and the raw target are gone. Node keeps the first of duplicate `Host` lines (measured on Node 26), so the upgrade fence cannot count them, and the path check sees the target as native routing parsed it (a `//host/api/remote.mux` target routes as `/api/remote.mux`). Duplicate `Origin`/`Sec-Fetch-Site` lines are joined by Node and still fail. The HTTP fence keeps the raw checks.

## Policy and limits

- Public authority: `https://dsh.tail37b3d7.ts.net:8443`; only explicit same-machine HTTP aliases (`127.0.0.1`, `localhost`, bound port) are additionally accepted. No LAN-host broadening.
- Origin is mandatory for every non-GET/HEAD request and every upgrade. Present Origin values match literally; parsed host equality, SameSite cookies and CORS are not substitutes.
- Host/Origin failures remain 403 **before** native cookie authentication. Native authentication (Connection admission plus the `@deepseek-ai/dsh-host-authentication-token` plugin) still owns no-cookie 401, root token 303 (`Location: ./`), authority-bound signed cookies, RPC and WebSocket negotiation.
- The inherited carrier is Node HTTP/1: declared lengths above 1 MiB are 413; all Transfer-Encoding/chunked requests are unsupported (411), malformed framing is 400. Origin checks retain priority. No body stream is replaced or buffered by the wrapper.
- Shared host ↔ app contract (task132 A1): `POST /api/session/uploadFileBinary` (exact raw path, query allowed) carries ONE file of up to 20 MiB, so it accepts up to 20 MiB + 64 KiB, and only with `Content-Length` (absent length or chunked: 411). Every other route keeps 1 MiB. The 3082 proxy (`frontend/mobile-companion/server`) applies the same rule to that route through `classifyRequestBudget` and streams that body upstream (never buffering 20 MiB before native authentication; a client abort aborts the upstream request); the app must send uploads with a known body length.
- Keep native Connection's attachment-aware body cap and image limits unchanged. Setting native `maxRequestBodyBytes` to 1 MiB fails its image-envelope-headroom check when attachments exist. The smaller reachable wire budget is enforced by `request-budget.mjs`, not a misleading native configuration.
- This remains text-first client scope. Chunked uploads and larger bodies are an intentional compatibility restriction; real Tailscale/browser/OkHttp framing must be verified before migration. These fixtures do not prove TLS, production forwarding, a phone request, or a deployment.

## Fixtures

Run `npm run test:companion-transport` for all transport/profile tests, or `node --test plugins/companion-transport/guarded-webserver.test.mjs` for the eleven native integration fixtures. The installed CLI/public SDK is required for the native fixtures.

The eleven integration tests use actual public Cordis, native WebServer/Connection/Token/TypertRegistry/RemoteAccess/Gateway, ephemeral loopback port-zero listeners and a RAM-only `credentials` capability (`readRecord`/`modifyRecord`). They take the launch-token URL the way the SDK does, from `webserver/entry-url`. Native Connection admission also answers 403 for a foreign Host or Origin, so HTTP refusals are asserted by the guard's body code, and upgrade refusals by cases native would have admitted. No credentials-local, paths service, profile boot, real credentials, model, session API or remote stream items are mounted. Generic native RPC carries only a synthetic fixture result; mux tests negotiate a proper handshake and close. Native image-headroom validation sees fixture limits without performing image/storage operations. All contexts/listeners are disposed.

A generic fixture RPC channel is registered from a context that injects `webServer`; native implementations and installed files are not patched. Token/cookie values stay local to fixtures and are never printed.

## Public source contracts

Installed package root: `${XDG_DATA_HOME:-~/.local/share}/dsh-cli/node_modules/@deepseek-ai/`. Paths below are each package's `src/` in 0.3.0-rc.1.

- `dsh-host-webserver/src/index.ts:94–156`: `WebAuthPolicy`, `WebAuthRequest`, routes, fallback and upgrade routes with `auth` defaulting to `required`; `46–91`: `webserver/authorize`, `webserver/request` and `webserver/upgrade` events; `432–558`: exported class, config, public registrations; `608–664`: HTTP dispatch, `webserver/request` waterfall before routing and admission; `690–743`: upgrade dispatch, admission before `webserver/upgrade` and the handler, fixed native refusal; `780–794`: selector, then bail, `deny` always 403.
- `cordis/src/events.ts:122–127, 318–327`: listener `prepend` option; `184–193`: context filter; `299–316`: waterfall order.
- `dsh-client-connection/src/rpc-host.ts:87–95`: native admission, trust (403) then registered authentication (401/503); `api-request-trust.ts:121–175`: native Host trust allows absent Origin and compares only the parsed Origin host; `index.ts:75–87`: image-body headroom requirement.
- `dsh-host-authentication-token/src/index.ts:96–106`: Token's `/?token=` exchange in `webserver/request`; `200–202`: launch-token `webserver/entry-url`; `browser-auth.ts:406–466, 569–580`: token redirect, audience and expiry; `247–256`: HttpOnly/SameSite cookie attributes.
- `dsh-api-gateway/src/index.ts:262–290`: native mux upgrade route with `auth: 'required'`.
- `dsh-app-boot/src/profile-context.ts:15–23`: public launcher profile service.
- Native Web bundle `dsh-web-app/cordis.patch.yml:202–211, 265–275`: provider entry `webserver`, Connection entry and `authentication-token`. Opt-in generator changes must retain the original service ID, loopback bind, compression fields, native auth and precise trusted authority.

No active profile, backend listener, frontend fallback, phone or Tailscale mapping is changed by these source files. Removing required frontend proxy 3082 or changing the current Web root needs explicit owner approval plus migration/rollback and authenticated equivalence evidence. Current `8443 → 3082 → 3081` stays intact.

## Migration checklist — not executed

1. First validate principal-profile phone login, catalog, history and reconnect. Do not send a model turn or grant an approval merely to prove transport.
2. Obtain explicit approval for companion provider recomposition and the separate 8443 publication change, including its switch from the React concept root to the native Web fallback. Preserve 443→3080. Verify no active companion turn or pending approval; never take a writer lock or force an agent restart.
3. Prepare `profileFiles(repoRoot, { guardedTransport: true })` as a reviewed local configuration diff, retaining all preset, permissions, session-root and catalog rows. Do not automatically write it into the running profile. Record the original provider configuration for rollback without collecting credentials. Recomposition can restart dependent transports; check cookie/startup-link validity rather than promising continuity. Unknown delivery remains unknown; no retries.
4. In the approved window, activate the provider in the same backend and verify actual Host/Origin/body framing and native authentication. Keep 3082 available until the separately approved route transaction completes. Repoint only 8443 to 3081, then repeat anonymous denial probes and authenticated read-only Kotlin catalog/detail/events/follow/history/reconnect. Verify token303 and cookie audience; do not log tokens or private journal data. Keep the APK's fixed authority unchanged.
5. If any check fails, restore 8443→3082 first and the original provider configuration in the same controlled window. Verify 443→3080 still works. Retire the optional frontend daemon only after all direct-route evidence passes and retirement is authorized. This checklist grants no deployment authorization.
