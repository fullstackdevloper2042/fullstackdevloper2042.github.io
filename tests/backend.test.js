// Run: node tests/backend.test.js   (Apps Script backend, against an in-memory Sheets/Lock/Cache mock)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createEnv, GS_DIR, FILES } = require('./gas-mock.js');

const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'backend', 'schema.json'), 'utf8'));
const S1 = 'session-aaaaaaaa', S2 = 'session-bbbbbbbb';
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.log('FAIL', name, '\n  ', (e.stack || e.message).split('\n').slice(0, 3).join('\n   ')); } };
const msg = (env, session, text, conv) => env.post({ action: 'message', sessionId: session, message: text, conversationId: conv });
const withProvider = (env, fn, name = 'gemini') => {
  env.st.props.ACTIVE_AI_PROVIDER = name;
  env.st.aiCalls = [];
  env.ctx.__fn = (input) => { env.st.aiCalls.push(JSON.parse(JSON.stringify(input))); return fn(input); };
  env.run("AIProvider.registry = function(){ return { gemini: { paid:false, generate: __fn }, openai: { paid:true, generate: __fn }, claude: { paid:true, generate: __fn } }; };");
};
const count = (env, name) => Math.max(env.sheet(name).getLastRow() - 1, 0);

// ---------- schema parity ----------
t('SCHEMA in Database.gs equals backend/schema.json (headers + retention)', () => {
  const env = createEnv();
  const gs = JSON.parse(JSON.stringify(env.run('SCHEMA')));
  Object.keys(schema.sheets).forEach(n => assert.deepStrictEqual(gs[n].headers, schema.sheets[n], n));
  assert.deepStrictEqual(Object.keys(gs).sort(), Object.keys(schema.sheets).sort());
  assert.deepStrictEqual(JSON.parse(JSON.stringify(env.run('RETENTION_DAYS'))), schema.retentionDays);
});
t('CONFIG limits equal backend/schema.json (500 chars, 6 context, 300 comment, 2000 stored)', () => {
  const c = JSON.parse(JSON.stringify(createEnv().run('CONFIG')));
  assert.strictEqual(c.MAX_MESSAGE_CHARS, schema.limits.messageChars);
  assert.strictEqual(c.CONTEXT_MESSAGES, schema.limits.contextMessages);
  assert.strictEqual(c.MAX_COMMENT_CHARS, schema.limits.feedbackCommentChars);
  assert.strictEqual(c.MAX_STORED_CHARS, schema.limits.storedMessageChars);
});
t('approved retention periods: 90 / 90 / 180 / 365 days', () => {
  assert.deepStrictEqual(schema.retentionDays, { Messages: 90, Conversations: 90, Feedback: 180, Analytics: 365 });
});

// ---------- authentication ----------
t('missing / wrong / empty secret is rejected and touches no sheet', () => {
  const env = createEnv();
  let r = env.post({ action: 'ping' }, { raw: JSON.stringify({ action: 'ping' }) });
  assert.strictEqual(r.error.code, 'UNAUTHORIZED');
  r = env.post({ action: 'ping' }, { raw: JSON.stringify({ secret: 'wrong'.repeat(10), action: 'ping' }) });
  assert.strictEqual(r.error.code, 'UNAUTHORIZED');
  r = env.post({ action: 'ping' }, { raw: JSON.stringify({ secret: '', action: 'ping' }) });
  assert.strictEqual(r.error.code, 'UNAUTHORIZED');
  r = env.post({ action: 'ping' }, { raw: JSON.stringify({ secret: ['x'], action: 'ping' }) });
  assert.strictEqual(r.error.code, 'UNAUTHORIZED');
  assert.strictEqual(env.ss.sheets.length, 0, 'spreadsheet must not even be opened/created');
  assert.strictEqual(r.ok, false); assert.strictEqual(r.fallback, false);
});
t('secret that is a prefix of the real one is rejected (constant-time compare)', () => {
  const env = createEnv();
  const real = env.st.props.WORKER_SHARED_SECRET;
  assert.strictEqual(env.post({ action: 'ping' }, { raw: JSON.stringify({ secret: real.slice(0, -1), action: 'ping' }) }).error.code, 'UNAUTHORIZED');
  assert.strictEqual(env.post({ action: 'ping' }, { raw: JSON.stringify({ secret: real + 'x', action: 'ping' }) }).error.code, 'UNAUTHORIZED');
  assert.strictEqual(env.run("secureEquals_('abc','abc')"), true);
  assert.strictEqual(env.run("secureEquals_('abc','abd')"), false);
});
t('unset or short WORKER_SHARED_SECRET fails closed (even if caller sends the same short value)', () => {
  let env = createEnv({ props: { WORKER_SHARED_SECRET: '' } });
  assert.strictEqual(env.post({ action: 'ping' }, { raw: JSON.stringify({ secret: '', action: 'ping' }) }).error.code, 'NOT_CONFIGURED');
  env = createEnv({ props: { WORKER_SHARED_SECRET: 'short' } });
  assert.strictEqual(env.post({ action: 'ping' }, { raw: JSON.stringify({ secret: 'short', action: 'ping' }) }).error.code, 'NOT_CONFIGURED');
});
t('doGet exposes nothing', () => {
  const env = createEnv();
  const r = JSON.parse(env.ctx.doGet().getContent());
  assert.strictEqual(r.ok, false); assert.strictEqual(r.error.code, 'METHOD_NOT_ALLOWED');
});

// ---------- validation ----------
t('bad payloads are rejected cleanly', () => {
  const env = createEnv();
  const code = raw => env.post({}, { raw }).error.code;
  assert.strictEqual(code(''), 'BAD_REQUEST');
  assert.strictEqual(code('not json'), 'BAD_REQUEST');
  assert.strictEqual(code('[1,2]'), 'BAD_REQUEST');
  assert.strictEqual(code('null'), 'BAD_REQUEST');
  assert.strictEqual(code('"x"'), 'BAD_REQUEST');
  assert.strictEqual(code(JSON.stringify({ secret: env.st.props.WORKER_SHARED_SECRET, pad: 'x'.repeat(9000) })), 'PAYLOAD_TOO_LARGE');
  assert.strictEqual(env.ctx.doPost({}).getContent().includes('BAD_REQUEST'), true);
  assert.strictEqual(env.ctx.doPost(undefined).getContent().includes('BAD_REQUEST'), true);
});
t('oversize check counts bytes, not characters', () => {
  const env = createEnv();
  const raw = JSON.stringify({ secret: env.st.props.WORKER_SHARED_SECRET, pad: '€'.repeat(3000) }); // 3000 chars, 9000 bytes
  assert.ok(raw.length < 8192);
  assert.strictEqual(env.post({}, { raw }).error.code, 'PAYLOAD_TOO_LARGE');
});
t('unknown / inherited / non-string actions rejected', () => {
  const env = createEnv();
  ['nope', 'constructor', '__proto__', 'toString', '', null, 5, ['ping']].forEach(a => assert.strictEqual(env.post({ action: a, sessionId: S1 }).error.code, 'BAD_REQUEST', String(a)));
});
t('ids validated (sessionId / conversationId)', () => {
  const env = createEnv();
  ['', 'short', 'has space!!', 'x'.repeat(65), '../../etc', 12345678, {}, null].forEach(id => {
    const r = env.post({ action: 'message', sessionId: id, message: 'hi' });
    assert.strictEqual(r.error.code, 'BAD_REQUEST', JSON.stringify(id));
  });
  assert.strictEqual(msg(env, S1, 'hi', 'bad id').error.code, 'BAD_REQUEST');
  assert.strictEqual(env.ss.sheets.length, 0, 'invalid requests never reach the spreadsheet');
});
t('message rules: empty, whitespace, non-string, 500 ok, 501 rejected, control chars stripped', () => {
  const env = createEnv();
  ['', '   ', '\u0000\u0007', 42, null, {}, ['a']].forEach(m => assert.strictEqual(msg(env, S1, m).error.code, 'BAD_REQUEST', JSON.stringify(m)));
  assert.strictEqual(msg(env, S1, 'a'.repeat(501)).error.code, 'MESSAGE_TOO_LONG');
  assert.strictEqual(msg(env, S1, 'a'.repeat(500)).ok, true);
  const r = msg(env, S1, '  he\u0000llo\u0007 world  ');
  assert.strictEqual(r.ok, true);
  const last = env.rows('Messages').pop();
  assert.strictEqual(last[3], 'hello world');
});
t('multi-line and unicode (Hinglish/Devanagari) messages round-trip', () => {
  const env = createEnv();
  const text = 'kitne saal ka anubhav?\nअनुभव कितना है?';
  const r = msg(env, S1, text);
  const h = env.post({ action: 'history', sessionId: S1, conversationId: r.conversationId });
  assert.strictEqual(h.messages[0].message, text);
});

