/**
 * Database.gs: Google Sheets persistence. The spreadsheet is opened by ID from Script Properties only.
 *
 * Rules (see docs/SETUP.md):
 *  - every write runs inside LockService.getScriptLock(); the lock is never held across an AI call
 *  - rows are appended in one batched setValues; lookups use TextFinder on one column (no full-sheet reads)
 *  - timestamps are ISO-8601 UTC text, cells are formatted as plain text so Sheets cannot convert them
 *  - text that could be read as a formula is quote-prefixed (toSheetText_)
 *  - missing tabs are created; a tab whose header row differs from the schema is refused, never rewritten
 * KEEP SCHEMA / RETENTION_DAYS IN SYNC with backend/schema.json (tests/backend.test.js enforces it).
 */
var SCHEMA = {
  Conversations: { headers: ['conversation_id', 'session_id', 'started_at', 'last_activity', 'status', 'source'], numeric: [], timeCol: 4 },
  Messages: { headers: ['message_id', 'conversation_id', 'role', 'message', 'provider', 'timestamp'], numeric: [], timeCol: 6 },
  Analytics: { headers: ['date', 'total_messages', 'ai_requests', 'faq_requests', 'errors'], numeric: [2, 3, 4, 5], timeCol: 1, dateOnly: true },
  Feedback: { headers: ['feedback_id', 'conversation_id', 'rating', 'comment', 'timestamp'], numeric: [3], timeCol: 5 }
};
var RETENTION_DAYS = { Messages: 90, Conversations: 90, Feedback: 180, Analytics: 365 };
var SCHEMA_CACHE_KEY = 'schema_ok_v1';

var _ss = null; // per-execution memo (Apps Script re-initialises globals on every execution)

// ---------- plumbing ----------

/** Turns unexpected Sheets errors into a clean, fallback-able ApiError without leaking details to callers. */
function dbGuard_(fn) {
  try { return fn(); } catch (err) {
    if (err instanceof ApiError) throw err;
    console.error('Sheets error: ' + (err && err.message));
    throw new ApiError('SHEETS_UNAVAILABLE', 'Storage is temporarily unavailable.', true);
  }
}

function dbWithLock_(fn) {
  var lock = LockService.getScriptLock();
  try { lock.waitLock(CONFIG.LOCK_WAIT_MS); } catch (err) { throw new ApiError('LOCK_TIMEOUT', 'Server busy, please retry.', true); }
  try { return fn(); } finally { try { lock.releaseLock(); } catch (e) { /* already released */ } }
}

function dbOpen_() {
  if (_ss) return _ss;
  var id = getProp_('SPREADSHEET_ID');
  if (!id) throw new ApiError('NOT_CONFIGURED', 'Service is not configured.', true);
  var ss = SpreadsheetApp.openById(id);
  dbEnsureSchema_(ss, false);
  _ss = ss;
  return ss;
}

function dbEnsureSchema_(ss, force) {
  var cache = CacheService.getScriptCache();
  if (!force && cache.get(SCHEMA_CACHE_KEY)) return;
  Object.keys(SCHEMA).forEach(function (name) {
    var def = SCHEMA[name];
    var sheet = ss.getSheetByName(name);
    if (!sheet) {
      sheet = ss.insertSheet(name);
      sheet.getRange(1, 1, 1, def.headers.length).setValues([def.headers]);
      sheet.setFrozenRows(1);
      return;
    }
    var row1 = sheet.getRange(1, 1, 1, def.headers.length).getValues()[0];
    var blank = row1.every(function (c) { return c === '' || c == null; });
    if (blank) { sheet.getRange(1, 1, 1, def.headers.length).setValues([def.headers]); return; }
    for (var i = 0; i < def.headers.length; i++) {
      if (String(row1[i]) !== def.headers[i]) throw new ApiError('SCHEMA_MISMATCH', 'Storage schema mismatch.', true);
    }
  });
  cache.put(SCHEMA_CACHE_KEY, '1', 3600);
}

function dbSheet_(name) {
  var ss = dbOpen_();
  var sheet = ss.getSheetByName(name);
  if (!sheet) { dbEnsureSchema_(ss, true); sheet = ss.getSheetByName(name); }
  if (!sheet) throw new ApiError('SHEETS_UNAVAILABLE', 'Storage is temporarily unavailable.', true);
  return sheet;
}

