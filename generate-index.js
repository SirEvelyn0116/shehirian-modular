const fs = require('fs');
const path = require('path');
const { filledItems, filledSteps } = require('./netlify/functions/_shared/listItems');

const BASE_URL = process.env.BASE_URL || '';
const buildTime = new Date().toLocaleString('en-CA', { timeZone: 'America/Toronto' });

// Construct the Google Sheet URL from env at build time so admin/index.html
// never contains a hardcoded URL or exposed credentials.
const GOOGLE_SHEET_ID = process.env.GOOGLE_SHEET_ID || '';
const GOOGLE_SHEET_URL = GOOGLE_SHEET_ID
  ? `https://docs.google.com/spreadsheets/d/${GOOGLE_SHEET_ID}/edit`
  : '#';

let totalFilesDeployed = 0;
let totalPagesGenerated = 0;
let totalAssetsCopied = 0;   // css/js/img/fonts/sections copied via copyRecursive (not smartWrite)

const langs = {
  en: { dir: 'ltr' },
  fr: { dir: 'ltr' },
  ar: { dir: 'rtl' },
  hy: { dir: 'ltr' }
};

const template = fs.readFileSync('template.html', 'utf8');
const uiStrings = JSON.parse(fs.readFileSync(path.join(__dirname, 'ui-strings.json'), 'utf8'));
function getTranslator(lang) {
  return function t(key, vars = {}) {
    const entry = uiStrings[key] || {};
    const raw = entry[lang] || entry.en || key;
    return String(raw).replace(/\{(\w+)\}/g, (_, token) => String(vars[token] ?? ''));
  };
}

function withBaseUrl(sitePath) {
  const normalizedBaseUrl = BASE_URL.endsWith('/') ? BASE_URL.slice(0, -1) : BASE_URL;
  return `${normalizedBaseUrl}${sitePath}`;
}

function homePagePath(lang) {
  return withBaseUrl(`/${lang}/index.html`);
}

function recipeIndexPath(lang) {
  return withBaseUrl(`/${lang}/recipes/index.html`);
}

function recipePagePath(lang, slug) {
  return withBaseUrl(`/${lang}/recipes/${slug}.html`);
}

function productPagePath(lang, slug) {
  return withBaseUrl(`/${lang}/products/${slug}.html`);
}

function certificationPagePath(lang, slug) {
  return withBaseUrl(`/${lang}/certifications/${slug}.html`);
}

// Published-flag helpers (recipe-translation-tool-BUILD-SPEC.md — "published
// flag" feature). `recipe.published` is added by
// scripts/migrate-add-published-flag.js; missing/malformed data defaults to
// unpublished (false) rather than throwing, since a page that's unsure
// whether it's verified should never accidentally render as indexable.
function isRecipePublished(recipe, lang) {
  return !!(recipe.published && recipe.published[lang] === true);
}

function getPublishedLangs(recipe) {
  return Object.keys(langs).filter(lang => isRecipePublished(recipe, lang));
}

// Cross-language hreflang alternates for one recipe, listing ONLY its
// published language variants — an unpublished variant must never appear as
// a hreflang target (build spec: unpublished pages carry noindex and are
// excluded from hreflang/sitemap, so search engines never index unverified
// content). Returns [] when nothing is published yet, in which case no
// hreflang block should be emitted anywhere for this recipe.
function buildRecipeAlternates(recipe) {
  const publishedLangs = getPublishedLangs(recipe);
  if (publishedLangs.length === 0) return [];
  const alternates = publishedLangs.map(lang => ({ lang, href: recipePagePath(lang, recipe.slug) }));
  const xDefaultLang = publishedLangs.includes('en') ? 'en' : publishedLangs[0];
  alternates.push({ lang: 'x-default', href: recipePagePath(xDefaultLang, recipe.slug) });
  return alternates;
}

function buildRecipeHreflangHtml(alternates) {
  return alternates.map(({ lang, href }) => `  <link rel="alternate" hreflang="${lang}" href="${href}">`).join('\n');
}

// Optional recipe image (`recipe.image`, a site-root-relative path — no
// recipe currently has one; build spec §11 tracks sourcing/rendering images
// as its own deferred project). Both the published and coming-soon layouts
// must degrade cleanly without it: this returns '' when absent, so callers
// that splice it directly after the <h1> never leave a broken/empty <img>
// or a stray gap where one would have been.
// Optional step photos (`recipe.stepImages`, { "<step index>": "site-root path" }).
// Indexes follow the English instruction list; translations keep the same
// step count, so the same photo sits under the same step in every language.
function buildStepImageHtml(recipe, index, title) {
  const src = recipe.stepImages && recipe.stepImages[index];
  if (!src) return '';
  return `<img class="recipe-step-image" src="../../${escapeHtml(src)}" alt="${escapeHtml(title)} — ${index + 1}" loading="lazy">`;
}

// Recipe-page meta lines. Only filled values are shown, so a recipe with no
// known prep or total time doesn't print an empty "Prep Time:" label.
function buildRecipeMetaHtml(recipe, lang, t) {
  const sep = '\n        &nbsp; | &nbsp;\n        ';
  const item = (label, value) => value ? `<strong>${label}:</strong> ${value}` : '';
  const dur = iso => (iso && !/^PT0+M$/.test(iso)) ? formatDuration(iso, lang) : '';
  const line1 = [
    item(t('meta_category'), recipe.recipeCategory && recipe.recipeCategory[lang]),
    item(t('meta_cuisine'), recipe.recipeCuisine && recipe.recipeCuisine[lang])
  ].filter(Boolean);
  const line2 = [
    item(t('meta_prep_time'), dur(recipe.prepTime)),
    item(t('meta_cook_time'), dur(recipe.cookTime)),
    item(t('meta_total_time'), dur(recipe.totalTime)),
    item(t('meta_yield'), recipe.recipeYield && recipe.recipeYield[lang])
  ].filter(Boolean);
  return [line1, line2].filter(l => l.length)
    .map(l => `      <p>\n        ${l.join(sep)}\n      </p>`).join('\n');
}

