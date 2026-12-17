// Run: node tests/faq.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const kb = JSON.parse(fs.readFileSync(path.join(root, 'chatbot/kb.json'), 'utf8'));
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const faq = require('../chatbot/faq-engine.js').create(kb);
let pass = 0, fail = 0;
const check = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.log('FAIL', name, '\n  ', e.message); } };

// query -> expected entry id (English, Hinglish, variants)
const cases = [
  ['How many years of experience does Ankit have?', 'years'],
  ['kitne saal ka anubhav hai?', 'years'],
  ['Where has he worked?', 'career'],
  ['show me his work history', 'career'],
  ['kahan kaam kiya hai aapne', 'career'],
  ['What does he do at Indianic?', 'current'],
  ['Tell me about Silvergrey', 'silvergrey'],
  ['Tell me about Vkaps', 'vkaps'],
  ['What are his core skills?', 'skills'],
  ['konsi technology aati hai', 'skills'],
  ["What's his tech stack?", 'skills'],
  ['Does he know Laravel well?', 'laravel'],
  ['Is he good at PHP?', 'laravel'],
  ['Does he know Node.js?', 'node'],
  ['any typescript experience', 'node'],
  ['Which databases does he use?', 'database'],
  ['Does he know PostgreSQL', 'database'],
  ['Does he use Redis for caching?', 'caching'],
  ['Does he know Docker?', 'devops'],
  ['Has he built Zapier apps?', 'integrations'],
  ['How does he handle API security?', 'security'],
  ['Tell me about his achievements', 'performance'],
  ['How does he handle performance?', 'performance'],
  ['Tell me about his projects', 'projects'],
  ['projects dikhao', 'projects'],
  ['Tell me about the wedding marketplace', 'p_wedding'],
  ['pharma project details', 'p_pharma'],
  ['Tell me about the support desk project', 'p_support'],
  ['What is he learning in AI?', 'ai'],
  ['does he know RAG and LLMs', 'ai'],
  ['What is his education?', 'education'],
  ['Which college did he attend', 'education'],
  ['Is he open to new roles?', 'availability'],
  ['Is he open to remote work', 'availability'],
  ['kahan rehte ho', 'availability'],
  ['How can I contact him?', 'contact'],
  ["What's his phone number", 'contact'],
  ['Can I get his resume', 'resume'],
  ['What is his expected salary?', 'private'],
  ['notice period?', 'private'],
  ['Why should we hire him?', 'whyhire'],
  ['Who is Ankit?', 'intro'],
  ['hello', 'greeting'],
  ['thanks!', 'thanks'],
  ['tell me a joke', 'offtopic'],
  ['what is the weather today', 'offtopic'],
  ['Does he know Nginx?', 'devops'],
  ['Does he know WebSockets?', 'p_fashion'],
  ['Tell me about the fashion marketplace project', 'p_fashion'],
  ['Does he know machine learning?', 'ai'],
  ['Will he relocate?', 'unknown'],
  ['Was Vkaps his first company?', 'vkaps'],
  ['asdfgh qwerty', 'unknown'],
  ['Does he know Rust and Kubernetes?', 'unknown'],
  ['', 'unknown'],
  ['   ', 'unknown']
];
cases.forEach(([q, id]) => check('"' + q + '" -> ' + id, () => {
  const r = faq.answer(q);
  assert.strictEqual(r.id, id, 'got ' + r.id + ' (score ' + r.score + ')');
}));