// ---------- persistence ----------
t('first message creates conversation, message and analytics with exact schema', () => {
  const env = createEnv();
  const r = msg(env, S1, 'Hello there');
  assert.strictEqual(r.ok, true);
  assert.ok(/^conv_[0-9a-f-]{36}$/.test(r.conversationId));
  assert.strictEqual(r.fallback, true); assert.strictEqual(r.reason, 'ai_disabled');
  Object.keys(schema.sheets).forEach(n => assert.deepStrictEqual(env.sheet(n).data[0].slice(0, schema.sheets[n].length), schema.sheets[n], n + ' headers'));
  const c = env.rows('Conversations');
  assert.strictEqual(c.length, 1);
  assert.deepStrictEqual([c[0][0], c[0][1], c[0][4], c[0][5]], [r.conversationId, S1, 'active', 'web']);
  assert.ok(ISO.test(c[0][2]) && c[0][2] === c[0][3]);
  const m = env.rows('Messages');
  assert.strictEqual(m.length, 1);
  assert.ok(/^msg_/.test(m[0][0]));
  assert.deepStrictEqual([m[0][1], m[0][2], m[0][3], m[0][4]], [r.conversationId, 'user', 'Hello there', 'none']);
  assert.ok(ISO.test(m[0][5]));
  assert.deepStrictEqual(env.rows('Analytics')[0].slice(0, 5), ['2026-12-04', 1, 0, 0, 0]);
});
t('timestamps stay ISO text (Sheets would convert them to Dates without the plain-text format)', () => {
  const env = createEnv();
  const r = msg(env, S1, 'x1');
  env.advance(5000); msg(env, S1, 'x2', r.conversationId);
  env.rows('Conversations').forEach(row => [2, 3].forEach(i => assert.ok(typeof row[i] === 'string' && ISO.test(row[i]), 'Conversations ' + i + ' ' + String(row[i]))));
  env.rows('Messages').forEach(row => assert.ok(typeof row[5] === 'string' && ISO.test(row[5]), 'Messages ts ' + String(row[5])));
  assert.strictEqual(typeof env.rows('Analytics')[0][0], 'string');
  assert.ok(env.sheet('Messages').fmt[1].every(f => f === '@'));
});
t('second message reuses the conversation and updates last_activity only', () => {
  const env = createEnv();
  const a = msg(env, S1, 'one');
  env.advance(60000);
  const b = msg(env, S1, 'two', a.conversationId);
  assert.strictEqual(b.conversationId, a.conversationId);
  assert.strictEqual(count(env, 'Conversations'), 1);
  const c = env.rows('Conversations')[0];
  assert.strictEqual(c[2], '2026-12-04T10:00:00.000Z'); assert.strictEqual(c[3], '2026-12-04T10:01:00.000Z');
  assert.strictEqual(count(env, 'Messages'), 2);
  assert.deepStrictEqual(env.rows('Analytics')[0].slice(1, 5), [2, 0, 0, 0]);
});
t('omitting conversationId always starts a new conversation', () => {
  const env = createEnv();
  const a = msg(env, S1, 'one'), b = msg(env, S1, 'two');
  assert.notStrictEqual(a.conversationId, b.conversationId);
  assert.strictEqual(count(env, 'Conversations'), 2);
});
t('AI reply is stored with provider and counted (mock provider)', () => {
  const env = createEnv();
  withProvider(env, () => ({ ok: true, text: '  Ankit has 6+ years.  ' }));
  const r = msg(env, S1, 'years?');
  assert.strictEqual(r.fallback, false); assert.strictEqual(r.reply, 'Ankit has 6+ years.'); assert.strictEqual(r.provider, 'gemini'); assert.strictEqual(r.persisted, true);
  const m = env.rows('Messages');
  assert.deepStrictEqual(m.map(x => [x[2], x[3], x[4]]), [['user', 'years?', 'none'], ['assistant', 'Ankit has 6+ years.', 'gemini']]);
  assert.deepStrictEqual(env.rows('Analytics')[0].slice(1, 5), [1, 1, 0, 0]);
});
t('FAQ reply recorded by the browser: provider forced to faq, counted as faq_requests', () => {
  const env = createEnv();
  const r = msg(env, S1, 'hello');
  const rec = env.post({ action: 'record', sessionId: S1, conversationId: r.conversationId, message: 'Hello!', provider: 'gemini', role: 'user' });
  assert.strictEqual(rec.ok, true);
  const m = env.rows('Messages');
  assert.deepStrictEqual([m[1][2], m[1][4]], ['assistant', 'faq'], 'client cannot choose provider or role');
  assert.deepStrictEqual(env.rows('Analytics')[0].slice(1, 5), [1, 0, 1, 0]);
});
t('record: other session / unknown conversation / closed conversation rejected; stored text capped at 2000', () => {
  const env = createEnv();
  const r = msg(env, S1, 'hello');
  assert.strictEqual(env.post({ action: 'record', sessionId: S2, conversationId: r.conversationId, message: 'x' }).error.code, 'NOT_FOUND');
  assert.strictEqual(env.post({ action: 'record', sessionId: S1, conversationId: 'conv_does-not-exist', message: 'x' }).error.code, 'NOT_FOUND');
  assert.strictEqual(env.post({ action: 'record', sessionId: S1, conversationId: r.conversationId, message: 'x'.repeat(2001) }).error.code, 'MESSAGE_TOO_LONG');
  assert.strictEqual(env.post({ action: 'record', sessionId: S1, conversationId: r.conversationId, message: 'x'.repeat(2000) }).ok, true);
  env.post({ action: 'clear', sessionId: S1, conversationId: r.conversationId });
  assert.strictEqual(env.post({ action: 'record', sessionId: S1, conversationId: r.conversationId, message: 'late' }).error.code, 'CONVERSATION_CLOSED');
  assert.strictEqual(count(env, 'Messages'), 2);
});
t('AI reply is capped at 2000 stored characters', () => {
  const env = createEnv();
  withProvider(env, () => ({ ok: true, text: 'z'.repeat(5000) }));
  const r = msg(env, S1, 'long');
  assert.strictEqual(r.reply.length, 2000);
  assert.strictEqual(env.rows('Messages')[1][3].length, 2000);
});

