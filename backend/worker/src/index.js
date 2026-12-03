// Ask Ankit AI gateway (Cloudflare Worker).
//   Browser (https://ankit-purohit.in) -> POST /api/chat -> this Worker -> Apps Script Web App -> Google Sheets
// The Worker validates input, enforces CORS for the portfolio origin only, rate limits, adds the shared secret
// server-side, and returns a whitelisted, consistent JSON shape. CORS/Origin is hygiene, NOT authentication:
// the shared secret, validation and rate limits are the real controls.
// Privacy: no IP address, header or request body is read for logging or limiting; nothing is logged but error codes.
import { validate, ID_RE } from './validate.js';
import { MemoryLimiter, checkLimits } from './ratelimit.js';
import { callUpstream, configured, UpstreamError } from './upstream.js';

const MAX_BODY_BYTES = 4096;
const DEFAULT_ORIGINS = 'https://ankit-purohit.in';
const MESSAGES = {
  ORIGIN_NOT_ALLOWED: 'Origin not allowed.', METHOD_NOT_ALLOWED: 'Method not allowed.', UNSUPPORTED_MEDIA_TYPE: 'Content-Type must be application/json.',
  PAYLOAD_TOO_LARGE: 'Request too large.', BAD_REQUEST: 'Invalid request.', MESSAGE_TOO_LONG: 'Message is too long.', RATE_LIMITED: 'Too many requests. Please try again shortly.',
  NOT_CONFIGURED: 'Service is not configured.', UPSTREAM_TIMEOUT: 'The service took too long to respond.', UPSTREAM_ERROR: 'The service is temporarily unavailable.',
  NOT_FOUND: 'Not found.', CONVERSATION_CLOSED: 'Conversation is closed.', CONVERSATION_FULL: 'Conversation limit reached.', SHEETS_UNAVAILABLE: 'Storage is temporarily unavailable.',
  LOCK_TIMEOUT: 'Server busy, please retry.'
};
// Apps Script error code -> [HTTP status, code shown to the browser]. Anything else (UNAUTHORIZED, NOT_CONFIGURED, INTERNAL, ...)
// means a server-side problem and is reported as a generic upstream error without detail.
const UPSTREAM_ERRORS = {
  BAD_REQUEST: [400, 'BAD_REQUEST'], MESSAGE_TOO_LONG: [400, 'MESSAGE_TOO_LONG'], PAYLOAD_TOO_LARGE: [400, 'BAD_REQUEST'],
  NOT_FOUND: [404, 'NOT_FOUND'], CONVERSATION_CLOSED: [409, 'CONVERSATION_CLOSED'], CONVERSATION_FULL: [409, 'CONVERSATION_FULL'],
  RATE_LIMITED: [429, 'RATE_LIMITED'], LOCK_TIMEOUT: [503, 'LOCK_TIMEOUT'], SHEETS_UNAVAILABLE: [503, 'SHEETS_UNAVAILABLE'], SCHEMA_MISMATCH: [503, 'SHEETS_UNAVAILABLE']
};

const BASE_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

function allowedOrigins(env) {
  return String(env.ALLOWED_ORIGINS || DEFAULT_ORIGINS).split(',').map((s) => s.trim()).filter(Boolean);
}

