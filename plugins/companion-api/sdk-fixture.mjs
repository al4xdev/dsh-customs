// Test-only helpers that mount the real DSH 0.3 services the Companion catalog tests need.
// No model, network, credential or profile boot is involved.
import { resolveHost } from '../common.mjs';

const load = id => import(resolveHost(`@deepseek-ai/${id}`));
const [{ default: Registry }, { default: RemoteAccess }, { default: Gateway }, { Peer }, session, store, jsonl, data, projection, query] = await Promise.all([
  load('dsh-typert-registry'), load('dsh-api-remote-access'), load('dsh-api-gateway'), load('dsh-client-connection'),
  load('dsh-session'), load('dsh-session-store'), load('dsh-session-persistence-jsonl'), load('dsh-session-data-persisted'),
  load('dsh-session-projection'), load('dsh-session-query'),
]);
export { session, query };

/** Typert registry plus Gateway. 0.3 Gateway injects `remoteAccess` (dsh-api-gateway src/index.ts). */
export async function mountGateway(ctx) {
  await ctx.plugin(Registry); await ctx.plugin(RemoteAccess); await ctx.plugin(Gateway);
}

/**
 * One authenticated owner Peer. 0.3 has no Connection operator: every Gateway call names the Peer
 * it speaks for (dsh-api-gateway src/types.ts InvokeRemoteRequest.peer), and Token creates one
 * owner Peer per login (dsh-host-authentication-token).
 */
export function ownerPeer(ctx) { return new Peer(ctx, { principal: { kind: 'owner' } }); }

/** `ctx.sessions`: 0.3 moved the store out of dsh-session into dsh-session-store (guide v0.2.3-alpha.3). */
export async function mountSessionStore(ctx) { await ctx.plugin(store.default); }

/**
 * The dsh-base Session stack over a real JSONL root: store, JSONL persistence (a module plugin since
 * v0.2.1-alpha.1), persisted Session data, projections and the query engine.
 */
export async function mountJsonlSessions(ctx, { root, compression = 'none', withQuery = true }) {
  await ctx.plugin(store.default);
  await ctx.plugin(jsonl, { root, compression });
  await ctx.plugin(data.default);
  await ctx.plugin(projection.default);
  if (withQuery) await ctx.plugin(query.default);
}

/**
 * A live store-owned Session without an Agent. 0.3 removed `sessions.create`: Session data is created
 * first, then the store prepares, enters and announces the Session (guide v0.2.3-alpha.3
 * session-construction-data; dsh-session-store src/index.ts prepare/enter/announce).
 * @returns the live Session and a disposer that leaves the store.
 */
export async function liveSession(ctx, id, meta) {
  const sessionData = await ctx.sessionData.create(session.buildSessionHeader(session.SessionId(id), meta));
  const live = ctx.sessions.prepare(sessionData, { mode: 'create' });
  const leave = ctx.sessions.enter(live);
  ctx.sessions.announce(live);
  return { session: live, leave };
}
