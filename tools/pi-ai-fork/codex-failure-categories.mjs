import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

/** sources/pi-ai/packages/ai/src/api/openai-codex-responses.ts: upstream 1.10.0 plus the
 * codex-default fork (no implicit reasoning "none", WebSocket replay safety). Any other bytes
 * are refused: re-review every anchor below before accepting a new baseline. */
export const baselineCodexHash = '3e49b1f0799993679b9e5d95d749bce586f164d467b18dfe08416a211c50f3ad';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function once(source, before, after) {
  assert.equal(source.split(before).length, 2, 'Reviewed source context changed');
  return source.replace(before, after);
}
export function patchCodexSource(original) {
  assert.equal(sha(original), baselineCodexHash, 'Codex source is not the immutable reviewed baseline');
  let source = once(original,
    'import { formatProviderError, normalizeProviderError } from "../utils/error-body.ts";',
    'import { formatProviderError, normalizeProviderError } from "../utils/error-body.ts";\nimport { classifyCodexFailure, codexHttpFailureFacts, reportCodexFailure } from "../utils/provider-failure.ts";');
  source = once(source,
    '\t\t\toutput.errorMessage = formatProviderError(normalizeProviderError(error));',
    '\t\t\t// Final only: recovered WebSocket/SSE attempts must not report stale failures.\n\t\t\treportCodexFailure(error, model.provider, options?.signal?.aborted);\n\t\t\toutput.errorMessage = formatProviderError(normalizeProviderError(error));');
  source = once(source, '\t\t\t\t\t\tstatusText: response.statusText,', '\t\t\t\t\t\tstatusText: response.statusText,\n\t\t\t\t\t\theaders: response.headers,');
  source = once(source, '\t\t\t\t\tthrow new Error(info.friendlyMessage || info.message);', '\t\t\t\t\tthrow new CodexApiError(info.friendlyMessage || info.message, info);');
  source = once(source, 'class CodexApiError extends Error {\n\treadonly code?: string;\n\treadonly payload?: Record<string, unknown>;',
    'class CodexApiError extends Error {\n\treadonly code?: string;\n\treadonly type?: string;\n\treadonly status?: number;\n\treadonly providerRetryAfterMs?: number;\n\treadonly payload?: Record<string, unknown>;');
  source = once(source, 'options?: { code?: string; payload?: Record<string, unknown>; cause?: unknown }',
    'options?: { code?: string; type?: string; status?: number; providerRetryAfterMs?: number; payload?: Record<string, unknown>; cause?: unknown }');
  source = once(source, '\t\tthis.name = "CodexApiError";\n\t\tthis.code = options?.code;', '\t\tthis.name = "CodexApiError";\n\t\tthis.code = options?.code;\n\t\tthis.type = options?.type;\n\t\tthis.status = options?.status;\n\t\tthis.providerRetryAfterMs = options?.providerRetryAfterMs;');
  // Preserve transport fallback eligibility: these remain ordinary Errors, not API errors.
  for (const text of ['Codex SSE response headers timed out after ${httpTimeoutMs}ms', 'WebSocket connect timeout after ${connectTimeoutMs}ms', 'WebSocket idle timeout after ${idleTimeoutMs}ms']) {
    source = once(source, 'new Error(`' + text + '`)', 'Object.assign(new Error(`' + text + '`), { code: "timeout_error" })');
  }
  // Preserve the existing display string, but determine quota presentation only from machine facts.
  const start = source.indexOf('async function parseErrorResponse(response: Response):');
  const end = source.indexOf('\n// ============================================================================\n// Auth & Headers', start);
  assert(start > 0 && end > start);
  source = source.slice(0, start) + `async function parseErrorResponse(response: Response): Promise<{
  message: string; friendlyMessage?: string; code?: string; type?: string; status: number; providerRetryAfterMs?: number;
}> {
  const raw = await response.text();
  const facts = codexHttpFailureFacts(response.status, response.headers, raw);
  let message = raw || response.statusText || "Request failed";
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } };
    if (typeof parsed?.error?.message === "string") message = parsed.error.message;
  } catch {}
  const quota = classifyCodexFailure(facts)?.code === "QUOTA";
  return { ...facts, message, ...(quota ? { friendlyMessage: "You have hit your ChatGPT usage limit." } : {}) };
}
` + source.slice(end);
  return source;
}