// ---------- history & ownership ----------
t('history by conversation id returns ordered messages with role/provider/timestamp', () => {
  const env = createEnv();
  withProvider(env, i => ({ ok: true, text: 'echo: ' + i.message }));
  const a = msg(env, S1, 'first'); env.advance(1000); msg(env, S1, 'second', a.conversationId);
  const h = env.post({ action: 'history', sessionId: S1, conversationId: a.conversationId });
  assert.deepStrictEqual(h.messages.map(m => [m.role, m.message, m.provider]), [['user', 'first', 'none'], ['assistant', 'echo: first', 'gemini'], ['user', 'second', 'none'], ['assistant', 'echo: second', 'gemini']]);
  assert.ok(h.messages.every(m => ISO.test(m.timestamp)));
  assert.strictEqual(h.conversationId, a.conversationId);
  assert.ok(!JSON.stringify(h).includes('session-aaaaaaaa'), 'history never echoes session ids');
});
t('history by session only returns the visitor\'s latest ACTIVE conversation', () => {
  const env = createEnv();
  const a = msg(env, S1, 'old chat'); env.advance(1000);
  const b = msg(env, S1, 'new chat'); env.advance(1000);
  const other = msg(env, S2, 'someone else');
  let h = env.post({ action: 'history', sessionId: S1 });
  assert.strictEqual(h.conversationId, b.conversationId);
  assert.deepStrictEqual(h.messages.map(m => m.message), ['new chat']);
  env.post({ action: 'clear', sessionId: S1, conversationId: b.conversationId });
  h = env.post({ action: 'history', sessionId: S1 });
  assert.strictEqual(h.conversationId, a.conversationId, 'falls back to the previous active conversation');
  assert.notStrictEqual(h.conversationId, other.conversationId);
  assert.strictEqual(env.post({ action: 'history', sessionId: 'session-nobody1' }).conversationId, null);
});
t('history is capped at 50 messages (most recent)', () => {
  const env = createEnv(); env.run('CONFIG.RATE.SESSION_PER_10_MIN = 100000; CONFIG.RATE.SESSION_PER_DAY = 100000');
  const r = msg(env, S1, 'm0');
  for (let i = 1; i < 60; i++) msg(env, S1, 'm' + i, r.conversationId);
  const h = env.post({ action: 'history', sessionId: S1, conversationId: r.conversationId });
  assert.strictEqual(h.messages.length, 50);
  assert.strictEqual(h.messages[49].message, 'm59'); assert.strictEqual(h.messages[0].message, 'm10');
});
t('another session cannot read, write, clear, delete or give feedback on a conversation', () => {
  const env = createEnv();
  const r = msg(env, S1, 'private question');
  const h = env.post({ action: 'history', sessionId: S2, conversationId: r.conversationId });
  assert.deepStrictEqual([h.conversationId, h.messages.length], [null, 0]);
  assert.strictEqual(msg(env, S2, 'intrude', r.conversationId).error.code, 'NOT_FOUND');
  assert.strictEqual(env.post({ action: 'clear', sessionId: S2, conversationId: r.conversationId }).done, false);
  assert.strictEqual(env.post({ action: 'delete', sessionId: S2, conversationId: r.conversationId }).done, false);
  assert.strictEqual(env.post({ action: 'feedback', sessionId: S2, conversationId: r.conversationId, rating: 1 }).error.code, 'NOT_FOUND');
  assert.strictEqual(env.rows('Conversations')[0][4], 'active');
  assert.strictEqual(count(env, 'Messages'), 1);
});

// ---------- six-message context ----------
t('AI receives exactly the last 6 prior messages, oldest first, never the current message', () => {
  const env = createEnv();
  withProvider(env, i => ({ ok: true, text: 'a:' + i.message }));
  const a = msg(env, S1, 'q1');
  for (let i = 2; i <= 6; i++) msg(env, S1, 'q' + i, a.conversationId);
  // before q6 there were 10 stored messages (q1..q5 + 5 answers)
  const call = env.st.aiCalls[5];
  assert.strictEqual(call.message, 'q6');
  assert.strictEqual(call.context.length, 6);
  assert.deepStrictEqual(call.context.map(m => m.message), ['a:q3', 'q4', 'a:q4', 'q5', 'a:q5'].length === 5 ? ['q3', 'a:q3', 'q4', 'a:q4', 'q5', 'a:q5'] : []);
  assert.ok(call.context.every(m => m.role && typeof m.message === 'string'));
  assert.strictEqual(env.st.aiCalls[0].context.length, 0, 'first message has no context');
  assert.strictEqual(env.st.aiCalls[1].context.length, 2);
  assert.strictEqual(env.st.aiCalls[2].context.length, 4);
  assert.strictEqual(env.st.aiCalls[3].context.length, 6);
});
t('context only comes from the same conversation', () => {
  const env = createEnv();
  withProvider(env, () => ({ ok: true, text: 'ok' }));
  const a = msg(env, S1, 'A1'), b = msg(env, S1, 'B1');
  msg(env, S1, 'A2', a.conversationId);
  assert.deepStrictEqual(env.st.aiCalls[2].context.map(m => m.message), ['A1', 'ok']);
  void b;
});