/** One batched write: grow the grid if needed, set column formats, then setValues. */
function dbAppend_(name, rows) {
  if (!rows.length) return;
  var def = SCHEMA[name], sheet = dbSheet_(name), n = def.headers.length;
  var start = Math.max(sheet.getLastRow(), 1) + 1;
  var need = start + rows.length - 1, max = sheet.getMaxRows();
  if (need > max) sheet.insertRowsAfter(max, Math.max(need - max, 500));
  var range = sheet.getRange(start, 1, rows.length, n);
  var fmt = [];
  for (var r = 0; r < rows.length; r++) {
    var line = [];
    for (var c = 1; c <= n; c++) line.push(def.numeric.indexOf(c) === -1 ? '@' : '0');
    fmt.push(line);
  }
  range.setNumberFormats(fmt);
  range.setValues(rows);
}

/** Row numbers (ascending) whose given column equals value exactly. Searches one column only. */
function dbFindRows_(sheet, col, value) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var found = sheet.getRange(2, col, last - 1, 1).createTextFinder(value).matchCase(true).matchEntireCell(true).findAll();
  return found.map(function (r) { return r.getRow(); }).sort(function (a, b) { return a - b; });
}

/** Group ascending row numbers into contiguous runs so reads/deletes are batched. */
function dbRuns_(rows) {
  var runs = [];
  rows.forEach(function (r) {
    var last = runs[runs.length - 1];
    if (last && r === last.start + last.count) last.count++; else runs.push({ start: r, count: 1 });
  });
  return runs;
}

function dbReadRows_(name, rows) {
  var sheet = dbSheet_(name), n = SCHEMA[name].headers.length, out = [];
  dbRuns_(rows).forEach(function (run) {
    var vals = sheet.getRange(run.start, 1, run.count, n).getValues();
    vals.forEach(function (v, i) { out.push({ row: run.start + i, v: v }); });
  });
  return out;
}

function dbDeleteRows_(name, rows) {
  var sheet = dbSheet_(name);
  dbRuns_(rows).reverse().forEach(function (run) { sheet.deleteRows(run.start, run.count); }); // bottom-up keeps row numbers valid
}

// Sheets returns real Date objects when a cell was auto-converted; accept them as well as ISO text.
function dbTs_(v) { return Object.prototype.toString.call(v) === '[object Date]' ? v.toISOString() : String(v == null ? '' : v); }

function dbConv_(entry) {
  var v = entry.v;
  return { row: entry.row, id: String(v[0]), sessionId: String(v[1]), startedAt: dbTs_(v[2]), lastActivity: dbTs_(v[3]), status: String(v[4]) };
}

function dbMsg_(v) {
  return { role: String(v[2]), message: fromSheetText_(v[3]), provider: String(v[4]), timestamp: dbTs_(v[5]) };
}

/** The conversation, only if it belongs to sessionId. Missing and foreign conversations are indistinguishable. */
function dbOwnedConversation_(conversationId, sessionId) {
  var rows = dbFindRows_(dbSheet_('Conversations'), 1, conversationId);
  if (!rows.length) return null;
  var conv = dbConv_(dbReadRows_('Conversations', [rows[0]])[0]);
  return conv.sessionId === sessionId ? conv : null;
}

function dbTouch_(conv, now) {
  dbSheet_('Conversations').getRange(conv.row, 4).setValue(now);
}

/** Analytics must never block a chat: failures are logged and swallowed. */
function dbBump_(delta) {
  try {
    var sheet = dbSheet_('Analytics'), day = nowIso_().slice(0, 10);
    var rows = dbFindRows_(sheet, 1, day);
    var keys = ['total_messages', 'ai_requests', 'faq_requests', 'errors'];
    if (rows.length) {
      var range = sheet.getRange(rows[0], 2, 1, 4), cur = range.getValues()[0];
      range.setValues([keys.map(function (k, i) { return (Number(cur[i]) || 0) + (delta[k] || 0); })]);
    } else {
      dbAppend_('Analytics', [[day].concat(keys.map(function (k) { return delta[k] || 0; }))]);
    }
  } catch (err) {
    console.error('Analytics update failed: ' + (err && err.message));
  }
}

