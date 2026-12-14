// Fork dev checkouts that live inside this repository, ignored by its .gitignore.
// Profile rows point into them (antigravity-tui-login, liangshen, companion-oauth),
// at the same paths and branches as the lab; the runtime itself is built from the
// pins in forks-manifest.json, never from these working trees. `id` matches a
// manifest component. host.mjs clones them on a new machine; tools/repos.mjs reports
// and fast-forwards them.
export const checkouts = [
  { id: 'tui', path: 'frontend/dsh-tui', branch: 'custom' },
  { id: 'antigravity', path: 'plugins/dsh-antigravity', branch: 'main' },
];