// ---------- clear & delete ----------
t('clear hides history, keeps content, closes the conversation, is idempotent', () => {
  const env = createEnv();
  const r = msg(env, S1, 'secret-ish');
  assert.strictEqual(env.post({ action: 'clear', sessionId: S1, conversationId: r.conversationId }).done, true);
  assert.strictEqual(env.post({ action: 'clear', sessionId: S1, conversationId: r.conversationId }).done, true);
  assert.strictEqual(env.rows('Conversations')[0][4], 'cleared');
  assert.strictEqual(count(env, 'Messages'), 1, 'content retained until retention or Delete');
  assert.deepStrictEqual(env.post({ action: 'history', sessionId: S1, conversationId: r.conversationId }).messages, []);
  assert.strictEqual(msg(env, S1, 'more', r.conversationId).error.code, 'CONVERSATION_CLOSED');
});
t('delete removes only that conversation\'s message rows (interleaved rows of others untouched)', () => {
  const env = createEnv();
  const a = msg(env, S1, 'a1'), b = msg(env, S2, 'b1');
  msg(env, S1, 'a2', a.conversationId); msg(env, S2, 'b2', b.conversationId); msg(env, S1, 'a3', a.conversationId);
  const before = env.rows('Messages').length;
  const d = env.post({ action: 'delete', sessionId: S1, conversationId: a.conversationId });
  assert.deepStrictEqual([d.ok, d.done, d.deletedMessages], [true, true, 3]);
  const left = env.rows('Messages');
  assert.strictEqual(left.length, before - 3);
  assert.deepStrictEqual(left.map(r => r[3]), ['b1', 'b2']);
  assert.ok(left.every(r => r[1] === b.conversationId));
  const conv = env.rows('Conversations').find(r => r[0] === a.conversationId);
  assert.strictEqual(conv[4], 'deleted');
  assert.deepStrictEqual(env.post({ action: 'history', sessionId: S1, conversationId: a.conversationId }).messages, []);
  assert.strictEqual(msg(env, S1, 'again', a.conversationId).error.code, 'NOT_FOUND', 'a deleted conversation is gone for its former owner too');
  assert.strictEqual(env.post({ action: 'delete', sessionId: S1, conversationId: a.conversationId }).deletedMessages, 0, 'idempotent');
  assert.strictEqual(conv[1], '', 'tombstone no longer carries the session id');
});
t('delete without conversationId erases every conversation of that session only', () => {
  const env = createEnv();
  const a = msg(env, S1, 'a1'), a2 = msg(env, S1, 'a-other'), b = msg(env, S2, 'b1');
  msg(env, S1, 'a1b', a.conversationId);
  const d = env.post({ action: 'delete', sessionId: S1 });
  assert.strictEqual(d.deletedMessages, 3);
  assert.deepStrictEqual(env.rows('Messages').map(r => r[3]), ['b1']);
  assert.ok(env.rows('Conversations').filter(r => r[4] === 'deleted').every(r => r[1] === ''), 'deleted tombstones are unlinked');
  assert.strictEqual(env.rows('Conversations').find(r => r[0] === b.conversationId)[1], S2, 'other visitors keep their rows');
  const statuses = Object.fromEntries(env.rows('Conversations').map(r => [r[0], r[4]]));
  assert.deepStrictEqual([statuses[a.conversationId], statuses[a2.conversationId], statuses[b.conversationId]], ['deleted', 'deleted', 'active']);
});
t('delete blanks feedback comments but keeps the anonymous rating', () => {
  const env = createEnv();
  const r = msg(env, S1, 'hi');
  assert.strictEqual(env.post({ action: 'feedback', sessionId: S1, conversationId: r.conversationId, rating: -1, comment: 'my phone is 555-0100' }).ok, true);
  assert.strictEqual(env.rows('Feedback')[0][3], 'my phone is 555-0100');
  env.post({ action: 'delete', sessionId: S1, conversationId: r.conversationId });
  const f = env.rows('Feedback')[0];
  assert.deepStrictEqual([f[2], f[3]], [-1, '']);
  assert.strictEqual(env.post({ action: 'feedback', sessionId: S1, conversationId: r.conversationId, rating: 1 }).error.code, 'NOT_FOUND');
});
t('PERMANENT DELETE: after delete no cell of any sheet holds the visitor text, session id or feedback comment; old id sees nothing and cannot write', () => {
  const env = createEnv();
  withProvider(env, (i) => ({ ok: true, text: 'answer-to:' + i.message }));
  const a = msg(env, S1, 'unique-user-question-9191'); msg(env, S1, 'second-unique-3737', a.conversationId);
  const c = msg(env, S1, 'cleared-conversation-5151'); env.post({ action: 'clear', sessionId: S1, conversationId: c.conversationId });
  env.post({ action: 'record', sessionId: S1, conversationId: a.conversationId, message: 'faq-unique-answer-7373' });
  env.post({ action: 'feedback', sessionId: S1, conversationId: a.conversationId, rating: -1, comment: 'call me 555-0100' });
  const other = msg(env, S2, 'other-visitor-keeps-this-6262');
  assert.strictEqual(env.post({ action: 'delete', sessionId: S1 }).done, true);
  const dump = JSON.stringify(env.ss.sheets.map(s => s.data));
  ['answer-to:unique-user-question-9191', 'answer-to:second-unique-3737', 'answer-to:cleared-conversation-5151', 'unique-user-question-9191', 'second-unique-3737', 'cleared-conversation-5151', 'faq-unique-answer-7373', 'call me 555-0100', S1].forEach(x => assert.ok(!dump.includes(x), 'still present: ' + x));
  assert.ok(dump.includes('other-visitor-keeps-this-6262') && dump.includes('answer-to:other-visitor-keeps-this-6262') && dump.includes(S2), 'other visitors untouched');
  assert.deepStrictEqual(env.post({ action: 'history', sessionId: S1 }).messages, []);
  assert.deepStrictEqual(env.post({ action: 'history', sessionId: S1, conversationId: a.conversationId }).messages, []);
  assert.strictEqual(msg(env, S1, 'resurrect', a.conversationId).error.code, 'NOT_FOUND');
  assert.strictEqual(env.post({ action: 'record', sessionId: S1, conversationId: a.conversationId, message: 'x' }).error.code, 'NOT_FOUND');
  assert.strictEqual(msg(env, S2, 'intrude on deleted', a.conversationId).error.code, 'NOT_FOUND');
  assert.strictEqual(env.rows('Feedback')[0][2], -1, 'anonymous rating kept');
  assert.strictEqual(env.rows('Feedback')[0][3], '');
  assert.strictEqual(env.post({ action: 'history', sessionId: S2 }).messages.length, 2, 'the other visitor still has question + answer');
  void other;
  // a rotated (new) id starts clean
  const fresh = msg(env, 'rotated-id-0001', 'hello again');
  assert.notStrictEqual(fresh.conversationId, a.conversationId);
});
t('conversation cap: 200 messages then CONVERSATION_FULL', () => {
  const env = createEnv(); env.run('CONFIG.RATE.SESSION_PER_10_MIN = 100000; CONFIG.RATE.SESSION_PER_DAY = 100000');
  const r = msg(env, S1, 'm0');
  for (let i = 1; i < 200; i++) assert.strictEqual(msg(env, S1, 'm' + i, r.conversationId).ok, true, 'msg ' + i);
  assert.strictEqual(msg(env, S1, 'overflow', r.conversationId).error.code, 'CONVERSATION_FULL');
  assert.strictEqual(count(env, 'Messages'), 200);
});

// ---------- feedback ----------
t('feedback: valid, rating numeric, comment capped at 300, invalid rating rejected', () => {
  const env = createEnv();
  const r = msg(env, S1, 'hi');
  const ok = (rating, comment) => env.post({ action: 'feedback', sessionId: S1, conversationId: r.conversationId, rating, comment });
  assert.strictEqual(ok(1, 'nice').ok, true);
  assert.strictEqual(ok(-1).ok, true);
  [0, 2, '1', null, undefined, 1.5].forEach(x => assert.strictEqual(ok(x).error.code, 'BAD_REQUEST', String(x)));
  assert.strictEqual(ok(1, 'c'.repeat(301)).error.code, 'BAD_REQUEST');
  assert.strictEqual(ok(1, 'c'.repeat(300)).ok, true);
  const f = env.rows('Feedback');
  assert.strictEqual(f.length, 3);
  assert.deepStrictEqual([f[0][2], f[0][3], typeof f[0][2]], [1, 'nice', 'number']);
  assert.ok(/^fb_/.test(f[0][0]) && f[0][1] === r.conversationId && ISO.test(f[0][4]));
});

// ---------- formula injection ----------
t('formula-like text is stored inert and round-trips unchanged', () => {
  const env = createEnv();
  const cases = ['=HYPERLINK("http://evil","x")', '+1+1', '-2+3', '@SUM(A1)', "'=already quoted", '\t=tab', 'normal text', "it's fine", '- a bullet'];
  const r = msg(env, S1, cases[0]);
  cases.slice(1).forEach(c => msg(env, S1, c, r.conversationId));
  env.sheet('Messages').data.slice(1).forEach(row => assert.ok(!String(row[3]).startsWith('#FORMULA'), 'cell was evaluated as a formula: ' + row[3]));
  env.rows('Messages').forEach(row => assert.ok(!/^[=+\-@\t]/.test(String(row[3])), 'dangerous start stored raw: ' + row[3]));
  const h = env.post({ action: 'history', sessionId: S1, conversationId: r.conversationId });
  assert.deepStrictEqual(h.messages.map(m => m.message), cases.map(c => c.trim()));
});

