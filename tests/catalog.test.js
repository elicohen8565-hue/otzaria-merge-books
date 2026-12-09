// בדיקות לבונה קובץ המיזוג: node --test tests/catalog.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Cat = require('../plugin/js/catalog.js');
const W = require('../plugin/js/sqlite-writer.js');

function tree(books) {
  const root = { title: '', path: '', books: [], categories: [] };
  let n = 0;
  for (const b of books) {
    let node = root;
    let acc = '';
    for (const seg of b.cat.split('/')) {
      acc = acc ? acc + '/' + seg : seg;
      let next = node.categories.find((c) => c.title === seg);
      if (!next) node.categories.push((next = { title: seg, path: acc, books: [], categories: [] }));
      node = next;
    }
    node.books.push({ title: b.title, bookId: b.title, type: b.type || 'text', source: b.source || 'library', bookUid: b.uid || 'o:' + ++n });
  }
  return root;
}
const files = (paths) => paths.map((p) => ({ path: p, name: p.split('/').pop() }));
const byPath = (res) => new Map(res.entries.filter((e) => !e.isDefault).map((e) => [e.path, e]));
const linkOf = (res, path) => res.tables[3].rows.find((r) => r.versionBookId === byPath(res).get(path).id);

const T = tree([
  { title: 'שבת', cat: 'תלמוד בבלי/סדר מועד' },
  { title: 'בראשית', cat: 'תנ״ך/תורה' },
  { title: 'רש״י על בראשית', cat: 'תנ״ך/מפרשים' }
]);

test('slug קבוע לפי שם התיקייה, ותקין לאוצריא', () => {
  const a = Cat.libraryIdFor('תקיות לפי אוצריא');
  assert.strictEqual(a, Cat.libraryIdFor('  תקיות  לפי אוצריא '));
  assert.match(a, /^merge-books-[0-9a-f]{8}$/);
  assert.notStrictEqual(a, Cat.libraryIdFor('ספרים אחרים'));
});

test('מספרים קבועים: הוספת קובץ לא משנה מספר של קובץ אחר', () => {
  const one = Cat.buildCatalog({ files: files(['א/ספר [1].pdf', 'א/ספר [2].pdf']), tree: T, folderName: 'x' });
  const two = Cat.buildCatalog({ files: files(['א/ספר [1].pdf', 'א/ספר [2].pdf', 'א/אחר.pdf', 'ב/עוד.pdf']), tree: T, folderName: 'x' });
  for (const p of ['א/ספר [1].pdf', 'א/ספר [2].pdf']) assert.strictEqual(byPath(one).get(p).id, byPath(two).get(p).id);
  const catA1 = one.tables[1].rows.find((c) => c.title === 'א').id;
  const catA2 = two.tables[1].rows.find((c) => c.title === 'א').id;
  assert.strictEqual(catA1, catA2);
});

test('גרסאות של ספר רשמי: בקטגוריה שלו, בשם הספר עם רווחים שונים, קישור רשמי', () => {
  const res = Cat.buildCatalog({ files: files(['תלמוד בבלי/סדר מועד/שבת [וילנא].pdf', 'תלמוד בבלי/סדר מועד/שבת [עוז והדר].pdf']), tree: T, folderName: 'x' });
  const titles = res.entries.map((e) => e.title).sort();
  assert.deepStrictEqual(titles, ['שבת', 'שבת ']);
  const l = linkOf(res, 'תלמוד בבלי/סדר מועד/שבת [וילנא].pdf');
  assert.strictEqual(l.primarySource, 'רשמי');
  assert.strictEqual(l.primaryTitle, 'שבת');
  assert.strictEqual(l.primaryCategoryPath, 'תלמוד בבלי/סדר מועד');
  assert.strictEqual(l.versionTitle, 'וילנא');
  assert.strictEqual(linkOf(res, 'תלמוד בבלי/סדר מועד/שבת [עוז והדר].pdf').versionTitle, 'עוז והדר (ברירת מחדל)');
});

