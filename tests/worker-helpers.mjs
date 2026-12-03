// Shared helpers: build requests, fake Apps Script upstream (POST -> 302 -> GET like the real thing), real GAS-on-mock upstream.
import { createHandler } from '../backend/worker/src/index.js';
import { MemoryLimiter } from '../backend/worker/src/ratelimit.js';

export const ORIGIN = 'https://ankit-purohit.in';
export const SECRET = 'w'.repeat(48);
export const GAS_URL = 'https://script.google.com/macros/s/AKfycbFAKE_DEPLOYMENT_ID_FOR_TESTS/exec';
export const ENV = { APPS_SCRIPT_URL: GAS_URL, WORKER_SHARED_SECRET: SECRET, ALLOWED_ORIGINS: ORIGIN };
export const S1 = 'session-aaaaaaaa', S2 = 'session-bbbbbbbb';

export function req(body, o = {}) {
  const headers = {};
  if (o.origin !== null) headers.Origin = o.origin === undefined ? ORIGIN : o.origin;
  if (o.ct !== null) headers['Content-Type'] = o.ct || 'application/json';
  Object.assign(headers, o.headers || {});
  const init = { method: o.method || 'POST', headers };
  if (init.method !== 'GET' && init.method !== 'HEAD' && init.method !== 'OPTIONS') init.body = o.raw !== undefined ? o.raw : JSON.stringify(body);
  return new Request('https://gateway.test' + (o.path || '/api/chat'), init);
}

export async function call(handle, body, o = {}, env = ENV) {
  const res = await handle(req(body, o), env);
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, headers: res.headers, text, json };
}

/** Fake Apps Script: runs `exec(bodyText)` on the POST hop, then serves the result from a googleusercontent GET after a 302. */
export function fakeUpstream(exec) {
  const calls = [], results = new Map();
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ url: String(url), method: init.method || 'GET', body: init.body, host: u.hostname });
    if ((init.method || 'GET') === 'POST') {
      const out = await exec(init.body);
      const id = 'r' + results.size;
      results.set(id, out);
      return new Response(null, { status: 302, headers: { location: 'https://script.googleusercontent.com/macros/echo?user_content_key=' + id } });
    }
    const id = u.searchParams.get('user_content_key');
    if (u.hostname === 'script.googleusercontent.com' && results.has(id)) return new Response(results.get(id), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response('not found', { status: 404 });
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

export const newHandler = (fetchImpl, extra = {}) => createHandler({ fetchImpl, limiter: new MemoryLimiter(extra.now), ...extra });