// ---------- missing sheets / schema ----------
t('empty spreadsheet: all four tabs created with exact headers', () => {
  const env = createEnv();
  assert.strictEqual(env.post({ action: 'ping' }).ok, true);
  assert.deepStrictEqual(env.ss.sheets.map(s => s.name).sort(), ['Analytics', 'Conversations', 'Feedback', 'Messages']);
});
t('one missing tab is created, existing data untouched', () => {
  const env = createEnv();
  msg(env, S1, 'keep me');
  env.ss.sheets.splice(env.ss.sheets.findIndex(s => s.name === 'Feedback'), 1);
  env.st.cache.clear();
  const r = msg(env, S1, 'again');
  assert.strictEqual(r.ok, true);
  assert.ok(env.sheet('Feedback'));
  assert.strictEqual(count(env, 'Messages'), 2);
});
t('tab deleted while the schema flag is cached is recreated on demand', () => {
  const env = createEnv();
  msg(env, S1, 'one');
  env.ss.sheets.splice(env.ss.sheets.findIndex(s => s.name === 'Analytics'), 1);
  env.run('_ss = null');
  const r = msg(env, S1, 'two');
  assert.strictEqual(r.ok, true);
  assert.ok(env.sheet('Analytics'));
});
t('pre-created tabs with blank headers get headers; matching headers are left alone', () => {
  const env = createEnv();
  Object.keys(schema.sheets).forEach(n => env.ss.insertSheet(n));
  assert.strictEqual(msg(env, S1, 'hello').ok, true);
  assert.deepStrictEqual(env.sheet('Messages').data[0].slice(0, 6), schema.sheets.Messages);
  const env2 = createEnv();
  Object.keys(schema.sheets).forEach(n => { const s = env2.ss.insertSheet(n); s.getRange(1, 1, 1, schema.sheets[n].length).setValues([schema.sheets[n]]); });
  assert.strictEqual(msg(env2, S1, 'hello').ok, true);
  assert.strictEqual(count(env2, 'Messages'), 1);
});
t('wrong headers are refused (SCHEMA_MISMATCH), nothing is overwritten or written', () => {
  const env = createEnv();
  const s = env.ss.insertSheet('Messages');
  s.getRange(1, 1, 1, 3).setValues([['id', 'chat', 'who']]);
  const r = msg(env, S1, 'hello');
  assert.deepStrictEqual([r.ok, r.fallback, r.error.code], [false, true, 'SCHEMA_MISMATCH']);
  assert.deepStrictEqual(s.data[0].slice(0, 3), ['id', 'chat', 'who']);
  assert.strictEqual(s.getLastRow(), 1);
});
t('SPREADSHEET_ID unset -> NOT_CONFIGURED (fallback); wrong id / open failure -> SHEETS_UNAVAILABLE (fallback)', () => {
  let env = createEnv({ props: { SPREADSHEET_ID: '' } });
  let r = msg(env, S1, 'hi');
  assert.deepStrictEqual([r.ok, r.fallback, r.error.code], [false, true, 'NOT_CONFIGURED']);
  env = createEnv({ props: { SPREADSHEET_ID: 'some-other-id' } });
  r = msg(env, S1, 'hi');
  assert.deepStrictEqual([r.ok, r.fallback, r.error.code], [false, true, 'SHEETS_UNAVAILABLE']);
  env = createEnv(); env.st.failures.open = true;
  r = env.post({ action: 'ping' });
  assert.deepStrictEqual([r.ok, r.fallback, r.error.code], [false, true, 'SHEETS_UNAVAILABLE']);
});
t('grid growth: writing past the last grid row inserts rows instead of failing', () => {
  const env = createEnv();
  const r = msg(env, S1, 'seed');
  const s = env.sheet('Messages');
  s.maxRows = s.getLastRow(); // grid is exactly full
  const before = s.maxRows;
  assert.strictEqual(msg(env, S1, 'overflow row', r.conversationId).ok, true);
  assert.ok(s.maxRows > before);
  assert.strictEqual(count(env, 'Messages'), 2);
  assert.ok((env.st.calls.insertRowsAfter || 0) >= 1);
});

// ---------- write failures ----------
t('Messages write failure -> clean fallback error, no partial message, lock released, recovers', () => {
  const env = createEnv();
  const ok = msg(env, S1, 'works');
  env.st.failures['Messages:setValues'] = true;
  const r = msg(env, S1, 'fails', ok.conversationId);
  assert.deepStrictEqual([r.ok, r.fallback, r.error.code], [false, true, 'SHEETS_UNAVAILABLE']);
  assert.ok(!JSON.stringify(r).includes('Simulated'), 'internal error text must not leak');
  assert.strictEqual(env.st.lockHeld, false);
  assert.strictEqual(count(env, 'Messages'), 1);
  delete env.st.failures['Messages:setValues'];
  assert.strictEqual(msg(env, S1, 'recovered', ok.conversationId).ok, true);
  assert.strictEqual(count(env, 'Messages'), 2);
});
t('Analytics failure never blocks the chat (message still stored)', () => {
  const env = createEnv();
  msg(env, S1, 'seed');
  env.st.failures['Analytics:setValues'] = true;
  const r = msg(env, S1, 'still saved');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(count(env, 'Messages'), 2);
  assert.ok(env.st.errors.some(e => /Analytics update failed/.test(e)));
  assert.strictEqual(env.st.lockHeld, false);
});
t('read failure (getValues) is handled as SHEETS_UNAVAILABLE', () => {
  const env = createEnv();
  const r = msg(env, S1, 'hi');
  env.st.failures['Conversations:getValues'] = true;
  const h = env.post({ action: 'history', sessionId: S1, conversationId: r.conversationId });
  assert.deepStrictEqual([h.ok, h.fallback, h.error.code], [false, true, 'SHEETS_UNAVAILABLE']);
});
t('assistant reply persist failure: visitor still gets the AI answer (persisted=false)', () => {
  const env = createEnv();
  withProvider(env, () => ({ ok: true, text: 'answer' }));
  msg(env, S1, 'seed');
  let msgWrites = 0;
  env.st.hooks.beforeSetValues = (sheet) => { if (sheet.name === 'Messages' && ++msgWrites === 2) throw new Error('boom'); }; // 1st = user row, 2nd = assistant row
  const r = msg(env, S1, 'q');
  assert.strictEqual(r.ok, true); assert.strictEqual(r.reply, 'answer'); assert.strictEqual(r.persisted, false);
});
t('unexpected exceptions return INTERNAL without internals', () => {
  const env = createEnv();
  env.run("Database.recordUserMessage = function(){ throw new TypeError('secret internal detail'); }");
  const r = msg(env, S1, 'hi');
  assert.deepStrictEqual([r.ok, r.fallback, r.error.code], [false, true, 'INTERNAL']);
  assert.ok(!JSON.stringify(r).includes('secret internal'));
});

