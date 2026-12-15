import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { READ_OPERATIONS, parseReadRequest, usesReadRouter, validReadId } from './read-contracts.mjs';
import { normalizeNewlines, refusedCharacter } from './approval-text.mjs';

/**
 * The absolute root of the JSONL session persistence, or undefined for any other backend.
 * Since DSH 0.3 the service's `name` is the Cordis service name `sessionPersistence` for every
 * backend (dsh-session-persistence SessionPersistence; 0.2's JSONL class overrode it with
 * `session-persistence-jsonl`), so the JSONL backend is recognized by its own `hasStoredJsonl`.
 * The 0.2 name is still accepted: no other backend ever carried it.
 */
export function jsonlPersistenceRoot(persistence) {
  const root = persistence?.config?.root;
  if (typeof root !== 'string' || !isAbsolute(root)) return undefined;
  return typeof persistence.hasStoredJsonl === 'function' || persistence.name === 'session-persistence-jsonl' ? root : undefined;
}

export const OPERATIONS = ['help', 'list', 'inspect', 'read', ...READ_OPERATIONS, 'send', 'resume', 'ask', 'recap'];
export const MAX_QUESTION_BYTES = 8 * 1024;
const sessionIdParam = { type: 'string', description: 'Exact session ID of a principal dsh-tui conversation (from list).' };
/** Exact contracts of the live-session operations, returned by describe. */
export const LIVE_SCHEMAS = Object.freeze({
  recap: { sessionId: sessionIdParam },
  ask: { sessionId: sessionIdParam, question: { type: 'string', description: 'One self-contained question, at most 8 KiB UTF-8; answered once, no follow-up.' } },
  send: { sessionId: sessionIdParam, text: { type: 'string', description: 'Literal next-turn message, at most 16 KiB UTF-8; needs the owner\'s (human) one-shot approval.' } },
  resume: { sessionId: sessionIdParam, text: { type: 'string', description: 'Literal message for a verified cold resume, at most 16 KiB UTF-8; needs the owner\'s (human) one-shot approval.' } },
});
export function parseLiveDescription(input) {
  if (input?.operation !== 'describe' || !Object.hasOwn(LIVE_SCHEMAS, input.targetOperation) || Object.keys(input).some(key => !['operation', 'targetOperation'].includes(key))) throw new Error('invalid describe request');
  return input;
}
export const DEFAULT_BYTES = 8192;
export const MAX_BYTES = 32768;
export const MAX_TEXT = 16384;
export const DEFAULT_LIST_LIMIT = 32;
export const DEFAULT_INSPECT_LIMIT = 12;
export const MAX_ROWS = 100;
export const WRITER_STATES = ['held', 'not-observed', 'unknown'];
const keys = {
  help: [], list: ['project', 'state', 'writer', 'cursor', 'limit', 'maxBytes'],
  inspect: ['sessionId', 'view', 'limit', 'maxBytes'],
  read: ['sessionId', 'offset', 'textOffset', 'textLimit', 'cursor', 'revision', 'limit', 'maxBytes'],
  send: ['sessionId', 'text'], resume: ['sessionId', 'text'],
  ask: ['sessionId', 'question'], recap: ['sessionId'],
};
export function validId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id);
}
export function parseRequest(raw) {
  if (usesReadRouter(raw)) return parseReadRequest(raw);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !OPERATIONS.includes(raw.operation)) throw new Error('invalid operation');
  // The normalized literal is what the approval card shows, what its digest
  // covers and what is delivered: callers must use the returned text.
  const input = typeof raw.text === 'string' ? { ...raw, text: normalizeNewlines(raw.text) } : typeof raw.question === 'string' ? { ...raw, question: normalizeNewlines(raw.question) } : raw;
  const { operation } = input;
  for (const key of Object.keys(input)) if (key !== 'operation' && !keys[operation].includes(key)) throw new Error(`unexpected argument: ${key}`);
  if (['inspect', 'read'].includes(operation) && !validReadId(input.sessionId)) throw new Error('invalid sessionId');
  if (['send', 'resume'].includes(operation) && !validId(input.sessionId)) throw new Error('invalid sessionId');
  if (['send', 'resume'].includes(operation) && (typeof input.text !== 'string' || !input.text.trim() || Buffer.byteLength(input.text) > MAX_TEXT)) throw new Error('text must be nonempty and at most 16 KiB');
  if (['ask', 'recap'].includes(operation) && !validId(input.sessionId)) throw new Error('invalid sessionId');
  if (operation === 'ask') {
    if (typeof input.question !== 'string' || !input.question.trim() || Buffer.byteLength(input.question) > MAX_QUESTION_BYTES) throw new Error('question must be nonempty and at most 8 KiB');
    const refused = refusedCharacter(input.question);
    if (refused) throw new Error(`question contains ${refused}, an invisible, bidirectional or control character; remove it and ask again`);
  }
  if (['send', 'resume'].includes(operation)) {
    // The owner (human) approves what the card shows; these characters would
    // hide or reorder text that the destination agent still reads.
    const refused = refusedCharacter(input.text);
    if (refused) throw new Error(`text contains ${refused}, an invisible, bidirectional or control character that the owner (human) cannot review; remove it (plain line breaks and tabs are fine) and send again`);
  }
  for (const key of ['project', 'cursor', 'revision']) if (input[key] !== undefined && (typeof input[key] !== 'string' || input[key].length > 2048)) throw new Error(`invalid ${key}`);
  if (input.state !== undefined && !['alive', 'ended', 'waiting', 'unknown'].includes(input.state)) throw new Error('invalid state');
  if (input.writer !== undefined && !WRITER_STATES.includes(input.writer)) throw new Error('invalid writer');
  if (input.view !== undefined && !['head', 'tail'].includes(input.view)) throw new Error('invalid view');
  for (const key of ['offset', 'textOffset']) if (input[key] !== undefined && (!Number.isSafeInteger(input[key]) || input[key] < 0)) throw new Error(`invalid ${key}`);
  if (input.offset !== undefined && (input.cursor !== undefined || input.revision !== undefined)) throw new Error('offset cannot be combined with cursor or revision');
  if (input.textLimit !== undefined && (!Number.isSafeInteger(input.textLimit) || input.textLimit < 1 || input.textLimit > 4096)) throw new Error('textLimit must be 1..4096');
  const limit = input.limit ?? (operation === 'inspect' ? DEFAULT_INSPECT_LIMIT : DEFAULT_LIST_LIMIT);
  const maxBytes = input.maxBytes ?? DEFAULT_BYTES;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_ROWS) throw new Error(`limit must be 1..${MAX_ROWS}`);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1024 || maxBytes > MAX_BYTES) throw new Error('maxBytes must be 1024..32768');
  return { ...input, limit, maxBytes };
}
export function cursorCodec() {
  const secret = randomBytes(32);
  const mac = body => createHmac('sha256', secret).update(body).digest('base64url');
  return {
    revision: value => mac(JSON.stringify(value)),
    encode: data => { const body = Buffer.from(JSON.stringify(data)).toString('base64url'); return `${body}.${mac(body)}`; },
    decode: (token, id) => {
      if (typeof token !== 'string' || token.length > 2048) throw new Error('invalid cursor');
      const [body, signature, extra] = token.split('.');
      const expected = Buffer.from(mac(body ?? ''));
      const actual = Buffer.from(signature ?? '');
      if (extra || expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw new Error('invalid or expired cursor');
      const data = JSON.parse(Buffer.from(body, 'base64url').toString());
      if (data.id !== id || !Number.isSafeInteger(data.offset) || data.offset < 0) throw new Error('cursor target mismatch');
      return data;
    },
  };
}
export function boundedPage(base, rows, field, maxBytes, makeCursor) {
  const value = { ...base, [field]: [], truncated: false, nextCursor: null };
  for (let index = 0; index < rows.length; index++) {
    value[field].push(rows[index]);
    value.nextCursor = makeCursor(index + 1);
    value.truncated = index + 1 < rows.length || Boolean(base.hasMore);
    if (Buffer.byteLength(JSON.stringify(value)) > maxBytes) {
      value[field].pop();
      if (index === 0) {
        // A large row must not produce a forever-repeating empty cursor. Keep
        // its identity, explicitly omit its preview, and advance one event.
        const row = rows[index];
        const compact = field === 'events'
          ? { seq: row.seq, time: row.time, type: row.type, contentTruncated: true, omitted: 'preview exceeds byte budget' }
          : { header: { id: row.header.id }, state: row.state, source: row.source,
            ...(row.writerOwnership ? { writerOwnership: Object.fromEntries(['state', 'pid', 'observedAt', 'source'].filter(key => row.writerOwnership[key] !== undefined).map(key => [key, row.writerOwnership[key]])) } : {}),
            contentTruncated: true, omitted: 'metadata exceeds byte budget' };
        value[field].push(compact);
        value.nextCursor = makeCursor(1);
        if (Buffer.byteLength(JSON.stringify(value)) <= maxBytes) break;
        value[field].pop();
        throw new Error('response metadata exceeds byte budget; request a larger maxBytes');
      }
      value.nextCursor = makeCursor(index);
      value.truncated = true;
      break;
    }
  }
  if (!rows.length) value.nextCursor = makeCursor(0);
  delete value.hasMore;
  if (Buffer.byteLength(JSON.stringify(value)) > maxBytes) throw new Error('response metadata exceeds byte budget');
  return value;
}
// Only text previews are exposed: no tool arguments/results, request headers,
// reasoning streams, attachment bodies or credential files cross this face.
export function previewEvent(event, { textOffset = 0, textLimit = 512 } = {}) {
  const out = { seq: event.seq, time: event.time, type: event.type };
  const data = event.data ?? {};
  if (event.type === 'user/message' || event.type === 'assistant/message') {
    const message = event.type === 'user/message' ? data : data.message;
    const text = (message?.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n');
    // Redact before slicing so a credential spanning excerpt boundaries cannot leak.
    const safe = redact(text);
    out.text = safe.slice(textOffset, textOffset + textLimit);
    out.contentTruncated = textOffset > 0 || safe.length > textOffset + textLimit;
    if (textOffset > 0 || textLimit !== 512 || out.contentTruncated) {
      out.textOffset = textOffset;
      out.textLength = safe.length;
      out.nextTextOffset = textOffset + out.text.length < safe.length ? textOffset + out.text.length : null;
    }
  }
  if (event.type === 'turn/end') {
    out.reason = data.reason?.kind;
    const code = data.reason?.error?.code;
    if (typeof code === 'string' && /^[A-Za-z0-9_/-]{1,80}$/.test(code)) out.errorCode = redact(code);
  }
  if (event.type === 'tool/call') out.toolName = String(data.name ?? '').slice(0, 80);
  if (event.type === 'tool/result') out.isError = data.message?.isError === true;
  if (event.type === 'approval/asked' || event.type === 'approval/decided') {
    out.requestId = String(data.id ?? '').slice(0, 128);
    if (event.type === 'approval/decided') out.outcome = data.outcome;
  }
  return out;
}
export function redact(text) {
  return String(text).replace(/\b(?:sk-|ghp_|github_pat_)[A-Za-z0-9_-]{12,}/g, '[redacted]')
    .replace(/\b(Bearer\s+)\S+/gi, '$1[redacted]')
    .replace(/\b(api[_-]?key|password|secret|token)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]');
}
export function publicHeader(header) {
  return Object.fromEntries(['id', 'version', 'createdAt', 'cwd', 'parentSession', 'isSeeded', 'origin', 'agentPreset'].filter(key => ['string', 'number', 'boolean'].includes(typeof header[key])).map(key => [key, typeof header[key] === 'string' ? redact(header[key]).slice(0, 512) : header[key]]));
}
