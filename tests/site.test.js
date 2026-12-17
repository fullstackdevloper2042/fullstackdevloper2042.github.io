// Run: node tests/site.test.js
// Static checks of index.html and the SEO files. These do NOT execute JavaScript or render the page:
// they prove what a crawler, ATS or AI reader sees in the HTML itself. Browser behaviour is checked separately.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const html = read('index.html');
const fixture = JSON.parse(read('tests/fixtures/original-content.json'));
let pass = 0, fail = 0;
const check = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.log('FAIL', name, '\n  ', e.message); } };

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const body = html.slice(html.indexOf('<body'));
const noScript = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '');
const staticText = norm(decode(body.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ')));
const scripts = [...html.matchAll(/<script(?![^>]*ld\+json)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
const meta = (attr, val) => { const m = html.match(new RegExp('<meta[^>]*' + attr + '="' + val + '"[^>]*content="([^"]*)"', 'i')); return m ? decode(m[1]) : null; };
const CANON = 'https://ankit-purohit.in/';
const title = decode((html.match(/<title>([^<]*)<\/title>/) || [])[1] || '');

// ---------- A. content available without JavaScript ----------
check('every content string from the fixture is readable in the static HTML (' + fixture.required.length + ' strings)', () => {
  const missing = fixture.required.filter((s) => !staticText.includes(norm(s)));
  assert.deepStrictEqual(missing, [], 'missing from static HTML: ' + missing.slice(0, 5).join(' | '));
});
check('excluded and held claims are absent from the page', () => {
  fixture.forbidden.forEach((f) => assert.ok(!html.includes(f), 'still present: ' + f));
});
check('the page has no script that builds content (JavaScript is limited to the mobile menu)', () => {
  assert.ok(!/innerHTML|insertAdjacentHTML|document\.write|createElement/.test(scripts), 'script writes markup');
  ['const jobs=', 'const proj=', 'jobs.map(', 'proj.map('].forEach((s) => assert.ok(!scripts.includes(s), s));
  assert.ok(/aria-expanded/.test(scripts) && /classList\.toggle\('open'/.test(scripts), 'menu script missing');
});
check('no embedded resume (Base64, data: PDF, blob URLs) in the page', () => {
  assert.ok(!/[A-Za-z0-9+/]{300,}={0,2}/.test(html), 'long Base64-like string found');
  ['data:application/pdf', 'atob(', 'createObjectURL', 'RB64'].forEach((s) => assert.ok(!html.includes(s), s));
});
check('four employment entries (newest first) and three projects exist as static elements', () => {
  const roles = [...html.matchAll(/<article class="role"><div class="dates">([^<]*)<\/div><div><h3>([^<]*)<\/h3><p class="company">([^<]*)<\/p>/g)].map((m) => [decode(m[3]), decode(m[2]), decode(m[1])]);
  assert.deepStrictEqual(roles, [
    ['Indianic InfoTech Ltd', 'Laravel Developer', 'Jan 2025 – Present'],
    ['Silvergrey Technologies', 'Laravel Developer', 'Mar 2024 – Dec 2024'],
    ['Indianic InfoTech Ltd', 'Laravel Developer', 'Aug 2021 – Mar 2024'],
    ['Vkaps IT Solution', 'PHP / Laravel Developer', 'Aug 2019 – Aug 2021']]);
  assert.strictEqual((html.match(/<article class="project[ "]/g) || []).length, 3);
});
check('professional, confidential and independent project labels are preserved', () => {
  ['Professional · client confidential', 'Independent / learning project'].forEach((l) => assert.ok(staticText.includes(l), l));
  assert.strictEqual((html.match(/<span class="pill professional">/g) || []).length, 2);
  assert.ok(/Client and business identifiers are intentionally omitted/.test(staticText));
  assert.ok(/no client identity or private code is published/.test(staticText));
});
check('Node.js, Express.js and TypeScript are presented as project work, not professional employment', () => {
  assert.ok(/Hands-on with Node\.js, Express\.js and TypeScript through engineering projects/.test(staticText));
  assert.ok(/not represented as professional Node\.js employment/.test(staticText));
  assert.ok(/Node\.js work is not attributed to professional employment/.test(staticText));
  const card = html.match(/<h3>Node\.js project work<\/h3>[\s\S]*?<\/article>/)[0];
  ['Node.js', 'Express.js', 'TypeScript'].forEach((t) => assert.ok(new RegExp('<span class="tag proj">' + t.replace('.', '\\.') + '</span>').test(card), t));
  const pro = html.match(/<h3>Professional backend<\/h3>[\s\S]*?<\/article>/)[0];
  assert.ok(!/Node\.js|TypeScript/.test(pro), 'Node.js must not appear under professional backend skills');
});
check('no element reuses a card class as a modifier (a tag styled by the .project card rule renders as a tall empty box)', () => {
  const cardClasses = ['project', 'skill-card', 'panel', 'role'];
  [...noScript.matchAll(/class="([^"]+)"/g)].map((m) => m[1].split(/\s+/)).filter((c) => c.includes('tag')).forEach((c) => cardClasses.forEach((k) => assert.ok(!c.includes(k), 'chip also has card class "' + k + '": ' + c.join(' '))));
});
check('team-stack items from the wedding project are not presented as personal skills', () => {
  const skills = html.slice(html.indexOf('id="skills"'), html.indexOf('id="projects"'));
  ['Stripe', 'Twilio', 'AWS S3', 'DomPDF', 'PrimeVue', 'Sanctum', 'Passport'].forEach((t) => assert.ok(!skills.includes(t), 'in skills: ' + t));
  assert.ok(/across the whole team's codebase; not all of it was my work/.test(staticText));
});
check('headline states the role accurately and keeps 6+ years; no self-assigned seniority in title or H1', () => {
  assert.ok(/<h1>[\s\S]*?backend systems[\s\S]*?<\/h1>/.test(html));
  assert.ok(staticText.includes('6+ years of professional PHP and Laravel experience'));
  assert.ok(!/<h1>[\s\S]*?Senior[\s\S]*?<\/h1>/.test(html) && !/Senior/.test(title));
  assert.ok(!/7\+ years/.test(html));
  assert.strictEqual((html.match(/<h3>Laravel Developer<\/h3>/g) || []).length, 3);
  assert.ok(html.includes('<h3>PHP / Laravel Developer</h3>'));
});

// ---------- B. semantics and accessibility (static) ----------
check('lang, viewport, single h1, single main, skip link first', () => {
  assert.ok(/<html lang="en">/.test(html)); assert.ok(/name="viewport"/.test(html));
  assert.strictEqual((html.match(/<h1[ >]/g) || []).length, 1);
  assert.strictEqual((html.match(/<main[ >]/g) || []).length, 1);
  assert.ok(!/<main[^>]*hidden/.test(html), 'main must not be hidden');
  assert.ok(/<body>\s*<a class="sr-only" href="#main">/.test(html), 'skip link must be first in body');
  assert.ok(/<main id="main" tabindex="-1">/.test(html));
});
check('banner and navigation sit outside main; content sections sit inside main', () => {
  const m0 = html.indexOf('<main'), m1 = html.indexOf('</main>');
  assert.ok(html.indexOf('<header') < m0 && html.indexOf('aria-label="Main navigation"') < m0);
  ['id="about"', 'id="skills"', 'id="projects"', 'id="experience"', 'id="education"', 'id="contact"'].forEach((s) => { const i = html.indexOf(s); assert.ok(i > m0 && i < m1, s); });
  assert.ok(html.indexOf('<footer') > m1);
});
check('heading levels never skip downwards (h1 first, then +1 at most)', () => {
  const hs = [...noScript.matchAll(/<h([1-6])[\s>]/g)].map((m) => +m[1]);
  assert.strictEqual(hs[0], 1);
  hs.forEach((l, i) => { if (i) assert.ok(l <= hs[i - 1] + 1, 'heading jump h' + hs[i - 1] + ' -> h' + l + ' at #' + i); });
});
check('ids are unique and every in-page link resolves', () => {
  const ids = [...noScript.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.strictEqual(new Set(ids).size, ids.length, 'duplicate ids: ' + ids.filter((x, i) => ids.indexOf(x) !== i));
  [...noScript.matchAll(/href="#([^"]+)"/g)].forEach((m) => assert.ok(ids.includes(m[1]), 'dangling #' + m[1]));
  [...noScript.matchAll(/aria-controls="([^"]+)"/g)].forEach((m) => assert.ok(ids.includes(m[1]), 'aria-controls ' + m[1]));
  ['about', 'skills', 'projects', 'experience', 'contact'].forEach((s) => assert.ok(html.includes('href="#' + s + '"'), 'nav link ' + s));
});
check('external links use rel=noopener; the menu button is named and exposes its state', () => {
  [...noScript.matchAll(/<a [^>]*target="_blank"[^>]*>/g)].forEach((m) => assert.ok(/rel="[^"]*noopener/.test(m[0]), m[0]));
  const btn = noScript.match(/<button[^>]*class="menu"[^>]*>([\s\S]*?)<\/button>/);
  assert.ok(btn && /aria-expanded="false"/.test(btn[0]) && /aria-controls="navlinks"/.test(btn[0]) && /Menu/.test(btn[1]));
  assert.ok(!/aria-current=["']?true/.test(html));
});
check('reduced-motion and keyboard-focus styles exist, and the mobile breakpoint is defined', () => {
  assert.ok(/prefers-reduced-motion:\s*reduce/.test(html));
  assert.ok(/a:focus-visible,button:focus-visible\{outline:/.test(html));
  assert.ok(/max-width:620px/.test(html) && /max-width:850px/.test(html));
  assert.ok(/\.sr-only:focus/.test(html), 'skip link must become visible on focus');
});

// ---------- C. SEO metadata and structured data ----------
check('title and description are specific and within length limits', () => {
  assert.ok(title.length >= 30 && title.length <= 65, 'title length ' + title.length);
  ['Ankit Purohit', 'Backend Engineer', 'PHP', 'Laravel'].forEach((k) => assert.ok(title.includes(k), k));
  const d = meta('name', 'description');
  assert.ok(d && d.length >= 70 && d.length <= 160, 'description length ' + (d && d.length));
  assert.ok(d.includes('6+ years') && /Ahmedabad/.test(d) && /Node\.js and TypeScript project work/.test(d));
});
check('canonical, Open Graph and Twitter metadata are complete and consistent', () => {
  assert.ok(html.includes('<link rel="canonical" href="' + CANON + '">'));
  assert.strictEqual(read('CNAME').trim(), 'ankit-purohit.in');
  assert.strictEqual(meta('property', 'og:title'), title);
  assert.strictEqual(meta('name', 'twitter:title'), title);
  assert.strictEqual(meta('property', 'og:url'), CANON);
  assert.strictEqual(meta('property', 'og:type'), 'website');
  assert.strictEqual(meta('property', 'og:description'), meta('name', 'description'));
  assert.strictEqual(meta('name', 'twitter:description'), meta('name', 'description'));
  assert.strictEqual(meta('name', 'twitter:card'), 'summary');
  assert.ok(meta('property', 'og:site_name') && meta('property', 'og:locale'));
  assert.ok(!html.includes('og:image'), 'no og:image asset exists, so none may be declared');
});
const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
check('JSON-LD parses and declares a WebSite and a Person', () => {
  assert.strictEqual(ld.length, 1);
  const g = ld[0]['@graph']; assert.strictEqual(ld[0]['@context'], 'https://schema.org');
  assert.deepStrictEqual(g.map((n) => n['@type']).sort(), ['Person', 'WebSite']);
  const site = g.find((n) => n['@type'] === 'WebSite'), p = g.find((n) => n['@type'] === 'Person');
  assert.strictEqual(site.url, CANON); assert.strictEqual(p.url, CANON);
  assert.strictEqual(p.name, 'Ankit Purohit'); assert.strictEqual(p.jobTitle, 'Backend Engineer');
  assert.strictEqual(site.publisher['@id'], p['@id']); assert.strictEqual(p.address.addressLocality, 'Ahmedabad');
});
check('every JSON-LD fact is visible on the page, and no private or speculative data is included', () => {
  const p = ld[0]['@graph'].find((n) => n['@type'] === 'Person');
  assert.ok(staticText.includes(p.worksFor.name)); assert.ok(staticText.includes(p.alumniOf.name)); assert.ok(staticText.includes(p.email));
  p.knowsAbout.forEach((k) => assert.ok(staticText.includes(k), 'knowsAbout not on page: ' + k));
  p.sameAs.forEach((u) => assert.ok(html.includes('href="' + u), 'sameAs not linked on page: ' + u));
  const s = JSON.stringify(ld); ['salary', 'LPA', 'baseSalary', 'telephone', 'seeks', 'Senior'].forEach((x) => assert.ok(!s.includes(x), x));
});
check('robots.txt and sitemap.xml are valid and point at the canonical site', () => {
  const r = read('robots.txt'); assert.ok(/^User-agent: \*$/m.test(r) && /^Allow: \/$/m.test(r) && r.includes('Sitemap: ' + CANON + 'sitemap.xml'));
  const s = read('sitemap.xml'); assert.ok(s.startsWith('<?xml') && s.includes('xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"'));
  assert.deepStrictEqual([...s.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]), [CANON]);
  assert.ok(/<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/.test(s));
});
check('favicon asset exists and is a valid SVG', () => {
  const f = read('favicon.svg'); assert.ok(/<svg[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"[^>]*viewBox=/.test(f) && /<\/svg>\s*$/.test(f));
  assert.ok(html.includes('<link rel="icon" href="favicon.svg" type="image/svg+xml">'));
});
check('every local file the page references exists', () => {
  [...noScript.matchAll(/(?:href|src)="([^"#:]+)"/g)].map((m) => m[1]).filter((u) => !/^(https?|mailto|tel):/.test(u)).forEach((u) => assert.ok(fs.existsSync(path.join(root, u)), 'missing file: ' + u));
});
check('resume CTAs: all three (nav, hero, contact) are "Download Resume" direct download links to the published PDF; no email request or stale CTA', () => {
  const links = [...noScript.matchAll(/<a [^>]*href="\/Ankit_Purohit_Resume\.pdf"[^>]*>([^<]*(?:<span[^>]*>[^<]*<\/span>)?[^<]*)<\/a>/g)];
  assert.strictEqual(links.length, 3, 'nav, hero and contact must each have a Download Resume link');
  links.forEach((m) => { assert.ok(/\sdownload(\s|>|=)/.test(m[0]), 'missing download attribute: ' + m[0]); assert.ok(/^\s*Download Resume/.test(m[1]), 'label: ' + m[1]); });
  assert.strictEqual((noScript.match(/Ankit_Purohit_Resume\.pdf/g) || []).length, 3, 'the PDF is referenced exactly three times');
  assert.ok(!/Resume%20request/.test(noScript) && !staticText.includes('Request resume'), 'no leftover Request resume CTA');
  ['Download resume', 'View resume', 'Open resume'].forEach((t) => assert.ok(!staticText.includes(t), 'stale CTA text: ' + t));
  assert.ok(fs.existsSync(path.join(root, 'Ankit_Purohit_Resume.pdf')), 'the linked PDF must exist in the repository root');
});
check('navbar brand: 38x38 circular decorative avatar from the root asset, beside the "Ankit Purohit" text; old AP mark gone; favicon unchanged', () => {
  const brand = html.match(/<a class="brand" href="#home" aria-label="Ankit Purohit home">([\s\S]*?)<\/a>/); assert.ok(brand, 'brand link with aria-label');
  const img = brand[1].match(/<img class="brand-avatar" src="\/ankit-profile\.webp" alt="" width="38" height="38"[^>]*>/); assert.ok(img, 'decorative avatar image (alt="")');
  assert.ok(/>\s*Ankit Purohit\s*$/.test(brand[1]), 'adjacent brand text kept'); assert.ok(!/brandmark/.test(html) && !/>AP</.test(brand[1]), 'AP mark removed');
  const css = html.match(/\.brand-avatar\{([^}]*)\}/); assert.ok(css, 'avatar CSS');
  ['width:38px', 'height:38px', 'border-radius:50%', 'object-fit:cover', 'object-position:center', 'border:1px solid var(--purple)'].forEach((r) => assert.ok(css[1].includes(r), 'css: ' + r));
  const f = path.join(root, 'ankit-profile.webp'), b = fs.readFileSync(f);
  assert.ok(b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP', 'valid WebP'); assert.ok(b.length < 150000, 'avatar asset stays small');
  assert.ok(/rel="icon"[^>]*href="\/?favicon\.svg"/.test(html), 'favicon link unchanged');
});
check('availability: serving notice, joining January 2027; employment dates unchanged; no exact last working day', () => {
  assert.ok(html.includes('<span class="status">● SERVING NOTICE · JAN 2027</span>'));
  assert.ok(!/AVAILABLE TO DISCUSS/.test(html));
  assert.ok(html.includes('<div class="profile-row"><span>Availability</span><span>Serving notice period; expected to join from January 2027.</span></div>'));
  assert.ok(html.includes('<div class="dates">Jan 2025 – Present</div>'), 'current role must still read Jan 2025 – Present');
  assert.ok(!/Jan 2025 – Dec 2026/.test(html));
  assert.ok(!/\b\d{1,2}(st|nd|rd|th)?\s+(of\s+)?Dec(ember)?\.?,?\s+2026|Dec(ember)?\.?\s+\d{1,2}(st|nd|rd|th)?,?\s+2026|2026-12-\d\d/i.test(staticText), 'an exact last working day must not appear');
  assert.ok(!/last working day|LWD/i.test(staticText), 'the page only states expected joining');
});

// ---------- D. documentation, chatbot and resume-source consistency ----------
check('README states that the chatbot is detached and the page does not load it', () => {
  const r = read('README.md');
  assert.ok(/detached/i.test(r), 'README must say the chatbot is detached');
  assert.ok(!/ships in \*\*local-only mode\*\*/.test(r) && !/the `chatbot\/` widget in vanilla JS/.test(r), 'stale README claim');
  assert.ok(!/chatbot\//.test(html), 'index.html must not load chatbot assets while detached');
  assert.ok(!/case-study routing|timeline, case-study/.test(r), 'README still describes removed page features');
});
check('chatbot knowledge base no longer repeats removed claims', () => {
  const kb = read('chatbot/kb.json'); ['~140', '140 commits', '30–40%', 'Meilisearch', '40M', 'Socket.IO', 'BullMQ', 'Fashion', 'verified experience', '#case-'].forEach((f) => assert.ok(!kb.includes(f), f));
});
check('the resume source is still a draft unless it carries real approval metadata', () => {
  const d = JSON.parse(read('docs/resume/resume.draft.json'));
  assert.ok(d.status === 'DRAFT' ? (d.approvedBy === null && d.approvedOn === null) : (!!d.approvedBy && /^\d{4}-\d{2}-\d{2}$/.test(d.approvedOn)));
});

console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
