/**
 * GeminiProvider.gs: Gemini (free tier) adapter. NOT IMPLEMENTED in Phase 4A and deliberately inert:
 * it makes no network calls and the manifest does not grant the external-request scope yet.
 * Phase 6 will implement generate() with UrlFetchApp using GEMINI_API_KEY from Script Properties.
 */
var GeminiProvider = {
  name: 'gemini',
  paid: false,
  generate: function (input) {
    return { ok: false, code: 'AI_NOT_IMPLEMENTED' };
  }
};
