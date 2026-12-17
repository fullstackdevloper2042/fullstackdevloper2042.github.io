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
check('the page has no script that builds content (JavaScript is limited to the mobile menu and theme handling)', () => {
  assert.ok(!/innerHTML|insertAdjacentHTML|document\.write|createElement/.test(scripts), 'script writes markup');
  ['const jobs=', 'const proj=', 'jobs.map(', 'proj.map('].forEach((s) => assert.ok(!scripts.includes(s), s));
  assert.ok(/aria-expanded/.test(scripts) && /classList\.toggle\('open'/.test(scripts), 'menu script missing');
});
check('no embedded resume (Base64, data: PDF, blob URLs) in the page', () => {
  assert.ok(!/[A-Za-z0-9+/]{300,}={0,2}/.test(html), 'long Base64-like string found');
  ['data:application/pdf', 'atob(', 'createObjectURL', 'RB64'].forEach((s) => assert.ok(!html.includes(s), s));
});
check('four employment entries (newest first) and four projects exist as static elements', () => {
  const roles = [...html.matchAll(/<article class="role"><div class="dates">([^<]*)<\/div><div><h3>([^<]*)<\/h3><p class="company">([^<]*)<\/p>/g)].map((m) => [decode(m[3]), decode(m[2]), decode(m[1])]);
  assert.deepStrictEqual(roles, [
    ['Indianic InfoTech Ltd', 'Laravel Developer', 'Jan 2025 – Present'],
    ['Silvergrey Technologies', 'Laravel Developer', 'Mar 2024 – Dec 2024'],
    ['Indianic InfoTech Ltd', 'Laravel Developer', 'Aug 2021 – Mar 2024'],
    ['Vkaps IT Solution', 'PHP / Laravel Developer', 'Aug 2019 – Aug 2021']]);
  assert.strictEqual((html.match(/<article class="project[ "]/g) || []).length, 4);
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

// ---------- Mission 15: current role, capabilities, Project 04 case study ----------
check('current role (Indianic InfoTech Ltd, Jan 2025 – Present): six concise responsibility bullets, no invented numbers or ownership', () => {
  const r = html.match(/<article class="role"><div class="dates">Jan 2025 – Present<\/div>[\s\S]*?<\/article>/)[0], li = [...r.matchAll(/<li>([^<]*)<\/li>/g)].map((m) => decode(m[1]));
  assert.strictEqual(li.length, 6); ['REST APIs', 'business logic', 'query optimisation', 'third-party', 'production', 'implementation and application delivery'].forEach((k) => assert.ok(li.some((x) => x.includes(k)), 'bullet topic: ' + k));
  assert.ok(li.every((x) => !/\d/.test(x) && x.length < 130), 'no digits (metrics) and concise');
  assert.ok(!/\b(led|owned|architected|spearheaded|managed a team|lakh|million|users|traffic)\b/i.test(li.join(' ')), 'no ownership or scale claims');
});
check('capabilities: eight cards, each tagged Professional and/or Project; caching and background jobs are Project-only; AI is not listed as a capability', () => {
  const sec = html.match(/<div class="cap-grid">([\s\S]*?)<\/div>\n    <\/div>\n  <\/section>/)[1], cards = [...sec.matchAll(/<article class="cap"><h4>([^<]*)<\/h4>([\s\S]*?)<\/article>/g)];
  assert.deepStrictEqual(cards.map((c) => c[1]), ['API engineering', 'Database engineering', 'Authentication and RBAC', 'Business workflow design', 'Integrations', 'Caching and background jobs', 'Production debugging', 'Testing and code quality']);
  cards.forEach((c) => assert.ok(/>Professional<|>Project</.test(c[2]), c[1]));
  const cj = cards.find((c) => c[1] === 'Caching and background jobs')[2]; assert.ok(!/>Professional</.test(cj) && /Not claimed as professional/.test(cj));
  assert.ok(!/Generative AI|LLM|RAG|Agentic/.test(sec), 'self-study AI stays out of capabilities');
  ['Production debugging', 'Integrations'].forEach((n) => assert.ok(!/>Project</.test(cards.find((c) => c[1] === n)[2]), n + ' is professional only'));
});
check('Project 04 card: independent learning project, never labelled professional; honest status; stack tags are project-style', () => {
  const c = html.match(/<article class="project">\s*<div class="project-top"><span class="pill">Independent \/ learning project<\/span><span class="mono">CASE 04<\/span><\/div>[\s\S]*?<\/article>/);
  assert.ok(c, 'card 04'); assert.ok(!/class="pill professional"/.test(c[0])); assert.ok(/no production deployment or customer traffic is claimed/i.test(c[0]) && /Work in progress/.test(c[0]) && /private source/.test(c[0]));
  ['Node.js', 'Express.js', 'TypeScript', 'PostgreSQL', 'Prisma', 'Redis', 'BullMQ', 'Socket.IO', 'Docker', 'pnpm'].forEach((k) => assert.ok(c[0].includes('<span class="tag proj">' + k + '</span>'), 'tag ' + k));
  assert.ok(/href="#case-fashion"/.test(c[0]) && html.includes('id="case-fashion"'));
  ['Case 01', 'Case 02', 'Case 03'].forEach((x, i) => assert.ok(html.includes('CASE 0' + (i + 1))));
});
check('case study: sanitised, evidence-limited, honest about scope; no private repo name, link, secrets or metrics', () => {
  const cs = html.match(/<article class="case-study"[\s\S]*?<\/article>\n/)[0], text = norm(decode(cs.replace(/<[^>]+>/g, ' ')));
  ['not Indianic InfoTech Ltd work', 'private and stays private', 'I do not claim to have independently designed or written every module', 'No production deployment, real customers or traffic are claimed', 'work in progress', 'demo data in places', 'not published'].forEach((k) => assert.ok(text.includes(k), 'missing statement: ' + k));
  assert.ok(!/github\.com|fashion-ecommerce|\.env\b|secret|DATABASE_URL|localhost:\d|postgres:\/\//i.test(cs), 'no repo link, env or secret material');
  assert.ok(!/(\d+\s?%|\d+x\b|req\/s|rps|latency|uptime|\d+k?\+? (users|customers|orders))/i.test(text), 'no performance or scale metrics');
  assert.ok(/152 commits/.test(text) && /18 test files/.test(text) && /49 models and 20 enums/.test(text), 'evidence counts present');
});
check('architecture diagram: shows only repository-backed components; no cloud infrastructure or distributed services', () => {
  const fig = html.match(/<figure class="arch"[\s\S]*?<\/figure>/)[0], text = norm(decode(fig.replace(/<[^>]+>/g, ' ')));
  ['Admin portal', 'Vendor portal', 'Shop portal', 'Customer storefront', 'Express 5', 'JWT', 'RBAC', 'controllers → services → repositories', 'PostgreSQL 16 + Prisma 7', 'Redis', 'BullMQ queue + worker process', 'Socket.IO gateway', 'Docker Compose'].forEach((k) => assert.ok(text.includes(k), 'diagram node: ' + k));
  assert.ok(!/\b(AWS|S3|EC2|Lambda|Kubernetes|k8s|Kafka|RabbitMQ|CloudFront|Nginx|CDN|microservice|load balancer|Terraform|Elasticsearch|Meilisearch)\b/i.test(text.replace(/There is no cloud infrastructure[^.]*\./, '')), 'invented infrastructure');
  assert.ok(/<figcaption id="arch-cap">/.test(fig) && /aria-labelledby="arch-cap"/.test(fig)); assert.ok(!/<img /.test(fig), 'diagram is real text, not an image');
});
check('existing project cards state type, contribution and team context; NDA constraints kept', () => {
  const cards = [...html.matchAll(/<article class="project[ "][\s\S]*?<\/article>/g)].map((m) => m[0]);
  assert.strictEqual(cards.filter((c) => /class="pmeta"/.test(c)).length, 4);
  const w = cards[0], p = cards[1], s = cards[2];
  assert.ok(/Professional engagement; client confidential/.test(w) && /My contribution/.test(w) && /whole team's codebase/.test(w) && /no client identity or private code is published/.test(w));
  assert.ok(/Cross-functional team of approximately 10 developers/.test(p) && /My contribution/.test(p) && /Professional project/.test(p));
  assert.ok(/not employment work/.test(s) && /Private; not published/.test(s));
  assert.ok(!/(Indianic|Silvergrey|Vkaps)/.test(cards.join('')), 'project cards do not name an employer');
});
check('AI stays self-study: only in the Currently exploring group, never in roles or capabilities', () => {
  const roles = html.match(/<div class="timeline">[\s\S]*?<\/section>/)[0]; assert.ok(!/Generative AI|LLM|RAG|Agentic/.test(roles));
  assert.strictEqual((html.match(/<h3>Currently exploring<\/h3>/g) || []).length, 1);
});
check('Mission 15 changes keep the resume download links, avatar and theme selector', () => {
  assert.strictEqual((noScript.match(/href="\/Ankit_Purohit_Resume\.pdf" download/g) || []).length, 3); assert.ok(html.includes('class="brand-avatar"') && html.includes('aria-label="Color theme"'));
  assert.ok(!/(₹|LPA|lakh|salary)/i.test(html), 'salary target must never appear');
});

// ---------- theme: Dark / Light / System ----------
const vm = require('vm');
const styleCss = (html.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || '';
const inline = [...html.matchAll(/<script(?![^>]*(?:ld\+json|src=))[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const prePaint = inline.find((s) => s.includes('portfolio-theme') && !s.includes('addEventListener'));
const themeJs = inline.find((s) => s.includes('portfolio-theme') && s.includes('addEventListener'));
const tokenBlock = (sel) => { const m = styleCss.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{([^}]*)\\}')); return m ? Object.fromEntries([...m[1].matchAll(/((?:--)?[a-z][\w-]*):([^;]+);?/g)].map((x) => [x[1], x[2].trim()])) : null; };
const hexLum = (h) => { const n = parseInt(h.slice(1), 16), c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ratio = (a, b) => { const [x, y] = [hexLum(a), hexLum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
check('theme selector: one radiogroup named "Color theme" with exactly Dark, Light and System; System is the default selection', () => {
  const g = html.match(/<div class="theme-switch" role="radiogroup" aria-label="Color theme">([\s\S]*?)<\/div>/); assert.ok(g, 'radiogroup');
  const opts = [...g[1].matchAll(/<button type="button" role="radio" aria-checked="(true|false)" tabindex="(-?\d)" data-theme-option="(\w+)"[^>]*>[\s\S]*?<span class="theme-label">(\w+)<\/span><\/button>/g)];
  assert.deepStrictEqual(opts.map((o) => o[3]), ['dark', 'light', 'system']); assert.deepStrictEqual(opts.map((o) => o[4]), ['Dark', 'Light', 'System']);
  assert.deepStrictEqual(opts.map((o) => o[1]), ['false', 'false', 'true'], 'only System is checked by default'); assert.deepStrictEqual(opts.map((o) => o[2]), ['-1', '-1', '0'], 'roving tabindex');
  assert.ok(!/[\u{1F300}-\u{1FAFF}☀-➿]/u.test(g[1]), 'no emoji icons'); assert.strictEqual((g[1].match(/<svg /g) || []).length, 3, 'SVG icons');
  const nav = html.slice(html.indexOf('id="navlinks"')); assert.ok(nav.indexOf('theme-switch') > 0 && nav.indexOf('theme-switch') < nav.indexOf('nav-cta'), 'selector sits inside the nav menu, before Download Resume');
});
check('theme: no inline event handlers; no network or external theme library', () => {
  assert.ok(!/\son(click|change|keydown|load)=/i.test(noScript), 'inline handler'); assert.ok(!/fetch\(|XMLHttpRequest|sendBeacon|import\(/.test(inline.join('\n')));
  assert.strictEqual([...html.matchAll(/<script[^>]*src=/g)].length, 0, 'no external scripts'); assert.ok(prePaint && themeJs, 'pre-paint and theme scripts exist');
  assert.ok(html.indexOf(prePaint) < html.indexOf('<style>'), 'pre-paint script runs before the stylesheet (no flash of wrong theme)');
});
check('theme CSS: Dark, Light and no-JS system fallback token sets exist, define the same tokens, and no colour is hard-coded outside them', () => {
  const dark = tokenBlock(':root'), light = tokenBlock(':root[data-theme="light"]'); assert.ok(dark && light, 'token sets');
  assert.deepStrictEqual(Object.keys(light).sort(), Object.keys(dark).filter((k) => k !== '--max').sort(), 'Light must define every Dark token');
  const fb = styleCss.match(/@media\(prefers-color-scheme:light\)\{:root:not\(\[data-theme\]\)\{([^}]*)\}\}/); assert.ok(fb, 'no-JS system fallback'); assert.strictEqual(fb[1], styleCss.match(/:root\[data-theme="light"\]\{([^}]*)\}/)[1], 'fallback equals Light');
  assert.strictEqual(dark['color-scheme'], 'dark'); assert.strictEqual(light['color-scheme'], 'light');
  ['--bg', '--surface', '--text', '--muted', '--line', '--purple', '--purple2', '--cyan', '--green', '--nav-bg', '--grid-line', '--avatar-bg', '--btn-primary-bg', '--btn-primary-text', '--tag-bg', '--notice-bg', '--shadow-card', '--focus'].forEach((k) => assert.ok(dark[k] && light[k], 'token ' + k));
  assert.strictEqual(dark['--bg'], '#0a0d18'); assert.strictEqual(dark['--purple'], '#a78bfa'); assert.strictEqual(dark['--text'], '#f4f6fb', 'Dark palette preserved');
  const rest = styleCss.replace(/:root[^{]*\{[^}]*\}/g, '').replace(/@media\(prefers-color-scheme:light\)\{\}/g, '');
  assert.deepStrictEqual([...new Set(rest.match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g) || [])], ['#000'], 'only the mask alpha (#000) may be a literal colour');
});
check('theme contrast: text and accent colours meet WCAG AA in Light and Dark', () => {
  const dark = tokenBlock(':root'), light = tokenBlock(':root[data-theme="light"]');
  [['dark', dark], ['light', light]].forEach(([n, k]) => {
    [['--text', '--bg', 7], ['--text', '--surface', 7], ['--muted', '--bg', 4.5], ['--muted', '--surface', 4.5], ['--muted', '--surface2', 4.5], ['--purple', '--bg', 4.5], ['--purple', '--surface', 4.5], ['--cyan', '--bg', 4.5], ['--cyan', '--surface', 4.5], ['--green', '--bg', 4.5], ['--green', '--surface', 4.5],
      ['--btn-primary-text', '--btn-primary-bg', 4.5], ['--tag-text', '--tag-bg', 4.5], ['--tag-proj-text', '--tag-bg', 4.5], ['--focus', '--bg', 3], ['--list-text', '--surface', 4.5], ['--role-text', '--bg', 4.5]]
      .forEach(([f, b, min]) => { const r = ratio(k[f], k[b]); assert.ok(r >= min, n + ' ' + f + ' on ' + b + ' = ' + r.toFixed(2) + ' (< ' + min + ')'); });
    assert.ok(ratio(k['--tag-accent-text'], k['--surface']) >= 4.5, n + ' accent tag text'); assert.ok(ratio(k['--pill-pro'], k['--surface']) >= 4.5, n + ' pill text');
  });
});
// Run the real inline scripts against a minimal DOM stub.
const runTheme = ({ stored, throwing = false, light = false } = {}) => {
  const attrs = {}, style = {}, listeners = {}, store = stored === undefined ? {} : { 'portfolio-theme': stored };
  const mq = { matches: light, handlers: [], addEventListener(e, f) { if (e === 'change') this.handlers.push(f); } };
  const mkOpt = (name) => { const a = { 'data-theme-option': name, 'aria-checked': 'false' }; return { a, tabIndex: -1, getAttribute: (k) => a[k], setAttribute: (k, v) => { a[k] = v; }, addEventListener(e, f) { (this.l = this.l || {})[e] = f; }, focus() { doc.activeElement = this; } }; };
  const opts = ['dark', 'light', 'system'].map(mkOpt), group = { querySelectorAll: () => opts, addEventListener: (e, f) => { listeners[e] = f; } }, metaC = { c: '', setAttribute(k, v) { this.c = v; }, };
  const doc = { activeElement: null, documentElement: { setAttribute: (k, v) => { attrs[k] = v; }, getAttribute: (k) => attrs[k] ?? null, style },
    querySelector: (q) => (q === '.theme-switch' ? group : q.startsWith('meta') ? metaC : null) };
  const ls = { getItem: (k) => { if (throwing) throw new Error('blocked'); return k in store ? store[k] : null; }, setItem: (k, v) => { if (throwing) throw new Error('blocked'); store[k] = v; } };
  const win = { document: doc, localStorage: ls, matchMedia: () => mq }; win.window = win;
  const ctx = vm.createContext({ ...win, document: doc, localStorage: ls, matchMedia: () => mq, window: win });
  vm.runInContext(prePaint, ctx); const afterPre = { ...attrs, cs: style.colorScheme }; vm.runInContext(themeJs, ctx);
  return { attrs, style, store, mq, opts, listeners, doc, metaC, afterPre, checked: () => opts.filter((o) => o.a['aria-checked'] === 'true').map((o) => o.a['data-theme-option']) };
};
check('theme behaviour: defaults to System (follows prefers-color-scheme) when nothing is saved; applied before first paint', () => {
  let r = runTheme({ light: false }); assert.deepStrictEqual(r.afterPre, { 'data-theme-pref': 'system', 'data-theme': 'dark', cs: 'dark' }); assert.deepStrictEqual(r.checked(), ['system']);
  r = runTheme({ light: true }); assert.deepStrictEqual(r.afterPre, { 'data-theme-pref': 'system', 'data-theme': 'light', cs: 'light' }); assert.strictEqual(r.metaC.c, '#f6f7fb'); assert.strictEqual(r.store['portfolio-theme'], undefined, 'default writes nothing');
});
check('theme behaviour: a saved preference is restored on load (explicit Dark/Light override the OS); invalid values are ignored', () => {
  let r = runTheme({ stored: 'dark', light: true }); assert.strictEqual(r.attrs['data-theme'], 'dark'); assert.deepStrictEqual(r.checked(), ['dark']); assert.strictEqual(r.afterPre['data-theme'], 'dark');
  r = runTheme({ stored: 'light', light: false }); assert.strictEqual(r.attrs['data-theme'], 'light'); assert.deepStrictEqual(r.checked(), ['light']);
  r = runTheme({ stored: 'system', light: true }); assert.strictEqual(r.attrs['data-theme'], 'light'); assert.deepStrictEqual(r.checked(), ['system']);
  r = runTheme({ stored: 'purple' }); assert.strictEqual(r.attrs['data-theme-pref'], 'system');
});
check('theme behaviour: choosing an option applies and saves it; arrow keys move and select; roving tabindex follows', () => {
  const r = runTheme({ light: false }); r.opts[1].l.click(); assert.strictEqual(r.store['portfolio-theme'], 'light'); assert.strictEqual(r.attrs['data-theme'], 'light'); assert.deepStrictEqual(r.checked(), ['light']); assert.deepStrictEqual(r.opts.map((o) => o.tabIndex), [-1, 0, -1]);
  r.doc.activeElement = r.opts[1]; r.listeners.keydown({ key: 'ArrowLeft', preventDefault() {} }); assert.strictEqual(r.attrs['data-theme-pref'], 'dark'); assert.strictEqual(r.store['portfolio-theme'], 'dark');
  r.listeners.keydown({ key: 'ArrowLeft', preventDefault() {} }); assert.strictEqual(r.attrs['data-theme-pref'], 'system', 'wraps around'); r.opts[2].l.click(); assert.strictEqual(r.store['portfolio-theme'], 'system');
});
check('theme behaviour: System reacts to OS appearance changes immediately; explicit choices ignore them', () => {
  const r = runTheme({ light: false }); assert.strictEqual(r.attrs['data-theme'], 'dark'); assert.strictEqual(r.mq.handlers.length, 1);
  r.mq.matches = true; r.mq.handlers[0](); assert.strictEqual(r.attrs['data-theme'], 'light'); assert.strictEqual(r.style.colorScheme, 'light');
  r.opts[0].l.click(); r.mq.matches = false; r.mq.handlers[0](); r.mq.matches = true; r.mq.handlers[0](); assert.strictEqual(r.attrs['data-theme'], 'dark', 'explicit Dark is not overridden by the OS');
});
check('theme behaviour: blocked or unavailable localStorage is handled (no throw, choice still applies)', () => {
  const r = runTheme({ throwing: true, light: true }); assert.strictEqual(r.attrs['data-theme'], 'light'); r.opts[0].l.click(); assert.strictEqual(r.attrs['data-theme'], 'dark'); assert.deepStrictEqual(r.checked(), ['dark']);
});
check('theme change leaves the avatar, favicon and resume download links untouched', () => {
  assert.ok(/<img class="brand-avatar" src="\/ankit-profile\.webp" alt="" width="38" height="38"/.test(html)); assert.ok(/rel="icon" href="favicon\.svg"/.test(html));
  assert.strictEqual((noScript.match(/href="\/Ankit_Purohit_Resume\.pdf" download/g) || []).length, 3);
  const avatar = styleCss.match(/\.brand-avatar\{([^}]*)\}/)[1]; ['width:38px', 'height:38px', 'border-radius:50%', 'object-fit:cover', 'border:1px solid var(--purple)', 'background:var(--avatar-bg)'].forEach((x) => assert.ok(avatar.includes(x), x));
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
  const kb = read('chatbot/kb.json'); ['~140', '140 commits', '30–40%', 'Meilisearch', '40M', 'verified experience', 'fashion-ecommerce'].forEach((f) => assert.ok(!kb.includes(f), f));
});
check('the resume source is still a draft unless it carries real approval metadata', () => {
  const d = JSON.parse(read('docs/resume/resume.draft.json'));
  assert.ok(d.status === 'DRAFT' ? (d.approvedBy === null && d.approvedOn === null) : (!!d.approvedBy && /^\d{4}-\d{2}-\d{2}$/.test(d.approvedOn)));
});

console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