// ---------- concurrency ----------
t('every write takes the script lock and releases it (including on failure)', () => {
  const env = createEnv();
  const r = msg(env, S1, 'a');
  const afterMsg = env.st.lockAcquires;
  assert.strictEqual(afterMsg, 1);
  env.post({ action: 'record', sessionId: S1, conversationId: r.conversationId, message: 'x' });
  env.post({ action: 'feedback', sessionId: S1, conversationId: r.conversationId, rating: 1 });
  env.post({ action: 'clear', sessionId: S1, conversationId: r.conversationId });
  env.post({ action: 'delete', sessionId: S1, conversationId: r.conversationId });
  assert.strictEqual(env.st.lockAcquires, afterMsg + 4);
  assert.strictEqual(env.st.lockHeld, false);
  const before = env.st.lockAcquires;
  env.post({ action: 'history', sessionId: S1 });
  assert.strictEqual(env.st.lockAcquires, before, 'reads do not lock');
});
t('RACE: a second execution arriving mid-write is blocked by the lock and cannot clobber rows', () => {
  const env = createEnv();
  msg(env, S1, 'seed');
  let nested = null, fired = false;
  env.st.hooks.beforeSetValues = (sheet) => {
    if (sheet.name === 'Messages' && !fired) { fired = true; nested = msg(env, S2, 'concurrent request'); }
  };
  const r = msg(env, S1, 'outer write');
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual([nested.ok, nested.fallback, nested.error.code], [false, true, 'LOCK_TIMEOUT']);
  assert.deepStrictEqual(env.rows('Messages').map(x => x[3]), ['seed', 'outer write']);
  assert.strictEqual(env.st.lockHeld, false);
});
t('RACE harness validity: WITHOUT the lock the same interleaving loses a row', () => {
  const env = createEnv();
  msg(env, S1, 'seed');
  let fired = false;
  env.st.hooks.beforeSetValues = (sheet) => {
    if (sheet.name === 'Messages' && !fired) {
      fired = true;
      // another execution appends between our getLastRow() and setValues(): emulate it with the unlocked primitive
      env.st.hooks.beforeSetValues = null;
      env.run("dbAppend_('Messages', [['msg_other','conv_other','user','from other execution','none','2026-12-04T10:00:00.000Z']])");
    }
  };
  env.run("dbAppend_('Messages', [['msg_mine','conv_mine','user','from me','none','2026-12-04T10:00:00.000Z']])");
  const texts = env.rows('Messages').map(x => x[3]);
  assert.ok(!(texts.includes('from me') && texts.includes('from other execution')), 'expected one write to clobber the other: ' + texts.join('|'));
});
t('120 interleaved requests from 6 sessions: exact counts, unique ids, consistent analytics', () => {
  const env = createEnv();
  const sessions = ['sess-000001', 'sess-000002', 'sess-000003', 'sess-000004', 'sess-000005', 'sess-000006'];
  const convs = {};
  for (let i = 0; i < 120; i++) {
    const s = sessions[i % 6];
    const r = msg(env, s, 'msg ' + i, convs[s]);
    assert.strictEqual(r.ok, true, 'request ' + i + ' ' + JSON.stringify(r));
    convs[s] = r.conversationId;
    if (i % 4 === 0) assert.strictEqual(env.post({ action: 'record', sessionId: s, conversationId: r.conversationId, message: 'faq ' + i }).ok, true);
  }
  assert.strictEqual(count(env, 'Conversations'), 6);
  assert.strictEqual(count(env, 'Messages'), 150);
  const ids = env.rows('Messages').map(r => r[0]);
  assert.strictEqual(new Set(ids).size, ids.length);
  assert.deepStrictEqual(env.rows('Analytics')[0].slice(1, 5), [120, 0, 30, 0]);
  assert.strictEqual(env.rows('Messages').filter(r => r[2] === 'user').length, 120);
  assert.strictEqual(env.st.lockHeld, false);
});
t('lock timeout surfaces as LOCK_TIMEOUT (fallback) and writes nothing', () => {
  const env = createEnv();
  msg(env, S1, 'seed');
  env.st.lockHeld = true; // another execution holds it
  const r = msg(env, S1, 'blocked');
  assert.deepStrictEqual([r.ok, r.fallback, r.error.code], [false, true, 'LOCK_TIMEOUT']);
  env.st.lockHeld = false;
  assert.strictEqual(count(env, 'Messages'), 1);
});

// ---------- rate limiting ----------
t('per-session limit (40 / 10 min) blocks only that session; window resets; ping is exempt', () => {
  const env = createEnv();
  const r0 = msg(env, S1, 'm0');
  for (let i = 1; i < 40; i++) assert.strictEqual(msg(env, S1, 'm' + i, r0.conversationId).ok, true, 'request ' + i);
  const blocked = msg(env, S1, 'm40', r0.conversationId);
  assert.deepStrictEqual([blocked.ok, blocked.fallback, blocked.error.code], [false, true, 'RATE_LIMITED']);
  assert.ok(blocked.error.retryAfterSec >= 1 && blocked.error.retryAfterSec <= 600);
  assert.strictEqual(count(env, 'Messages'), 40, 'blocked request stored nothing');
  assert.strictEqual(msg(env, S2, 'other visitor fine').ok, true);
  assert.strictEqual(env.post({ action: 'ping' }).ok, true);
  env.advance(11 * 60 * 1000);
  assert.strictEqual(msg(env, S1, 'after window', r0.conversationId).ok, true);
});
t('per-session daily limit (300) and global daily limit (3000)', () => {
  const env = createEnv();
  env.run('CONFIG.RATE.SESSION_PER_10_MIN = 100000; CONFIG.RATE.SESSION_PER_DAY = 5; CONFIG.RATE.GLOBAL_PER_DAY = 8;');
  for (let i = 0; i < 5; i++) assert.strictEqual(env.post({ action: 'history', sessionId: S1 }).ok, true);
  assert.strictEqual(env.post({ action: 'history', sessionId: S1 }).error.code, 'RATE_LIMITED');
  for (let i = 0; i < 2; i++) assert.strictEqual(env.post({ action: 'history', sessionId: S2 }).ok, true);
  assert.strictEqual(env.post({ action: 'history', sessionId: 'session-cccccccc' }).error.code, 'RATE_LIMITED', 'global cap');
  env.advance(25 * 3600 * 1000);
  assert.strictEqual(env.post({ action: 'history', sessionId: S1 }).ok, true, 'next day');
});
t('configured limits are the documented ones', () => {
  assert.deepStrictEqual(JSON.parse(JSON.stringify(createEnv().run('CONFIG.RATE'))), { SESSION_PER_10_MIN: 40, SESSION_PER_DAY: 300, GLOBAL_PER_DAY: 3000 });
});
t('unauthenticated and invalid requests do not consume rate-limit budget', () => {
  const env = createEnv();
  for (let i = 0; i < 100; i++) env.post({ action: 'history', sessionId: S1 }, { raw: JSON.stringify({ secret: 'x'.repeat(40), action: 'history', sessionId: S1 }) });
  assert.strictEqual(env.post({ action: 'history', sessionId: S1 }).ok, true);
});

