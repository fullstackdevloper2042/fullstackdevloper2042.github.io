/**
 * Code.gs: Web App entry point and request routing for Ask Ankit AI.
 *
 * Contract: POST application/json {secret, action, ...}. Called ONLY by the Cloudflare Worker, which holds the
 * shared secret. The browser never sees it. Every response is HTTP 200 JSON:
 *   { ok: true, ... }  or  { ok: false, fallback: bool, error: { code, message } }
 * fallback=true tells the browser to answer from its local FAQ engine. See docs/BACKEND.md.
 */
var CONFIG = {
  VERSION: '4A',
  SOURCE: 'web',
  MAX_BODY_BYTES: 8192,
  MAX_MESSAGE_CHARS: 500,
  MAX_STORED_CHARS: 2000,
  MAX_COMMENT_CHARS: 300,
  CONTEXT_MESSAGES: 6,
  HISTORY_MESSAGES: 50,
  MAX_MESSAGES_PER_CONVERSATION: 200,
  LOCK_WAIT_MS: 10000,
  RATE: { SESSION_PER_10_MIN: 40, SESSION_PER_DAY: 300, GLOBAL_PER_DAY: 3000 }
};

// AI failures that mean "we really tried and it broke" (counted in Analytics.errors). Disabled/blocked are not errors.
var AI_ERROR_CODES = { AI_ERROR: 1, AI_QUOTA: 1, AI_BAD_RESPONSE: 1 };

function doGet() {
  return json_({ ok: false, fallback: true, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
}

function doPost(e) {
  try {
    var req = parseRequest_(e);
    authenticate_(req.secret);
    return json_(route_(req));
  } catch (err) {
    return json_(errorResponse_(err));
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function errorResponse_(err) {
  if (err instanceof ApiError) {
    var out = { ok: false, fallback: err.fallback, error: { code: err.code, message: err.message } };
    if (err.retryAfterSec) out.error.retryAfterSec = err.retryAfterSec;
    return out;
  }
  console.error('Unhandled error: ' + (err && err.name));
  return { ok: false, fallback: true, error: { code: 'INTERNAL', message: 'Unexpected error.' } };
}

function route_(req) {
  var handlers = {
    ping: handlePing_, message: handleMessage_, record: handleRecord_, history: handleHistory_,
    clear: handleClear_, 'delete': handleDelete_, feedback: handleFeedback_
  };
  var action = req.action;
  if (typeof action !== 'string' || !Object.prototype.hasOwnProperty.call(handlers, action)) throw new ApiError('BAD_REQUEST', 'Unknown action.');
  if (action === 'ping') return handlers.ping(req);
  var sessionId = validateId_(req.sessionId, 'sessionId', true);
  checkRateLimit_(sessionId);
  return handlers[action](req, sessionId);
}

function handlePing_() {
  Database.ping();
  return { ok: true, version: CONFIG.VERSION };
}

/** Saves the visitor message, asks the active AI provider (none in 4A), saves the reply when there is one. */
function handleMessage_(req, sessionId) {
  var conversationId = validateId_(req.conversationId, 'conversationId', false);
  var message = validateText_(req.message, 'message', CONFIG.MAX_MESSAGE_CHARS);
  var saved = Database.recordUserMessage({ sessionId: sessionId, conversationId: conversationId, message: message });
  var out = { ok: true, conversationId: saved.conversationId };

  var ai = AIProvider.generate({ message: message, context: saved.context });
  if (!ai.ok) {
    out.fallback = true;
    out.reason = String(ai.code || 'AI_ERROR').toLowerCase();
    if (AI_ERROR_CODES[ai.code]) { try { Database.bumpAnalytics({ errors: 1 }); } catch (e) { /* non-critical */ } }
    return out;
  }
  var text = ai.text.trim().slice(0, CONFIG.MAX_STORED_CHARS);
  out.fallback = false; out.reply = text; out.provider = ai.provider; out.persisted = true;
  try {
    Database.recordAssistantMessage({ sessionId: sessionId, conversationId: saved.conversationId, message: text, provider: ai.provider, counter: 'ai_requests' });
  } catch (err) {
    out.persisted = false; // the visitor still gets the answer
  }
  return out;
}

/** Persists an answer the browser produced with its local FAQ engine. Only provider 'faq' can be written by a client. */
function handleRecord_(req, sessionId) {
  var conversationId = validateId_(req.conversationId, 'conversationId', true);
  var message = validateText_(req.message, 'message', CONFIG.MAX_STORED_CHARS);
  Database.recordAssistantMessage({ sessionId: sessionId, conversationId: conversationId, message: message, provider: 'faq', counter: 'faq_requests' });
  return { ok: true };
}

function handleHistory_(req, sessionId) {
  var conversationId = validateId_(req.conversationId, 'conversationId', false);
  var h = Database.getHistory({ sessionId: sessionId, conversationId: conversationId, limit: CONFIG.HISTORY_MESSAGES });
  return { ok: true, conversationId: h.conversationId, messages: h.messages };
}

function handleClear_(req, sessionId) {
  var conversationId = validateId_(req.conversationId, 'conversationId', true);
  return { ok: true, done: Database.clearConversation({ sessionId: sessionId, conversationId: conversationId }).done };
}

/** Deletes one conversation, or all of the visitor's conversations when conversationId is omitted. */
function handleDelete_(req, sessionId) {
  var conversationId = validateId_(req.conversationId, 'conversationId', false);
  var r = Database.deleteConversation({ sessionId: sessionId, conversationId: conversationId });
  return { ok: true, done: r.done, deletedMessages: r.deletedMessages };
}

function handleFeedback_(req, sessionId) {
  var conversationId = validateId_(req.conversationId, 'conversationId', true);
  var rating = validateRating_(req.rating);
  var comment = validateText_(req.comment, 'comment', CONFIG.MAX_COMMENT_CHARS, true);
  Database.addFeedback({ sessionId: sessionId, conversationId: conversationId, rating: rating, comment: comment });
  return { ok: true };
}
