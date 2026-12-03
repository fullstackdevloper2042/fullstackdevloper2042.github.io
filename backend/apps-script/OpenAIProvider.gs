/**
 * OpenAIProvider.gs: optional FUTURE adapter (paid). Inert placeholder. Blocked by AIProvider unless
 * ALLOW_PAID_PROVIDERS === 'true', which must only be set after explicit approval.
 */
var OpenAIProvider = {
  name: 'openai',
  paid: true,
  generate: function (input) {
    return { ok: false, code: 'AI_NOT_IMPLEMENTED' };
  }
};