test('הזיכרון של הרווחים נשמר גם כשנוסף קובץ שקודם לו בסדר', () => {
  const first = Cat.buildCatalog({ files: files(['תלמוד בבלי/סדר מועד/שבת [וילנא].pdf', 'תלמוד בבלי/סדר מועד/שבת [צילום].pdf']), tree: T, folderName: 'x' });
  const before = byPath(first);
  const second = Cat.buildCatalog({
    files: files(['תלמוד בבלי/סדר מועד/שבת [וילנא].pdf', 'תלמוד בבלי/סדר מועד/שבת [צילום].pdf', 'תלמוד בבלי/סדר מועד/שבת [עוז והדר].pdf']),
    tree: T, folderName: 'x', spaces: first.spaces
  });
  const after = byPath(second);
  for (const p of ['תלמוד בבלי/סדר מועד/שבת [וילנא].pdf', 'תלמוד בבלי/סדר מועד/שבת [צילום].pdf']) {
    assert.strictEqual(after.get(p).title, before.get(p).title, p);
  }
  const all = second.entries.map((e) => e.title);
  assert.strictEqual(new Set(all).size, all.length);
});

test('ספר אישי: ראשי בשם הספר, הגרסאות בקטגוריה נסתרת, וקישור למסד עצמו', () => {
  const res = Cat.buildCatalog({ files: files(['חסידות/נועם אלימלך [לבוב].pdf', 'חסידות/נועם אלימלך [ירושלים].pdf']), tree: T, folderName: 'x' });
  const m = byPath(res);
  const roles = res.entries.map((e) => e.role).sort();
  assert.deepStrictEqual(roles, ['own-version', 'own-version', 'primary']);
  const primary = res.entries.find((e) => e.role === 'primary');
  const version = res.entries.find((e) => e.role === 'own-version' && !e.isDefault);
  const dflt = res.entries.find((e) => e.isDefault);
  assert.strictEqual(dflt.path, primary.path);
  const dl = res.tables[3].rows.find((r) => r.versionBookId === dflt.id);
  assert.strictEqual(dl.versionTitle, primary.displayLabel + ' (ברירת מחדל)');
  assert.ok(dl.priority > linkOf(res, version.path).priority);
  assert.notStrictEqual(dflt.id, primary.id);
  assert.strictEqual(primary.title, 'נועם אלימלך');
  assert.deepStrictEqual(primary.segments, ['חסידות']);
  assert.deepStrictEqual(version.segments, ['חסידות', 'נועם אלימלך' + Cat.VERSIONS_SUFFIX]);
  const l = linkOf(res, version.path);
  assert.strictEqual(l.primarySource, 'מסד:' + res.slug);
  assert.strictEqual(l.primaryTitle, 'נועם אלימלך');
  assert.strictEqual(l.primaryCategoryPath, 'חסידות');
  assert.ok(m.size === 2);
});

test('ספר אישי בשורש התיקייה: הקישור לנתיב "ספרים אישיים/<שם המסד>"', () => {
  const res = Cat.buildCatalog({ files: files(['מבוא [א].pdf', 'מבוא [ב].pdf']), tree: T, folderName: 'הספרים' });
  const version = res.entries.find((e) => e.role === 'own-version' && !e.isDefault);
  const l = linkOf(res, version.path);
  assert.strictEqual(l.primaryCategoryPath, 'ספרים אישיים/' + res.displayName);
  const primary = res.entries.find((e) => e.role === 'primary');
  assert.strictEqual(primary.categoryId, 0);
});

test('שם בגרשיים: התצוגה שומרת ״ ו-׳ כמו בשם הקובץ', () => {
  const res = Cat.buildCatalog({ files: files(['תנ״ך/מפרשים/רש״י על בראשית [הוצ׳ א].pdf', 'תנ״ך/מפרשים/רש״י על בראשית [ע״פ כת״י].pdf']), tree: T, folderName: 'x' });
  const labels = res.entries.map((e) => e.displayLabel).sort();
  assert.deepStrictEqual(labels, ['הוצ׳ א', 'ע״פ כת״י']);
  assert.ok(res.entries.every((e) => e.title.trim() === 'רש״י על בראשית'));
  assert.deepStrictEqual(res.entries[0].segments, ['תנ״ך', 'מפרשים']);
});