function buildRecipeImageHtml(recipe, title) {
  if (!recipe.image) return '';
  return `\n      <img class="recipe-image" src="../../${escapeHtml(recipe.image)}" alt="${escapeHtml(title)}">`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Inline script injected into every page to sync localStorage.lang on load
const LANG_SYNC_SCRIPT = `<script>\n(function(){var l=document.documentElement.getAttribute("lang")||location.pathname.split("/").filter(Boolean)[0];if(l)localStorage.setItem("lang",l);})();\n</script>`;

function injectBuildStamp(html, lang = 'en') {
  const t = getTranslator(lang);
  const buildStamp = `<p class="build-version">${escapeHtml(t('label_build_version'))}: ${escapeHtml(buildTime)}</p>`;
  if (/class="build-version"/i.test(html)) {
    return html;
  }

  let stamped = false;
  let output = html.replace(/(<footer\b[^>]*>)([\s\S]*?)(<\/footer>)/gi, (match, open, content, close) => {
    stamped = true;
    return `${open}${content}\n      ${buildStamp}\n    ${close}`;
  });

  output = output.replace(/(<div\b[^>]*class="[^"]*all-recipes-footer[^"]*"[^>]*>)([\s\S]*?)(<\/div>)/i, (match, open, content, close) => {
    stamped = true;
    return `${open}${content}\n      ${buildStamp}\n    ${close}`;
  });

  if (!stamped) {
    output = output.replace(/<\/body>/i, `<footer class="build-footer">${buildStamp}</footer>\n</body>`);
  }

  return output;
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function smartWrite(filePath, content, encoding = 'utf8') {
  const parentDir = path.dirname(filePath);
  if (!fs.existsSync(parentDir)) {
    fs.mkdirSync(parentDir, { recursive: true });
  }
  const rel = path.relative(__dirname, filePath);
  if (fs.existsSync(filePath)) {
    const existing = fs.readFileSync(filePath, encoding);
    if (existing === content) {
      console.log(`  unchanged  ${rel}`);
      return;
    }
  }
  fs.writeFileSync(filePath, content, encoding);
  totalFilesDeployed++;
  if (String(filePath).toLowerCase().endsWith('.html')) {
    totalPagesGenerated++;
  }
  console.log(`  ✓ written  ${rel}`);
}

function smartCopy(srcPath, destPath) {
  const rel = path.relative(__dirname, srcPath);
  if (!fs.existsSync(srcPath)) {
    console.warn(`⚠ not found, skipping: ${rel}`);
    return;
  }
  smartWrite(destPath, fs.readFileSync(srcPath, 'utf8'));
}

function injectBaseUrlIntoRootLinks(html) {
  return html
    .replace(/href="index\.en\.html"/g, `href="${homePagePath('en')}"`)
    .replace(/href="index\.fr\.html"/g, `href="${homePagePath('fr')}"`)
    .replace(/href="index\.ar\.html"/g, `href="${homePagePath('ar')}"`)
    .replace(/href="index\.hy\.html"/g, `href="${homePagePath('hy')}"`);
}

function buildHomeLanguageSwitcher(currentLang) {
  const links = [
    { lang: 'en', nameKey: 'lang_name_en', flag: 'gb.svg' },
    { lang: 'fr', nameKey: 'lang_name_fr', flag: 'fr.svg' },
    { lang: 'ar', nameKey: 'lang_name_ar', flag: 'lb.svg' },
    { lang: 'hy', nameKey: 'lang_name_hy', flag: 'am.svg' }
  ];
  const t = getTranslator(currentLang);

  const items = links.map(({ lang, nameKey, flag }) => {
    const isActive = lang === currentLang;
    const languageName = t(nameKey);
    return `
      <a href="${homePagePath(lang)}" class="flag${isActive ? ' active-lang' : ''}" data-lang="${lang}" title="${languageName}" aria-label="${t('aria_switch_to', { language: languageName })}"${isActive ? ' aria-current="page"' : ''}>
        <img src="../assets/img/flags/${flag}" alt="${t('alt_language_flag', { language: languageName })}">
      </a>`;
  }).join('');

  return `<div id="language-switcher" class="lang-switcher-nav">${items}
    </div>`;
}

function buildRecipeIndexLanguageSwitcher(currentLang) {
  const links = [
    { lang: 'en', nameKey: 'lang_name_en', flag: 'gb.svg' },
    { lang: 'fr', nameKey: 'lang_name_fr', flag: 'fr.svg' },
    { lang: 'ar', nameKey: 'lang_name_ar', flag: 'lb.svg' },
    { lang: 'hy', nameKey: 'lang_name_hy', flag: 'am.svg' }
  ];
  const t = getTranslator(currentLang);

  const items = links.map(({ lang, nameKey, flag }) => {
    console.log('GENERATING SWITCHER FOR:', lang);
    const languageName = t(nameKey);
    return `
      <a href="${recipeIndexPath(lang)}" class="flag${lang === currentLang ? ' active-lang' : ''}" data-lang="${lang}" title="${languageName}" aria-label="${t('aria_switch_to', { language: languageName })}">
        <img src="../../assets/img/flags/${flag}" alt="${t('alt_language_flag', { language: languageName })}">
      </a>`;
  }).join('');

  return `<div id="language-switcher" class="lang-switcher-nav">${items}
    </div>`;
}

function rewriteRecipeIndexPaths(pageHtml, lang) {
  const languageSwitcher = buildRecipeIndexLanguageSwitcher(lang);
  const dirAttr = langs[lang] ? langs[lang].dir : 'ltr';

  let rewritten = pageHtml
    .replace(/<html([^>]*)lang="[^"]+"([^>]*)>/i, (match, before, after) => {
      const cleanBefore = before.replace(/\s*dir="[^"]*"/i, '');
      const cleanAfter = after.replace(/\s*dir="[^"]*"/i, '');
      return `<html${cleanBefore}lang="${lang}" dir="${dirAttr}"${cleanAfter}>`;
    })
    .replace(/href="\.\.\/assets\//g, 'href="../../assets/')
    .replace(/src="\.\.\/assets\//g, 'src="../../assets/')
    .replace(/href="\.\.\/sections\//g, 'href="../../sections/')
    .replace(/src="\.\.\/sections\//g, 'src="../../sections/')
    .replace(/href="\.\.\/index\.en\.html/gi, `href="${homePagePath('en')}`)
    .replace(/href="\.\.\/index\.fr\.html/gi, `href="${homePagePath('fr')}`)
    .replace(/href="\.\.\/index\.ar\.html/gi, `href="${homePagePath('ar')}`)
    .replace(/href="\.\.\/index\.hy\.html/gi, `href="${homePagePath('hy')}`)
    .replace(/<script src="\.\.\/assets\/js\/lang-switcher\.js"><\/script>\s*/i, '');

  if (rewritten.includes('id="language-switcher"')) {
    rewritten = rewritten.replace(/<div id="language-switcher"[\s\S]*?<\/div>/i, languageSwitcher);
  } else {
    rewritten = rewritten.replace(/<body([^>]*)>/i, `<body$1>\n    ${languageSwitcher}`);
  }

  return rewritten;
}

// Helper: format ISO 8601 durations (PT#H#M) to human-friendly localized strings
function formatDuration(iso, lang) {
  if (!iso) return '';
  const m = String(iso).match(/PT(?:(\d+)H)?(?:(\d+)M)?/);
  if (!m) return iso;
  let hrs = parseInt(m[1] || '0', 10);
  let mins = parseInt(m[2] || '0', 10);
  // "PT65M" reads as "1 h 5 min", not "65 minutes".
  hrs += Math.floor(mins / 60);
  mins %= 60;
  if (lang === 'fr') {
    if (hrs && mins) return `${hrs} h ${mins} min`;
    if (hrs) return `${hrs} h`;
    return `${mins} minutes`;
  }
  if (lang === 'ar') {
    if (hrs && mins) return `${hrs} ساعة ${mins} دقيقة`;
    if (hrs) return `${hrs} ساعة`;
    return `${mins} دقيقة`;
  }
  if (lang === 'hy') {
    if (hrs && mins) return `${hrs} ժամ ${mins} րոպե`;
    if (hrs) return `${hrs} ժամ`;
    return `${mins} րոպե`;
  }
  // default English
  if (hrs && mins) return `${hrs} hr ${mins} min`;
  if (hrs) return `${hrs} hr`;
  return `${mins} minutes`;
}

// "Bulgor" is the brand spelling and is what visitors see everywhere. The
// common spelling "bulgur" (what people actually search for) lives only in
// page metadata, never in visible text — the brothers' call (2026-10, Q9).
const SEO_KEYWORDS = ['Bulgor', 'bulgur', 'bulgur wheat', 'Shirag', 'Mr. Falafel', 'falafel mix', 'Shehirian'];
const seoKeywordsMeta = `\n  <meta name="keywords" content="${SEO_KEYWORDS.join(', ')}">`;

// A recipe's own keywords, per language with English as the fallback.
function recipeKeywords(recipe, lang) {
  const k = recipe.keywords;
  if (Array.isArray(k)) return k;
  if (k && Array.isArray(k[lang]) && k[lang].length) return k[lang];
  return (k && Array.isArray(k.en)) ? k.en : [];
}

const productTextTranslations = {
  'Mr. Falafel Products': { fr: 'Produits Mr. Falafel', ar: 'منتجات مستر فلافل', hy: 'Պարոն Ֆալաֆելի արտադրանք' },
  'Shirag Bulgor Products': { fr: 'Produits de boulgour Shirag', ar: 'منتجات برغل شيراغ', hy: 'Շիրագ բլղուրի արտադրանք' },
  'Falafel Mix': { fr: 'Mélange à falafels', ar: 'خليط فلافل', hy: 'Ֆալաֆելի խառնուրդ' },
  'Falafel Mix - Small': { fr: 'Mélange à falafels - Petit', ar: 'خليط فلافل - صغير', hy: 'Ֆալաֆելի խառնուրդ - փոքր' },
  'Perfect for home cooking and small gatherings.': { fr: 'Parfait pour la cuisine maison et les petites réunions.', ar: 'مثالي للطبخ المنزلي والتجمعات الصغيرة.', hy: 'Հիանալի է տնային պատրաստման և փոքր հավաքների համար։' },
  '1 lb bag': { fr: 'Sac de 1 lb', ar: 'كيس 1 رطل', hy: '1 ֆունտ տոպրակ' },
  'Falafel Mix - Medium': { fr: 'Mélange à falafels - Moyen', ar: 'خليط فلافل - متوسط', hy: 'Ֆալաֆելի խառնուրդ - միջին' },
  'Ideal for family meals and casual entertaining.': { fr: 'Idéal pour les repas en famille et les réceptions décontractées.', ar: 'مثالي للوجبات العائلية والاستضافة غير الرسمية.', hy: 'Հարմար է ընտանեկան ճաշերի և ոչ պաշտոնական հյուրասիրությունների համար։' },
  '3 lb bag': { fr: 'Sac de 3 lb', ar: 'كيس 3 أرطال', hy: '3 ֆունտ տոպրակ' },
  'Falafel Mix - Large': { fr: 'Mélange à falafels - Grand', ar: 'خليط فلافل - كبير', hy: 'Ֆալաֆելի խառնուրդ - մեծ' },
  'Great for parties and larger gatherings.': { fr: 'Excellent pour les fêtes et les grands rassemblements.', ar: 'رائع للحفلات والتجمعات الكبيرة.', hy: 'Հիանալի է խնջույքների և մեծ հավաքների համար։' },
  '5 lb bag': { fr: 'Sac de 5 lb', ar: 'كيس 5 أرطال', hy: '5 ֆունտ տոպրակ' },
  'Falafel Mix - Bulk': { fr: 'Mélange à falafels - Vrac', ar: 'خليط فلافل - بالجملة', hy: 'Ֆալաֆելի խառնուրդ - մեծածախ' },
  'Perfect for restaurants and commercial use.': { fr: 'Parfait pour les restaurants et l’utilisation commerciale.', ar: 'مثالي للمطاعم والاستخدام التجاري.', hy: 'Հիանալի է ռեստորանների և առևտրային օգտագործման համար։' },
  '10 lb bag': { fr: 'Sac de 10 lb', ar: 'كيس 10 أرطال', hy: '10 ֆունտ տոպրակ' },
  'Premium Falafel Mix': { fr: 'Mélange à falafels premium', ar: 'خليط فلافل فاخر', hy: 'Պրեմիում ֆալաֆելի խառնուրդ' },
  'Our signature blend with authentic spices and herbs.': { fr: 'Notre mélange signature aux épices et herbes authentiques.', ar: 'خلطتنا المميزة بتوابل وأعشاب أصلية.', hy: 'Մեր բնորոշ խառնուրդը` իսկական համեմունքներով և խոտաբույսերով։' },
  '2 lb bag': { fr: 'Sac de 2 lb', ar: 'كيس 2 رطل', hy: '2 ֆունտ տոպրակ' },
  'Spicy Falafel Mix': { fr: 'Mélange à falafels épicé', ar: 'خليط فلافل حار', hy: 'Կծու ֆալաֆելի խառնուրդ' },
  'A zesty blend for those who love extra heat.': { fr: 'Un mélange relevé pour celles et ceux qui aiment les saveurs plus piquantes.', ar: 'خلطة منعشة لمن يحبون النكهة الحارة الإضافية.', hy: 'Համեմված խառնուրդ նրանց համար, ովքեր սիրում են ավելի կծու համ։' },
  'soft wheat fine': { fr: 'Blé tendre fin', ar: 'قمح طري ناعم', hy: 'Փափուկ ցորեն, նուրբ' },
  'Premium fine Bulgor wheat, perfect for tabbouleh and delicate dishes.': { fr: 'Boulgour fin premium, parfait pour le taboulé et les plats délicats.', ar: 'برغل ناعم ممتاز، مثالي للتبولة والأطباق الخفيفة.', hy: 'Պրեմիում նուրբ բլղուր, կատարյալ թաբուլեի և նուրբ ուտեստների համար։' },
  'soft wheat medium': { fr: 'Blé tendre moyen', ar: 'قمح طري متوسط', hy: 'Փափուկ ցորեն, միջին' },
  'Versatile medium Bulgor wheat, ideal for pilafs and salads.': { fr: 'Boulgour moyen polyvalent, idéal pour les pilafs et les salades.', ar: 'برغل متوسط متعدد الاستخدامات، مثالي للبلاو والسلطات.', hy: 'Բազմակողմանի միջին բլղուր, հարմար փլավների և աղցանների համար։' },
  'soft wheat coarse': { fr: 'Blé tendre gros', ar: 'قمح طري خشن', hy: 'Փափուկ ցորեն, կոպիտ' },
  'Hearty coarse Bulgor wheat for traditional Middle Eastern recipes.': { fr: 'Boulgour gros nourrissant pour les recettes traditionnelles du Moyen-Orient.', ar: 'برغل خشن غني للوصفات الشرق أوسطية التقليدية.', hy: 'Հագեցնող կոպիտ բլղուր ավանդական Մերձավորարևելյան բաղադրատոմսերի համար։' },
  'soft wheat extra coarse': { fr: 'Blé tendre extra gros', ar: 'قمح طري خشن جداً', hy: 'Փափուկ ցորեն, շատ կոպիտ' },
  'Extra coarse Bulgor wheat for soups and hearty main dishes.': { fr: 'Boulgour extra gros pour les soupes et les plats principaux généreux.', ar: 'برغل خشن جداً للشوربات والأطباق الرئيسية الغنية.', hy: 'Շատ կոպիտ բլղուր ապուրների և հագեցնող հիմնական ուտեստների համար։' },
  'red wheat fine': { fr: 'Blé rouge fin', ar: 'قمح أحمر ناعم', hy: 'Կարմիր ցորեն, նուրբ' },
  'Nutritious fine red Bulgor wheat with a rich, nutty flavor.': { fr: 'Boulgour fin de blé rouge nutritif au goût riche et légèrement noisetté.', ar: 'برغل أحمر ناعم مغذٍ بطعم غني ومائل إلى الجوز.', hy: 'Սննդարար նուրբ կարմիր բլղուր` հարուստ և ընկուզային համով։' },
  'red wheat medium': { fr: 'Blé rouge moyen', ar: 'قمح أحمر متوسط', hy: 'Կարմիր ցորեն, միջին' },
  'Medium red Bulgor wheat, excellent for robust salads and sides.': { fr: 'Boulgour moyen de blé rouge, excellent pour les salades généreuses et les accompagnements.', ar: 'برغل أحمر متوسط، ممتاز للسلطات الغنية والأطباق الجانبية.', hy: 'Միջին կարմիր բլղուր` հարմար առատ աղցանների և խավարտների համար։' },
  'red wheat coarse': { fr: 'Blé rouge gros', ar: 'قمح أحمر خشن', hy: 'Կարմիր ցորեն, կոպիտ' },
  'Coarse red Bulgor wheat for traditional dishes with enhanced nutrition.': { fr: 'Boulgour gros de blé rouge pour des plats traditionnels à la valeur nutritive renforcée.', ar: 'برغل أحمر خشن للأطباق التقليدية مع قيمة غذائية أعلى.', hy: 'Կոպիտ կարմիր բլղուր ավանդական ուտեստների համար` ավելի բարձր սննդային արժեքով։' }
};

const productPageSources = [
  { slug: 'shirag', sourceFile: 'shirag-products.html', imageFallback: 'assets/img/Shirag-2.png' },
  { slug: 'mr-falafel', sourceFile: 'mr-falafel-products.html', imageFallback: 'assets/img/Mr-Falafel-3.png' }
];

function translateProductText(text, lang) {
  if (!text || lang === 'en') return text || '';
  return (productTextTranslations[text] && productTextTranslations[text][lang]) || text;
}

function decodeHtmlText(value) {
  return String(value || '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    // &amp; last: decoding it first would turn '&amp;lt;' into '<'.
    .replace(/&amp;/g, '&')
    .trim();
}

// Plain text from an HTML fragment. Strips tags repeatedly (a single pass
// leaves e.g. '<<b>i>' behind as '<i>'), then removes any stray brackets.
function stripTags(fragment) {
  let text = String(fragment || '');
  let previous;
  do {
    previous = text;
    text = text.replace(/<[^<>]*>/g, '');
  } while (text !== previous);
  return text.replace(/[<>]/g, '');
}

function normalizeProductImageSource(rawSource) {
  if (!rawSource) return '';
  return rawSource.replace(/^\.\//, '').replace(/^img\//, 'assets/img/');
}

function extractLegacyProductCards(sourceFile) {
  const sourcePath = path.join(__dirname, sourceFile);
  const html = fs.readFileSync(sourcePath, 'utf8');
  const pageTitleMatch = html.match(/<h1>([^<]+)<\/h1>/i);
  const pageTitle = decodeHtmlText(pageTitleMatch ? pageTitleMatch[1] : sourceFile);

  const products = html
    .split('<div class="product-card">')
    .slice(1)
    .map(chunk => {
      const titleMatch = chunk.match(/<h3>([^<]+)<\/h3>/i);
      const descriptionMatch = chunk.match(/<p class="product-description">([^<]+)<\/p>/i);
      const sizeMatch = chunk.match(/<p class="product-size">([^<]+)<\/p>/i);
      const imageMatch = chunk.match(/<img src=['"]([^'"]+)['"][^>]*>/i);
      const imageContainerMatch = chunk.match(/<div class="product-image-container">([\s\S]*?)<\/div>/i);
      const emoji = imageMatch || !imageContainerMatch
        ? ''
        : decodeHtmlText(stripTags(imageContainerMatch[1]));

      return {
        title: decodeHtmlText(titleMatch ? titleMatch[1] : ''),
        description: decodeHtmlText(descriptionMatch ? descriptionMatch[1] : ''),
        size: decodeHtmlText(sizeMatch ? sizeMatch[1] : ''),
        image: normalizeProductImageSource(imageMatch ? imageMatch[1] : ''),
        emoji
      };
    })
    .filter(product => product.title);

  return { pageTitle, products };
}

function buildProductLanguageSwitcher(currentLang, brandSlug) {
  const links = [
    { lang: 'en', nameKey: 'lang_name_en', flag: 'gb.svg' },
    { lang: 'fr', nameKey: 'lang_name_fr', flag: 'fr.svg' },
    { lang: 'ar', nameKey: 'lang_name_ar', flag: 'lb.svg' },
    { lang: 'hy', nameKey: 'lang_name_hy', flag: 'am.svg' }
  ];
  const t = getTranslator(currentLang);

  const items = links.map(({ lang, nameKey, flag }) => {
    console.log('GENERATING SWITCHER FOR:', lang);
    const languageName = t(nameKey);
    return `
      <a href="${productPagePath(lang, brandSlug)}" class="flag${lang === currentLang ? ' active-lang' : ''}" data-lang="${lang}" title="${languageName}" aria-label="${t('aria_switch_to', { language: languageName })}">
        <img src="../../assets/img/flags/${flag}" alt="${t('alt_language_flag', { language: languageName })}">
      </a>`;
  }).join('');

  return `<div id="language-switcher" class="lang-switcher-nav">${items}
    </div>`;
}

function buildCertificationLanguageSwitcher(currentLang, certSlug) {
  const links = [
    { lang: 'en', nameKey: 'lang_name_en', flag: 'gb.svg' },
    { lang: 'fr', nameKey: 'lang_name_fr', flag: 'fr.svg' },
    { lang: 'ar', nameKey: 'lang_name_ar', flag: 'lb.svg' },
    { lang: 'hy', nameKey: 'lang_name_hy', flag: 'am.svg' }
  ];
  const t = getTranslator(currentLang);

  const items = links.map(({ lang, nameKey, flag }) => {
    console.log('GENERATING SWITCHER FOR:', lang);
    const languageName = t(nameKey);
    return `
      <a href="${certificationPagePath(lang, certSlug)}" class="flag${lang === currentLang ? ' active-lang' : ''}" data-lang="${lang}" title="${languageName}" aria-label="${t('aria_switch_to', { language: languageName })}">
        <img src="../../assets/img/flags/${flag}" alt="${t('alt_language_flag', { language: languageName })}">
      </a>`;
  }).join('');

  return `<div id="language-switcher" class="lang-switcher-nav">${items}
    </div>`;
}

function rewriteCertificationPagePaths(pageHtml, lang, certSlug) {
  const sourceLang = (pageHtml.match(/<html[^>]*lang="([^"]+)"/i) || [])[1] || lang;
  const languageSwitcher = buildCertificationLanguageSwitcher(lang, certSlug);
  const dirAttr = langs[lang] ? langs[lang].dir : 'ltr';
  let rewritten = pageHtml
    .replace(/<html([^>]*)lang="[^"]+"([^>]*)>/i, (match, before, after) => {
      // Strip any existing dir attribute so we can set the correct one
      const cleanBefore = before.replace(/\s*dir="[^"]*"/i, '');
      const cleanAfter = after.replace(/\s*dir="[^"]*"/i, '');
      return `<html${cleanBefore}lang="${lang}" dir="${dirAttr}"${cleanAfter}>`;
    })
    .replace(/href="\.\.\/assets\//g, 'href="../../assets/')
    .replace(/src="\.\.\/assets\//g, 'src="../../assets/')
    .replace(new RegExp(`href="\\.\\./index\\.${sourceLang}\\.html#certifications"`, 'gi'), `href="${homePagePath(lang)}#certifications"`)
    .replace(new RegExp(`href="\\.\\./index\\.${sourceLang}\\.html"`, 'gi'), `href="${homePagePath(lang)}"`)
    .replace(/<script src="\.\.\/assets\/js\/lang-switcher\.js"><\/script>\s*/i, '');

  if (rewritten.includes('id="language-switcher"')) {
    rewritten = rewritten.replace(/<div id="language-switcher"[\s\S]*?<\/div>/i, languageSwitcher);
  } else if (rewritten.includes('<section class="cert-page">')) {
    rewritten = rewritten.replace(/<section class="cert-page">/i, `${languageSwitcher}\n\n    <section class="cert-page">`);
  } else {
    rewritten = rewritten.replace(/<body([^>]*)>/i, `<body$1>\n    ${languageSwitcher}`);
  }

  rewritten = injectBuildStamp(rewritten, lang);

  // Inject lang-sync script before closing body
  rewritten = rewritten.replace(/<\/body>/i, `${LANG_SYNC_SCRIPT}\n</body>`);

  return rewritten;
}

function writeCertificationPages() {
  const certificationsDir = path.join(__dirname, 'certifications');
  if (!fs.existsSync(certificationsDir)) {
    console.warn('⚠ certifications source directory not found, skipping certification page generation');
    return;
  }

  const availablePages = fs.readdirSync(certificationsDir)
    .filter(fileName => /\.(en|fr|hy)\.html$/i.test(fileName));
  const certificationPageMap = new Map();

  availablePages.forEach(fileName => {
    const match = fileName.match(/^(.*)\.(en|fr|hy)\.html$/i);
    if (!match) return;
    const [, slug, fileLang] = match;
    if (!certificationPageMap.has(slug)) {
      certificationPageMap.set(slug, {});
    }
    certificationPageMap.get(slug)[fileLang] = path.join(certificationsDir, fileName);
  });

  certificationPageMap.forEach((sourcePaths, slug) => {
    Object.keys(langs).forEach(lang => {
      const sourcePath = sourcePaths[lang] || sourcePaths.en || sourcePaths.fr || sourcePaths.hy;
      if (!sourcePath) return;

      const pageHtml = fs.readFileSync(sourcePath, 'utf8');
      const rewritten = rewriteCertificationPagePaths(pageHtml, lang, slug);
      const outDir = path.join(distDir, lang, 'certifications');
      smartWrite(path.join(outDir, `${slug}.html`), rewritten, 'utf8');
    });

    console.log(`✓ Generated certification page set: ${slug}`);
  });
}

function buildProductCardsHtml(products, lang, imageFallback) {
  return products.map(product => {
    const title = escapeHtml(translateProductText(product.title, lang));
    const description = escapeHtml(translateProductText(product.description, lang));
    const size = escapeHtml(translateProductText(product.size, lang));
    const imagePath = product.image || imageFallback || '';
    const imageHtml = imagePath
      ? `<img src="../../${escapeHtml(imagePath)}" alt="${title}">`
      : escapeHtml(product.emoji || '•');
    const sizeHtml = size ? `<p class="product-size">${size}</p>` : '';

    return `
      <article class="product-card">
        <div class="product-image-container">
          ${imageHtml}
        </div>
        <div class="product-info">
          <h3>${title}</h3>
          <p class="product-description">${description}</p>
          ${sizeHtml}
        </div>
      </article>`;
  }).join('\n');
}

// "About" block with nutrition facts for each brand page. Content lives in
// sections/productAbout/productAbout.json (sourced from the original shehirian.com).
function loadProductAbout() {
  const aboutPath = path.join(__dirname, 'sections', 'productAbout', 'productAbout.json');
  if (!fs.existsSync(aboutPath)) return null;
  try { return JSON.parse(fs.readFileSync(aboutPath, 'utf8')); } catch (err) {
    console.warn('⚠ Failed to parse productAbout.json:', err.message);
    return null;
  }
}
const productAbout = loadProductAbout();

function buildProductAboutHtml(brandSlug, lang) {
  const brand = productAbout && productAbout.brands && productAbout.brands[brandSlug];
  if (!brand) return '';
  const pick = obj => (obj && (obj[lang] || obj.en)) || '';
  const label = key => pick(productAbout.labels[key]);
  const nutrient = key => pick(productAbout.nutrients[key]) || key;
  const paragraphs = (brand.paragraphs[lang] || brand.paragraphs.en || [])
    .map(text => `<p>${escapeHtml(text)}</p>`).join('\n        ');
  const n = brand.nutrition;
  let nutritionHtml = '';
  if (n) {
    const rows = n.rows.map(([key, amount, dv, indent]) => `
            <tr class="${indent ? 'nf-sub' : 'nf-main'}${key === 'calories' ? ' nf-calories' : ''}"><th scope="row">${escapeHtml(nutrient(key))} <span class="nf-amount">${escapeHtml(amount)}</span></th><td>${dv ? escapeHtml(dv) : ''}</td></tr>`).join('');
    const micros = n.micros.map(([key, dv], i) => `
            <tr class="nf-micro${i === 0 ? ' nf-micro-first' : ''}"><th scope="row">${escapeHtml(nutrient(key))}</th><td>${escapeHtml(dv)}</td></tr>`).join('');
    nutritionHtml = `
      <figure class="nutrition-facts" aria-labelledby="nf-title-${brandSlug}">
        <figcaption id="nf-title-${brandSlug}" class="nf-title">${escapeHtml(label('nutrition_facts'))}</figcaption>
        <p class="nf-serving">${escapeHtml(label('per'))} ${escapeHtml(pick(n.serving))}</p>
        <table>
          <thead><tr><th scope="col">${escapeHtml(label('amount'))}</th><th scope="col">${escapeHtml(label('dv'))}</th></tr></thead>
          <tbody>${rows}${micros}
          </tbody>
        </table>
        <p class="nf-footnote">${escapeHtml(label('footnote'))}</p>
      </figure>`;
  }
  const linkHtml = brand.recipeLink
    ? `\n        <p class="product-about-link"><a href="${recipePagePath(lang, brand.recipeLink.slug)}">${escapeHtml(pick(brand.recipeLink.label))}</a></p>`
    : '';
  return `
    <section class="product-about" id="about-${brandSlug}">
      <div class="product-about-text">
        <h2>${escapeHtml(pick(brand.heading))}</h2>
        ${paragraphs}${linkHtml}
      </div>${nutritionHtml}
    </section>`;
}

function buildProductPageHtml(brandSlug, englishPageTitle, products, lang, imageFallback) {
  const t = getTranslator(lang);
  const pageTitle = translateProductText(englishPageTitle, lang);
  const breadcrumbsTitle = escapeHtml(pageTitle);
  const switcher = buildProductLanguageSwitcher(lang, brandSlug);
  const cardsHtml = buildProductCardsHtml(products, lang, imageFallback);

  return `<!doctype html>
<html lang="${lang}" dir="${langs[lang].dir}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(pageTitle)} | ${escapeHtml(t('page_suffix_product'))}</title>${seoKeywordsMeta}
  <link rel="stylesheet" href="../../assets/css/style.css">
</head>
<body class="product-page-body">
  <nav class="back-nav">
    <div class="breadcrumb-nav">
      <a href="${homePagePath(lang)}">${escapeHtml(t('nav_home'))}</a>
      <span>›</span>
      <a href="${homePagePath(lang)}#products-carousel">${escapeHtml(t('nav_products'))}</a>
      <span>›</span>
      <span>${breadcrumbsTitle}</span>
    </div>
    ${switcher}
  </nav>

  <main class="products-container">
    <h1>${breadcrumbsTitle}</h1>
${buildProductAboutHtml(brandSlug, lang)}
    <section class="product-grid">
      ${cardsHtml}
    </section>

    <footer class="products-footer">
      <a class="view-all-btn" href="${homePagePath(lang)}#products-carousel">← ${escapeHtml(t('btn_back_to_products'))}</a>
    </footer>
  </main>
${LANG_SYNC_SCRIPT}
</body>
</html>`;
}

function writeProductPages() {
  productPageSources.forEach(({ slug, sourceFile, imageFallback }) => {
    const { pageTitle, products } = extractLegacyProductCards(sourceFile);

    Object.keys(langs).forEach(lang => {
      const outDir = path.join(distDir, lang, 'products');
      const outFile = path.join(outDir, `${slug}.html`);
      const page = injectBuildStamp(buildProductPageHtml(slug, pageTitle, products, lang, imageFallback), lang);
      smartWrite(outFile, page, 'utf8');
    });

    console.log(`✓ Generated products page set: ${slug}`);
  });
}

// Localized author strings to use for all recipes at build time
const AUTHOR_OVERRIDE = {
  en: 'Shehirian family',
  fr: 'Famille Shehirian',
  ar: 'عائلة شيهريان',
  hy: 'Շահիրյան ընտանիք'
};

// Canonical category definitions — try to load from `sections/categories.json`
const defaultCategoryDefs = {
  soup: { en: 'Soup', fr: 'Soupe', ar: 'شوربة', hy: 'Ապուր' },
  salad: { en: 'Salad', fr: 'Salade', ar: 'سلطة', hy: 'Աղցան' },
  main: { en: 'Main Dish', fr: 'Plat Principal', ar: 'طبق رئيسي', hy: 'Հիմնական ուտեստ' },
  starter: { en: 'Starter', fr: 'Entrée', ar: 'مقبلات', hy: 'Ախորժակ' },
  dessert: { en: 'Dessert', fr: 'Dessert', ar: 'حلوى', hy: 'Կրկեսային' },
  other: { en: 'Other', fr: 'Autre', ar: 'أخرى', hy: 'Այլ' }
};

let categoriesLookup = defaultCategoryDefs;
try {
  const categoriesPath = path.join(__dirname, 'sections', 'categories.json');
  if (fs.existsSync(categoriesPath)) {
    const raw = fs.readFileSync(categoriesPath, 'utf8');
    const parsed = JSON.parse(raw);
    // Merge parsed into defaults so missing locales fall back
    categoriesLookup = Object.assign({}, defaultCategoryDefs, parsed);
  }
} catch (e) {
  console.warn('⚠ Failed to load sections/categories.json — using built-in category definitions');
}

// Normalize category strings to avoid duplicated sections caused by
// small differences (whitespace, casing, synonyms across languages).
function normalizeCategory(cat, lang) {
  if (!cat) return 'Other';
  const s = String(cat).trim();
  if (!s) return 'Other';
  // language specific normalization with mapping tables
  if (lang === 'ar') {
    // map common Arabic synonyms to canonical forms
    const map = {
      'حساء': 'شوربة',
      'شوربة': 'شوربة',
      'حساءً': 'شوربة',
      'حساء ': 'شوربة'
    };
    const key = s.replace(/\s+/g, '');
    return map[key] || s;
  }

  if (lang === 'fr') {
    const key = s.replace(/\s+/g, ' ').toLowerCase();
    const map = {
      'soupe': 'Soupe',
      'soups': 'Soupe',
      'salade': 'Salade',
      'plat principal': 'Plat Principal',
      'plat': 'Plat Principal',
      'entrée': 'Entrée'
    };
    if (map[key]) return map[key];
    // fallback: normalize spacing and capitalize first letter
    const tidy = key.replace(/\s+/g, ' ').trim();
    return tidy.charAt(0).toUpperCase() + tidy.slice(1);
  }

  // English and default: unify common synonyms and capitalization
  const keyEn = s.replace(/\s+/g, ' ').toLowerCase();
  const mapEn = {
    'soup': 'Soup',
    'soups': 'Soup',
    'salad': 'Salad',
    'main dish': 'Main Dish',
    'main course': 'Main Dish',
    'main': 'Main Dish',
    'entree': 'Main Dish'
  };
  if (mapEn[keyEn]) return mapEn[keyEn];
  return keyEn.charAt(0).toUpperCase() + keyEn.slice(1);
}
// Load JSON-LD blocks if available
function loadJSONLD(lang) {
  const sectionsDir = path.join(__dirname, 'sections');
  const sections = fs.readdirSync(sectionsDir)
    .filter(item => fs.statSync(path.join(sectionsDir, item)).isDirectory())
    // Certifications JSON-LD held unverified claims (organic, halal) — keep it
    // out of the page unless SHOW_CERTIFICATIONS is set.
    .filter(item => item !== 'certifications' || process.env.SHOW_CERTIFICATIONS === 'true');
  
  return sections
    .map(section => {
      const file = path.join(sectionsDir, section, `${section}.${lang}.jsonld`);
      return fs.existsSync(file)
        ? `<script type="application/ld+json">${fs.readFileSync(file, 'utf8')}</script>`
        : '';
    })
    .filter(Boolean)
    .join('\n  ');
}

// Copy assets to dist
function copyAssets() {
  const distDir = path.join(__dirname, 'dist');
  const assetsDir = path.join(__dirname, 'assets');
  const sectionsDir = path.join(__dirname, 'sections');
  const adminDir = path.join(__dirname, 'admin');
  const previewJsSource = path.join(__dirname, 'preview.js');
  
  // Copy assets folder
  if (fs.existsSync(assetsDir)) {
    const distAssets = path.join(distDir, 'assets');
    if (!fs.existsSync(distAssets)) {
      fs.mkdirSync(distAssets, { recursive: true });
    }
    copyRecursive(assetsDir, distAssets);
  }
  
  // Copy sections folder
  const distSections = path.join(distDir, 'sections');
  if (!fs.existsSync(distSections)) {
    fs.mkdirSync(distSections, { recursive: true });
  }
  copyRecursive(sectionsDir, distSections);
  
  // Copy preview.js
  smartCopy(previewJsSource, path.join(distDir, 'preview.js'));
  
  // Copy admin folder, then inject the Google Sheet URL from env
  if (fs.existsSync(adminDir)) {
    const distAdmin = path.join(distDir, 'admin');
    if (!fs.existsSync(distAdmin)) {
      fs.mkdirSync(distAdmin, { recursive: true });
    }
    copyRecursive(adminDir, distAdmin);

    // Replace the placeholder with the env-constructed Sheet URL so the
    // source file never contains a hardcoded or exposed URL.
    const adminIndexPath = path.join(distAdmin, 'index.html');
    if (fs.existsSync(adminIndexPath)) {
      const adminHtml = fs.readFileSync(adminIndexPath, 'utf8');
      const injected = adminHtml.replace(/YOUR_GOOGLE_SHEET_URL/g, GOOGLE_SHEET_URL);
      smartWrite(adminIndexPath, injected, 'utf8');
      if (GOOGLE_SHEET_URL === '#') {
        console.warn('⚠ GOOGLE_SHEET_ID not set — admin Sheet link will be a no-op (#)');
      }
    }
  }

  // Copy welcome.html (invite landing page — must live in dist/ so Netlify
  // Identity invite links resolve correctly against the deployed site root)
  smartCopy(path.join(__dirname, 'welcome.html'), path.join(distDir, 'welcome.html'));

  // Copy ui-strings.json for client-side translations
  smartCopy(path.join(__dirname, 'ui-strings.json'), path.join(distDir, 'ui-strings.json'));

  // Create .nojekyll
  smartWrite(path.join(distDir, '.nojekyll'), '');
}

function copyRecursive(src, dest) {
  if (!fs.existsSync(src)) return;
  
  const stats = fs.statSync(src);
  if (stats.isDirectory()) {
    if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });
    fs.readdirSync(src).forEach(child => {
      copyRecursive(path.join(src, child), path.join(dest, child));
    });
  } else {
    const rel = path.relative(__dirname, dest);
    totalAssetsCopied++;   // counts every asset that ends up in dist (copied or unchanged)
    // Binary-safe unchanged check: compare bytes via Buffer.equals — do NOT read as
    // utf8 (would corrupt image/font assets). Mirrors smartWrite's logging so asset
    // copies (including style.css) show up in the build log.
    if (fs.existsSync(dest) && fs.readFileSync(src).equals(fs.readFileSync(dest))) {
      console.log(`  unchanged  ${rel}`);
      return;
    }
    fs.copyFileSync(src, dest);
    console.log(`  ✓ copied   ${rel}`);
  }
}

// Build each language page
console.log('🔨 Building multilingual static site...\n');

const distDir = path.join(__dirname, 'dist');
if (fs.existsSync(distDir)) {
  fs.rmSync(distDir, { recursive: true, force: true });
}
ensureDir(distDir);

Object.entries(langs).forEach(([lang, config]) => {
  const langDir = path.join(distDir, lang);
  const t = getTranslator(lang);

  const homeLanguageSwitcher = buildHomeLanguageSwitcher(lang);

  const html = injectBaseUrlIntoRootLinks(template
    .replace(/{{lang}}/g, lang)
    .replace(/{{dir}}/g, config.dir)
    .replace(/{{title}}/g, t('site_title'))
    .replace(/{{baseUrl}}/g, BASE_URL)
    .replace(/{{backHomeText}}/g, t('btn_back_home'))
    .replace(/{{jsonld}}/g, loadJSONLD(lang))
    .replace(/bulgur-wheat-pile\.(jpg|jpeg)/gi, 'bulgur-wheat-pile.png'))
    .replace(/<div id="language-switcher"[\s\S]*?<\/div>/i, homeLanguageSwitcher)
    .replace(/<html lang="en" data-template-lang="([^"]+)"/i, `<html lang="$1" dir="${config.dir}"`);

  const stampedHtml = injectBuildStamp(html, lang);

  const outputFile = path.join(langDir, 'index.html');
  smartWrite(outputFile, stampedHtml);
  console.log(`✓ Generated ${lang}: ${lang}/index.html`);
});

copyAssets();


// Generate build-time all-recipes pages from sections/recipes/recipes.<lang>.json
//
// `recipe` here is already the per-language CARD SUMMARY built below
// (localizedAll/featured, in writeAllRecipesPages) — for a recipe that's
// unpublished in `lang`, that summary has already had description/category/
// cuisine/prepTime/cookTime/yield replaced with '' or the coming-soon
// message before it ever reaches this function (published-flag gating: the
// list/card path must match the individual page's noindex/watermark
// treatment, not just leave cards showing unverified preview content for a
// page the flag otherwise suppresses). This function stays a dumb renderer
// of whatever summary it's handed — `recipe.comingSoon` only changes the
// modifier class so CSS can style it distinctly, "deliberate, not broken."
function buildRecipeCardHTML(recipe, lang) {
  const t = getTranslator(lang);
  const slug = recipe.slug || recipe.id || recipe.name || 'recipe';
  const href = recipePagePath(lang, slug);
  const desc = recipe.description ? `<p class="recipe-description">${recipe.description}</p>` : '';
  const meta = [];
  if (recipe.category) meta.push(`<strong>${t('meta_category')}:</strong> ${recipe.category}`);
  if (recipe.cuisine) meta.push(`<strong>${t('meta_cuisine')}:</strong> ${recipe.cuisine}`);
  if (recipe.prepTime) meta.push(`<strong>${t('meta_prep')}:</strong> ${formatDuration(recipe.prepTime, lang)}`);
  if (recipe.cookTime) meta.push(`<strong>${t('meta_cook')}:</strong> ${formatDuration(recipe.cookTime, lang)}`);
  if (recipe.yield) meta.push(`<strong>${t('meta_yield')}:</strong> ${recipe.yield}`);
  // Optional image (recipe.image — no recipe has one yet, build spec §11):
  // absolute site-root path via withBaseUrl, not a page-depth-relative one,
  // since this same card markup/data also feeds the homepage's featured
  // section (sections/recipes/render.js's buildRecipeCard) at a shallower
  // depth than the all-recipes list page — an absolute path is correct at
  // either depth, a relative one would only be correct at one.
  const imageHtml = recipe.image ? `<img class="recipe-card-image" src="${withBaseUrl('/' + recipe.image.replace(/^\/+/, ''))}" alt="${recipe.title}">` : '';
  const cardClass = (recipe.comingSoon ? 'recipe-card recipe-card-coming-soon' : 'recipe-card') + (recipe.cardImage ? ' recipe-card-photo' : '');
  // Optional card backing photo (recipe.cardImage): shown behind the card's
  // description and details (the title band stays as is), instead of the
  // separate <img> above it.
  const metaStyle = recipe.cardImage ? ` style="background-image: url('${withBaseUrl('/' + recipe.cardImage.replace(/^\/+/, ''))}')"` : '';

  return `
    <a href="${href}" class="${cardClass}">
      ${recipe.cardImage ? '' : imageHtml}
      <div class="recipe-info">
        <h3>${recipe.title}</h3>
      </div>
      <div class="recipe-meta"${metaStyle}>
        ${desc}
        <div class="recipe-meta-info">${meta.join(' | ')}</div>
      </div>
    </a>`;
}

function buildAllRecipesHTML(allRecipes, lang) {
  const t = getTranslator(lang);
  // group by canonical categoryId; fall back to normalized category text
  const groups = {};
  allRecipes.forEach(r => {
    const cid = r.categoryId || (r.category && r.category.toString().toLowerCase().replace(/\s+/g,'-')) || 'other';
    if (!groups[cid]) groups[cid] = { id: cid, items: [] };
    groups[cid].items.push(r);
  });

    return Object.values(groups).map(group => {
    const items = group.items;
    const labelObj = categoriesLookup[group.id] || { en: group.id, fr: group.id, ar: group.id };
    const heading = (labelObj && labelObj[lang]) || labelObj.en || group.id;
    const cards = items.map(it => buildRecipeCardHTML(it, lang)).join('\n');
    
    const expandText = t('btn_show_more');
    const collapseText = t('btn_show_less');
    
    return `<section class="recipes-category-section">
      <div class="category-header-wrapper">
        <h3 class="recipes-category-heading">${heading}</h3>
      </div>
      <hr class="category-sep">
      <div class="recipe-grid-wrapper">
        <div class="recipe-grid">
          ${cards}
        </div>
      </div>
      <button class="category-expand-btn" aria-expanded="false" data-expand-text="${expandText}" data-collapse-text="${collapseText}">
        <span class="expand-icon">+</span>
        <span class="expand-text">${expandText}</span>
      </button>
    </section>`;
  }).join('\n');
}

function writeAllRecipesPages() {
  // Read master all-recipes.json
  const masterPath = path.join(__dirname, 'sections', 'recipes', 'all-recipes.json');
  if (!fs.existsSync(masterPath)) {
    console.warn('⚠ master sections/recipes/all-recipes.json not found, skipping recipe generation');
    return;
  }

  let master;
  try {
    master = JSON.parse(fs.readFileSync(masterPath, 'utf8'));
  } catch (e) {
    console.error('✖ Failed to parse master all-recipes.json:', e.message);
    return;
  }

  // Validate categoryId presence: push missing categoryId to 'other' and warn
  const missingCat = master.recipes.filter(r => !r.categoryId || !String(r.categoryId).trim());
  if (missingCat.length) {
    console.warn(`⚠ ${missingCat.length} recipe(s) missing categoryId — assigning to 'other' temporarily for build:`);
    missingCat.forEach(r => console.warn('  -', r.slug || r.title && r.title.en || '(unknown)'));
    // Assign in-memory so build groups them under 'other'
    missingCat.forEach(r => { r.categoryId = 'other'; });
  }

  // Normalize any categoryId values not present in categoriesLookup to 'other'
  master.recipes.forEach(r => {
    const cid = r.categoryId || '';
    if (!cid || !categoriesLookup[cid]) {
      if (cid && !categoriesLookup[cid]) {
        console.warn(`⚠ Unknown categoryId '${cid}' for recipe '${r.slug || (r.title && r.title.en) || ''}' — defaulting to 'other'`);
      }
      r.categoryId = 'other';
    }
  });

  // Note: 'author' is NOT stored in all-recipes.json — it's injected at build time
  // from AUTHOR_OVERRIDE to avoid redundancy and ensure consistency.

  const recipesDir = path.join(__dirname, 'recipes');
  // Ensure dist sections recipes folder exists so client-side fetches can find recipes.<lang>.json
  const distSectionsRecipes = path.join(distDir, 'sections', 'recipes');
  if (!fs.existsSync(distSectionsRecipes)) fs.mkdirSync(distSectionsRecipes, { recursive: true });

  // Iterate languages and build localized listing JSON + all-recipes pages
  Object.keys(langs).forEach(lang => {
    const t = getTranslator(lang);

    // Card/list gating (published-flag feature, completing stage 2's gap):
    // a recipe unpublished in `lang` must show the same coming-soon story
    // on its card as its own page does — title + optional image + the
    // coming-soon message, with description/category/cuisine/times
    // suppressed rather than showing unverified translated preview text.
    // categoryId is NOT suppressed: it's a stable, language-neutral
    // grouping key (build spec §1's schema), not translated content, and
    // dropping it would misfile the card out of its real category section.
    // The card stays clickable either way, straight to the recipe's own
    // (already-gated) page — same "clickable-to-watermark, stable URLs"
    // rule stage 2 applied to the page link itself.
    function comingSoonCardMessage() {
      return t('recipe_coming_soon_message', { language: t(`lang_name_${lang}`) });
    }

    // Build localized summaries, dedupe by slug and normalize categories
    const seenSlugs = new Set();
    const localizedAll = master.recipes.reduce((acc, r) => {
      const slug = r.slug;
      if (!slug || seenSlugs.has(slug)) return acc; // skip duplicates
      seenSlugs.add(slug);
      const rawCategory = (r.recipeCategory && (r.recipeCategory[lang] || r.recipeCategory.en)) || '';
      const categoryText = normalizeCategory(rawCategory, lang);
      const categoryId = r.categoryId || (categoryText && categoryText.toString().toLowerCase().replace(/\s+/g,'-')) || 'other';
      const title = (r.title && r.title[lang]) || (r.title && r.title.en) || slug;
      const isPublished = isRecipePublished(r, lang);
      acc.push({
        slug: slug,
        title: title,
        description: isPublished ? ((r.description && r.description[lang]) || '') : comingSoonCardMessage(),
        category: isPublished ? categoryText : '',
        categoryId: categoryId,
        cuisine: isPublished ? ((r.recipeCuisine && (r.recipeCuisine[lang] || r.recipeCuisine.en)) || '') : '',
        prepTime: isPublished ? (r.prepTime || '') : '',
        cookTime: isPublished ? (r.cookTime || '') : '',
        yield: isPublished ? ((r.recipeYield && (r.recipeYield[lang] || r.recipeYield.en)) || '') : '',
        image: r.image || '',
        cardImage: r.cardImage || '',
        comingSoon: !isPublished
      });
      return acc;
    }, []);

    // featured: full objects for those flagged
    // featured: keep order, dedupe and normalize category for display
    const seenFeatured = new Set();
    const featured = master.recipes.filter(r => r.featuredRecipe).reduce((acc, r) => {
      if (!r.slug || seenFeatured.has(r.slug)) return acc;
      seenFeatured.add(r.slug);
      const rawCategory = (r.recipeCategory && (r.recipeCategory[lang] || r.recipeCategory.en)) || '';
      const title = (r.title && r.title[lang]) || (r.title && r.title.en) || r.slug;
      const isPublished = isRecipePublished(r, lang);
      acc.push({
        slug: r.slug,
        title: title,
        description: isPublished ? ((r.description && r.description[lang]) || '') : comingSoonCardMessage(),
        // ingredients/instructions are never shown on a card (buildRecipeCard(HTML)
        // don't read them) — suppressed here too anyway, not just left off the
        // card, because this array ships verbatim into recipes.<lang>.json, a
        // plain publicly-fetchable file. Leaving unverified translated
        // ingredients/instructions in that JSON for an unpublished language
        // would be exactly the leak stage 2 closed on the actual page, just
        // reopened through the data file instead of the markup.
        ingredients: isPublished ? filledItems(r.ingredients && r.ingredients[lang]) : [],
        instructions: isPublished ? filledItems(r.instructions && r.instructions[lang]) : [],
        category: isPublished ? normalizeCategory(rawCategory, lang) : '',
        cuisine: isPublished ? ((r.recipeCuisine && (r.recipeCuisine[lang] || r.recipeCuisine.en)) || '') : '',
        prepTime: isPublished ? (r.prepTime || '') : '',
        cookTime: isPublished ? (r.cookTime || '') : '',
        totalTime: isPublished ? (r.totalTime || '') : '',
        yield: isPublished ? ((r.recipeYield && (r.recipeYield[lang] || r.recipeYield.en)) || '') : '',
        image: r.image || '',
        cardImage: r.cardImage || '',
        comingSoon: !isPublished
      });
      return acc;
    }, []);

    const recipesJson = {
      title: t('recipes_title'),
      viewAllLink: recipeIndexPath(lang),
      viewAllText: t('btn_view_all_recipes'),
      featured: featured,
      allRecipes: localizedAll
    };

    // write localized recipes json to dist sections so client side can still fetch it
    smartWrite(path.join(distSectionsRecipes, `recipes.${lang}.json`), JSON.stringify(recipesJson, null, 2), 'utf8');

    // Build all-recipes HTML
    const gridHtml = buildAllRecipesHTML(recipesJson.allRecipes, lang);

    const srcPage = path.join(recipesDir, `all-recipes.${lang}.html`);
    let pageHtml = '';
    if (fs.existsSync(srcPage)) {
      pageHtml = fs.readFileSync(srcPage, 'utf8');
    } else {
      pageHtml = `<!doctype html><html lang="${lang}" dir="${langs[lang].dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${t('all_recipes_title')}</title><link rel="stylesheet" href="../../assets/css/style.css"></head><body><section class="all-recipes-page"><div class="all-recipes-header"><h1>${t('all_recipes_title')}</h1></div><div class="all-recipes-grid"></div></section></body></html>`;
    }

    pageHtml = rewriteRecipeIndexPaths(pageHtml, lang);

    let out = pageHtml;
    const idContainerRegex = /<div[^>]*id="all-recipes-container"[^>]*>[\s\S]*?<\/div>/i;
    const classGridRegex = /<div[^>]*class="all-recipes-grid"[^>]*>[\s\S]*?<\/div>/i;

    const containerHtml = `<div class="all-recipes-container">${gridHtml}</div>`;
    if (idContainerRegex.test(pageHtml)) {
      // replace the entire placeholder div with the renderer-style container
      out = pageHtml.replace(idContainerRegex, containerHtml);
    } else if (classGridRegex.test(pageHtml)) {
      out = pageHtml.replace(classGridRegex, containerHtml);
    } else {
      const footerRegex = /<div class="all-recipes-footer">/i;
      if (footerRegex.test(pageHtml)) {
        out = pageHtml.replace(footerRegex, `${gridHtml}\n$&`);
      } else {
        out = pageHtml.replace(/<\/body>/i, `${gridHtml}\n</body>`);
      }
    }

    // Add expand/collapse script before closing body tag
    const expandScript = `
<script>
  document.addEventListener('DOMContentLoaded', function() {
    var sections = document.querySelectorAll('.recipes-category-section');

    // Measure the natural first-row height and whether a 2nd row exists.
    // Sets --row1 (collapsed height) and toggles .has-overflow (button visibility).
    // getBoundingClientRect reports true layout positions even when the wrapper is
    // clipped, so this is safe to run whether collapsed or expanded.
    function measure(section) {
      var wrapper = section.querySelector('.recipe-grid-wrapper');
      var btn = section.querySelector('.category-expand-btn');
      if (!wrapper || !btn) return;
      var cards = wrapper.querySelectorAll('.recipe-card');
      if (!cards.length) return;

      var wrapTop = wrapper.getBoundingClientRect().top;
      var firstTop = Infinity;
      cards.forEach(function(c) { firstTop = Math.min(firstTop, Math.round(c.getBoundingClientRect().top)); });

      var rowBottom = 0, hasSecondRow = false;
      cards.forEach(function(c) {
        var r = c.getBoundingClientRect();
        if (Math.round(r.top) <= firstTop + 2) { rowBottom = Math.max(rowBottom, r.bottom); }
        else { hasSecondRow = true; }
      });

      section.style.setProperty('--row1', Math.ceil(rowBottom - wrapTop) + 'px');

      if (hasSecondRow) {
        section.classList.add('has-overflow');
        // Collapse only if the user hasn't manually expanded this section.
        if (btn.getAttribute('aria-expanded') !== 'true') {
          wrapper.classList.add('collapsed');
          wrapper.classList.remove('expanded');
        }
      } else {
        // Everything fits one row: no button, fully open.
        section.classList.remove('has-overflow');
        wrapper.classList.remove('collapsed');
        wrapper.classList.add('expanded');
      }
    }

    function measureAll() { sections.forEach(measure); }

    measureAll();
    // Re-measure once late in case web fonts / images shifted card heights.
    window.addEventListener('load', measureAll);
    // Only re-measure when the viewport WIDTH changes. Row layout depends on width,
    // not height, so this ignores the height-only resize events that fire when a
    // mobile address bar hides/shows during scroll (which otherwise replayed the
    // collapse transition — the "scrolling reopens/closes the list" flicker).
    var rt, lastWidth = window.innerWidth;
    window.addEventListener('resize', function() {
      if (window.innerWidth === lastWidth) return;
      lastWidth = window.innerWidth;
      clearTimeout(rt);
      rt = setTimeout(measureAll, 150);
    });

    // Expand / collapse toggle
    document.querySelectorAll('.category-expand-btn').forEach(function(btn) {
      btn.addEventListener('click', function() {
        var section = this.closest('.recipes-category-section');
        var wrapper = section.querySelector('.recipe-grid-wrapper');
        var textSpan = this.querySelector('.expand-text');
        var isExpanded = this.getAttribute('aria-expanded') === 'true';

        if (isExpanded) {
          wrapper.classList.remove('expanded');
          wrapper.classList.add('collapsed');
          this.setAttribute('aria-expanded', 'false');
          textSpan.textContent = this.getAttribute('data-expand-text');
          section.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else {
          wrapper.classList.remove('collapsed');
          wrapper.classList.add('expanded');
          this.setAttribute('aria-expanded', 'true');
          textSpan.textContent = this.getAttribute('data-collapse-text');
        }
      });
    });
  });
</script>`;

    out = injectBuildStamp(out, lang);
    out = out.replace(/<\/body>/i, `${expandScript}\n${LANG_SYNC_SCRIPT}\n</body>`);

    const langRecipesDir = path.join(distDir, lang, 'recipes');

    const outPath = path.join(langRecipesDir, 'index.html');
    smartWrite(outPath, out, 'utf8');
    console.log(`✓ Generated recipes page: ${lang}/recipes/index.html`);
  });

  // Generate individual recipe pages (localized) with JSON-LD

  master.recipes.forEach(recipe => {
    // Same alternates set (only this recipe's published language variants,
    // plus x-default) is reused on every published page's <head> below and
    // in the sitemap (writeSitemap) — an unpublished variant never appears
    // as a hreflang target anywhere (build spec: published flag is a
    // search-indexing gate, not just a display toggle).
    const recipeAlternates = buildRecipeAlternates(recipe);

    Object.keys(langs).forEach(lang => {
      const t = getTranslator(lang);
      const langRecipesDir = path.join(distDir, lang, 'recipes');
      const isPublished = isRecipePublished(recipe, lang);

      const title = (recipe.title && recipe.title[lang]) || recipe.title && recipe.title.en || recipe.slug;
      const description = (recipe.description && recipe.description[lang]) || '';
      // Empty or space-only lines (an emptied box in the admin tool) are
      // left out. Steps keep their original number for their photos.
      const ingredients = filledItems(recipe.ingredients && recipe.ingredients[lang]);
      const instructions = filledSteps(recipe.instructions && recipe.instructions[lang]);

      const jsonld = {
        '@context': 'https://schema.org/',
        '@type': 'Recipe',
        name: title,
        // normalize author to canonical build-time name
        author: AUTHOR_OVERRIDE[lang] || 'Shehirian family',
        description: description,
        recipeCategory: (recipe.recipeCategory && recipe.recipeCategory[lang]) || '',
        recipeCuisine: (recipe.recipeCuisine && recipe.recipeCuisine[lang]) || '',
        recipeYield: (recipe.recipeYield && recipe.recipeYield[lang]) || '',
        prepTime: recipe.prepTime || '',
        cookTime: recipe.cookTime || '',
        totalTime: recipe.totalTime || '',
        recipeIngredient: ingredients,
        recipeInstructions: instructions.map(step => ({ '@type': 'HowToStep', text: step.text })),
        // Hidden-only home for the common "bulgur" spelling (see SEO_KEYWORDS).
        keywords: [...new Set([...recipeKeywords(recipe, lang), 'bulgur', 'bulgur wheat'])].join(', ')
      };

      // Write localized JSON-LD into `sections/recipes/` so source JSON-LD files
      // are updated to reflect the canonical author at build-time. Written
      // regardless of publish status (pre-existing behavior, unrelated to
      // the published flag) — only the embedded <script> tag in the actual
      // page below is gated, so a coming-soon page never ships Recipe
      // structured data whose ingredients/instructions are the watermark text.
      try {
        const sectionsRecipesDir = path.join(__dirname, 'sections', 'recipes');
        if (!fs.existsSync(sectionsRecipesDir)) fs.mkdirSync(sectionsRecipesDir, { recursive: true });
        const jsonldPath = path.join(sectionsRecipesDir, `${recipe.slug}.${lang}.jsonld`);
        smartWrite(jsonldPath, JSON.stringify(jsonld, null, 2), 'utf8');
      } catch (e) {
        console.warn('⚠ Failed to write JSON-LD for', recipe.slug, e && e.message);
      }

      // Unpublished: noindex, and no hreflang/JSON-LD (the page is telling
      // engines not to index it, so advertising it as a translation target
      // or shipping Recipe structured data for watermark text would be
      // self-contradictory). Published: normal indexing, full hreflang set.
      const robotsMetaTag = isPublished ? '' : `\n  <meta name="robots" content="noindex">`;
      const hreflangBlock = isPublished && recipeAlternates.length ? `\n${buildRecipeHreflangHtml(recipeAlternates)}` : '';
      const jsonldScript = isPublished ? `\n  <script type="application/ld+json">${JSON.stringify(jsonld)}</script>` : '';

      // Variations (e.g. the booklet's fruit substitutions). Built here, but
      // only emitted inside the published branch below, so it is gated by
      // isPublished exactly like ingredients/instructions. A variation renders
      // only for a language that actually has a translated note (English-only
      // for now) — otherwise non-English pages would show English text or a
      // bare heading. Heading falls back to the English name(s) if the target
      // language hasn't named the variation yet.
      const variationList = (Array.isArray(recipe.variations) ? recipe.variations : [])
        .map(v => {
          const vnote = (v && v.note && v.note[lang]) ? v.note[lang] : '';
          if (!vnote) return null;
          const vnames = (v.name && Array.isArray(v.name[lang]) && v.name[lang].length)
            ? v.name[lang]
            : ((v.name && Array.isArray(v.name.en)) ? v.name.en : []);
          return { names: vnames.join(', '), note: vnote };
        })
        .filter(Boolean);
      const variationsHtml = variationList.length ? `

    <section class="recipe-section recipe-variations">
      <h2>${t('section_variations')}</h2>
      ${variationList.map(v => `<div class="recipe-variation">${v.names ? `
        <h3>${v.names}</h3>` : ''}
        <p>${v.note}</p>
      </div>`).join('\n      ')}
    </section>` : '';

      // Localized recipe page using the pre-refactor layout (nav + header)
      const page = `<!doctype html>
<html lang="${lang}" dir="${langs[lang].dir}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title>${robotsMetaTag}${seoKeywordsMeta}
  <link rel="stylesheet" href="../../assets/css/style.css">
  <link rel="stylesheet" href="../../assets/css/recipes.css">${hreflangBlock}${jsonldScript}
</head>
<body>
    <nav class="back-nav">
    <div class="breadcrumb-nav">
  <a href="${homePagePath(lang)}">${t('nav_home')}</a>
      <span>›</span>
      <a href="${recipeIndexPath(lang)}">${t('all_recipes_title')}</a>
      <span>›</span>
      <span>${title}</span>
    </div>
    <div id="language-switcher" class="lang-switcher-nav">
      <a href="${recipePagePath('en', recipe.slug)}" class="flag" title="${t('lang_name_en')}" aria-label="${t('aria_switch_to', { language: t('lang_name_en') })}">
        <img src="../../assets/img/flags/gb.svg" alt="${t('alt_language_flag', { language: t('lang_name_en') })}">
      </a>
      <a href="${recipePagePath('fr', recipe.slug)}" class="flag" title="${t('lang_name_fr')}" aria-label="${t('aria_switch_to', { language: t('lang_name_fr') })}">
        <img src="../../assets/img/flags/fr.svg" alt="${t('alt_language_flag', { language: t('lang_name_fr') })}">
      </a>
      <a href="${recipePagePath('ar', recipe.slug)}" class="flag" title="${t('lang_name_ar')}" aria-label="${t('aria_switch_to', { language: t('lang_name_ar') })}">
        <img src="../../assets/img/flags/lb.svg" alt="${t('alt_language_flag', { language: t('lang_name_ar') })}">
      </a>
      <a href="${recipePagePath('hy', recipe.slug)}" class="flag" title="${t('lang_name_hy')}" aria-label="${t('aria_switch_to', { language: t('lang_name_hy') })}">
        <img src="../../assets/img/flags/am.svg" alt="${t('alt_language_flag', { language: t('lang_name_hy') })}">
      </a>
    </div>
  </nav>

  <main class="recipe-page">
    ${isPublished ? `<header class="recipe-header">
      <h1>${title}</h1>${buildRecipeImageHtml(recipe, title)}
      <p class="recipe-description">${description}</p>
${buildRecipeMetaHtml(recipe, lang, t)}
    </header>

    <section class="recipe-section recipe-ingredients">
      <h2>${t('section_ingredients')}</h2>
      <ul>
        ${ingredients.map(i => `<li>${i}</li>`).join('\n')}
      </ul>
    </section>

    <section class="recipe-section recipe-steps recipe-instructions">
      <h2>${t('section_instructions')}</h2>
      <ol>
        ${instructions.map(step => `<li>${step.text}${buildStepImageHtml(recipe, step.index, title)}</li>`).join('\n')}
      </ol>
    </section>${variationsHtml}` : `<header class="recipe-header recipe-header-coming-soon">
      <h1>${title}</h1>${buildRecipeImageHtml(recipe, title)}
    </header>

    <section class="recipe-section recipe-coming-soon">
      <h2>${t('recipe_coming_soon_heading')}</h2>
      <p>${t('recipe_coming_soon_message', { language: t(`lang_name_${lang}`) })}</p>
    </section>`}

    <footer class="recipe-footer">
      <a class="view-all-btn" href="${recipeIndexPath(lang)}">${t('btn_back_to_all_recipes')}</a>
    </footer>
  </main>
${LANG_SYNC_SCRIPT}
</body>
</html>`;

      const outFile = path.join(langRecipesDir, `${recipe.slug}.html`);
      smartWrite(outFile, injectBuildStamp(page, lang), 'utf8');
    });
  });

  writeSitemap(master);
}

// sitemap.xml — didn't exist before the published-flag feature (nothing in
// this build previously generated one). Scoped to what that feature
// actually gates: the recipe list pages (always real content, included for
// all 4 languages) and individual recipe pages (included ONLY for language
// variants that are published — an unpublished variant must never appear
// here, matching its noindex/no-hreflang treatment above). Doesn't attempt
// to cover home/products/certifications pages, which aren't part of this
// feature's scope.
function buildSitemapUrl(loc, alternates) {
  const altLinks = alternates
    .map(({ lang, href }) => `    <xhtml:link rel="alternate" hreflang="${lang}" href="${href}"/>`)
    .join('\n');
  return `  <url>\n    <loc>${loc}</loc>\n${altLinks}\n  </url>`;
}

function writeSitemap(master) {
  const urls = [];

  // Recipe list pages: always real, indexable content in every language.
  const indexAlternates = Object.keys(langs).map(lang => ({ lang, href: recipeIndexPath(lang) }));
  Object.keys(langs).forEach(lang => {
    urls.push(buildSitemapUrl(recipeIndexPath(lang), indexAlternates));
  });

  // Individual recipe pages: one <url> per PUBLISHED language variant, each
  // listing the same alternates set used in that page's own <head> tags.
  master.recipes.forEach(recipe => {
    const alternates = buildRecipeAlternates(recipe);
    if (alternates.length === 0) return; // nothing published yet for this recipe
    getPublishedLangs(recipe).forEach(lang => {
      urls.push(buildSitemapUrl(recipePagePath(lang, recipe.slug), alternates));
    });
  });

  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.join('\n')}\n</urlset>`;
  smartWrite(path.join(distDir, 'sitemap.xml'), xml, 'utf8');
  console.log(`✓ Generated sitemap.xml (${urls.length} URLs)`);
}

writeAllRecipesPages();
// Certifications were placeholder demo content (the four GFSI badges were not
// verified). Pages are no longer generated; set SHOW_CERTIFICATIONS=true to
// build them again once real certification details are confirmed.
if (process.env.SHOW_CERTIFICATIONS === 'true') writeCertificationPages();
writeProductPages();

// Copy redirect.html to dist/index.html (root redirect)
const redirectSource = path.join(__dirname, 'redirect.html');
const redirectTarget = path.join(distDir, 'index.html');
if (fs.existsSync(redirectSource)) {
  const redirectHtml = fs.readFileSync(redirectSource, 'utf8');
  smartWrite(redirectTarget, injectBuildStamp(redirectHtml, 'en'), 'utf8');
  console.log('✓ Copied redirect.html → dist/index.html');
} else {
  console.warn('⚠ Warning: redirect.html not found, skipping root redirect');
}

const finalPageCount = totalPagesGenerated;
const finalWrittenCount = totalFilesDeployed + 1;              // generated files incl. metadata.json (written next)
const finalTotalCount = finalWrittenCount + totalAssetsCopied; // full scope: everything in dist
const metadata = {
    lastBuild: new Date().toLocaleString('en-CA', { timeZone: 'America/Toronto' }), 
    pageCount: finalPageCount,              // Used by data.pageCount
    filesWritten: finalWrittenCount,        // generated files (pages + data)
    assetsCopied: totalAssetsCopied,        // css/js/img/fonts/sections passthrough
    totalFilesDeployed: finalTotalCount,    // full scope in dist (client-facing "size")
    status: 'Success'                       // Used by data.status
};

smartWrite(path.join(distDir, 'metadata.json'), JSON.stringify(metadata, null, 2), 'utf8');
console.log(`✓ Wrote dist/metadata.json`);

console.log('\n✅ Build complete! Output in dist/');
console.log(`   Pages generated: ${finalPageCount}  (HTML)`);
console.log(`   Files written:   ${finalWrittenCount}  (pages + data)`);
console.log(`   Assets copied:   ${totalAssetsCopied}  (css/js/img/fonts/sections)`);
console.log(`   Total in dist:   ${finalTotalCount}`);
console.log(`   Root:  index.html (redirect)`);