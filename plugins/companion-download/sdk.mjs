import { pathToFileURL } from 'node:url';
import { resolveInstalled } from '../session/host-paths.mjs';

// Resolve only public installed packages: the running install first, then the
// normal CLI runtime. Resolving from this file first bound the plugin to the
// repo's node_modules link instead: under npx, or with a test runtime, that is
// a second SDK instance, and dsh-scope keeps scope parents in a module-level
// WeakMap, so its scopeParentOf could never see the running Agents' bindings.
// Never inspect a profile, credential record or private launch token to find imports.
export async function sdk(name) {
  const filename = resolveInstalled(`@deepseek-ai/${name}`, 'Companion download public SDK unavailable.');
  return import(pathToFileURL(filename).href);
}
