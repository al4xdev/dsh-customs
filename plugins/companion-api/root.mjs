// DSH 0.3 runs Cordis 4.0.0-rc.12, which removed `ctx.root`: reading it inside a plugin throws
// `cannot get property "root" without inject` (cordis/src/reflect.ts). The root context is now
// `ctx[Context.root]`, the registered symbol `Symbol.for('cordis.root')` (cordis/src/utils.ts
// `symbols.root`; upgrade guide v0.2.2-rc.2/cordis-root-and-intercept-metadata). The registered
// symbol needs no Cordis import, so the side-effect-free metadata modules can use it too.
export const ROOT = Symbol.for('cordis.root');
/** The root context of `ctx`, or undefined for a non-Cordis value. */
export const rootOf = ctx => ctx?.[ROOT];
