// Mirrors generate-index.js's formatDuration (and sections/recipes/render.js's)
// so the admin preview and replica show the same times as the built pages.
// Keep all three copies the same: tests/unit/formatDuration.test.js checks
// that they agree in every language.
export default function formatDuration(iso, lang) {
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
  if (hrs && mins) return `${hrs} hr ${mins} min`;
  if (hrs) return `${hrs} hr`;
  return `${mins} minutes`;
}