test('קטגוריות מקבלות את השם שבעץ: "תנך" נכתב "תנ״ך"', () => {
  const res = Cat.buildCatalog({ files: files(['תנך/תורה/שמות [קורן].pdf']), tree: T, folderName: 'x' });
  assert.deepStrictEqual(res.entries[0].segments, ['תנ״ך', 'תורה']);
});

test('קבצי טקסט לא נכללים; שם בלי שם ספר נכלל בשם הקובץ', () => {
  const res = Cat.buildCatalog({ files: files(['א/הערות.txt', 'א/סיכום.md', 'א/[x].pdf', 'א/תמונה.jpg']), tree: T, folderName: 'x' });
  assert.deepStrictEqual(res.textOnly.sort(), ['א/הערות.txt', 'א/סיכום.md']);
  assert.deepStrictEqual(res.entries.map((e) => e.title), ['[x]']);
});

test('PDF בודד עם סוגריים שיש לו ספר טקסט באוצריא — בשם הספר, כדי שיהיו מפרשים', () => {
  const res = Cat.buildCatalog({ files: files(['פירושים/רש״י על בראשית [מוסד הרב קוק].pdf']), tree: T, folderName: 'x' });
  const e = res.entries[0];
  assert.strictEqual(e.role, 'single');
  assert.strictEqual(e.title, 'רש״י על בראשית');
  assert.strictEqual(e.shortDesc, 'מהדורה: מוסד הרב קוק');
});

test('PDF בודד בלי ספר טקסט — בשם הקובץ, כמו עד היום', () => {
  const res = Cat.buildCatalog({ files: files(['א/ספר כלשהו [הוצאה].pdf']), tree: T, folderName: 'x' });
  assert.strictEqual(res.entries[0].title, 'ספר כלשהו [הוצאה]');
});

test('מצב plain: כל קובץ בשם שלו, בלי גרסאות', () => {
  const res = Cat.buildCatalog({ files: files(['תלמוד בבלי/סדר מועד/שבת [וילנא].pdf', 'תלמוד בבלי/סדר מועד/שבת [עוז והדר].pdf']), tree: T, folderName: 'x', mode: 'plain' });
  assert.strictEqual(res.tables[3].rows.length, 0);
  assert.deepStrictEqual(res.entries.map((e) => e.title).sort(), ['שבת [וילנא]', 'שבת [עוז והדר]']);
});

test('אותו שם בשני סוגי קבצים לא מתנגש', () => {
  const res = Cat.buildCatalog({ files: files(['א/ספר.pdf', 'א/ספר.docx']), tree: T, folderName: 'x' });
  const keys = res.tables[2].rows.map((r) => r.title + '|' + r.categoryId + '|' + r.fileType);
  assert.strictEqual(new Set(keys).size, keys.length);
});

test('ספרי המסד עצמו בעץ לא נחשבים ספר רשמי (התוסף לא מתמזג לעצמו)', () => {
  const own = Cat.libraryIdFor('x');
  const t2 = tree([{ title: 'ספר', cat: 'א', source: 'attached', uid: 'db:' + own + ':5', type: 'pdf' }]);
  const res = Cat.buildCatalog({ files: files(['א/ספר [1].pdf', 'א/ספר [2].pdf']), tree: t2, folderName: 'x' });
  assert.ok(res.entries.every((e) => e.role !== 'version'));
});

test('הקובץ נכתב ונקרא: מבנה תקין', () => {
  const res = Cat.buildCatalog({ files: files(['תלמוד בבלי/סדר מועד/שבת [וילנא].pdf']), tree: T, folderName: 'x', version: '2.0.0', now: 'now' });
  const bytes = W.build(res.tables);
  assert.strictEqual(Buffer.from(bytes.slice(0, 15)).toString(), 'SQLite format 3');
  const meta = Object.fromEntries(res.tables[0].rows.map((r) => [r.key, r.value]));
  assert.strictEqual(meta.library_id, res.slug);
  assert.strictEqual(meta.merge_books_mode, 'merged');
});

