// Run: node tests/resume.test.mjs
// Resume draft integrity, PDF text extraction, and page/resume parity. No network, no files written.
// docs/resume/resume.draft.json stays a DRAFT. The published PDF (Ankit_Purohit_Resume.pdf) is an externally approved file, pinned by SHA-256.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { loadResume, renderMarkdown, buildPdf, isApproved, checkPublication, sha256File, MD_PATH, V2_JSON_PATH, V2_MD_PATH, PUBLISHED_PDF } from '../scripts/build-resume.mjs';
import { pdfText, pdfLines, normalize, controlChars, pdfInfo } from './pdf-text.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0, pending = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.log('FAIL', name, '\n  ', e.message.split('\n').slice(0, 3).join('\n   ')); } };

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const pageText = normalize(decode(html.slice(html.indexOf('<body')).replace(/<script[\s\S]*?<\/script>/g, '').replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ')));
const d = loadResume();
const d2 = loadResume(V2_JSON_PATH); // v2 draft: the content the page now shows (not published as a PDF)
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
  // H1 (marketplace) and H2 (Socket.IO, BullMQ) were resolved on 2026-12-17 after a read-only review of the private repository; H3 (team-stack items as personal skills) is still held.
  ['H1', 'H2'].forEach((id) => assert.ok(/Reviewed|present in the private/.test(d.heldClaims.find((h) => h.id === id).resolution || ''), id + ' needs a recorded resolution'));
  ['Fashion marketplace platform', 'Socket.IO', 'BullMQ'].forEach((c) => assert.ok(html.includes(c), 'resolved claim should now be on the page: ' + c));
  ['fashion-ecommerce', 'Fashion multi-vendor'].forEach((c) => assert.ok(!html.includes(c), 'must not be on the page: ' + c));
  const skillsHtml = html.slice(html.indexOf('id="skills"'), html.indexOf('id="capabilities"')); ['Stripe', 'Twilio', 'AWS S3', 'DomPDF', 'PrimeVue'].forEach((c) => assert.ok(!skillsHtml.includes(c), 'H3 item listed as a skill: ' + c));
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
t('every v2 resume bullet, role, date and project name is also on the page', () => {
  const must = [...d2.experience.flatMap((e) => [e.company, e.title, e.dates, ...e.bullets]), ...d2.projects.flatMap((p) => [p.name, p.label, ...p.bullets]), d.education.degree, d.education.institution, d.education.years, d.header.email, d.header.phone, d.header.linkedin, d.header.github, d.header.location.split(',')[0]];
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
  const skillsHtml = html.slice(html.indexOf('id="skills"'), html.indexOf('id="capabilities"'));
  const pageSkills = [...skillsHtml.matchAll(/<span class="tag[^"]*">([^<]*)<\/span>/g)].map((m) => decode(m[1])).sort();
  const resumeSkills = d2.skills.flatMap((g) => g.items).sort();
  assert.deepStrictEqual(resumeSkills, pageSkills);
});
t('the page lists exactly the resume employment entries (same order, titles, dates)', () => {
  const jobs = [...html.matchAll(/<article class="role"><div class="dates">([^<]*)<\/div><div><h3>([^<]*)<\/h3><p class="company">([^<]*)<\/p>/g)].map((m) => [decode(m[3]), decode(m[1]), decode(m[2])]);
  assert.deepStrictEqual(jobs, d2.experience.map((e) => [e.company, e.dates, e.title]));
});
t('the page lists exactly the resume projects with the same labels', () => {
  const projects = [...html.matchAll(/<span class="pill[^"]*">([^<]*)<\/span><span class="mono">CASE \d+<\/span><\/div>\s*<h3>([^<]*)<\/h3>/g)].map((m) => [decode(m[2]), decode(m[1])]);
  assert.deepStrictEqual(projects, d2.projects.map((p) => [p.name, p.label]));
});
t('resume and page agree on the experience claim and the Node.js distinction', () => {
  assert.ok(d.summary.includes('6+ years') && pageText.includes('6+ years'));
  assert.ok(/Node\.js, Express\.js and TypeScript through engineering projects/.test(d.summary) && /not professional employment/.test(d.skills.find((g) => g.group === 'Node.js project work').note));
  assert.ok(/not represented as professional Node\.js employment/.test(pageText), 'the page must state the Node.js distinction too');
});

// ---------- resume v2 draft (separate from the published PDF) ----------
t('v2 is a clearly marked draft: not approved, no approver, no PDF, generated review document is current', () => {
  assert.strictEqual(d2.status, 'DRAFT'); assert.strictEqual(d2.approvedBy, null); assert.strictEqual(d2.approvedOn, null); assert.ok(!isApproved(d2));
  assert.strictEqual(d2.docTitle, 'Resume v2 (DRAFT)'); assert.strictEqual(d2.publishedResume.status, 'NOT_PUBLISHED'); assert.ok(!d2.publishedResume.sha256);
  assert.strictEqual(fs.readFileSync(V2_MD_PATH, 'utf8'), renderMarkdown(d2)); assert.ok(/^# Resume v2 \(DRAFT\): DRAFT, NOT APPROVED/.test(fs.readFileSync(V2_MD_PATH, 'utf8')));
  assert.ok(!fs.readdirSync(path.join(root, 'docs/resume')).some((f) => /\.pdf$/i.test(f)), 'no v2 PDF may be committed');
});
t('v2 keeps the confirmed facts and adds only the new reviewed content', () => {
  assert.deepStrictEqual(d2.experience.slice(1), d.experience.slice(1)); assert.strictEqual(d2.experience[0].company, 'Indianic InfoTech Ltd'); assert.strictEqual(d2.experience[0].title, 'Laravel Developer'); assert.strictEqual(d2.experience[0].dates, 'Jan 2025 – Present'); assert.strictEqual(d2.experience[0].bullets.length, 6);
  assert.deepStrictEqual(d2.availability, d.availability); assert.deepStrictEqual(d2.header, d.header); assert.deepStrictEqual(d2.education, d.education);
  assert.deepStrictEqual(d2.projects.slice(0, 3), d.projects); const fm = d2.projects[3]; assert.strictEqual(fm.name, 'Fashion marketplace platform'); assert.strictEqual(fm.label, 'Independent / learning project');
  const blob = JSON.stringify([d2.experience, d2.projects, d2.skills]); ['Meilisearch', '40M', '30–40', 'Fashion multi-vendor', 'fashion-ecommerce', 'DataTables'].forEach((f) => assert.ok(!blob.includes(f), 'excluded claim in v2: ' + f));
  const node = d2.skills.find((g) => g.group === 'Node.js project work'); assert.ok(node.items.includes('BullMQ') && node.items.includes('Socket.IO') && /not professional employment/.test(node.note));
  assert.ok(!d2.experience.flatMap((e) => e.bullets).join(' ').match(/BullMQ|Socket\.IO/), 'project-only tools must not appear in employment bullets');
  ['A15', 'A16'].forEach((id) => assert.ok(d2.approvalItems.some((a) => a.id === id), 'v2 needs approval item ' + id));
});
t('the published v1 approval record is untouched by v2', () => {
  assert.strictEqual(d.publishedResume.sha256, '4e498fedeb95c1edc6c55986cc55549f0bfbe79b1116a80de1a1bf903a8165d5'); assert.strictEqual(d.publishedResume.approvedOn, '2026-12-31'); assert.strictEqual(d.publishedResume.previousApproval.sha256, '85a1d0236637b58a9273873eef3b5e24e5f63d8bbfca9750551e84ccba956122'); assert.strictEqual(d.status, 'DRAFT');
});

// ---------- the published PDF (externally approved file; the canonical draft stays DRAFT) ----------
const published = path.join(root, PUBLISHED_PDF);
const findPdfs = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (['node_modules', '.git'].includes(e.name) ? [] : e.isDirectory() ? findPdfs(path.join(dir, e.name)) : /\.pdf$/i.test(e.name) ? [path.relative(root, path.join(dir, e.name))] : []));
const pr = d.publishedResume;
t('publication approval is recorded: exact file, source filename, SHA-256, approver and date', () => {
  assert.strictEqual(pr.status, 'EXTERNAL_PDF_APPROVED'); assert.strictEqual(pr.file, PUBLISHED_PDF);
  assert.strictEqual(pr.sourceFilename, 'Ankit_Purohit_Senior_Backend_Engineer_Resume.pdf');
  assert.strictEqual(pr.approvedBy, 'Ankit Purohit'); assert.strictEqual(pr.approvedOn, '2026-12-31'); assert.strictEqual(pr.previousApproval.approvedOn, '2026-12-16'); assert.ok(/phone number/.test(pr.revisionNote));
  assert.ok(/^[0-9a-f]{64}$/.test(pr.sha256)); assert.ok(/NOT approval of the canonical draft/.test(pr.scope));
});
t('the published PDF exists, matches the approved SHA-256, and is a one-page PDF', () => {
  assert.ok(fs.existsSync(published), PUBLISHED_PDF + ' must exist'); assert.strictEqual(sha256File(published), pr.sha256);
  const b = fs.readFileSync(published), s = b.toString('latin1');
  assert.ok(s.startsWith('%PDF-') && s.trimEnd().endsWith('%%EOF')); assert.strictEqual(pdfInfo(b).pages, 1, 'one page'); assert.ok(b.length < 500000);
  assert.deepStrictEqual(findPdfs(root), [PUBLISHED_PDF], 'the published PDF must be the only PDF in the repository');
});
t('the approval does NOT approve the canonical draft: status DRAFT, no approver, A1-A12 and A14 unresolved, A13 absent', () => {
  assert.strictEqual(d.status, 'DRAFT'); assert.strictEqual(d.approvedBy, null); assert.strictEqual(d.approvedOn, null); assert.ok(!isApproved(d));
  const ids = d.approvalItems.map((x) => x.id); [...Array(12)].map((_, i) => 'A' + (i + 1)).filter((x) => x !== 'A13').forEach((x) => assert.ok(ids.includes(x), x + ' must stay unresolved')); assert.ok(ids.includes('A14')); assert.ok(!ids.includes('A13'));
  assert.ok(/Published resume PDF: EXTERNAL_PDF_APPROVED/.test(fs.readFileSync(MD_PATH, 'utf8')) && fs.readFileSync(MD_PATH, 'utf8').includes(pr.sha256));
});
t('the publication gate rejects a modified or missing PDF and an unrecorded approval', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pubgate-'));
  try {
    assert.ok(!checkPublication(d, tmp).ok && /missing/.test(checkPublication(d, tmp).reason), 'missing file must fail');
    fs.copyFileSync(published, path.join(tmp, PUBLISHED_PDF)); assert.ok(checkPublication(d, tmp).ok, 'exact copy passes');
    fs.appendFileSync(path.join(tmp, PUBLISHED_PDF), '\n% tampered'); const r = checkPublication(d, tmp); assert.ok(!r.ok && /checksum/.test(r.reason), 'modified file must fail');
    const none = { ...d, publishedResume: { status: 'NONE' } }; assert.ok(!checkPublication(none, tmp).ok, 'a PDF with no recorded approval must fail');
    assert.ok(!checkPublication({ ...d, publishedResume: { ...pr, sha256: 'x' } }, tmp).ok && !checkPublication({ ...d, publishedResume: { ...pr, approvedBy: null } }, tmp).ok);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
t('the CLI gate passes for the repository and the generator refuses to overwrite the approved PDF', () => {
  const c = spawnSync(process.execPath, [path.join(root, 'scripts/build-resume.mjs'), '--check'], { encoding: 'utf8' }); assert.strictEqual(c.status, 0, c.stderr); assert.ok(/matches the approved SHA-256/.test(c.stdout));
  const r = spawnSync(process.execPath, [path.join(root, 'scripts/build-resume.mjs'), '--pdf', path.join(os.tmpdir(), PUBLISHED_PDF)], { encoding: 'utf8' });
  assert.notStrictEqual(r.status, 0); assert.ok(/externally approved/.test(r.stderr)); assert.ok(sha256File(published) === pr.sha256);
});
t('the page links the published PDF exactly three times, with no email-request CTA', () => {
  const body = html.replace(/<script[\s\S]*?<\/script>/g, ''); assert.strictEqual((body.match(/href="\/Ankit_Purohit_Resume\.pdf" download/g) || []).length, 3); assert.ok(!/Resume%20request/.test(body));
});
t('the README documents the external-PDF approval mechanism and the checksum', () => {
  const r = fs.readFileSync(path.join(root, 'README.md'), 'utf8'); assert.ok(/externally approved/i.test(r) && r.includes(pr.sha256) && /SHA-256/.test(r) && /does \*\*not\*\* approve the canonical draft/.test(r));
  assert.ok(!/No final resume PDF is currently published/.test(r));
});
t('the published PDF omits the held and excluded claims it was not approved for (checked on the draft sources)', () => {
  const js = JSON.stringify(d.experience) + JSON.stringify(d.projects) + JSON.stringify(d.skills); ['Socket.IO', 'BullMQ', 'fashion', 'Meilisearch', '40M'].forEach((f) => assert.ok(!js.toLowerCase().includes(f.toLowerCase()), f));
});
pending++;
console.log('PENDING  canonical-draft approval (A1-A12, A14) is still open; only the exact PDF above is approved for publication.');

console.log(pass + ' passed, ' + fail + ' failed' + (pending ? ', ' + pending + ' pending (resume not approved)' : ''));
process.exit(fail ? 1 : 0);
