/* Ask Ankit AI: chat panel.
   Local mode (config apiUrl empty): answers come from AskFAQ in the browser; nothing is sent anywhere or saved.
   Server mode (apiUrl set): saving chats is OPT-IN. Until the visitor presses "I understand, save my chats" the chat behaves
   exactly like local mode and sends nothing. After that, each message goes to the Cloudflare Worker, which stores the
   conversation in a private Google Sheet. The local FAQ engine is the fallback whenever the server is unavailable. The browser
   never holds any secret and never sends conversation context (the server builds the six-message context itself). */
(function () {
  'use strict';
  var KB_URL = 'chatbot/kb.json';
  var MAX = 500;
  var THINK_MS = 350;
  var SID_KEY = 'askai.sid';
  var SID_RE = /^[A-Za-z0-9_-]{8,64}$/;
  // Bump ACK_VERSION whenever the privacy notice changes materially: everyone is then asked again.
  var ACK_KEY = 'askai.ack';
  var ACK_VERSION = '2';
  var POLICY_LINKS = [{ label: 'Cloudflare privacy policy', href: 'https://www.cloudflare.com/privacypolicy/' }, { label: 'Google privacy policy', href: 'https://policies.google.com/privacy' }];

  var icon = document.getElementById('askai');
  if (!icon || !window.AskFAQ) return;

  var CFG = window.ASK_ANKIT_CONFIG || {};
  function num(v, d, lo, hi) { v = Number(v); return isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; }
  function validApi(u) {
    if (typeof u !== 'string' || !u) return '';
    // https only; plain http is accepted solely for a local dev Worker
    return /^https:\/\/[^\s]+$/.test(u) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[^\s]*$/.test(u) ? u : '';
  }
  var API = validApi(CFG.apiUrl);
  var SERVER = !!API;
  var TIMEOUT = num(CFG.requestTimeoutMs, 8000, 300, 30000);
  var HISTORY_TIMEOUT = num(CFG.historyTimeoutMs, 3000, 300, 15000);
  var COOLDOWN = num(CFG.offlineCooldownMs, 60000, 0, 600000);
  var RETAIN = num(CFG.retentionDays, 90, 1, 365);

  var reduceMotion = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var kb = null, engine = null, loading = false, busy = false, lastQuestion = '';
  var convId = null, offlineUntil = 0, offlineNoted = false, memSid = '', memAck = false;
  var panel, log, input, sendBtn, hint, count, privEl, delBtn, saveBtn, gateEl, delArmed = false, delTimer = null;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  // Contact links come from the page itself so there is a single source of truth.
  function pageContact() {
    var out = [], mail = document.querySelector('a[href^="mailto:"]'), li = document.querySelector('a[href*="linkedin.com/in/"]');
    if (mail) out.push({ label: 'Email', href: mail.getAttribute('href').split('?')[0] });
    if (li) out.push({ label: 'LinkedIn', href: li.getAttribute('href') });
    return out;
  }

  // ---------- consent (server mode only) ----------
  function readAck() {
    try { return localStorage.getItem(ACK_KEY) === ACK_VERSION || memAck; } catch (e) { return memAck; }
  }
  var acked = SERVER && readAck();
  function setAck() { acked = true; memAck = true; try { localStorage.setItem(ACK_KEY, ACK_VERSION); } catch (e) { /* kept in memory for this page */ } }
  function revokeAck() { acked = false; memAck = false; try { localStorage.removeItem(ACK_KEY); } catch (e) { /* nothing stored */ } }
  // The server is only ever contacted for saving after an explicit acknowledgement.
  function useServer() { return SERVER && acked; }

  // ---------- privacy notice (must stay accurate for the state that is active) ----------
  function privacyShort() {
    if (!SERVER) return 'Local FAQ mode: your questions stay in this browser tab. Nothing is sent to a server or saved.';
    return acked
      ? 'Chats are saved privately for up to ' + RETAIN + ' days. This app stores no IP address. Delete anytime.'
      : 'Nothing is sent or saved unless you choose to save your chats.';
  }
  function privacyLong() {
    return 'Saving is optional. If you save chats, your messages and the answers are sent through Cloudflare and stored in a private Google Sheet owned by Ankit for up to ' + RETAIN +
      ' days, so he can improve this assistant. Cloudflare processes request metadata, including your IP address, to deliver the traffic; this app does not store your IP address. ' +
      'A random anonymous ID and your choice are kept in this browser. Please don\u2019t share sensitive information. Delete removes your chats from the spreadsheet and stops saving, ' +
      'but Google may keep earlier versions of the spreadsheet for a while; anonymous counts and ratings are kept.';
  }

  // ---------- anonymous session id (created only when the first message is sent) ----------
  function newId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var a = new Uint8Array(16), s = '';
    crypto.getRandomValues(a);
    for (var i = 0; i < a.length; i++) s += (a[i] < 16 ? '0' : '') + a[i].toString(16);
    return s;
  }
  function readSid() {
    try { var s = localStorage.getItem(SID_KEY); return SID_RE.test(s || '') ? s : memSid; } catch (e) { return memSid; }
  }
  function sid() {
    var s = readSid();
    if (s) return s;
    s = newId(); memSid = s;
    try { localStorage.setItem(SID_KEY, s); } catch (e) { /* kept in memory for this page only */ }
    return s;
  }
  function forgetSession() {
    memSid = ''; convId = null;
    try { localStorage.removeItem(SID_KEY); } catch (e) { /* nothing stored */ }
  }

  // ---------- server calls ----------
  // Resolves { ok, status, data } for any HTTP response; rejects on network failure or timeout.
  function api(body, timeoutMs) {
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, timeoutMs) : null;
    return fetch(API, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      signal: ctl ? ctl.signal : undefined, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer'
    }).then(function (r) {
      clearTimeout(timer);
      return r.json().then(function (d) { return { ok: r.ok, status: r.status, data: d && typeof d === 'object' ? d : null }; },
        function () { return { ok: false, status: r.status, data: null }; });
    }, function (e) { clearTimeout(timer); throw e; });
  }
  function isOffline() { return Date.now() < offlineUntil; }
  function goOffline(ms) { offlineUntil = Date.now() + (ms || COOLDOWN); }
  function retryMs(d) {
    var s = d && d.error && d.error.retryAfterSec;
    return typeof s === 'number' ? Math.min(300000, Math.max(1000, s * 1000)) : 0;
  }

  // ---------- UI ----------
  function build() {
    panel = el('section', 'achat');
    panel.id = 'askai-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Ask Ankit AI');
    panel.hidden = true;

    var head = el('div', 'achat-h');
    var ttl = el('div', 'ttl');
    ttl.appendChild(el('strong', null, 'Ask Ankit AI'));
    ttl.appendChild(el('span', null, 'Answers from Ankit’s portfolio'));
    var clear = el('button', null, 'Clear'); clear.type = 'button'; clear.setAttribute('aria-label', 'Clear conversation');
    var close = el('button', null, '✕'); close.type = 'button'; close.setAttribute('aria-label', 'Close chat');
    head.appendChild(ttl); head.appendChild(clear);
    if (SERVER) {
      delBtn = el('button', 'del', 'Delete'); delBtn.type = 'button'; delBtn.setAttribute('aria-label', 'Delete my saved chats and stop saving');
      delBtn.addEventListener('click', onDelete);
      head.appendChild(delBtn);
    }
    head.appendChild(close);

    log = el('div', 'alog');
    log.setAttribute('role', 'log');
    log.setAttribute('aria-live', 'polite');

    var foot = el('div', 'achat-f');
    var form = el('form');
    form.setAttribute('novalidate', '');
    input = el('textarea');
    input.rows = 1; input.maxLength = MAX; input.placeholder = 'Ask about experience, skills, projects…';
    input.setAttribute('aria-label', 'Your question');
    input.setAttribute('aria-describedby', 'askai-hint');
    sendBtn = el('button', 'send', 'Send'); sendBtn.type = 'submit'; sendBtn.disabled = true;
    form.appendChild(input); form.appendChild(sendBtn);
    var note = el('div', 'note');
    hint = el('span', 'hint'); hint.id = 'askai-hint'; hint.setAttribute('role', 'status');
    count = el('span');
    note.appendChild(hint); note.appendChild(count);
    var priv = el('div', 'note');
    privEl = el('span', null, privacyShort());
    priv.appendChild(privEl);
    if (SERVER) {
      saveBtn = el('button', 'save', 'Save my chats\u2026'); saveBtn.type = 'button';
      saveBtn.setAttribute('aria-label', 'Review the privacy notice and choose to save my chats');
      saveBtn.addEventListener('click', function () { showGate(true); });
      priv.appendChild(saveBtn);
    }
    foot.appendChild(form); foot.appendChild(note); foot.appendChild(priv);

    panel.appendChild(head); panel.appendChild(log); panel.appendChild(foot);
    document.body.appendChild(panel);

    close.addEventListener('click', function () { closePanel(); icon.focus(); });
    clear.addEventListener('click', reset);
    form.addEventListener('submit', function (e) { e.preventDefault(); submit(); });
    input.addEventListener('input', onInput);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
    });
    syncUi();
  }

  // Keeps the footer text, Delete and "Save my chats" buttons in step with the consent state.
  function syncUi() {
    if (privEl) privEl.textContent = privacyShort();
    // Delete stays available to anyone who has a saved id, even if the notice version changed and consent must be renewed.
    if (delBtn) delBtn.hidden = !(acked || readSid());
    if (saveBtn) saveBtn.hidden = acked;
  }

  function onInput() {
    var len = input.value.length;
    sendBtn.disabled = busy || loading || !input.value.trim();
    count.textContent = len >= 400 ? len + '/' + MAX : '';
    hint.textContent = '';
    input.style.height = '44px';
    input.style.height = Math.min(input.scrollHeight, 96) + 'px';
  }

  function scrollDown() { log.scrollTop = log.scrollHeight; }

  function setInputEnabled(on) {
    input.disabled = !on;
    sendBtn.disabled = !on || !input.value.trim();
  }

  // Plain text -> paragraphs and bullet lists, built with DOM nodes (never innerHTML).
  function renderText(box, text) {
    var ul = null;
    String(text).split('\n').forEach(function (line) {
      if (line.indexOf('- ') === 0) {
        if (!ul) { ul = el('ul'); box.appendChild(ul); }
        ul.appendChild(el('li', null, line.slice(2)));
      } else if (line.trim()) {
        ul = null;
        box.appendChild(el('p', null, line));
      }
    });
  }

  function safeHref(h) {
    return /^(https:\/\/|mailto:|tel:|#[\w-]+$|Ankit_Purohit_Resume\.pdf$)/.test(h);
  }

  function renderLinks(box, links) {
    var items = (links || []).filter(function (l) { return l && l.href && safeHref(l.href); });
    if (!items.length) return;
    var wrap = el('div', 'alinks');
    items.forEach(function (l) {
      var a = el('a', null, l.label);
      a.href = l.href;
      if (/^https:/.test(l.href) || /\.pdf$/.test(l.href)) { a.target = '_blank'; a.rel = 'noopener'; }
      if (l.href.charAt(0) === '#') a.addEventListener('click', closePanel);
      wrap.appendChild(a);
    });
    box.appendChild(wrap);
  }

  function renderChips(box, questions, cls) {
    if (!questions || !questions.length) return;
    var wrap = el('div', 'achips' + (cls ? ' ' + cls : ''));
    questions.forEach(function (q) {
      var b = el('button', null, q); b.type = 'button';
      b.addEventListener('click', function () { ask(q); });
      wrap.appendChild(b);
    });
    box.appendChild(wrap);
    return wrap;
  }

  var SENDER = { me: 'You asked: ', bot: 'Ask Ankit AI: ', note: 'Notice: ' };
  function addMsg(who, text, opts) {
    opts = opts || {};
    var m = el('div', 'am ' + who + (opts.cls ? ' ' + opts.cls : ''));
    m.appendChild(el('span', 'sr', SENDER[who] || ''));
    if (opts.tag) m.appendChild(el('span', 'tag', opts.tag));
    renderText(m, text);
    renderLinks(m, opts.links);
    if (opts.chips) renderChips(m, opts.chips);
    log.appendChild(m);
    // Tall replies start at their first line; short ones stay pinned to the bottom.
    if (who === 'bot' && m.offsetHeight > log.clientHeight * 0.6) {
      log.scrollTop = m.getBoundingClientRect().top - log.getBoundingClientRect().top + log.scrollTop - 8;
    } else scrollDown();
    return m;
  }

  function addTyping() {
    var m = el('div', 'am bot');
    m.setAttribute('aria-hidden', 'true');
    var t = el('span', 'typing');
    t.appendChild(el('i')); t.appendChild(el('i')); t.appendChild(el('i'));
    m.appendChild(t);
    log.appendChild(m);
    scrollDown();
    return m;
  }

  // The consent request: full notice, policy links, and an explicit button. Dismissing it simply keeps local mode.
  function showGate(focus) {
    if (gateEl && gateEl.parentNode) { if (focus) { scrollGate(); } return; }
    gateEl = addMsg('note', privacyLong(), { links: POLICY_LINKS });
    gateEl.classList.add('gate');
    var row = el('div', 'gate-actions');
    var yes = el('button', 'primary', 'I understand, save my chats'); yes.type = 'button';
    yes.addEventListener('click', accept);
    row.appendChild(yes);
    gateEl.appendChild(row);
    gateEl.appendChild(el('p', 'gate-hint', 'Not now? Just keep chatting: answers work without saving and nothing is sent.'));
    if (focus) { scrollGate(); yes.focus(); }
  }
  function scrollGate() {
    if (!gateEl) return;
    log.scrollTop = gateEl.getBoundingClientRect().top - log.getBoundingClientRect().top + log.scrollTop - 8;
    var b = gateEl.querySelector('button.primary'); if (b) b.focus();
  }
  function accept() {
    setAck();
    if (gateEl && gateEl.parentNode) {
      var done = el('div', 'am note', 'Thanks. Your chats will be saved from your next message. Messages sent before now were not saved.');
      gateEl.parentNode.replaceChild(done, gateEl); gateEl = null;
    }
    syncUi();
    if (input && !input.disabled) input.focus();
  }

  // Empty state: welcome message, then (server mode) either the consent request or the privacy notice, then suggestions.
  function showWelcome() {
    var m = addMsg('bot', kb.welcome);
    gateEl = null;
    if (SERVER) { if (acked) addMsg('note', privacyLong(), { links: POLICY_LINKS }); else showGate(false); }
    var chips = renderChips(log, kb.suggestions, 'start');
    if (chips) chips.setAttribute('data-start', '1');
    scrollDown();
    return m;
  }

  // A returning visitor: privacy notice first, then their saved conversation.
  function showRestored(messages) {
    addMsg('note', privacyLong(), { links: POLICY_LINKS });
    addMsg('note', 'Restored your previous chat. Use Clear to start a new one.');
    messages.forEach(function (m) {
      if (m.role === 'user') addMsg('me', m.message); else addMsg('bot', m.message);
    });
    scrollDown();
  }

  function clearLog() { while (log.firstChild) log.removeChild(log.firstChild); }

  function errorBubble(text, tag, retryLabel, onRetry) {
    var m = addMsg('bot', text, { cls: 'err', tag: tag, links: pageContact() });
    if (retryLabel) {
      var retry = el('button', null, retryLabel); retry.type = 'button';
      retry.addEventListener('click', onRetry);
      var wrap = el('div', 'achips'); wrap.appendChild(retry); m.appendChild(wrap);
      return retry;
    }
    return null;
  }

  // Loading and error states for the knowledge base; then (server mode) restore saved history.
  function loadKB() {
    if (kb || loading) return;
    loading = true;
    log.setAttribute('aria-busy', 'true');
    clearLog();
    setInputEnabled(false);
    var typing = addTyping();
    fetch(KB_URL, { cache: 'no-cache' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (data) {
        if (!data || !Array.isArray(data.entries)) throw new Error('Invalid knowledge base');
        kb = data; engine = AskFAQ.create(kb);
        return restoreHistory();
      })
      .then(function () {
        loading = false; log.setAttribute('aria-busy', 'false');
        setInputEnabled(true); input.focus();
      })
      .catch(function () {
        loading = false; log.setAttribute('aria-busy', 'false');
        kb = null; engine = null;
        if (typing.parentNode) typing.parentNode.removeChild(typing);
        var retry = errorBubble('I couldn’t load my answers just now. Please check your connection and try again, or contact Ankit directly.', 'Unavailable', 'Try again', function () { clearLog(); loadKB(); });
        setInputEnabled(false);
        if (retry) retry.focus();
      });
  }

  // Server mode only, and only for a visitor who already has an anonymous id (no id means nothing was ever saved).
  function restoreHistory() {
    var s = useServer() && !isOffline() ? readSid() : '';
    if (!s) { clearLog(); showWelcome(); return Promise.resolve(); }
    return api({ action: 'history', sessionId: s }, HISTORY_TIMEOUT).then(function (res) {
      var d = res.data;
      clearLog();
      if (res.ok && d && d.ok === true && d.conversationId && d.messages && d.messages.length) {
        convId = d.conversationId; showRestored(d.messages);
      } else {
        if (!res.ok) goOffline(retryMs(d));
        showWelcome();
      }
    }, function () { goOffline(); clearLog(); showWelcome(); });
  }

  // ---------- answering ----------
  function persist(text) {
    if (!convId || !useServer()) return;
    api({ action: 'record', sessionId: sid(), conversationId: convId, message: String(text).slice(0, 2000) }, TIMEOUT).then(function () {}, function () {});
  }

  // Resolves { r: answer, offline?, limited? }. Never rejects for server problems: the local FAQ is the fallback.
  function respond(q, retried) {
    if (!useServer()) return Promise.resolve({ r: engine.answer(q) });
    if (isOffline()) return Promise.resolve({ r: engine.answer(q), offline: true });
    return api({ action: 'message', sessionId: sid(), conversationId: convId || undefined, message: q }, TIMEOUT).then(function (res) {
      var d = res.data;
      if (res.ok && d && d.ok === true && typeof d.conversationId === 'string') {
        convId = d.conversationId; offlineNoted = false;
        if (d.fallback === false && typeof d.reply === 'string' && d.reply) return { r: { matched: true, id: 'ai', text: d.reply, links: [], next: [] } };
        var r = engine.answer(q);
        persist(r.text);
        return { r: r };
      }
      var code = d && d.error && d.error.code;
      if (!retried && convId && (code === 'CONVERSATION_CLOSED' || code === 'NOT_FOUND' || code === 'CONVERSATION_FULL')) {
        convId = null; return respond(q, true);
      }
      goOffline(code === 'RATE_LIMITED' ? retryMs(d) : 0);
      return { r: engine.answer(q), offline: true, limited: code === 'RATE_LIMITED' };
    }, function () {
      goOffline();
      return { r: engine.answer(q), offline: true };
    });
  }

  function ask(q) {
    if (!engine || busy) return;
    q = String(q).trim().slice(0, MAX);
    if (!q) return;
    lastQuestion = q;
    // Suggestion chips only belong to the latest answer: drop older ones so keyboard users don't tab through stale buttons.
    Array.prototype.slice.call(log.querySelectorAll('.achips')).forEach(function (c) { c.parentNode.removeChild(c); });
    addMsg('me', q);
    busy = true; sendBtn.disabled = true;
    var typing = addTyping(), started = Date.now();
    Promise.resolve().then(function () { return respond(q); }).then(function (out) {
      var wait = (!useServer() || out.offline) && !reduceMotion ? Math.max(0, THINK_MS - (Date.now() - started)) : 0;
      return new Promise(function (resolve) { setTimeout(function () { resolve(out); }, wait); });
    }).then(function (out) {
      if (typing.parentNode) typing.parentNode.removeChild(typing);
      if (out.offline && !offlineNoted) {
        offlineNoted = true;
        addMsg('note', out.limited
          ? 'You’re sending messages quickly, so I’ll answer from the built-in FAQ for a moment. This chat isn’t being saved right now.'
          : 'Saving is unavailable right now, so I’m answering from the built-in FAQ. This chat isn’t being saved.');
      }
      var r = out.r;
      addMsg('bot', r.text, { cls: r.matched ? '' : 'fb', tag: r.matched ? '' : 'Not in portfolio', links: r.links, chips: r.next });
    }).catch(function () {
      if (typing.parentNode) typing.parentNode.removeChild(typing);
      errorBubble('Something went wrong while answering. Please try again.', 'Error', 'Retry', function () { ask(lastQuestion); });
    }).then(function () { busy = false; onInput(); });
  }

  function submit() {
    var v = input.value.trim();
    if (!engine) return;
    if (!v) { hint.textContent = 'Type a question first.'; return; }
    input.value = ''; onInput();
    ask(v);
  }

  // Clear: start a fresh conversation. Server mode also closes the saved one (data stays until Delete or retention).
  function reset() {
    disarmDelete();
    if (useServer() && convId && sid()) api({ action: 'clear', sessionId: sid(), conversationId: convId }, TIMEOUT).then(function () {}, function () {});
    convId = null;
    if (!kb) { clearLog(); loadKB(); return; }
    busy = false; lastQuestion = '';
    clearLog(); showWelcome(); input.value = ''; onInput(); input.focus();
  }

  // Delete my data: two-step confirm, then erase every saved conversation of this visitor and rotate the anonymous id.
  function disarmDelete() {
    delArmed = false; clearTimeout(delTimer);
    if (delBtn) { delBtn.textContent = 'Delete'; }
  }
  function onDelete() {
    if (!delArmed) {
      delArmed = true; delBtn.textContent = 'Confirm?';
      hint.textContent = 'Press the button again to erase all your saved chats.';
      delTimer = setTimeout(function () { disarmDelete(); hint.textContent = ''; }, 5000);
      return;
    }
    disarmDelete(); hint.textContent = '';
    var s = readSid();
    if (!s) { forgetSession(); revokeAck(); syncUi(); clearLog(); showWelcome(); addMsg('bot', 'Nothing of yours was saved, so there is nothing to delete.'); return; }
    delBtn.disabled = true;
    var done = function (res) {
      delBtn.disabled = false;
      if (res && res.ok && res.data && res.data.ok === true) {
        forgetSession(); revokeAck(); syncUi(); busy = false; clearLog(); showWelcome();
        addMsg('bot', 'Your saved chats were deleted from the spreadsheet and saving is switched off. If you save chats again, a new anonymous ID is used.');
      } else {
        errorBubble('I couldn’t delete your saved chats right now. Please try again in a moment, or contact Ankit and he will remove them.', 'Not deleted');
      }
    };
    api({ action: 'delete', sessionId: s }, TIMEOUT).then(done, function () { done(null); });
  }

  function openPanel() {
    if (!panel) build();
    panel.hidden = false;
    panel.classList.remove('in'); void panel.offsetWidth; panel.classList.add('in');
    icon.setAttribute('aria-expanded', 'true');
    if (!kb) loadKB(); else input.focus();
  }

  function closePanel() {
    if (!panel || panel.hidden) return;
    panel.hidden = true;
    icon.setAttribute('aria-expanded', 'false');
  }

  icon.setAttribute('aria-haspopup', 'dialog');
  icon.setAttribute('aria-expanded', 'false');
  icon.setAttribute('aria-controls', 'askai-panel');
  icon.addEventListener('click', function () {
    if (panel && !panel.hidden) { closePanel(); } else { openPanel(); }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && panel && !panel.hidden) { closePanel(); icon.focus(); }
  });
})();
