# Antigravity multi-conta no DSH (`/agy1`, `/agy2`) com failover automático de quota

## Contexto e objetivo

Hoje o plugin `plugins/dsh-antigravity` (`@deepseek-ai/dsh-llm-pi-ai-antigravity`) suporta uma única credencial OAuth (`GOOGLE_ANTIGRAVITY_OAUTH_CREDENTIAL`). Para alternar entre duas contas Google no CLI externo (`agy`), o dono usa aliases no fish (`agy1`/`agy2`) trocando um único slot do keyring.

No DSH, queremos manter **um único provider** (`google-antigravity`) — preservando `/model` limpo, subagentes (`allowedModels`), `web.searchProvider`, `read_video`, sessões antigas e **prompt cache** (modo *sticky* por conta) — adicionando suporte nativo a múltiplas contas (`1` e `2`) com:

1. **Troca manual rápida** via `/agy1` e `/agy2` (e `/agy` para status/modo).
2. **Failover automático de quota**: quando a conta ativa atinge o limite (`RATE_LIMIT`/`QUOTA_EXCEEDED`), o plugin vira automaticamente para a outra conta configurada e fica *sticky* nela; se todas estiverem esgotadas, aguarda o menor `resetAtMs` via `quotaResetRetry`.

## Desenho técnico

### 1. Armazenamento de credenciais e estado (retrocompatível)
- **Conta `1`**: mantém exatamente `config.oauthCredentialEnv` (padrão `GOOGLE_ANTIGRAVITY_OAUTH_CREDENTIAL`). Quem já está logado continua funcionando sem refazer login.
- **Conta `2`**: usa `${config.oauthCredentialEnv}_2` (padrão `GOOGLE_ANTIGRAVITY_OAUTH_CREDENTIAL_2`).
- **Estado ativo (sem segredos)**: salva `activeAccount` (`'1' | '2'`) e `autoSwitch` (`boolean`, padrão `true`) em uma referência/estado leve (ou chave dedicada sem segredos em `ctx.credentials`, ex.: `GOOGLE_ANTIGRAVITY_ACCOUNT_STATE`), carregado na inicialização e atualizado em toda troca manual ou failover.
- **OAuth client config**: compartilhado (`GOOGLE_ANTIGRAVITY_OAUTH_CLIENT_CONFIG`), já que ambas as contas usam o mesmo cliente OAuth do Antigravity.

### 2. Pool de contas (`src/accounts.ts`)
- Criar `AntiGravityAccountPool` encapsulando um `AntiGravityCredentialManager` e um `AntiGravityUsageService` (ou cache de snapshot) por slot (`'1'`, `'2'`).
- Expor:
  - `activeAccount`, `autoSwitch`, `listAccounts()` (id, configured, active, projectId seguro/mascarado se disponível);
  - `resolveCredential()` / `resolveApiKey()` delegando ao manager da conta ativa;
  - `selectAccount(slot)` (valida slot, persiste estado, invalida/atualiza metadados e dispara refresh de modelos se necessário);
  - `setAutoSwitch(enabled)`;
  - `failoverForQuota(model, failure, failedAtMs, signal)`:
    1. Se `!autoSwitch`, não troca — cai direto no fluxo normal de `quotaResetFailure` da conta ativa.
    2. Identifica a outra conta configurada.
    3. Consulta snapshot fresco da outra conta (respeitando `signal` e sem vazar erros de transporte).
    4. Se a outra conta tiver cota disponível (ou não estiver esgotada para `model`), troca `activeAccount` para ela (sticky) e retorna decisão `{ kind: 'switched', from, to }`.
    5. Se todas as contas estiverem esgotadas para `model`, compara o `resetAtMs` de cada conta, seleciona a que libera mais cedo e retorna `{ kind: 'all-exhausted', bestFailure }` para o `quotaResetRetry`.

