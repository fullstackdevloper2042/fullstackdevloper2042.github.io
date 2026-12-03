// Best-effort rate limiting. The in-memory limiter is per Worker isolate (isolates can restart or be duplicated),
// so it is a speed bump, not a guarantee. Cloudflare's Rate Limiting binding (see wrangler.toml) is shared across
// isolates when enabled, and Apps Script enforces its own authoritative per-session and global caps.
// No IP address is read or used: limits are per anonymous session id and per origin.
export class MemoryLimiter {
  constructor(now = Date.now) { this.now = now; this.hits = new Map(); }

  /** Fixed window counter. Returns { ok, retryAfterSec }. */
  hit(key, limit, windowMs) {
    const t = this.now();
    if (this.hits.size > 2000) this.sweep(t);
    let e = this.hits.get(key);
    if (!e || e.reset <= t) { e = { n: 0, reset: t + windowMs }; this.hits.set(key, e); }
    e.n++;
    return e.n > limit ? { ok: false, retryAfterSec: Math.max(1, Math.ceil((e.reset - t) / 1000)) } : { ok: true, retryAfterSec: 0 };
  }

  sweep(t) { for (const [k, e] of this.hits) if (e.reset <= t) this.hits.delete(k); }
}

export const DEFAULT_LIMITS = { sessionPerMin: 20, originPerMin: 120, windowMs: 60000 };

/**
 * Checks the origin-wide limit first (bounds how many distinct session keys can ever be created), then the
 * per-session limit, using the Cloudflare bindings when configured and the memory limiter always.
 * Returns { ok:true } or { ok:false, retryAfterSec }.
 */
export async function checkLimits(env, limiter, sessionId, limits = DEFAULT_LIMITS) {
  const o = limiter.hit('origin', limits.originPerMin, limits.windowMs);
  if (!o.ok) return o;
  const s = limiter.hit('s:' + sessionId, limits.sessionPerMin, limits.windowMs);
  if (!s.ok) return s;
  for (const [binding, key] of [[env.ORIGIN_LIMITER, 'origin'], [env.SESSION_LIMITER, 's:' + sessionId]]) {
    if (binding && typeof binding.limit === 'function') {
      try {
        const r = await binding.limit({ key });
        if (r && r.success === false) return { ok: false, retryAfterSec: 60 };
      } catch (e) { /* binding trouble must not take the chat down; the memory limiter already ran */ }
    }
  }
  return { ok: true };
}
