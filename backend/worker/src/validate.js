// Request validation. The Worker is the first line of defence: only whitelisted fields are ever forwarded,
// so a browser can never inject a secret, role, provider or conversation context upstream.
export const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
export const LIMITS = { message: 500, record: 2000, comment: 300 };
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export const ACTIONS = new Set(['message', 'record', 'history', 'clear', 'delete', 'feedback']);

const bad = (message) => ({ error: { status: 400, code: 'BAD_REQUEST', message } });

function id(body, field, required) {
  const v = body[field];
  if (v === undefined || v === null || v === '') return required ? bad(field + ' is required.') : { value: undefined };
  if (typeof v !== 'string' || !ID_RE.test(v)) return bad(field + ' is invalid.');
  return { value: v };
}

function text(body, field, max, { required = true } = {}) {
  let v = body[field];
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') return bad(field + ' must be text.');
  v = v.replace(CONTROL, '').trim();
  if (!v) return required ? bad(field + ' is required.') : { value: '' };
  if (v.length > max) return { error: { status: 400, code: field === 'message' && max === LIMITS.message ? 'MESSAGE_TOO_LONG' : 'BAD_REQUEST', message: field + ' is too long (max ' + max + ' characters).' } };
  return { value: v };
}

/** Returns { fields } (safe to forward) or { error: {status, code, message} }. */
export function validate(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('Invalid request.');
  const action = body.action;
  if (typeof action !== 'string' || !ACTIONS.has(action)) return bad('Unknown action.');
  const out = { action };
  const take = (r, key) => { if (r.error) return r; if (r.value !== undefined) out[key] = r.value; return null; };

  let e = take(id(body, 'sessionId', true), 'sessionId'); if (e) return e;
  switch (action) {
    case 'message':
      e = take(id(body, 'conversationId', false), 'conversationId') || take(text(body, 'message', LIMITS.message), 'message');
      break;
    case 'record':
      e = take(id(body, 'conversationId', true), 'conversationId') || take(text(body, 'message', LIMITS.record), 'message');
      break;
    case 'history':
    case 'delete':
      e = take(id(body, 'conversationId', false), 'conversationId');
      break;
    case 'clear':
      e = take(id(body, 'conversationId', true), 'conversationId');
      break;
    case 'feedback': {
      e = take(id(body, 'conversationId', true), 'conversationId');
      if (e) break;
      if (body.rating !== 1 && body.rating !== -1) return bad('rating must be 1 or -1.');
      out.rating = body.rating;
      e = take(text(body, 'comment', LIMITS.comment, { required: false }), 'comment');
      break;
    }
  }
  return e || { fields: out };
}