// ---------- retention ----------
const dayMs = 86400000;
const iso = (env, daysAgo, extraMs = 0) => new Date(env.st.now.getTime() - daysAgo * dayMs + extraMs).toISOString();
const seed = (env, name, rows) => { env.run('dbSheet_(' + JSON.stringify(name) + ')'); env.run('dbAppend_(' + JSON.stringify(name) + ', ' + JSON.stringify(rows) + ')'); };
t('retention deletes exactly the rows older than 90/90/180/365 days, honouring boundaries', () => {
  const env = createEnv();
  env.post({ action: 'ping' });
  seed(env, 'Messages', [
    ['m1', 'c', 'user', 'old', 'none', iso(env, 91)], ['m2', 'c', 'user', 'edge-old', 'none', iso(env, 90, -1000)],
    ['m3', 'c', 'user', 'edge-new', 'none', iso(env, 90, 1000)], ['m4', 'c', 'user', 'fresh', 'none', iso(env, 1)]]);
  seed(env, 'Conversations', [['c1', 's', iso(env, 200), iso(env, 91), 'active', 'web'], ['c2', 's', iso(env, 200), iso(env, 89), 'active', 'web']]);
  seed(env, 'Feedback', [['f1', 'c', 1, 'old', iso(env, 181)], ['f2', 'c', 1, 'ok at 100d', iso(env, 100)], ['f3', 'c', -1, 'new', iso(env, 2)]]);
  const day = n => new Date(env.st.now.getTime() - n * dayMs).toISOString().slice(0, 10);
  seed(env, 'Analytics', [[day(366), 1, 0, 0, 0], [day(365), 2, 0, 0, 0], [day(10), 3, 0, 0, 0]]);
  const res = env.run('Database.runRetention()');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(res)), { deleted: { Messages: 2, Conversations: 1, Feedback: 1, Analytics: 1 }, truncated: false });
  assert.deepStrictEqual(env.rows('Messages').map(r => r[3]), ['edge-new', 'fresh']);
  assert.deepStrictEqual(env.rows('Conversations').map(r => r[0]), ['c2']);
  assert.deepStrictEqual(env.rows('Feedback').map(r => r[0]), ['f2', 'f3']);
  assert.deepStrictEqual(env.rows('Analytics').map(r => r[1]), [2, 3]);
  Object.keys(schema.sheets).forEach(n => assert.deepStrictEqual(env.sheet(n).data[0].slice(0, schema.sheets[n].length), schema.sheets[n], 'headers survive'));
});
t('retention is idempotent, handles empty sheets, and tolerates Date-typed cells', () => {
  const env = createEnv();
  env.post({ action: 'ping' });
  assert.strictEqual(env.run('Database.runRetention().deleted.Messages'), 0);
  const s = env.sheet('Messages');
  s.data[1] = ['m1', 'c', 'user', 'x', 'none', env.run('new Date(' + (env.st.now.getTime() - 120 * dayMs) + ')')]; // sheet converted to a real Date
  s.data[2] = ['m2', 'c', 'user', 'y', 'none', new Date(env.st.now.getTime() - 5 * dayMs)]; // a Date from another realm must work too
  assert.strictEqual(env.run('Database.runRetention().deleted.Messages'), 1);
  assert.strictEqual(env.run('Database.runRetention().deleted.Messages'), 0);
  assert.deepStrictEqual(env.rows('Messages').map(r => r[0]), ['m2']);
});
t('retention batches contiguous rows into one deleteRows call and respects the per-run budget', () => {
  const env = createEnv();
  env.post({ action: 'ping' });
  const rows = []; for (let i = 0; i < 200; i++) rows.push(['m' + i, 'c', 'user', 'old' + i, 'none', iso(env, 200)]);
  seed(env, 'Messages', rows);
  env.st.calls.deleteRows = 0;
  assert.strictEqual(env.run('Database.runRetention().deleted.Messages'), 200);
  assert.strictEqual(env.st.calls.deleteRows, 1, 'one batched delete, not 200');
  // alternating old/new rows -> many runs -> budget truncates
  const env2 = createEnv(); env2.post({ action: 'ping' });
  const alt = []; for (let i = 0; i < 30; i++) alt.push(['m' + i, 'c', 'user', 'x', 'none', i % 2 ? iso(env2, 1) : iso(env2, 200)]);
  seed(env2, 'Messages', alt);
  const r = JSON.parse(JSON.stringify(env2.run('Database.runRetention(5)')));
  assert.deepStrictEqual([r.truncated, r.deleted.Messages], [true, 5]);
  const r2 = JSON.parse(JSON.stringify(env2.run('Database.runRetention(100)')));
  assert.deepStrictEqual([r2.truncated, r2.deleted.Messages], [false, 10]);
  assert.strictEqual(count(env2, 'Messages'), 15);
});
t('retention job wrapper logs and swallows failures; trigger install is idempotent', () => {
  const env = createEnv();
  env.post({ action: 'ping' });
  env.st.failures['Messages:getValues'] = true;
  env.sheet('Messages').data[1] = ['m', 'c', 'user', 'x', 'none', iso(env, 1)];
  env.ctx.runRetentionJob();
  assert.ok(env.st.errors.some(e => /Retention failed/.test(e)));
  assert.strictEqual(env.st.lockHeld, false);
  env.ctx.installRetentionTrigger(); env.ctx.installRetentionTrigger();
  assert.deepStrictEqual(env.st.triggers.map(x => [x.getHandlerFunction(), x.hour]), [['runRetentionJob', 3]]);
});

// ---------- AI provider policy ----------
t('default: AI disabled, no provider is called', () => {
  const env = createEnv();
  let called = 0; env.ctx.__c = () => { called++; };
  withProvider(env, () => { called++; return { ok: true, text: 'x' }; });
  env.st.props.ACTIVE_AI_PROVIDER = '';
  const r = msg(env, S1, 'hi');
  assert.deepStrictEqual([r.fallback, r.reason, called], [true, 'ai_disabled', 0]);
  env.st.props.ACTIVE_AI_PROVIDER = 'none';
  assert.strictEqual(msg(env, S1, 'hi').reason, 'ai_disabled');
});
t('real Gemini/OpenAI/Claude adapters are inert in 4A (AI_NOT_IMPLEMENTED) and make no network calls', () => {
  ['gemini', 'openai', 'claude'].forEach(p => {
    const env = createEnv({ props: { ACTIVE_AI_PROVIDER: p, ALLOW_PAID_PROVIDERS: 'true', GEMINI_API_KEY: 'k' } });
    const r = msg(env, S1, 'hi');
    assert.deepStrictEqual([r.ok, r.fallback, r.reason], [true, true, 'ai_not_implemented'], p);
    assert.strictEqual(env.st.urlFetch, 0);
  });
});
t('paid providers are blocked unless ALLOW_PAID_PROVIDERS=true; free one is not blocked', () => {
  const env = createEnv();
  let calls = 0;
  withProvider(env, () => { calls++; return { ok: true, text: 'paid answer' }; }, 'openai');
  assert.strictEqual(msg(env, S1, 'hi').reason, 'ai_paid_provider_blocked');
  env.st.props.ACTIVE_AI_PROVIDER = 'claude';
  assert.strictEqual(msg(env, S1, 'hi').reason, 'ai_paid_provider_blocked');
  assert.strictEqual(calls, 0, 'blocked providers are never invoked');
  env.st.props.ACTIVE_AI_PROVIDER = 'gemini';
  assert.strictEqual(msg(env, S1, 'hi').fallback, false);
  env.st.props.ALLOW_PAID_PROVIDERS = 'yes'; env.st.props.ACTIVE_AI_PROVIDER = 'openai';
  assert.strictEqual(msg(env, S1, 'hi').reason, 'ai_paid_provider_blocked', 'only the exact value true unlocks');
});
t('unknown provider name -> fallback, nothing called', () => {
  const env = createEnv({ props: { ACTIVE_AI_PROVIDER: 'skynet' } });
  assert.strictEqual(msg(env, S1, 'hi').reason, 'ai_unknown_provider');
});
t('provider error / quota / garbage -> fallback; analytics.errors counted; NEVER switches provider', () => {
  const env = createEnv();
  const seen = [];
  const reg = (name, result) => { env.ctx['__' + name] = () => { seen.push(name); if (result instanceof Error) throw result; return result; }; };
  reg('gemini', { ok: false, code: 'AI_QUOTA' }); reg('openai', { ok: true, text: 'SHOULD NEVER RUN' }); reg('claude', { ok: true, text: 'SHOULD NEVER RUN' });
  env.run("AIProvider.registry = function(){ return { gemini:{paid:false,generate:__gemini}, openai:{paid:true,generate:__openai}, claude:{paid:true,generate:__claude} }; };");
  env.st.props.ACTIVE_AI_PROVIDER = 'gemini'; env.st.props.ALLOW_PAID_PROVIDERS = 'true';
  let r = msg(env, S1, 'q1');
  assert.deepStrictEqual([r.ok, r.fallback, r.reason], [true, true, 'ai_quota']);
  reg('gemini', new Error('upstream exploded'));
  r = msg(env, S1, 'q2'); assert.deepStrictEqual([r.fallback, r.reason], [true, 'ai_error']);
  reg('gemini', { ok: true, text: '   ' });
  r = msg(env, S1, 'q3'); assert.deepStrictEqual([r.fallback, r.reason], [true, 'ai_bad_response']);
  reg('gemini', { ok: true, text: 42 });
  r = msg(env, S1, 'q4'); assert.deepStrictEqual([r.fallback, r.reason], [true, 'ai_bad_response']);
  reg('gemini', null);
  r = msg(env, S1, 'q5'); assert.deepStrictEqual([r.fallback, r.reason], [true, 'ai_error']);
  assert.ok(seen.every(n => n === 'gemini'), 'only the configured provider ran: ' + seen.join(','));
  assert.ok(!JSON.stringify(r).includes('exploded'));
  assert.strictEqual(count(env, 'Messages'), 5, 'only user messages stored, no assistant row for failures');
  assert.deepStrictEqual(env.rows('Analytics')[0].slice(1, 5), [5, 0, 0, 5]);
});
t('disabled / blocked / not-implemented are not counted as errors', () => {
  const env = createEnv();
  msg(env, S1, 'a');
  env.st.props.ACTIVE_AI_PROVIDER = 'gemini'; msg(env, S1, 'b');
  env.st.props.ACTIVE_AI_PROVIDER = 'openai'; msg(env, S1, 'c');
  assert.deepStrictEqual(env.rows('Analytics')[0].slice(1, 5), [3, 0, 0, 0]);
});
t('provider cannot spoof its name: stored provider is the configured one', () => {
  const env = createEnv();
  withProvider(env, () => ({ ok: true, text: 'hi', provider: 'openai' }));
  const r = msg(env, S1, 'q');
  assert.strictEqual(r.provider, 'gemini');
  assert.strictEqual(env.rows('Messages')[1][4], 'gemini');
});

