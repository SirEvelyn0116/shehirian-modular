// Cooking times: formatDuration is kept in three parallel copies (the built
// recipe pages in generate-index.js, the homepage section in
// sections/recipes/render.js, and the admin preview in
// recipes-app/src/formatDuration.js). Each must show times in the page's own
// language, and all three must agree, or the admin preview stops matching
// the live page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..');

// Pull the function's own source out of each file and run it in isolation,
// so the test doesn't run the whole site build (generate-index.js builds on
// require) or need a bundler for the ESM admin copy.
function loadCopy(relPath) {
  const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
  const start = src.search(/function formatDuration\(iso, lang\) \{/);
  assert.ok(start >= 0, `formatDuration not found in ${relPath}`);
  const end = src.indexOf('\n}\n', start);
  assert.ok(end > start, `end of formatDuration not found in ${relPath}`);
  const fnSrc = src.slice(start, end + 2);
  return vm.runInNewContext(`(${fnSrc})`);
}

const COPIES = ['generate-index.js', 'sections/recipes/render.js', 'recipes-app/src/formatDuration.js'];

const EXPECTED = {
  en: { PT20M: '20 minutes', PT1H: '1 hr', PT1H30M: '1 hr 30 min', PT65M: '1 hr 5 min' },
  fr: { PT20M: '20 minutes', PT1H: '1 h', PT1H30M: '1 h 30 min', PT65M: '1 h 5 min' },
  ar: { PT20M: '20 دقيقة', PT1H: '1 ساعة', PT1H30M: '1 ساعة 30 دقيقة', PT65M: '1 ساعة 5 دقيقة' },
  hy: { PT20M: '20 րոպե', PT1H: '1 ժամ', PT1H30M: '1 ժամ 30 րոպե', PT65M: '1 ժամ 5 րոպե' },
};

for (const file of COPIES) {
  test(`${file}: cooking times are in each page's language`, () => {
    const formatDuration = loadCopy(file);
    for (const [lang, cases] of Object.entries(EXPECTED)) {
      for (const [iso, want] of Object.entries(cases)) {
        assert.equal(formatDuration(iso, lang), want, `${lang} ${iso}`);
      }
    }
    assert.equal(formatDuration('', 'fr'), '');
  });
}

test('non-English pages never show English time words', () => {
  const isos = ['PT5M', 'PT45M', 'PT1H', 'PT1H10M', 'PT2H30M', 'PT90M'];
  for (const file of COPIES) {
    const formatDuration = loadCopy(file);
    for (const lang of ['ar', 'hy']) {
      for (const iso of isos) {
        assert.doesNotMatch(formatDuration(iso, lang), /hr|min/i, `${file} ${lang} ${iso}`);
      }
    }
    for (const iso of isos) {
      assert.doesNotMatch(formatDuration(iso, 'fr'), /\bhr\b/, `${file} fr ${iso}`);
    }
  }
});
