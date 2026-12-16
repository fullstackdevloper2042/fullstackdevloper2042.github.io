// Run: node tests/resume.test.mjs
// Resume draft integrity, PDF text extraction, and page/resume parity. No network, no files written.
// While docs/resume/resume.draft.json is a DRAFT, NO resume PDF may exist in the repository (it would be published by GitHub Pages).
// Once the draft is APPROVED, the published PDF (Ankit_Purohit_Resume.pdf) must exist and is checked against the resume and the page.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { loadResume, renderMarkdown, buildPdf, isApproved, MD_PATH, PUBLISHED_PDF } from '../scripts/build-resume.mjs';
import { pdfText, pdfLines, normalize, controlChars, pdfInfo } from './pdf-text.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0, pending = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.log('FAIL', name, '\n  ', e.message.split('\n').slice(0, 3).join('\n   ')); } };

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const pageText = normalize(decode(html.slice(html.indexOf('<body')).replace(/<script[\s\S]*?<\/script>/g, '').replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ')));
const d = loadResume();
const FORBIDDEN = ['Meilisearch', '40M', '30–40', '~140', 'commits of my own', 'resume source records', 'Senior Laravel', 'DataTables', 'Socket.IO', 'BullMQ', 'Fashion multi-vendor', 'verified experience'];
const allStrings = (d) => [d.summary, ...d.skills.flatMap((g) => [g.group, ...g.items, g.note || '']), ...d.experience.flatMap((e) => [e.company, e.title, e.dates, ...e.bullets]), ...d.projects.flatMap((p) => [p.name, p.label, ...p.bullets]), d.education.degree, d.education.institution, d.education.years].filter(Boolean);

// ---------- draft data ----------
t('draft status is explicit and consistent', () => {
  assert.ok(['DRAFT', 'APPROVED'].includes(d.status));
  if (d.status === 'APPROVED') assert.ok(d.approvedBy && d.approvedOn, 'APPROVED needs approvedBy and approvedOn');
  else assert.ok(d.approvedBy === null && d.approvedOn === null);
});
t('every approval item has an id, fact, basis and question; ids are unique', () => {
  d.approvalItems.forEach((a) => { assert.ok(/^A\d+$/.test(a.id), 'bad id ' + a.id); ['fact', 'basis', 'question'].forEach((k) => assert.ok(a[k] && a[k].length > 5, a.id + '.' + k)); });
  assert.strictEqual(new Set(d.approvalItems.map((a) => a.id)).size, d.approvalItems.length);
});
t('excluded claims are recorded and none of them appears in the resume data', () => {
  ['40M', 'Meilisearch', '140 commits', '30–40%', 'resume source records'].forEach((c) => assert.ok(d.excludedClaims.some((x) => x.claim.includes(c)), 'not recorded as excluded: ' + c));
  const blob = allStrings(d).join('\n'); FORBIDDEN.forEach((f) => assert.ok(!blob.includes(f), 'resume data contains: ' + f));
});
t('held claims and deferred skills are recorded, and none of the held items is on the page', () => {
  assert.ok(d.heldClaims.length >= 5);
  d.heldClaims.forEach((h) => { assert.ok(/^H\d+$/.test(h.id), h.id); ['claim', 'where', 'reason'].forEach((k) => assert.ok(h[k] && h[k].length > 10, h.id + '.' + k)); });
  ['Fashion multi-vendor', 'Socket.IO', 'BullMQ'].forEach((c) => assert.ok(d.heldClaims.some((h) => h.claim.includes(c)), 'not recorded as held: ' + c));
  ['Fashion multi-vendor', 'Socket.IO', 'BullMQ'].forEach((c) => assert.ok(!html.includes(c), 'held claim is on the page: ' + c));
  assert.ok(d.deferredSkills.items.length > 3);
  const resumeSkills = new Set(d.skills.flatMap((g) => g.items)); d.deferredSkills.items.forEach((x) => assert.ok(!resumeSkills.has(x), 'deferred skill is also in the resume: ' + x));
});
t('RESUME_DRAFT.md is generated from the JSON and up to date', () => {
  assert.strictEqual(fs.readFileSync(MD_PATH, 'utf8'), renderMarkdown(d));
});
t('the review document marks the draft as not approved while it is a draft', () => {
  const md = fs.readFileSync(MD_PATH, 'utf8');
  assert.ok(isApproved(d) || /DRAFT, NOT APPROVED/.test(md));
});

// ---------- generated PDF: text extraction ----------
const pdf = buildPdf(d, { draft: false });
const draftPdf = buildPdf(d, { draft: true });
const text = pdfText(pdf), ntext = normalize(text);
t('PDF is valid structure: header, xref offsets, EOF, 1+ pages, language and metadata', () => {
  const s = pdf.toString('latin1'); assert.ok(s.startsWith('%PDF-1.4') && s.trimEnd().endsWith('%%EOF'));
  const sx = +s.match(/startxref\s+(\d+)/)[1]; assert.ok(s.slice(sx).startsWith('xref'));
  const offs = [...s.slice(sx).matchAll(/(\d{10}) 00000 n/g)].map((m) => +m[1]); assert.ok(offs.length > 4);
  offs.forEach((o, i) => assert.ok(new RegExp('^' + (i + 1) + ' 0 obj').test(s.slice(o)), 'xref offset wrong for object ' + (i + 1)));
  const info = pdfInfo(pdf); assert.strictEqual(info.lang, 'en-US'); assert.strictEqual(info.title, 'Ankit Purohit - Resume'); assert.strictEqual(info.author, 'Ankit Purohit');
  assert.ok(info.pages >= 1 && info.pages <= 2, 'pages ' + info.pages);
});
t('PDF text layer has no control characters and proper bullets and dashes', () => {
  assert.deepStrictEqual(controlChars(text), []);
  assert.ok(text.includes('•') && text.includes('–'));
});
t('PDF text contains the full resume content in reading order', () => {
  const order = [d.header.name.toUpperCase(), 'PROFESSIONAL SUMMARY', 'CORE TECHNICAL SKILLS', 'PROFESSIONAL EXPERIENCE', 'SELECTED PROJECTS', 'EDUCATION'];
  let last = -1; order.forEach((h) => { const i = ntext.indexOf(h); assert.ok(i > last, 'section out of order or missing: ' + h); last = i; });
  [d.header.email, d.header.phone, d.header.linkedin, d.header.github, d.header.website, d.summary, ...d.experience.flatMap((e) => [`${e.company} | ${e.title} | ${e.dates}`, ...e.bullets]), ...d.projects.flatMap((p) => [`${p.name} (${p.label})`, ...p.bullets]), ...d.skills.map((g) => g.items.join(', '))]
    .forEach((s) => assert.ok(ntext.includes(normalize(s)), 'not in extracted PDF text: ' + s.slice(0, 60)));
});
t('PDF text contains none of the excluded claims; the draft banner appears only on the draft copy', () => {
  FORBIDDEN.forEach((f) => assert.ok(!ntext.includes(f), f));
  assert.ok(!ntext.includes('DRAFT FOR REVIEW')); assert.ok(normalize(pdfText(draftPdf)).includes('DRAFT FOR REVIEW - NOT APPROVED FOR PUBLICATION'));
  assert.strictEqual(pdfInfo(draftPdf).title, 'Ankit Purohit - Resume (DRAFT)');
});
t('PDF generation is deterministic', () => { assert.ok(buildPdf(d).equals(buildPdf(d))); });
t('PDF extraction is line-oriented: the name line comes first and is readable', () => { assert.strictEqual(pdfLines(pdf)[0], 'ANKIT PUROHIT'); });

// ---------- page / resume parity ----------
t('every resume bullet, role, date and project name is also on the page', () => {
  const must = [...d.experience.flatMap((e) => [e.company, e.title, e.dates, ...e.bullets]), ...d.projects.flatMap((p) => [p.name, p.label, ...p.bullets]), d.education.degree, d.education.institution, d.education.years, d.header.email, d.header.phone, d.header.linkedin, d.header.github, d.header.location.split(',')[0]];
  const missing = must.filter((s) => !pageText.includes(normalize(s))); assert.deepStrictEqual(missing, [], 'resume facts not on the page: ' + missing.join(' | '));
});
t('availability section: present, on the page, in the review document and in the PDF, with no exact date', () => {
  const a = d.availability; assert.ok(a);
  assert.strictEqual(a.summary, 'Serving notice period; expected to join from January 2027.');
  assert.ok(pageText.includes(a.summary), 'page must state the same availability text');
  assert.ok(ntext.includes('Availability: ' + a.summary), 'PDF must include availability');
  assert.ok(fs.readFileSync(MD_PATH, 'utf8').includes('### Availability') && fs.readFileSync(MD_PATH, 'utf8').includes(a.summary));
  assert.strictEqual(a.expectedLastWorkingDay, 'End of December 2026'); assert.ok(!/\d/.test(a.expectedLastWorkingDay.replace('2026', '')), 'no exact day');
  assert.strictEqual(a.employmentDates, d.experience[0].dates); assert.strictEqual(d.experience[0].dates, 'Jan 2025 – Present');
  assert.ok(a.currentEmployer === d.experience[0].company && a.currentDesignation === d.experience[0].title);
  assert.ok(d.approvalItems.some((x) => x.id === 'A14'), 'availability needs an approval item');
  assert.strictEqual(d.status, 'DRAFT'); assert.strictEqual(d.approvedBy, null);
});
t('the resume skills and the page skills are the same set (no skill on one side only)', () => {
  const skillsHtml = html.slice(html.indexOf('id="skills"'), html.indexOf('id="projects"'));
  const pageSkills = [...skillsHtml.matchAll(/<span class="tag[^"]*">([^<]*)<\/span>/g)].map((m) => decode(m[1])).sort();
  const resumeSkills = d.skills.flatMap((g) => g.items).sort();
  assert.deepStrictEqual(resumeSkills, pageSkills);
});
t('the page lists exactly the resume employment entries (same order, titles, dates)', () => {
  const jobs = [...html.matchAll(/<article class="role"><div class="dates">([^<]*)<\/div><div><h3>([^<]*)<\/h3><p class="company">([^<]*)<\/p>/g)].map((m) => [decode(m[3]), decode(m[1]), decode(m[2])]);
  assert.deepStrictEqual(jobs, d.experience.map((e) => [e.company, e.dates, e.title]));
});
t('the page lists exactly the resume projects with the same labels', () => {
  const projects = [...html.matchAll(/<span class="pill[^"]*">([^<]*)<\/span><span class="mono">CASE \d+<\/span><\/div>\s*<h3>([^<]*)<\/h3>/g)].map((m) => [decode(m[2]), decode(m[1])]);
  assert.deepStrictEqual(projects, d.projects.map((p) => [p.name, p.label]));
});
t('resume and page agree on the experience claim and the Node.js distinction', () => {
  assert.ok(d.summary.includes('6+ years') && pageText.includes('6+ years'));
  assert.ok(/Node\.js, Express\.js and TypeScript through engineering projects/.test(d.summary) && /not professional employment/.test(d.skills.find((g) => g.group === 'Node.js project work').note));
  assert.ok(/not represented as professional Node\.js employment/.test(pageText), 'the page must state the Node.js distinction too');
});

// ---------- the published PDF ----------
const published = path.join(root, PUBLISHED_PDF);
t('the page does not link the unapproved resume PDF (resume CTAs are email requests)', () => { assert.ok(!/\.pdf/i.test(html.replace(/<script[\s\S]*?<\/script>/g, ''))); assert.ok((html.match(/subject=Resume%20request/g) || []).length === 3); });
const findPdfs = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (['node_modules', '.git'].includes(e.name) ? [] : e.isDirectory() ? findPdfs(path.join(dir, e.name)) : /\.pdf$/i.test(e.name) ? [path.relative(root, path.join(dir, e.name))] : []));
if (isApproved(d)) {
  t('APPROVED: the published PDF exists', () => { assert.ok(fs.existsSync(published), PUBLISHED_PDF + ' must be published once the resume is approved'); });
  const pub = fs.existsSync(published) ? fs.readFileSync(published) : null, ptext = pub ? normalize(pdfText(pub)) : '';
  t('APPROVED: published PDF text matches the approved resume and has no excluded claims or control characters', () => {
    assert.ok(pub, 'published PDF missing');
    assert.deepStrictEqual(controlChars(pdfText(pub)), []); FORBIDDEN.forEach((f) => assert.ok(!ptext.includes(f), f));
    allStrings(d).filter((s) => s.length > 3).forEach((s) => assert.ok(ptext.includes(normalize(s)), 'missing from published PDF: ' + s.slice(0, 60)));
    const info = pdfInfo(pub); assert.ok(info.lang && info.title && info.author && !/anonymous/.test(info.title + info.author));
  });
} else {
  t('DRAFT: no resume PDF is published (none in the repository, and the site URL has no file behind it)', () => {
    assert.ok(!fs.existsSync(published), PUBLISHED_PDF + ' must not exist while the resume is a draft');
    assert.deepStrictEqual(findPdfs(root), [], 'unexpected PDF files in the repository');
    assert.strictEqual(d.publishedResume && d.publishedResume.status, 'NONE', 'resume.draft.json must record that no PDF is published');
    assert.ok(fs.readFileSync(MD_PATH, 'utf8').includes('Published resume PDF: NONE'));
  });
  t('DRAFT: the README states that no final resume PDF is published', () => { assert.ok(/No final resume PDF is currently published/.test(fs.readFileSync(path.join(root, 'README.md'), 'utf8'))); });
  t('DRAFT: the approval gate still refuses to write the published PDF', () => {
    assert.ok(!isApproved(d) && d.approvedBy === null && d.approvedOn === null);
    const r = spawnSync(process.execPath, [path.join(root, 'scripts/build-resume.mjs'), '--pdf', path.join(os.tmpdir(), PUBLISHED_PDF)], { encoding: 'utf8' });
    assert.notStrictEqual(r.status, 0); assert.ok(/not approved/.test(r.stderr)); assert.ok(!fs.existsSync(path.join(os.tmpdir(), PUBLISHED_PDF)), 'gate wrote a file');
  });
  pending++;
  console.log('PENDING  published-PDF content checks are not enforced: resume status is ' + d.status + ' and no PDF is published (approval required).');
  console.log('         To publish after approval: node scripts/build-resume.mjs --pdf ' + PUBLISHED_PDF + ', then switch the Request resume links back to the PDF.');
}

console.log(pass + ' passed, ' + fail + ' failed' + (pending ? ', ' + pending + ' pending (resume not approved)' : ''));
process.exit(fail ? 1 : 0);