check('unknown has matched=false and contact links', () => {
  const r = faq.answer('qwertyuiop');
  assert.strictEqual(r.matched, false);
  assert.ok(r.links.length >= 1 && r.text === kb.unknown);
});
check('ML question gets the honest AI-learning answer, never a claim of ML experience', () => {
  const r = faq.answer('Does he know machine learning?');
  assert.ok(/not yet professional/.test(r.text) && !/machine learning/i.test(r.text));
});
check('input over 500 chars is truncated, does not throw', () => {
  const r = faq.answer('laravel '.repeat(300));
  assert.ok(r.text.length > 0);
});
check('non-string input is safe', () => {
  [null, undefined, 42, {}, []].forEach(v => assert.strictEqual(faq.answer(v).id === undefined, false));
});
check('HTML in input never appears in answers', () => {
  const r = faq.answer('<img src=x onerror=alert(1)> laravel');
  assert.ok(r.text.indexOf('<img') === -1);
});
check('all link hrefs use allowed schemes', () => {
  const ok = /^(https:\/\/|mailto:|tel:|#|Ankit_Purohit_Resume\.pdf$)/;
  const all = kb.contact.concat(...kb.entries.map(e => Array.isArray(e.links) ? e.links : []));
  all.forEach(l => assert.ok(ok.test(l.href), l.href));
});
check('KB fashion marketplace entry: independent, private, honest about scope, links to the on-page case study', () => {
  const e = kb.entries.find(x => x.id === 'p_fashion'); assert.ok(e);
  ['independent learning project', 'not employment work', 'private source', 'work in progress', 'no production deployment or customer traffic is claimed', 'does not claim to have written every module'].forEach(k => assert.ok(e.answer.includes(k), k));
  assert.ok(!/AWS|Kubernetes|Meilisearch|\d+\s?%/.test(e.answer)); assert.deepStrictEqual(e.links, [{ label: 'Read the case study', href: '#case-fashion' }]);
  assert.ok(html.includes('id="case-fashion"'));
  const cur = kb.entries.find(x => x.id === 'current').answer; assert.ok(/query optimisation/.test(cur) && /production support/.test(cur) && !/BullMQ|Socket\.IO/.test(cur), 'project-only tools must not appear in the employment answer');
});
check('KB availability states the notice period, and the resume entry links the published PDF', () => {
  const by = Object.fromEntries(kb.entries.map(e => [e.id, e]));
  assert.ok(/serving a notice period/.test(by.availability.answer) && /January 2027/.test(by.availability.answer));
  assert.ok(!/last working day/i.test(JSON.stringify(kb)));
  assert.ok(/download/.test(by.resume.answer) && by.resume.links.every(l => l.href === 'Ankit_Purohit_Resume.pdf'));
});
check('entry ids are unique and every entry has an answer', () => {
  const ids = kb.entries.map(e => e.id);
  assert.strictEqual(new Set(ids).size, ids.length);
  kb.entries.forEach(e => assert.ok(e.answer && e.answer.length > 10, e.id));
});
check('every "next" suggestion resolves to a real answer', () => {
  kb.entries.forEach(e => (e.next || []).concat(kb.suggestions).forEach(q => assert.ok(faq.answer(q).matched, e.id + ': ' + q)));
});
check('every in-page link in the KB points at an element that exists on the portfolio', () => {
  const links = kb.contact.concat(...kb.entries.map(e => Array.isArray(e.links) ? e.links : []));
  const anchors = links.map(l => l.href).filter(h => h.startsWith('#'));
  assert.ok(anchors.length >= 1);
  anchors.forEach(h => assert.ok(html.indexOf('id="' + h.slice(1) + '"') !== -1, h));
});

// Facts quoted in the KB must exist on the portfolio page.
const facts = ['ankit.purohit2042@gmail.com', '+91 95227 49437', 'linkedin.com/in/ankitpurohit2042', 'Jan 2025 – Present', 'Mar 2024 – Dec 2024',
  'Aug 2021 – Mar 2024', 'Aug 2019 – Aug 2021', 'Malwa Institute of Technology, Indore', '2014 – 2018', '6+ years', 'approximately 10 developers', 'Ahmedabad',
  'Indianic InfoTech Ltd', 'Silvergrey Technologies', 'Vkaps IT Solution', 'Backend Engineer and Laravel-focused opportunities', 'Senior Backend Engineer',
  'not represented as professional Node.js employment', 'client confidential', 'not all of it was my work',
  'Serving notice period; expected to join from January 2027.', 'Download Resume'];
facts.forEach(f => check('portfolio contains "' + f + '"', () => assert.ok(html.indexOf(f) !== -1)));
check('KB quotes each fact it relies on', () => {
  const s = JSON.stringify(kb);
  ['Jan 2025 – Present', 'Mar 2024 – Dec 2024', 'Aug 2021 – Mar 2024', 'Aug 2019 – Aug 2021', '2014 – 2018', '6+ years', '+91 95227 49437'].forEach(f => assert.ok(s.indexOf(f) !== -1, f));
});

console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