function dbId_(prefix) { return prefix + '_' + Utilities.getUuid(); }

function dbLastMessages_(msgRows, limit) {
  var take = msgRows.slice(Math.max(0, msgRows.length - limit));
  return dbReadRows_('Messages', take).map(function (e) { return dbMsg_(e.v); });
}

/** Erase one conversation's content. Caller holds the lock. Feedback is kept anonymously (comment blanked, rating kept). */
function dbErase_(conv, now) {
  var msgs = dbSheet_('Messages');
  var rows = dbFindRows_(msgs, 2, conv.id);
  if (rows.length) dbDeleteRows_('Messages', rows);
  var fb = dbSheet_('Feedback');
  dbFindRows_(fb, 2, conv.id).forEach(function (r) { fb.getRange(r, 4).setValue(''); });
  // Tombstone: keep only id + timestamps + status until retention removes it; the session id is blanked so the row can
  // no longer be linked to a visitor (the browser discards that id too).
  var convSheet = dbSheet_('Conversations');
  convSheet.getRange(conv.row, 2, 1, 4).setValues([['', conv.startedAt, now, 'deleted']]);
  return rows.length;
}

// ---------- public API ----------

var Database = {
  /** Verifies the spreadsheet is reachable and the schema is intact. */
  ping: function () {
    return dbGuard_(function () { dbOpen_(); dbSheet_('Messages'); return { sheets: 'ok' }; });
  },

  /**
   * Saves a visitor message (creating the conversation when conversationId is empty).
   * Returns the new/validated conversationId and the last CONTEXT_MESSAGES messages that preceded it.
   */
  recordUserMessage: function (p) {
    return dbGuard_(function () {
      return dbWithLock_(function () {
        var now = nowIso_(), conv = null, context = [], id = p.conversationId;
        if (id) {
          conv = dbOwnedConversation_(id, p.sessionId);
          if (!conv) throw new ApiError('NOT_FOUND', 'Conversation not found.');
          if (conv.status !== 'active') throw new ApiError('CONVERSATION_CLOSED', 'Conversation is closed.');
          var msgRows = dbFindRows_(dbSheet_('Messages'), 2, id);
          if (msgRows.length >= CONFIG.MAX_MESSAGES_PER_CONVERSATION) throw new ApiError('CONVERSATION_FULL', 'Conversation limit reached. Please start a new one.');
          context = dbLastMessages_(msgRows, CONFIG.CONTEXT_MESSAGES);
        } else {
          id = dbId_('conv');
          dbAppend_('Conversations', [[id, p.sessionId, now, now, 'active', CONFIG.SOURCE]]);
        }
        dbAppend_('Messages', [[dbId_('msg'), id, 'user', toSheetText_(p.message), 'none', now]]);
        if (conv) dbTouch_(conv, now);
        dbBump_({ total_messages: 1 });
        return { conversationId: id, context: context };
      });
    });
  },

  /** Saves an assistant reply. counter is 'ai_requests' or 'faq_requests'. */
  recordAssistantMessage: function (p) {
    return dbGuard_(function () {
      return dbWithLock_(function () {
        var now = nowIso_();
        var conv = dbOwnedConversation_(p.conversationId, p.sessionId);
        if (!conv) throw new ApiError('NOT_FOUND', 'Conversation not found.');
        if (conv.status !== 'active') throw new ApiError('CONVERSATION_CLOSED', 'Conversation is closed.');
        dbAppend_('Messages', [[dbId_('msg'), conv.id, 'assistant', toSheetText_(p.message), p.provider, now]]);
        dbTouch_(conv, now);
        var delta = {}; delta[p.counter] = 1;
        dbBump_(delta);
        return { saved: true };
      });
    });
  },

  /** History for a visitor: the given conversation, or their most recent active one. Lenient: unknown means empty. */
  getHistory: function (p) {
    return dbGuard_(function () {
      var conv = null;
      if (p.conversationId) {
        conv = dbOwnedConversation_(p.conversationId, p.sessionId);
      } else {
        var rows = dbFindRows_(dbSheet_('Conversations'), 2, p.sessionId);
        var recent = dbReadRows_('Conversations', rows.slice(-10)).map(dbConv_).filter(function (c) { return c.status === 'active'; });
        recent.sort(function (a, b) { return a.lastActivity < b.lastActivity ? -1 : a.lastActivity > b.lastActivity ? 1 : a.row - b.row; });
        conv = recent.length ? recent[recent.length - 1] : null;
      }
      if (!conv || conv.status !== 'active') return { conversationId: null, messages: [] };
      var msgRows = dbFindRows_(dbSheet_('Messages'), 2, conv.id);
      return { conversationId: conv.id, messages: dbLastMessages_(msgRows, p.limit || CONFIG.HISTORY_MESSAGES) };
    });
  },

  /** Hides the conversation from history (status=cleared). Content stays until retention or Delete. */
  clearConversation: function (p) {
    return dbGuard_(function () {
      return dbWithLock_(function () {
        var conv = dbOwnedConversation_(p.conversationId, p.sessionId);
        if (!conv) return { done: false };
        if (conv.status === 'active') dbSheet_('Conversations').getRange(conv.row, 4, 1, 2).setValues([[nowIso_(), 'cleared']]);
        return { done: true };
      });
    });
  },

  /** Erases one conversation (or every conversation of the session when conversationId is empty). */
  deleteConversation: function (p) {
    return dbGuard_(function () {
      return dbWithLock_(function () {
        var now = nowIso_(), deleted = 0, done = 0;
        if (p.conversationId) {
          var conv = dbOwnedConversation_(p.conversationId, p.sessionId);
          if (!conv) return { done: false, deletedMessages: 0 };
          if (conv.status !== 'deleted') deleted += dbErase_(conv, now);
          return { done: true, deletedMessages: deleted };
        }
        var convRows = dbFindRows_(dbSheet_('Conversations'), 2, p.sessionId);
        dbReadRows_('Conversations', convRows).map(dbConv_).forEach(function (c) {
          if (c.status === 'deleted') return;
          // erasing deletes Messages rows only, so Conversations row numbers stay valid
          deleted += dbErase_(c, now); done++;
        });
        return { done: true, deletedMessages: deleted, deletedConversations: done };
      });
    });
  },

  addFeedback: function (p) {
    return dbGuard_(function () {
      return dbWithLock_(function () {
        var conv = dbOwnedConversation_(p.conversationId, p.sessionId);
        if (!conv || conv.status === 'deleted') throw new ApiError('NOT_FOUND', 'Conversation not found.');
        dbAppend_('Feedback', [[dbId_('fb'), conv.id, p.rating, toSheetText_(p.comment), nowIso_()]]);
        return { saved: true };
      });
    });
  },

  bumpAnalytics: function (delta) {
    return dbGuard_(function () { return dbWithLock_(function () { dbBump_(delta); return { saved: true }; }); });
  },

  /**
   * Retention policy (backend/schema.json): drops rows older than RETENTION_DAYS, reading one timestamp
   * column per sheet. maxDeleteCalls bounds work per run; call again if truncated.
   */
  runRetention: function (maxDeleteCalls) {
    return dbGuard_(function () {
      return dbWithLock_(function () {
        var budget = maxDeleteCalls || 100, now = Clock.now(), result = { deleted: {}, truncated: false };
        Object.keys(RETENTION_DAYS).forEach(function (name) {
          var def = SCHEMA[name], sheet = dbSheet_(name), last = sheet.getLastRow();
          result.deleted[name] = 0;
          if (last < 2) return;
          var cutoffMs = now.getTime() - RETENTION_DAYS[name] * 86400000;
          var cutoff = def.dateOnly ? new Date(cutoffMs).toISOString().slice(0, 10) : new Date(cutoffMs).toISOString();
          var col = sheet.getRange(2, def.timeCol, last - 1, 1).getValues();
          var old = [];
          col.forEach(function (c, i) {
            var ts = dbTs_(c[0]);
            if (def.dateOnly) ts = ts.slice(0, 10);
            if (ts && ts < cutoff) old.push(i + 2);
          });
          var runs = dbRuns_(old).reverse();
          for (var k = 0; k < runs.length; k++) {
            if (budget <= 0) { result.truncated = true; break; }
            sheet.deleteRows(runs[k].start, runs[k].count);
            result.deleted[name] += runs[k].count;
            budget--;
          }
        });
        return result;
      });
    });
  }
};
