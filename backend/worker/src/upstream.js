// Calls the Apps Script Web App. Apps Script answers a POST with a 302 to script.googleusercontent.com,
// so redirects are followed manually and only to allow-listed hosts (the shared secret is sent on the first hop only).
const DEFAULT_HOSTS = ['script.google.com', 'script.googleusercontent.com'];
const MAX_RESPONSE_CHARS = 262144;

export class UpstreamError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

function allowedHosts(env) {
  return (env.UPSTREAM_HOST_ALLOWLIST ? String(env.UPSTREAM_HOST_ALLOWLIST).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean) : DEFAULT_HOSTS);
}

function checkUrl(env, u) {
  const insecureOk = env.ALLOW_INSECURE_UPSTREAM === 'true'; // local mock testing only
  if (u.protocol !== 'https:' && !(insecureOk && u.protocol === 'http:')) throw new UpstreamError('UPSTREAM_ERROR', 502);
  if (!allowedHosts(env).includes(u.hostname.toLowerCase())) throw new UpstreamError('UPSTREAM_ERROR', 502);
}

export function configured(env) {
  if (!env.APPS_SCRIPT_URL || !env.WORKER_SHARED_SECRET || String(env.WORKER_SHARED_SECRET).length < 32) return false;
  try { checkUrl(env, new URL(env.APPS_SCRIPT_URL)); return true; } catch { return false; }
}

/** POSTs { secret, ...fields } and returns the parsed JSON object from Apps Script. */
export async function callUpstream(env, fields, fetchImpl = fetch) {
  const timeoutMs = Math.min(25000, Math.max(1000, parseInt(env.UPSTREAM_TIMEOUT_MS, 10) || 12000));
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    let url = new URL(env.APPS_SCRIPT_URL);
    let init = { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...fields, secret: env.WORKER_SHARED_SECRET }), redirect: 'manual', signal: ctl.signal };
    let res;
    for (let hop = 0; hop < 4; hop++) {
      checkUrl(env, url);
      res = await fetchImpl(url.toString(), init);
      if (![301, 302, 303, 307, 308].includes(res.status)) break;
      const loc = res.headers.get('location');
      if (!loc || hop === 3) throw new UpstreamError('UPSTREAM_ERROR', 502);
      url = new URL(loc, url);
      init = (res.status === 307 || res.status === 308) ? init : { method: 'GET', redirect: 'manual', signal: ctl.signal };
    }
    if (!res.ok) throw new UpstreamError('UPSTREAM_ERROR', 502);
    const body = await res.text();
    if (body.length > MAX_RESPONSE_CHARS) throw new UpstreamError('UPSTREAM_ERROR', 502);
    let data;
    try { data = JSON.parse(body); } catch { throw new UpstreamError('UPSTREAM_ERROR', 502); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new UpstreamError('UPSTREAM_ERROR', 502);
    return data;
  } catch (err) {
    if (err instanceof UpstreamError) throw err;
    if (err && err.name === 'AbortError') throw new UpstreamError('UPSTREAM_TIMEOUT', 504);
    throw new UpstreamError('UPSTREAM_ERROR', 502);
  } finally {
    clearTimeout(timer);
  }
}
