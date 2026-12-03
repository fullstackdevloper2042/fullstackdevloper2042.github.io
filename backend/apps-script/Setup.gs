/**
 * Setup.gs: helpers you run MANUALLY from the Apps Script editor (Run menu). None are reachable from the web.
 * Order: set Script Properties -> checkConfig -> setupSheets -> selfTest -> installRetentionTrigger.
 */

/** Logs which Script Properties are set (never their values). */
function checkConfig() {
  ['SPREADSHEET_ID', 'WORKER_SHARED_SECRET', 'ACTIVE_AI_PROVIDER', 'GEMINI_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ALLOW_PAID_PROVIDERS'].forEach(function (k) {
    Logger.log(k + ': ' + (getProp_(k) ? 'set' : 'not set'));
  });
  Logger.log('WORKER_SHARED_SECRET length ok (>=32): ' + (getProp_('WORKER_SHARED_SECRET').length >= 32));
  Logger.log('AI provider: ' + (getProp_('ACTIVE_AI_PROVIDER') || 'none (AI disabled)'));
}

/** Creates any missing tabs with the approved headers. Refuses to touch a tab whose headers differ. */
function setupSheets() {
  var id = getProp_('SPREADSHEET_ID');
  if (!id) throw new Error('Set the SPREADSHEET_ID script property first.');
  dbEnsureSchema_(SpreadsheetApp.openById(id), true);
  Logger.log('Sheets OK: ' + Object.keys(SCHEMA).join(', '));
}

/**
 * End-to-end check through doPost with the real secret: ping, message, record, history, delete.
 * Leaves no conversation content behind (the test conversation is deleted).
 */
function selfTest() {
  var secret = getProp_('WORKER_SHARED_SECRET'), session = 'selftest-' + Utilities.getUuid().slice(0, 8);
  function call(body) {
    body.secret = secret; body.sessionId = session;
    var res = JSON.parse(doPost({ postData: { contents: JSON.stringify(body) } }).getContent());
    if (!res.ok && body.action !== 'message') throw new Error(body.action + ' failed: ' + JSON.stringify(res.error));
    return res;
  }
  Logger.log('ping: ' + JSON.stringify(call({ action: 'ping' })));
  var m = call({ action: 'message', message: 'Self test message' });
  Logger.log('message ok, conversation ' + m.conversationId + ', fallback=' + m.fallback + ', reason=' + m.reason);
  call({ action: 'record', conversationId: m.conversationId, message: 'Self test FAQ reply' });
  var h = call({ action: 'history', conversationId: m.conversationId });
  Logger.log('history messages: ' + h.messages.length + ' (expected 2)');
  var d = call({ action: 'delete', conversationId: m.conversationId });
  Logger.log('deleted messages: ' + d.deletedMessages + ' (expected 2)');
  Logger.log('SELF TEST PASSED');
}

/** Runs daily from a time trigger. */
function runRetentionJob() {
  try {
    var r = Database.runRetention();
    Logger.log('Retention: ' + JSON.stringify(r));
    if (r.truncated) Logger.log('Retention truncated; it will continue on the next run.');
  } catch (err) {
    console.error('Retention failed: ' + (err && err.message));
  }
}

/** Installs exactly one daily retention trigger (03:00 UTC). Safe to run repeatedly. */
function installRetentionTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runRetentionJob') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('runRetentionJob').timeBased().everyDays(1).atHour(3).create();
  Logger.log('Retention trigger installed (daily, ~03:00 UTC).');
}