function cors(origin) {
  return { 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' };
}

function respond(status, body, origin, extra) {
  return new Response(JSON.stringify(body), { status, headers: { ...BASE_HEADERS, ...(origin ? cors(origin) : { Vary: 'Origin' }), ...(extra || {}) } });
}

function fail(status, code, origin, { fallback = true, retryAfterSec } = {}) {
  const error = { code, message: MESSAGES[code] || 'Error.' };
  if (retryAfterSec) error.retryAfterSec = retryAfterSec;
  return respond(status, { ok: false, fallback, error }, origin, retryAfterSec ? { 'Retry-After': String(retryAfterSec) } : undefined);
}

const isId = (v) => typeof v === 'string' && ID_RE.test(v);
const isStr = (v, max) => typeof v === 'string' && v.length <= max;

/** Rebuilds the response from known fields only; returns null when upstream gave an unexpected shape. */
function shape(action, d) {
  const num = (v) => (Number.isInteger(v) && v >= 0 && v < 1e6 ? v : 0);
  switch (action) {
    case 'message': {
      if (!isId(d.conversationId) || typeof d.fallback !== 'boolean') return null;
      const o = { ok: true, conversationId: d.conversationId, fallback: d.fallback };
      if (typeof d.reason === 'string' && /^[a-z_]{1,40}$/.test(d.reason)) o.reason = d.reason;
      if (!d.fallback) {
        if (!isStr(d.reply, 2000) || !d.reply || !['gemini', 'openai', 'claude'].includes(d.provider)) return null;
        o.reply = d.reply; o.provider = d.provider; o.persisted = d.persisted === true;
      }
      return o;
    }
    case 'history': {
      if (!Array.isArray(d.messages) || d.messages.length > 50 || (d.conversationId !== null && !isId(d.conversationId))) return null;
      const messages = [];
      for (const m of d.messages) {
        if (!m || !['user', 'assistant'].includes(m.role) || !isStr(m.message, 2000) || !isStr(m.provider, 20) || !isStr(m.timestamp, 40)) return null;
        messages.push({ role: m.role, message: m.message, provider: m.provider, timestamp: m.timestamp });
      }
      return { ok: true, conversationId: d.conversationId, messages };
    }
    case 'clear': return { ok: true, done: d.done === true };
    case 'delete': return { ok: true, done: d.done === true, deletedMessages: num(d.deletedMessages) };
    default: return { ok: true }; // record, feedback
  }
}

async function readBody(request) {
  const declared = parseInt(request.headers.get('content-length') || '0', 10);
  if (declared > MAX_BODY_BYTES) return { tooLarge: true };
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return { tooLarge: true };
  return { raw };
}

export function createHandler(deps = {}) {
  const limiter = deps.limiter || new MemoryLimiter();
  const fetchImpl = deps.fetchImpl || ((...a) => fetch(...a));

  return async function handle(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health') {
      return request.method === 'GET' ? respond(200, { ok: true }, null) : fail(405, 'METHOD_NOT_ALLOWED', null);
    }
    if (url.pathname !== '/api/chat') return fail(404, 'NOT_FOUND', null, { fallback: false });

    const origin = request.headers.get('Origin');
    if (!origin || !allowedOrigins(env).includes(origin)) return fail(403, 'ORIGIN_NOT_ALLOWED', null, { fallback: true });

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors(origin), 'Cache-Control': 'no-store' } });
    if (request.method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED', origin);
    if (!/^application\/json\b/i.test(request.headers.get('content-type') || '')) return fail(415, 'UNSUPPORTED_MEDIA_TYPE', origin);

    const { raw, tooLarge } = await readBody(request);
    if (tooLarge) return fail(413, 'PAYLOAD_TOO_LARGE', origin);
    let body;
    try { body = JSON.parse(raw); } catch { return fail(400, 'BAD_REQUEST', origin, { fallback: false }); }

    const v = validate(body);
    if (v.error) return fail(v.error.status, v.error.code, origin, { fallback: false });

    if (!configured(env)) return fail(503, 'NOT_CONFIGURED', origin);

    const rl = await checkLimits(env, limiter, v.fields.sessionId);
    if (!rl.ok) return fail(429, 'RATE_LIMITED', origin, { retryAfterSec: rl.retryAfterSec });

    let data;
    try { data = await callUpstream(env, v.fields, fetchImpl); } catch (err) {
      const e = err instanceof UpstreamError ? err : new UpstreamError('UPSTREAM_ERROR', 502);
      console.error('upstream ' + e.code);
      return fail(e.status, e.code, origin);
    }

    if (data.ok !== true) {
      const code = data.error && typeof data.error.code === 'string' ? data.error.code : '';
      const mapped = UPSTREAM_ERRORS[code];
      if (!mapped) { console.error('upstream rejected: ' + code.slice(0, 40)); return fail(502, 'UPSTREAM_ERROR', origin); }
      const retry = code === 'RATE_LIMITED' && data.error && Number.isInteger(data.error.retryAfterSec) ? Math.min(3600, Math.max(1, data.error.retryAfterSec)) : undefined;
      return fail(mapped[0], mapped[1], origin, { fallback: data.fallback === true, retryAfterSec: retry });
    }
    const out = shape(v.fields.action, data);
    if (!out) { console.error('upstream shape'); return fail(502, 'UPSTREAM_ERROR', origin); }
    return respond(200, out, origin);
  };
}

const handler = createHandler();
export default { fetch: (request, env) => handler(request, env) };
