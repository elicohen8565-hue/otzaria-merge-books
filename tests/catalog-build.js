// בונה קובץ מיזוג מנתונים (עץ + רשימת קבצים) — לבדיקה ב-Python מול כללי אוצריא.
// שימוש: node tests/catalog-build.js input.json out.db [mode] [folderName]
const fs = require('fs');
const Cat = require('../plugin/js/catalog.js');
const W = require('../plugin/js/sqlite-writer.js');
const [input, out, mode, folderName] = process.argv.slice(2);
const data = JSON.parse(fs.readFileSync(input, 'utf8'));
const t0 = Date.now();
const res = Cat.buildCatalog({
  files: data.files, tree: data.tree, folderName: folderName || data.folderName || 'תקיות לפי אוצריא',
  mode: mode || 'merged', spaces: data.spaces || {}, preferred: data.preferred || {},
  version: '2.0.2', brackets: data.brackets, now: '2026-12-07T00:00:00Z'
});
const bytes = W.build(res.tables);
fs.writeFileSync(out, bytes);
const ms = Date.now() - t0;
fs.writeFileSync(out + '.json', JSON.stringify({
  slug: res.slug, displayName: res.displayName, stats: res.stats, textOnly: res.textOnly,
  ambiguous: res.plan.ambiguous,
  entries: res.entries.map(e => ({ id: e.id, path: e.path, title: e.title, role: e.role, categoryId: e.categoryId,
    segments: e.segments, ext: e.ext, link: e.link, label: e.displayLabel || e.label || null }))
}, null, 1));
console.log(JSON.stringify(res.stats), 'bytes', bytes.length, 'ms', ms);