// ---------- privacy / secrets ----------
t('no secret, spreadsheet id or API key ever appears in any response', () => {
  const env = createEnv({ props: { GEMINI_API_KEY: 'AIzaSyFAKEKEY123456789012345678901234', OPENAI_API_KEY: 'sk-fakefakefakefakefake', ANTHROPIC_API_KEY: 'sk-ant-fakefakefake' } });
  const secrets = [env.st.props.WORKER_SHARED_SECRET, env.st.props.SPREADSHEET_ID, env.st.props.GEMINI_API_KEY, env.st.props.OPENAI_API_KEY, env.st.props.ANTHROPIC_API_KEY];
  const r = msg(env, S1, 'hello');
  const outs = [
    r, env.post({ action: 'ping' }), env.post({ action: 'history', sessionId: S1 }), env.post({ action: 'nope' }),
    env.post({}, { raw: 'garbage' }), env.post({ action: 'ping' }, { raw: JSON.stringify({ secret: 'bad', action: 'ping' }) }),
    msg(env, S1, 'x'.repeat(600)), env.post({ action: 'record', sessionId: S1, conversationId: r.conversationId, message: 'ok' })
  ];
  env.st.failures.open = true; env.run('_ss = null'); outs.push(env.post({ action: 'ping' }));
  const blob = JSON.stringify(outs) + env.st.logs.join('') + env.st.errors.join('');
  secrets.forEach(s => assert.ok(!blob.includes(s), 'leaked: ' + s.slice(0, 6) + '...'));
});
t('logs never contain visitor message text', () => {
  const env = createEnv();
  env.st.failures['Messages:setValues'] = true;
  msg(env, S1, 'my very private sentence 12345');
  assert.ok(!(env.st.logs.join('') + env.st.errors.join('')).includes('private sentence'));
});
t('source code: no hard-coded credentials, no IP/header access, no external calls in 4A', () => {
  const src = FILES.map(f => fs.readFileSync(path.join(GS_DIR, f), 'utf8')).join('\n');
  assert.ok(!/AIza[0-9A-Za-z_-]{20,}/.test(src), 'Google API key');
  assert.ok(!/sk-[A-Za-z0-9]{20,}/.test(src), 'OpenAI/Anthropic key');
  assert.ok(!/[0-9a-f]{40,}/i.test(src), 'long hex secret');
  assert.ok(!/docs\.google\.com\/spreadsheets\/d\/[A-Za-z0-9_-]{20,}/.test(src), 'spreadsheet url');
  assert.ok(!/['"][A-Za-z0-9_-]{44}['"]/.test(src), 'spreadsheet-id shaped literal');
  assert.ok(!/getRemoteAddress|remoteAddress|X-Forwarded|CF-Connecting|userAgent|getHeaders|\be\.headers|\bevent\.headers|e\.parameter|getActiveUser|getEffectiveUser|\bSession\./.test(src), 'IP / header / user identity access');
  assert.ok(!/UrlFetchApp/.test(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')), 'UrlFetchApp used outside comments');
  assert.ok(!/localStorage|document\.|window\./.test(src));
  ['SPREADSHEET_ID', 'GEMINI_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'WORKER_SHARED_SECRET', 'ACTIVE_AI_PROVIDER'].forEach(k => assert.ok(src.includes(k) || k.endsWith('KEY'), k));
});
t('stored rows contain no IP address, user agent or user identity fields', () => {
  const env = createEnv();
  const r = msg(env, S1, 'hi'); env.post({ action: 'record', sessionId: S1, conversationId: r.conversationId, message: 'yo' });
  Object.keys(schema.sheets).forEach(n => assert.ok(!schema.sheets[n].some(h => /ip|agent|email|name|user_id|address/i.test(h.replace('conversation_id', '').replace('session_id', ''))), n));
  const blob = JSON.stringify(env.ss.sheets.map(s => s.data));
  assert.ok(!/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(blob));
});
t('manifest: webapp runs as owner, minimal OAuth scopes (no Drive, no external requests yet)', () => {
  const m = JSON.parse(fs.readFileSync(path.join(GS_DIR, 'appsscript.json'), 'utf8'));
  assert.strictEqual(m.runtimeVersion, 'V8'); assert.strictEqual(m.timeZone, 'UTC');
  assert.strictEqual(m.webapp.executeAs, 'USER_DEPLOYING'); assert.strictEqual(m.webapp.access, 'ANYONE_ANONYMOUS');
  assert.deepStrictEqual(m.oauthScopes.sort(), ['https://www.googleapis.com/auth/script.scriptapp', 'https://www.googleapis.com/auth/spreadsheets']);
});
t('files do not depend on load order (no top-level use of other files)', () => {
  // load each file alone with only its own definitions; a top-level reference to another file's symbol would throw
  const vm = require('vm');
  FILES.forEach(f => { vm.runInContext(fs.readFileSync(path.join(GS_DIR, f), 'utf8'), vm.createContext({ console }), { filename: f }); });
  [...FILES].reverse().forEach(f => {}); // loading order reversed below
  const ctx = vm.createContext({ console });
  [...FILES].reverse().forEach(f => vm.runInContext(fs.readFileSync(path.join(GS_DIR, f), 'utf8'), ctx, { filename: f }));
});

// ---------- setup helpers ----------
t('selfTest passes end to end and leaves no conversation content', () => {
  const env = createEnv();
  env.ctx.selfTest();
  assert.ok(env.st.logs.some(l => /SELF TEST PASSED/.test(l)), env.st.logs.join('\n'));
  assert.strictEqual(count(env, 'Messages'), 0);
});
t('checkConfig reports presence only, never values', () => {
  const env = createEnv({ props: { GEMINI_API_KEY: 'AIzaSECRETVALUE' } });
  env.ctx.checkConfig();
  const out = env.st.logs.join('\n');
  assert.ok(/GEMINI_API_KEY: set/.test(out) && /OPENAI_API_KEY: not set/.test(out) && /AI provider: none/.test(out));
  assert.ok(!out.includes('SECRETVALUE') && !out.includes(env.st.props.WORKER_SHARED_SECRET) && !out.includes('sheet-id-0001'));
});
t('setupSheets creates tabs and refuses without SPREADSHEET_ID', () => {
  const env = createEnv();
  env.ctx.setupSheets();
  assert.strictEqual(env.ss.sheets.length, 4);
  const env2 = createEnv({ props: { SPREADSHEET_ID: '' } });
  assert.throws(() => env2.ctx.setupSheets());
});

console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
