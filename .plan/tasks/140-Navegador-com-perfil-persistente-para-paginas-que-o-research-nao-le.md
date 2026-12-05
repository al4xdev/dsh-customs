# 140 — Navegador com perfil persistente para páginas que o research não lê

Pedido do dono em 2026-12-05. Volume baixo, uso de pesquisa: abrir a página de busca de
um site (Reddit, X…) no navegador e extrair dela, sem abrir thread por thread.

## Decisões do dono

- Perfil **persistente** do agente (cookies de desafio e logins que o dono fizer), separado
  do navegador pessoal.
- Aviso ao dono **só na TUI**: o `ask_user_question` existente (já ativo no dsh-tui e
  renderizado pela TUI) faz o papel de `call_user`; nada de ferramenta nova.
- O dono resolve captcha e login à mão; nenhuma resolução automática.

## Etapas

1. `browser`: `session.open({ profile: "agent", headless: false })` usa
   `launchPersistentContext` num diretório dedicado; política `persistentProfile`
   desligada por padrão, ligada no perfil dsh-tui. Uma sessão persistente por vez
   (Chromium trava o diretório).
2. `research`: marcar resultados `needs_browser` (recusa 401/403/429, desafio, página só
   JavaScript, X) com motivo; ação `import` para guardar no run o texto extraído pelo
   navegador, com trechos e ranking como qualquer página.
3. Orientação ao modelo: research → browser com perfil agent → ask_user_question quando
   houver desafio/login → observe → research import.
4. Teste real no COSMIC/Wayland: janela visível, desafio resolvido persiste entre sessões.

## Fora de escopo

Raspagem em massa, resolução automática de captcha, anexar o perfil pessoal do Chrome.

## Estado (2026-12-05)

- Feito: etapas 1–3. O estado do perfil é um `storageState` do Playwright, salvo pelo
  processo do DSH (não pelo worker, que pode estar confinado) depois de cada chamada e
  antes de fechar. Ver README do browser e do research.
- Verificado fora do DSH: cookie persiste entre sessões agent e não vaza para sessão
  isolada; janela visível abriu no COSMIC.
- Falta: o dono sincronizar o perfil (`node tools/activate.mjs --write`), reiniciar o
  dsh-tui e fazer o teste ponta a ponta (captcha real no Reddit pela TUI).
