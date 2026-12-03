/* Ask Ankit AI public configuration. Nothing here is secret.
   apiUrl: the Cloudflare Worker endpoint, e.g. "https://ask-ankit-ai.<account>.workers.dev/api/chat".
   Leave it EMPTY for local-only mode: the chat then answers from the built-in FAQ and sends nothing anywhere.
   Set it only after the Worker is deployed and approved. The shared secret and Apps Script URL live ONLY in
   Cloudflare Worker secrets / Apps Script properties, never here. */
window.ASK_ANKIT_CONFIG = {
  apiUrl: '',
  requestTimeoutMs: 8000,
  historyTimeoutMs: 3000,
  offlineCooldownMs: 60000,
  retentionDays: 90
};