### 3. Integração no `failure-bridge.ts` e retry do host
- Manter a invariante do plugin: **retries continuam sendo responsabilidade exclusiva do host (`llm-resilience`)** — sem loop escondido dentro do adapter.
- No `enrich()` de `src/failure-bridge.ts`, quando ocorrer `RATE_LIMIT` ou `QUOTA_EXCEEDED`:
  - Invocar `failoverForQuota(...)`.
  - Em `{ kind: 'switched', from, to }`: produzir uma falha retryável (`QUOTA_RESET_RETRY_CODE`, com `providerRetryAfterMs: 1` e mensagem clara indicando a virada de conta `from -> to`) para o retry engine do host refazer imediatamente a chamada já usando a nova conta ativa.
  - Verificar o comportamento de `plugins/llm-resilience/policy.mjs` com `providerRetryAfterMs: 1` para garantir reexecução imediata (sem backoff exponencial desnecessário).
  - Em `{ kind: 'all-exhausted', bestFailure }`: devolver a falha de `quotaResetFailure` correspondente ao menor tempo de reset.
  - Em falha de autenticação/sem credencial na conta ativa quando só a outra está logada: não mascarar erro de auth silenciosamente; reportar de forma clara qual conta está ativa.

### 4. Comandos no TUI (`tui-login.mjs` e `src/usage.ts`)
- `/agy1` — troca a conta ativa para `1` (sticky). Se não configurada, orienta usar `/antigravity-login 1`.
- `/agy2` — troca a conta ativa para `2` (sticky). Se não configurada, orienta usar `/antigravity-login 2`.
- `/agy [1|2|auto|manual|status]` — mostra conta ativa, modo (`auto`/`manual`) e quais contas estão conectadas; permite trocar conta ou alternar `auto`/`manual`.
- `/antigravity-login [1|2]` — inicia OAuth gravando no slot informado (padrão: conta ativa, ou `1` se nenhuma configurada). Compatível com `/antigravity-login` sem argumentos.
- `/antigravity-usage [--refresh] [1|2|all]` — sem filtro de conta, mostra a quota da conta ativa (e resumo/indicação das demais configuradas, ou todas com `all`).

### 5. Serviços auxiliares (`remote-service.ts`, `search.ts`, `index.ts`)
- `AntiGravityAuthRemote`: aceitar slot opcional em `start(slot?)`, `describe(slot?)`, `logout(slot?)`, preservando 100% de compatibilidade com chamadas sem argumentos (atuam na conta ativa).
- `AntiGravitySearchProvider`: continua usando o resolver de credencial do pool (usa sempre a conta ativa).
- `src/index.ts`: expor o serviço de contas no contexto (`antiGravityAccounts`) para uso por `tui-login.mjs` e `usage.ts`; reagir a `credentials/reference-updated` para ambos os slots.

## Escopo de arquivos previstos
- `plugins/dsh-antigravity/src/accounts.ts` (novo)
- `plugins/dsh-antigravity/src/index.ts`
- `plugins/dsh-antigravity/src/failure-bridge.ts`
- `plugins/dsh-antigravity/src/quota-retry.ts`
- `plugins/dsh-antigravity/src/usage.ts`
- `plugins/dsh-antigravity/src/remote-service.ts`
- `plugins/dsh-antigravity/tui-login.mjs`
- `plugins/dsh-antigravity/tests/` (novos testes unitários + regressão nos existentes)
- Rebuild do bundle (`npm run bundle:host` em `plugins/dsh-antigravity`)

## Critérios de aceitação e validação
1. **Retrocompatibilidade**: perfil com apenas `GOOGLE_ANTIGRAVITY_OAUTH_CREDENTIAL` continua funcionando identicamente, sem mudanças em `cordis.patch.yml`.
2. **Isolamento de contas**: `/antigravity-login 1` e `/antigravity-login 2` gravam e renovam tokens independentemente.
3. **Troca sticky**: `/agy1` e `/agy2` alternam a conta ativa imediatamente em runtime e persistem a escolha; requisições subsequentes permanecem na conta escolhida (preservando prompt cache).
4. **Failover automático**: em `QUOTA_EXCEEDED`/`RATE_LIMIT` na conta ativa com `autoSwitch: true` e outra conta disponível, alterna para a outra conta e sinaliza retry imediato ao host; com `autoSwitch: false`, não alterna.
5. **Todas esgotadas**: quando ambas atingem quota, `quotaResetRetry` escolhe o menor `resetAtMs` e prepara a conta que reseta primeiro.
6. **Testes e auditoria**:
   - `npm run test:search` dentro de `plugins/dsh-antigravity` verde (existentes + novos testes de multi-conta e failover);
   - `npm run bundle:host` sem erros;
   - `npm run prompt:audit` no root de `dsh-customs` verde (sem regressão de prompt/denylist).
