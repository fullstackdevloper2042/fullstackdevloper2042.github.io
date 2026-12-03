/* Ask Ankit AI: local FAQ engine. No network, no DOM. Works in the browser (window.AskFAQ) and in Node (tests). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AskFAQ = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var MAX_CHARS = 500;

  // Collapse spelling variants so "Node.js", "node js" and "nodejs" all match.
  function normalize(s) {
    s = String(s == null ? '' : s).slice(0, MAX_CHARS).toLowerCase();
    s = s.replace(/\bnode\s?\.?\s?js\b/g, 'nodejs')
         .replace(/\bexpress\s?\.?\s?js\b/g, 'expressjs')
         .replace(/\bvue\s?\.?\s?js\b/g, 'vuejs')
         .replace(/\bci\s?\/\s?cd\b/g, 'cicd')
         .replace(/\bmy\s+sql\b/g, 'mysql')
         .replace(/\be-mail\b/g, 'email');
    return s.replace(/[^a-z0-9ऀ-ॿ]+/g, ' ').trim();
  }

  // Very light stemmer, applied to both queries and keywords so they stay consistent.
  function stem(w) {
    if (w.length > 4 && w.slice(-3) === 'ies') return w.slice(0, -3) + 'y';
    if (w.length > 5 && w.slice(-3) === 'ing') return w.slice(0, -3);
    if (w.length > 3 && w.slice(-1) === 's' && w.slice(-2) !== 'ss') return w.slice(0, -1);
    return w;
  }

  function prep(s) {
    var t = normalize(s);
    return t ? t.split(' ').map(stem).join(' ') : '';
  }

  // Drop empties and duplicates (e.g. "project" and "projects" stem to the same word) so a keyword counts once.
  function uniq(a) {
    return a.filter(function (k, i) { return k && a.indexOf(k) === i; });
  }

  function create(kb) {
    var entries = (kb.entries || []).map(function (e) {
      return {
        e: e,
        strong: uniq((e.keywords || []).map(prep)),
        weak: uniq((e.weak || []).map(prep)),
        min: typeof e.min === 'number' ? e.min : 2
      };
    });

    function score(padded, ent) {
      var total = 0, i, k;
      for (i = 0; i < ent.strong.length; i++) {
        k = ent.strong[i];
        if (padded.indexOf(' ' + k + ' ') !== -1) total += k.indexOf(' ') === -1 ? 2 : 3;
      }
      for (i = 0; i < ent.weak.length; i++) {
        if (padded.indexOf(' ' + ent.weak[i] + ' ') !== -1) total += 1;
      }
      return total;
    }

    function resolveLinks(l) {
      if (l === 'contact') return (kb.contact || []).slice();
      return Array.isArray(l) ? l : [];
    }

    // Returns { matched, id, text, links, next, score }.
    function answer(input) {
      var padded = ' ' + prep(input) + ' ';
      var best = null, bestScore = 0;
      for (var i = 0; i < entries.length; i++) {
        var s = score(padded, entries[i]);
        // ties go to the later, more specific entry
        if (s >= entries[i].min && s >= bestScore) { best = entries[i]; bestScore = s; }
      }
      if (!best) {
        return { matched: false, id: 'unknown', text: kb.unknown, links: resolveLinks('contact'), next: (kb.suggestions || []).slice(0, 3), score: 0 };
      }
      return { matched: true, id: best.e.id, text: best.e.answer, links: resolveLinks(best.e.links), next: best.e.next || [], score: bestScore };
    }

    return { answer: answer, maxChars: MAX_CHARS };
  }

  return { create: create, normalize: normalize, stem: stem, MAX_CHARS: MAX_CHARS };
});