test('בדיקת העץ: מצורף, בנפרד או ממוזג, ספרים כפולים, וקובץ מיזוג ישן', () => {
  const res = Cat.buildCatalog({ files: files(['חסידות/תניא [א].pdf', 'חסידות/שונות.pdf']), tree: T, folderName: 'x' });
  const ids = byPath(res);
  const sep = tree([
    { title: 'שונות', cat: 'ספרים אישיים/' + res.displayName + '/חסידות', source: 'attached', uid: 'db:' + res.slug + ':' + ids.get('חסידות/שונות.pdf').id, type: 'pdf' },
    { title: 'שונות', cat: 'חסידות', source: 'user', uid: 'u:1', type: 'pdf' },
    { title: 'ישן', cat: 'ספרים אישיים/ניסיון', source: 'attached', uid: 'db:merge-books-trial:2', type: 'pdf' }
  ]);
  const s = Cat.inspectTree(sep, res);
  assert.strictEqual(s.ownBooks, 1);
  assert.strictEqual(s.separate, 1);
  assert.strictEqual(s.leftovers, 1);
  assert.deepStrictEqual(s.others.map((o) => o.name), ['ניסיון']);
  const merged = tree([{ title: 'שונות', cat: 'חסידות', source: 'attached', uid: 'db:' + res.slug + ':' + ids.get('חסידות/שונות.pdf').id, type: 'pdf' }]);
  const m = Cat.inspectTree(merged, res);
  assert.strictEqual(m.inPlace, 1);
  assert.strictEqual(m.separate, 0);
  assert.strictEqual(Cat.inspectTree(tree([]), res).ownBooks, 0);
});

test('סוגי סוגריים: מרובעים כברירת מחדל, ואפשר לבחור עגולים ומסולסלים', () => {
  const list = files(['א/ספר (וילנא).pdf', 'א/ספר {עוז}.pdf', 'א/ספר [קוק].pdf']);
  const square = Cat.buildCatalog({ files: list, tree: T, folderName: 'x' });
  assert.strictEqual(square.plan.groups.length, 0);
  const round = Cat.buildCatalog({ files: list, tree: T, folderName: 'x', brackets: ['('] });
  assert.strictEqual(round.plan.groups.length, 0);
  const all = Cat.buildCatalog({ files: list, tree: T, folderName: 'x', brackets: ['[', '(', '{'] });
  assert.strictEqual(all.plan.groups.length, 1);
  assert.deepStrictEqual(all.entries.filter((e) => !e.isDefault).map((e) => e.displayLabel).sort(), ['וילנא', 'עוז', 'קוק']);
  const two = Cat.buildCatalog({ files: list.concat(files(['א/ספר.pdf'])), tree: T, folderName: 'x', brackets: ['(', '{'] });
  const g = two.plan.groups[0];
  assert.strictEqual(g.members.length, 3);
  assert.ok(two.entries.some((e) => e.path === 'א/ספר [קוק].pdf' && e.role === 'single' && e.title === 'ספר [קוק]'));
  const meta = Object.fromEntries(two.tables[0].rows.map((r) => [r.key, r.value]));
  assert.strictEqual(meta.merge_books_brackets, '({');
  Cat.buildCatalog({ files: [], folderName: 'x' });
});

test('ערך שמור לא תקין של סוגריים ← מרובעים', () => {
  const Core = require('../plugin/js/merge-core.js');
  assert.deepStrictEqual(Core.normalizeBrackets(null), ['[']);
  assert.deepStrictEqual(Core.normalizeBrackets(['{', 'x', '[', '{']), ['[', '{']);
  assert.deepStrictEqual(Core.normalizeBrackets([]), ['[']);
});
