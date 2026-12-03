/**
 * Security.gs: errors, authentication, request validation, rate limiting and sheet-safe text.
 * Apps Script cannot read HTTP headers or the caller's IP, so the shared secret travels in the JSON body
 * (the Cloudflare Worker adds it server-side) and no IP address is ever available or stored.
 * Secrets and request bodies are never logged or returned.
 */

function ApiError(code, message, fallback) {
  this.name = 'ApiError';
  this.code = code;
  this.message = message || code;
  this.fallback = !!fallback; // true: the browser should switch to its local FAQ engine
}
ApiError.prototype = Object.create(Error.prototype);
ApiError.prototype.constructor = ApiError;

var Clock = { now: function () { return new Date(); } };

function getProp_(key) {
  var v = PropertiesService.getScriptProperties().getProperty(key);
  return v == null ? '' : String(v);
}

function nowIso_() { return Clock.now().toISOString(); }

// ---------- authentication ----------

/** Constant-time string comparison. */
function secureEquals_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  var diff = a.length ^ b.length;
  var len = Math.max(a.length, b.length);
  for (var i = 0; i < len; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

/** Fails closed: an unset or weak WORKER_SHARED_SECRET rejects everything. */
function authenticate_(secret) {
  var expected = getProp_('WORKER_SHARED_SECRET');
  if (expected.length < 32) throw new ApiError('NOT_CONFIGURED', 'Service is not configured.', true);
  if (!secureEquals_(secret, expected)) throw new ApiError('UNAUTHORIZED', 'Unauthorized.', false);
}

// ---------- request validation ----------

function parseRequest_(e) {
  var raw = e && e.postData && e.postData.contents;
  if (typeof raw !== 'string' || !raw) throw new ApiError('BAD_REQUEST', 'Empty request.');
  if (Utilities.newBlob(raw).getBytes().length > CONFIG.MAX_BODY_BYTES) throw new ApiError('PAYLOAD_TOO_LARGE', 'Request too large.');
  var body;
  try { body = JSON.parse(raw); } catch (err) { throw new ApiError('BAD_REQUEST', 'Invalid JSON.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError('BAD_REQUEST', 'Invalid request.');
  return body;
}

var ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

function validateId_(value, field, required) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new ApiError('BAD_REQUEST', field + ' is required.');
    return '';
  }
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) throw new ApiError('BAD_REQUEST', field + ' is invalid.');
  return value;
}

/** Strips control characters, trims, and enforces a non-empty value within max characters. */
function validateText_(value, field, max, allowEmpty) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') throw new ApiError('BAD_REQUEST', field + ' must be text.');
  var clean = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (!clean && !allowEmpty) throw new ApiError('BAD_REQUEST', field + ' is required.');
  if (clean.length > max) throw new ApiError(field === 'message' ? 'MESSAGE_TOO_LONG' : 'BAD_REQUEST', field + ' is too long (max ' + max + ' characters).');
  return clean;
}

function validateRating_(value) {
  if (value !== 1 && value !== -1) throw new ApiError('BAD_REQUEST', 'rating must be 1 or -1.');
  return value;
}

// ---------- rate limiting (per session and global, via CacheService) ----------
// Best effort: CacheService is not atomic, so limits are approximate under heavy concurrency.
// Per-origin / per-client limits belong to the Cloudflare Worker.

function bumpCounter_(cache, key, ttlSeconds) {
  var n = (parseInt(cache.get(key), 10) || 0) + 1;
  cache.put(key, String(n), ttlSeconds);
  return n;
}

function checkRateLimit_(sessionId) {
  var cache = CacheService.getScriptCache();
  var t = Clock.now().getTime();
  var day = Clock.now().toISOString().slice(0, 10);
  var window10 = Math.floor(t / 600000);
  var perWindow = bumpCounter_(cache, 'rl10:' + sessionId + ':' + window10, 660);
  var perDay = bumpCounter_(cache, 'rlD:' + sessionId + ':' + day, 90000);
  var global = bumpCounter_(cache, 'rlG:' + day, 90000);
  if (perWindow > CONFIG.RATE.SESSION_PER_10_MIN || perDay > CONFIG.RATE.SESSION_PER_DAY || global > CONFIG.RATE.GLOBAL_PER_DAY) {
    var e = new ApiError('RATE_LIMITED', 'Too many requests. Please try again later.', true);
    e.retryAfterSec = Math.max(1, Math.ceil(((window10 + 1) * 600000 - t) / 1000));
    throw e;
  }
}

// ---------- sheet-safe text (spreadsheet formula injection guard) ----------

var DANGEROUS_START = /^'?[=+\-@\t\r]/;

/** Prefix a quote when text could be read as a formula by Sheets/Excel/CSV consumers. */
function toSheetText_(s) {
  s = String(s);
  return DANGEROUS_START.test(s) ? "'" + s : s;
}

function fromSheetText_(s) {
  s = String(s == null ? '' : s);
  return /^'[=+\-@\t\r']/.test(s) && DANGEROUS_START.test(s.slice(1)) ? s.slice(1) : s;
}
