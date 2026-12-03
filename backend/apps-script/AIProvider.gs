/**
 * AIProvider.gs: provider selection. Phase 4A ships with AI switched off (ACTIVE_AI_PROVIDER unset = 'none').
 *
 * Contract for a provider: generate({message, context}) returns
 *   { ok: true, text, provider }  or  { ok: false, code }
 * where context is the last CONFIG.CONTEXT_MESSAGES messages [{role, message}], oldest first.
 *
 * Policy: exactly one provider is active. There is NO automatic fallback to another provider, and paid
 * providers (OpenAI, Claude) stay blocked unless ALLOW_PAID_PROVIDERS is explicitly set to 'true'.
 */
var AIProvider = {
  // Looked up lazily: Apps Script loads files in project order, so top-level references to other files can be undefined.
  registry: function () {
    return { gemini: GeminiProvider, openai: OpenAIProvider, claude: ClaudeProvider };
  },

  generate: function (input) {
    var name = getProp_('ACTIVE_AI_PROVIDER').toLowerCase();
    if (!name || name === 'none') return { ok: false, code: 'AI_DISABLED' };
    var provider = AIProvider.registry()[name];
    if (!provider) return { ok: false, code: 'AI_UNKNOWN_PROVIDER' };
    if (provider.paid && getProp_('ALLOW_PAID_PROVIDERS') !== 'true') return { ok: false, code: 'AI_PAID_PROVIDER_BLOCKED' };
    try {
      var out = provider.generate(input);
      if (!out || out.ok !== true) return { ok: false, code: (out && out.code) || 'AI_ERROR' };
      if (typeof out.text !== 'string' || !out.text.trim()) return { ok: false, code: 'AI_BAD_RESPONSE' };
      return { ok: true, text: out.text, provider: name };
    } catch (err) {
      return { ok: false, code: (err && err.code) || 'AI_ERROR' };
    }
  }
};
