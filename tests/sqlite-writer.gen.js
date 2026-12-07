// מייצר קובצי ניסיון לכותב ה-SQLite; הבדיקה עצמה ב-Python (sqlite3 האמיתי).
const fs = require('fs');
const W = require('../plugin/js/sqlite-writer.js');
const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });
function rnd(seed) { let s = seed; return () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff; }
function makeRows(n, seed) {
  const r = rnd(seed);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const len = Math.floor(r() * 120);
    rows.push({
      id: i * 3 + 7,
      title: 'ספר ' + i + ' [מהדורה ' + 'א'.repeat(len % 30) + ']',
      cat: Math.floor(r() * 500),
      ord: r() < 0.5 ? i : { real: i + 0.25 },
      big: r() < 0.3 ? -Math.floor(r() * 1e12) : Math.floor(r() * 70000),
      note: r() < 0.2 ? null : 'הערה '.repeat(len % 40),
    });
  }
  return rows;
}
const cases = { empty: 0, one: 1, small: 50, mid: 3000, large: 40000 };
for (const [name, n] of Object.entries(cases)) {
  const rows = makeRows(n, n + 1);
  const bytes = W.build([
    { name: 'meta', sql: 'CREATE TABLE meta(key TEXT, value TEXT)', columns: ['key', 'value'],
      rows: [{ key: 'library_id', value: 'merge-books-test' }, { key: 'n', value: String(n) }] },
    { name: 'book', sql: 'CREATE TABLE book(id INTEGER PRIMARY KEY, title TEXT NOT NULL, cat INTEGER, ord REAL, big INTEGER, note TEXT)',
      columns: ['id', 'title', 'cat', 'ord', 'big', 'note'], rowidColumn: 'id', rows },
    { name: 'link', sql: 'CREATE TABLE link(versionBookId INTEGER NOT NULL, primaryTitle TEXT NOT NULL, priority REAL)',
      columns: ['versionBookId', 'primaryTitle', 'priority'],
      rows: rows.slice(0, Math.min(n, 2000)).map(x => ({ versionBookId: x.id, primaryTitle: x.title.split(' [')[0], priority: x.cat })) },
  ]);
  fs.writeFileSync(`${out}/${name}.db`, bytes);
  fs.writeFileSync(`${out}/${name}.json`, JSON.stringify(rows));
}
console.log('ok');
