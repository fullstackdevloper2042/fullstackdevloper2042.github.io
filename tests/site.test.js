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

// ---------- A. content available without JavaScript ----------
check('every original content string is readable in the static HTML (' + fixture.required.length + ' strings)', () => {
  const missing = fixture.required.filter((s) => !staticText.includes(norm(s)));
  assert.deepStrictEqual(missing, [], 'missing from static HTML: ' + missing.slice(0, 5).join(' | '));
});
check('removed claims are absent from the page', () => {
  fixture.forbidden.forEach((f) => assert.ok(!html.includes(f), 'still present: ' + f));
});
check('experience, skills and projects are not built from JavaScript data', () => {
  ['const jobs=', 'const proj=', 'const strong=', 'const hands=', 'jobs.map(', 'proj.map(', "getElementById('skillGrid')", "getElementById('proj').innerHTML", "getElementById('jobs').innerHTML"].forEach((s) => assert.ok(!scripts.includes(s), 'JS still builds content: ' + s));
});
check('no embedded resume (Base64, data: PDF, blob URLs) in the page', () => {
  assert.ok(!/[A-Za-z0-9+/]{300,}={0,2}/.test(html), 'long Base64-like string found');
  ['data:application/pdf', 'atob(', 'createObjectURL', 'RB64'].forEach((s) => assert.ok(!html.includes(s), s));
});
check('four employment entries and four project case studies exist as static elements', () => {
  assert.strictEqual((html.match(/<article class="job"/g) || []).length, 4);
  assert.strictEqual((html.match(/<article class="case"/g) || []).length, 4);
  assert.strictEqual((html.match(/<a class="card[ "][^>]*href="#case-/g) || []).length, 4);
});
check('each project card links to an existing static case study', () => {
  [...html.matchAll(/<a class="card[^"]*" href="#(case-[a-z]+)"/g)].forEach((m) => assert.ok(html.includes('id="' + m[1] + '"'), m[1]));
});
check('professional and independent project labels are preserved', () => {
  ['Professional · client under NDA', 'Professional', 'Independent / learning project'].forEach((l) => assert.ok(staticText.includes(l), l));
});
check('Node.js is labelled as independent-project experience, not professional', () => {
  assert.ok(/Node\.js and TypeScript hands-on in independent projects/.test(staticText));
  assert.ok(/professional roles so far have been PHP and Laravel/i.test(staticText));
  assert.ok(/Node\.js <span class="tag">Projects<\/span>/.test(html));
});
check('headline states the role accurately and keeps 6+ years', () => {
  assert.ok(/<h1><span class="l1">Backend Engineer\.<\/span>/.test(html));
  assert.ok(staticText.includes('6+ years'));
  assert.ok(!/<h1>[\s\S]*?Senior[\s\S]*?<\/h1>/.test(html), 'h1 must not self-assign Senior');
  ['Laravel Developer', 'PHP / Laravel Developer'].forEach((t) => assert.ok(staticText.includes(t), t));
});

// ---------- B. semantics and accessibility (static) ----------
check('lang, viewport, single h1, single main, skip link', () => {
  assert.ok(/<html lang="en">/.test(html)); assert.ok(/name="viewport"/.test(html));
  assert.strictEqual((html.match(/<h1[ >]/g) || []).length, 1);
  assert.strictEqual((html.match(/<main[ >]/g) || []).length, 1);
  assert.ok(!/<main[^>]*hidden/.test(html), 'main must not be hidden');
  assert.ok(/<body>\s*<a class="skip" href="#main">/.test(html), 'skip link must be first in body');
  assert.ok(/<main id="main" tabindex="-1">/.test(html));
});
check('banner and navigation sit outside main; content sections sit inside main', () => {
  const m0 = html.indexOf('<main'), m1 = html.indexOf('</main>');
  assert.ok(html.indexOf('<header') < m0 && html.indexOf('<nav aria-label="Main"') < m0);
  ['id="about"', 'id="skills"', 'id="experience"', 'id="projects"', 'id="contact"'].forEach((s) => { const i = html.indexOf(s); assert.ok(i > m0 && i < m1, s); });
  assert.ok(html.indexOf('<footer') > m1);
});
check('heading levels never skip downwards (h1 first, then +1 at most)', () => {
  const hs = [...noScript.matchAll(/<h([1-6])[\s>]/g)].map((m) => +m[1]);
  assert.strictEqual(hs[0], 1);
  hs.forEach((l, i) => { if (i) assert.ok(l <= hs[i - 1] + 1, 'heading jump h' + hs[i - 1] + ' -> h' + l + ' at #' + i); });
});
check('ids are unique, in-page links and aria-labelledby resolve', () => {
  const ids = [...noScript.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.strictEqual(new Set(ids).size, ids.length, 'duplicate ids: ' + ids.filter((x, i) => ids.indexOf(x) !== i));
  [...noScript.matchAll(/href="#([^"]+)"/g)].forEach((m) => assert.ok(ids.includes(m[1]), 'dangling #' + m[1]));
  [...noScript.matchAll(/aria-labelledby="([^"]+)"/g)].forEach((m) => m[1].split(' ').forEach((id) => assert.ok(ids.includes(id), 'labelledby ' + id)));
});
check('aria-current uses "location" (never the boolean true form)', () => {
  assert.ok(!/aria-current=["']?true/.test(html));
  assert.ok(/setAttribute\('aria-current','location'\)/.test(scripts));
  assert.ok(!/a\[aria-current=true\]/.test(html), 'CSS must not depend on aria-current=true');
});
check('external links use rel=noopener; svgs are decorative; buttons are named', () => {
  [...noScript.matchAll(/<a [^>]*target="_blank"[^>]*>/g)].forEach((m) => assert.ok(/rel="[^"]*noopener/.test(m[0]), m[0]));
  [...noScript.matchAll(/<svg[^>]*>/g)].forEach((m) => assert.ok(/aria-hidden="true"/.test(m[0]), m[0]));
  [...noScript.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].forEach((m) => assert.ok(/aria-label=/.test(m[0]) || /[A-Za-z]/.test(m[1].replace(/<[^>]+>/g, '')), m[0]));
});
check('reduced-motion is respected (CSS and canvas script) and keyboard focus is visible', () => {
  assert.ok(/prefers-reduced-motion:\s*reduce/.test(html));
  assert.ok(/matchMedia\('\(prefers-reduced-motion: reduce\)'\)/.test(scripts));
  assert.ok(/:focus-visible\{outline/.test(html));
});
check('route changes move focus (focus management present) and Escape closes the menu', () => {
  assert.ok(/focusHead\(/.test(scripts) && /\.focus\(\{preventScroll:true\}\)/.test(scripts));
  assert.ok(/e\.key==='Escape'/.test(scripts));
});
check('without JavaScript the case studies are visible; with JavaScript only the routed one is', () => {
  assert.ok(/\.hasjs #cases:not\(\.on\),\.hasjs \.case:not\(\.on\)\{display:none\}/.test(html));
  assert.ok(/<script>document\.documentElement\.classList\.add\("hasjs"\)<\/script>/.test(html));
  assert.ok(!/<article class="case"[^>]*hidden/.test(html));
});
check('copy-email button is hidden until JavaScript can make it work', () => {
  assert.ok(/<button class="btn" id="copy" type="button" hidden>/.test(html));
  assert.ok(/copyBtn\.hidden=false/.test(scripts));
});

// ---------- C. SEO metadata and structured data ----------
check('title and description are specific and within length limits', () => {
  const t = decode(html.match(/<title>([^<]*)<\/title>/)[1]);
  assert.ok(t.length >= 30 && t.length <= 65, 'title length ' + t.length);
  ['Ankit Purohit', 'Backend Engineer', 'PHP', 'Laravel', 'Node.js'].forEach((k) => assert.ok(t.includes(k), k));
  const d = meta('name', 'description');
  assert.ok(d && d.length >= 70 && d.length <= 160, 'description length ' + (d && d.length));
  assert.ok(d.includes('6+ years') && /Ahmedabad/.test(d) && /Node\.js and TypeScript in independent projects/.test(d));
});
check('canonical, Open Graph and Twitter metadata are complete and consistent', () => {
  assert.ok(html.includes('<link rel="canonical" href="' + CANON + '">'));
  assert.strictEqual(read('CNAME').trim(), 'ankit-purohit.in');
  const title = decode(html.match(/<title>([^<]*)<\/title>/)[1]);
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
  const types = g.map((n) => n['@type']).sort(); assert.deepStrictEqual(types, ['Person', 'WebSite']);
  const site = g.find((n) => n['@type'] === 'WebSite'), p = g.find((n) => n['@type'] === 'Person');
  assert.strictEqual(site.url, CANON); assert.strictEqual(p.url, CANON);
  assert.strictEqual(p.name, 'Ankit Purohit'); assert.strictEqual(p.jobTitle, 'Backend Engineer');
  assert.strictEqual(site.publisher['@id'], p['@id']);
  assert.strictEqual(p.address.addressLocality, 'Ahmedabad');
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
check('the page links the single resume URL directly', () => {
  assert.ok(/<a class="navcv" href="Ankit_Purohit_Resume\.pdf"/.test(html));
  const urls = new Set([...noScript.matchAll(/href="([^"]*\.pdf)"/g)].map((m) => m[1]));
  assert.deepStrictEqual([...urls], ['Ankit_Purohit_Resume.pdf']);
});

// ---------- D. documentation and chatbot consistency ----------
check('README states that the chatbot is detached and the page does not load it', () => {
  const r = read('README.md');
  assert.ok(/detached/i.test(r), 'README must say the chatbot is detached');
  assert.ok(!/ships in \*\*local-only mode\*\*/.test(r) && !/the `chatbot\/` widget in vanilla JS/.test(r), 'stale README claim');
  assert.ok(!/chatbot\//.test(html), 'index.html must not load chatbot assets while detached');
});
check('chatbot knowledge base no longer repeats removed claims', () => {
  const kb = read('chatbot/kb.json'); ['~140', '140 commits', '30–40%', 'Meilisearch', '40M'].forEach((f) => assert.ok(!kb.includes(f), f));
});

console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
