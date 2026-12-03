// In-memory Apps Script runtime for tests. It reproduces the real behaviours that bite:
//  - range/grid bounds (writing past getMaxRows throws), dimension checks on setValues
//  - Sheets auto-conversion of ISO strings to Dates, numeric strings to numbers and "=..." to formulas
//    unless the cell format is plain text '@'
//  - LockService is not re-entrant (a nested waitLock while held fails, like a timeout)
//  - CacheService honours TTL against the mock clock
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const GS_DIR = path.join(__dirname, '..', 'backend', 'apps-script');
const FILES = ['Security.gs', 'Database.gs', 'GeminiProvider.gs', 'OpenAIProvider.gs', 'ClaudeProvider.gs', 'AIProvider.gs', 'Code.gs', 'Setup.gs'];

const isDateStr = v => /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/.test(v);

function createEnv(opts = {}) {
  const st = {
    now: new Date(opts.now || '2026-12-04T10:00:00.000Z'),
    props: Object.assign({ SPREADSHEET_ID: 'sheet-id-0001', WORKER_SHARED_SECRET: 's'.repeat(48), ACTIVE_AI_PROVIDER: '' }, opts.props || {}),
    cache: new Map(), lockHeld: false, lockAcquires: 0, calls: {}, hooks: {}, failures: {}, triggers: [], logs: [], errors: [], urlFetch: 0
  };
  const count = k => { st.calls[k] = (st.calls[k] || 0) + 1; };
  const fail = k => { if (st.failures[k]) throw new Error('Simulated Sheets failure: ' + k); };

  class Sheet {
    constructor(name) { this.name = name; this.data = []; this.fmt = []; this.maxRows = 1000; this.maxCols = 26; }
    _row(arr, r) { while (arr.length <= r) arr.push([]); return arr[r]; }
    getName() { return this.name; }
    getMaxRows() { return this.maxRows; }
    getLastColumn() { return this.maxCols; }
    setFrozenRows() {}
    getLastRow() {
      if (st.hooks.onGetLastRow) st.hooks.onGetLastRow(this);
      for (let r = this.data.length - 1; r >= 0; r--) if ((this.data[r] || []).some(v => v !== '' && v != null)) return r + 1;
      return 0;
    }
    insertRowsAfter(after, n) { count('insertRowsAfter'); this.maxRows += n; }
    deleteRows(start, n) {
      count('deleteRows');
      if (start < 1 || n < 1 || start + n - 1 > this.maxRows) throw new Error('Invalid deleteRows');
      this.data.splice(start - 1, n); this.fmt.splice(start - 1, n); this.maxRows -= n;
    }
    getRange(r, c, nr = 1, nc = 1) {
      if (!(r >= 1 && c >= 1 && nr >= 1 && nc >= 1) || r + nr - 1 > this.maxRows || c + nc - 1 > this.maxCols)
        throw new Error('The coordinates or dimensions of the range are invalid.');
      return new Range(this, r, c, nr, nc);
    }
  }
  class Range {
    constructor(sheet, r, c, nr, nc) { Object.assign(this, { sheet, r, c, nr, nc }); }
    getRow() { return this.r; }
    _get(i, j) { const v = (this.sheet.data[this.r - 1 + i] || [])[this.c - 1 + j]; return v === undefined || v === null ? '' : v; }
    getValues() { fail(this.sheet.name + ':getValues'); count('getValues'); return Array.from({ length: this.nr }, (_, i) => Array.from({ length: this.nc }, (_, j) => this._get(i, j))); }
    getValue() { return this.getValues()[0][0]; }
    setNumberFormat(f) { return this.setNumberFormats(Array.from({ length: this.nr }, () => Array(this.nc).fill(f))); }
    setNumberFormats(f) {
      if (f.length !== this.nr || f[0].length !== this.nc) throw new Error('Format dimension mismatch');
      for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sheet._row(this.sheet.fmt, this.r - 1 + i)[this.c - 1 + j] = f[i][j];
      return this;
    }
    setValues(v) {
      fail(this.sheet.name + ':setValues'); count('setValues');
      if (st.hooks.beforeSetValues) st.hooks.beforeSetValues(this.sheet, this);
      if (!Array.isArray(v) || v.length !== this.nr || v.some(x => x.length !== this.nc)) throw new Error('The number of rows or columns in the data does not match the range.');
      for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) {
        const row = this.sheet._row(this.sheet.data, this.r - 1 + i);
        const f = (this.sheet.fmt[this.r - 1 + i] || [])[this.c - 1 + j] || 'General';
        let x = v[i][j];
        if (f !== '@' && typeof x === 'string') {          // Sheets "helpfully" converts typed text
          if (x.startsWith('=')) x = '#FORMULA:' + x;
          else if (isDateStr(x)) x = new Date(x);
          else if (/^-?\d+(\.\d+)?$/.test(x)) x = Number(x);
        }
        row[this.c - 1 + j] = x;
      }
      return this;
    }
    setValue(x) { return this.setValues(Array.from({ length: this.nr }, () => Array(this.nc).fill(x))); }
    createTextFinder(text) { return new Finder(this, text); }
  }
  class Finder {
    constructor(range, text) { this.range = range; this.text = String(text); this.cs = false; this.entire = false; }
    matchCase(b) { this.cs = b; return this; }
    matchEntireCell(b) { this.entire = b; return this; }
    findAll() {
      count('findAll');
      const out = [];
      for (let i = 0; i < this.range.nr; i++) for (let j = 0; j < this.range.nc; j++) {
        let v = this.range._get(i, j); if (v instanceof Date) v = v.toISOString(); v = String(v);
        let a = v, b = this.text; if (!this.cs) { a = a.toLowerCase(); b = b.toLowerCase(); }
        if (this.entire ? a === b : a.includes(b)) out.push(new Range(this.range.sheet, this.range.r + i, this.range.c + j, 1, 1));
      }
      return out;
    }
    findNext() { return this.findAll()[0] || null; }
  }
  const ss = {
    sheets: [],
    getSheetByName(n) { return this.sheets.find(s => s.name === n) || null; },
    insertSheet(n) { if (this.getSheetByName(n)) throw new Error('A sheet with that name already exists.'); const s = new Sheet(n); this.sheets.push(s); count('insertSheet'); return s; },
    getSheets() { return this.sheets; }
  };

  const sandbox = {
    console: { log: m => st.logs.push(String(m)), warn: m => st.logs.push(String(m)), error: m => st.errors.push(String(m)) },
    Logger: { log: m => st.logs.push(String(m)) },
    SpreadsheetApp: { openById(id) { fail('open'); if (id !== (st.ssId || 'sheet-id-0001')) throw new Error('Unexpected error while getting the method or property openById'); return ss; } },
    LockService: { getScriptLock: () => ({
      waitLock() { if (st.lockHeld) throw new Error('Lock timeout'); st.lockHeld = true; st.lockAcquires++; },
      releaseLock() { st.lockHeld = false; } }) },
    CacheService: { getScriptCache: () => ({
      get: k => { const e = st.cache.get(k); if (!e) return null; if (e.exp <= st.now.getTime()) { st.cache.delete(k); return null; } return e.v; },
      put: (k, v, ttl = 600) => { st.cache.set(k, { v: String(v), exp: st.now.getTime() + ttl * 1000 }); },
      remove: k => st.cache.delete(k) }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in st.props ? st.props[k] : null), setProperty: (k, v) => { st.props[k] = v; } }) },
    Utilities: { getUuid: () => crypto.randomUUID(), newBlob: s => ({ getBytes: () => Buffer.from(String(s), 'utf8') }) },
    ContentService: { MimeType: { JSON: 'JSON' }, createTextOutput: t => ({ setMimeType() { return this; }, getContent: () => t }) },
    ScriptApp: {
      getProjectTriggers: () => st.triggers.slice(),
      deleteTrigger: t => { st.triggers = st.triggers.filter(x => x !== t); },
      newTrigger: fn => ({ timeBased() { return this; }, everyDays() { return this; }, atHour(h) { this.h = h; return this; }, create() { const t = { getHandlerFunction: () => fn, hour: this.h }; st.triggers.push(t); return t; } })
    },
    UrlFetchApp: { fetch() { st.urlFetch++; throw new Error('UrlFetchApp must not be used in Phase 4A'); } }
  };
  const ctx = vm.createContext(sandbox);
  FILES.forEach(f => vm.runInContext(fs.readFileSync(path.join(GS_DIR, f), 'utf8'), ctx, { filename: f }));
  ctx.Clock.now = () => new Date(st.now);

  const env = {
    st, ctx, ss,
    run: code => vm.runInContext(code, ctx),
    setNow: d => { st.now = new Date(d); },
    advance: ms => { st.now = new Date(st.now.getTime() + ms); },
    // Calls doPost like the Worker would and returns the parsed JSON response.
    post(body, o = {}) {
      ctx.__resetExecution = true; vm.runInContext('_ss = null', ctx); // Apps Script re-initialises globals on every execution
      const raw = o.raw !== undefined ? o.raw : JSON.stringify(Object.assign({ secret: st.props.WORKER_SHARED_SECRET }, body));
      return JSON.parse(ctx.doPost({ postData: { contents: raw } }).getContent());
    },
    sheet: name => ss.getSheetByName(name),
    rows: name => { const s = ss.getSheetByName(name); const out = []; if (!s) return out; for (let r = 1; r < s.getLastRow(); r++) out.push((s.data[r] || []).slice(0, 8)); return out; }
  };
  return env;
}

module.exports = { createEnv, GS_DIR, FILES };
