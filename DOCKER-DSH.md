# Clean DSH Installation in Docker

**Status: not re-verified on DSH 0.3.** The Docker recipe has not been rebuilt since the
runtime moved to DSH 0.3.0-rc.1. `docker/clean/Dockerfile` pins `node:24-bookworm-slim`
by digest and `install.mjs` asserts Node 24, while DSH 0.3 requires `^24.22.3 ||
>=26.13.1`; the pinned digest has not been checked against that floor. Until the image
is rebuilt on a Node 24 that satisfies 0.3 and the checks below pass, read this page as
the intended recipe, not a validated one. The host installer
(`tools/clean-install/host.mjs`) runs the same stages and is the verified path.

## What the recipe does

The image is a clean room: no host `~/.dsh`, caches, `node_modules` or runtimes are
input. `.dockerignore` admits only the Dockerfile into the build context; the Dockerfile
clones the public repository at an exact `ROOT_COMMIT` and runs `bash install.sh
--fresh`, which refuses to run outside a container and calls
`tools/clean-install/install.mjs --fresh`:

1. toolchain: npm 12.2.0, pnpm 11.21.0 and esbuild 0.28.2, exact versions asserted;
2. seed: `@deepseek-ai/dsh` 0.3.0-rc.1 and the published `@earendil-works/pi-ai`
   1.10.0, the donor of the model catalog;
3. TUI: source build of the commit pinned in `tools/clean-install/forks-manifest.json`;
4. pi-ai: `1.10.0+alex.codex-default.3e49b1f07999` built from `sources/pi-ai`;
5. runtime: one package graph with a single `@deepseek-ai/cordis` 4.2.0 and a single
   pi-ai (identity asserted); node-pty 1.2.0-beta.15 rebuilt against the image's Node
   headers;
6. the hash-guarded SDK patches: session protocol (`agent/self-heal` event) and agent
   instructions;
7. recovery bundles: controller6 and owner7 reproduced byte for byte from source;
8. a public `dsh-tui` profile seed (no credentials or private configuration) and
   `~/.local/bin/dsh`.

The receipt is `~/.local/share/dsh-cli/clean-install-receipt.json` (status
`installed-not-booted`); build artifacts are under `~/.local/share/dsh-cli/artifacts/`.
The image includes Debian build tools and fish. It does not include systemd, local
model servers or validated browser libraries.

## Build and Run (fish)

The commit must be pushed: the image fetches it from GitHub.

```fish
cd ~/git/my/dsh-customs
set commit (git rev-parse HEAD)
docker build --build-arg ROOT_COMMIT=$commit -f docker/clean/Dockerfile -t dsh-clean:$commit .
docker run -d --init --name dsh-clean dsh-clean:$commit
docker exec -it --user alex dsh-clean fish
```

`docker run` creates a new container. If the name is taken, use that container or pick
another name; do not remove containers you did not create.

Inside the container:

```fish
cd /home/alex/git/my/dsh-customs
dsh --profile dsh-tui
```

Interactive initialization, login and any prompt that reaches a model are **manual
user actions**, outside automated tests.

## Re-verification on 0.3

- Move the base image to a digest whose Node 24 is at least 24.22.3 (the installer
  asserts Node 24 and the recovery bundles target `node24`).
- Build from a pushed commit and check the receipt.
- Run `npm run test:clean-install` on the host and, in the container, the offline
  smoke: `node tools/clean-install/smoke.mjs --runtime /home/alex/.local/share/dsh-cli
  --repo /home/alex/git/my/dsh-customs` (Docker-only; no CLI boot, providers,
  credentials or session files).

## Codex Credentials

No OAuth token is read, copied to the build, or placed in an image. The TUI keeps
credentials in `$DSH_HOME/dsh-auth/credentials.json` (or `DSH_AUTH_CREDENTIALS`), with
an adjacent `device-id`. That file may hold several providers and refresh routines may
write to it, so **a read-only bind mount does not guarantee a working login or
refresh**.

Prefer a manual login inside the container. To reuse an existing credential, make it a
separate, explicitly scoped step, never a `COPY ~/.dsh` or a mount of the whole home
directory. Do not post tokens in chat, build args, Git or logs.
