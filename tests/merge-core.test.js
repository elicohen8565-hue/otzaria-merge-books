'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const core = require(path.join(__dirname, '..', 'plugin', 'js', 'merge-core.js'));
const otz = require('./otzaria-port.js');

// עץ בצורה ש-library.getTree מחזיר.
const lib = (title, extra) => Object.assign({ bookId: title, title, type: 'text', source: 'library', bookUid: 'id:1' }, extra);
const tree = {
  title: 'ספריית אוצריא',
  path: '/',
  books: [],
  categories: [
    {
      title: 'תלמוד בבלי',
      path: '/תלמוד בבלי',
      books: [],
      categories: [
        {
          title: 'סדר מועד',
          path: '/תלמוד בבלי/סדר מועד',
          categories: [],
          books: [
            lib('שבת'),
            lib('שבת', { type: 'pdf', bookUid: 'id:2' }),
            lib('עירובין'),
            // ספר אישי שכבר בעץ — אסור שייכנס לאינדקס
            { bookId: 'שבת [וילנא]', title: 'שבת [וילנא]', type: 'text', source: 'user', bookUid: 'uid:5' },
          ],
        },
      ],
    },
    {
      title: 'הלכה',
      path: '/הלכה',
      categories: [],
      books: [lib('שו"ע אורח חיים')],
    },
    {
      title: 'מאגר הוצאה',
      path: '/מאגר הוצאה',
      categories: [],
      books: [{ bookId: 'ספר המסד', title: 'ספר המסד', type: 'text', source: 'attached', bookUid: 'db:my-lib:7' }],
    },
    {
      title: 'תנך',
      path: '/תנך',
      books: [],
      categories: [{ title: 'תורה', path: '/תנך/תורה', categories: [], books: [lib('בראשית')] }],
    },
    {
      title: 'מפרשים',
      path: '/מפרשים',
      books: [],
      categories: [{ title: 'תורה', path: '/מפרשים/תורה', categories: [], books: [lib('בראשית')] }],
    },
  ],
};

// אותו קטלוג בצורה שאוצריא בודקת מולה (categoryPath מחובר בפסיקים).
function catalogFromTree(node, out = []) {
  for (const b of node.books || []) {
    if (b.source === 'user') continue;
    out.push({
      title: b.title,
      source: b.source === 'library' ? 'official' : 'attached',
      slug: core.slugFromBookUid(b.bookUid),
      isPdf: b.type === 'pdf',
      categoryPath: node.path.split('/').filter(Boolean).join(', '),
    });
  }
  for (const c of node.categories || []) catalogFromTree(c, out);
  return out;
}

const index = core.buildCatalogIndex(tree);
const files = (...paths) => paths.map((p) => ({ path: p, name: core.basenameOf(p) }));

test('parseBookFileName: brackets become the version label', () => {
  const p = core.parseBookFileName('שבת [וילנא].txt');
  assert.equal(p.base, 'שבת');
  assert.equal(p.label, 'וילנא');
  assert.equal(p.ext, 'txt');

  const multi = core.parseBookFileName('שבת [וילנא] [מנוקד].PDF');
  assert.equal(multi.base, 'שבת');
  assert.equal(multi.label, 'וילנא, מנוקד');
  assert.equal(multi.isPdf, true);

  assert.equal(core.parseBookFileName('שבת - [עוז והדר].docx').base, 'שבת');
  assert.equal(core.parseBookFileName('בבא קמא - חלק א [וילנא].txt').base, 'בבא קמא - חלק א');
  assert.equal(core.parseBookFileName('שבת.txt').label, '');
  assert.equal(core.parseBookFileName('[וילנא].txt').base, '');
  assert.equal(core.parseBookFileName('גרסאות.csv'), null);
  assert.equal(core.parseBookFileName('תמונה.jpg'), null);
  assert.equal(core.parseBookFileName('ללא סיומת'), null);
});

test('files with the same name merge under the Otzaria book in the same folder', () => {
  const plan = core.planFolder({
    files: files('תלמוד בבלי/סדר מועד/שבת [וילנא].txt', 'תלמוד בבלי/סדר מועד/שבת [עוז והדר].txt'),
    catalogIndex: index,
  });
  assert.equal(plan.groups.length, 1);
  const g = plan.groups[0];
  assert.equal(g.kind, 'official');
  assert.equal(g.title, 'שבת');
  assert.deepEqual(g.rows, [
    ['שבת', 'תלמוד בבלי/סדר מועד/שבת [עוז והדר].txt', 'עוז והדר', '', '2', 'רשמי', 'תלמוד בבלי/סדר מועד'],
    ['שבת', 'תלמוד בבלי/סדר מועד/שבת [וילנא].txt', 'וילנא', '', '1', 'רשמי', 'תלמוד בבלי/סדר מועד'],
  ]);
  assert.deepEqual(plan.stats, { groups: 1, files: 2, hidden: 2, parts: 0 });
});

test('a single bracketed file still joins the Otzaria book', () => {
  const plan = core.planFolder({ files: files('תלמוד בבלי/סדר מועד/עירובין [וילנא].txt'), catalogIndex: index });
  assert.equal(plan.groups.length, 1);
  assert.equal(plan.groups[0].rows[0][2], 'וילנא');
});

test('a file without brackets that duplicates an Otzaria book is labelled "גרסה אישית"', () => {
  const plan = core.planFolder({ files: files('תלמוד בבלי/סדר מועד/שבת.txt'), catalogIndex: index });
  assert.equal(plan.groups[0].rows[0][2], core.UNLABELED);
});

test('no merge across folders and no catalog match at the folder root', () => {
  const plan = core.planFolder({
    files: files('שבת [וילנא].txt', 'הלכה/שבת [מנוקד].txt', 'תלמוד בבלי/סדר נשים/שבת [וילנא].txt'),
    catalogIndex: index,
  });
  assert.equal(plan.groups.length, 0);
});

test('personal-only group: the file without brackets becomes the main book', () => {
  const plan = core.planFolder({
    files: files('חסידות/נועם אלימלך [לבוב].txt', 'חסידות/נועם אלימלך.txt', 'חסידות/נועם אלימלך [ירושלים].pdf'),
    catalogIndex: index,
  });
  assert.equal(plan.groups.length, 1);
  const g = plan.groups[0];
  assert.equal(g.kind, 'personal');
  assert.equal(g.primary.path, 'חסידות/נועם אלימלך.txt');
  assert.equal(g.title, 'נועם אלימלך');
  assert.deepEqual(g.rows[0], ['חסידות/נועם אלימלך.txt', 'חסידות/נועם אלימלך.txt', core.UNLABELED, '', '3', '', '']);
  assert.equal(g.rows.length, 3);
  assert.deepEqual(plan.stats, { groups: 1, files: 3, hidden: 2, parts: 0 });
});

test('personal-only group without a plain file: text before PDF, then by label', () => {
  const plan = core.planFolder({
    files: files('חסידות/תניא [וילנא].pdf', 'חסידות/תניא [קהת].txt', 'חסידות/תניא [אור].txt'),
    catalogIndex: index,
  });
  assert.equal(plan.groups[0].primary.path, 'חסידות/תניא [אור].txt');
  assert.equal(plan.groups[0].title, 'תניא [אור]');
});

test('a saved default wins when choosing the main file', () => {
  const plan1 = core.planFolder({ files: files('א/ספר [ב].txt', 'א/ספר [א].txt') });
  const key = plan1.groups[0].key;
  const plan2 = core.planFolder({
    files: files('א/ספר [ב].txt', 'א/ספר [א].txt'),
    preferredPrimaries: { [key]: 'א/ספר [ב].txt' },
  });
  assert.equal(plan2.groups[0].primary.path, 'א/ספר [ב].txt');
});

test('duplicate labels get the file type, then a number', () => {
  const plan = core.planFolder({
    files: files('א/ספר [וילנא].txt', 'א/ספר [וילנא].pdf', 'א/ספר  [וילנא].txt'),
  });
  const labels = plan.groups[0].members.map((m) => m.displayLabel).sort();
  assert.deepEqual(labels, ['וילנא (PDF)', 'וילנא (TXT)', 'וילנא (TXT) 2']);
});

test('gershayim and spacing are normalized when matching Otzaria titles', () => {
  const plan = core.planFolder({ files: files('הלכה/שו״ע  אורח חיים [מכון, ירושלים].txt'), catalogIndex: index });
  assert.equal(plan.groups.length, 1);
  assert.equal(plan.groups[0].title, 'שו"ע אורח חיים');
  assert.equal(plan.groups[0].rows[0][2], 'מכון, ירושלים');
});

test('attached library book becomes the main book with מסד:<slug>', () => {
  const plan = core.planFolder({ files: files('מאגר הוצאה/ספר המסד [מהדורה ב].txt'), catalogIndex: index });
  assert.equal(plan.groups[0].kind, 'attached');
  assert.equal(plan.groups[0].rows[0][5], 'מסד:my-lib');
});

test('the same title in two matching categories is ambiguous and is not attached', () => {
  const plan = core.planFolder({ files: files('תורה/בראשית [מקראות גדולות].txt'), catalogIndex: index });
  assert.equal(plan.groups.length, 0);
  assert.equal(plan.ambiguous.length, 1);
});

test('files declared in the user\'s own versions file are left alone', () => {
  const declared = core.declaredPathsInUserCsv(
    'תלמוד בבלי/גרסאות.csv',
    'ראשי,גרסה,שם\r\n../ספר.txt,סדר מועד/שבת [וילנא].txt,וילנא\r\n',
  );
  assert.deepEqual([...declared].sort(), ['ספר.txt', 'תלמוד בבלי/סדר מועד/שבת [וילנא].txt'].sort());
  const plan = core.planFolder({
    files: files('תלמוד בבלי/סדר מועד/שבת [וילנא].txt', 'תלמוד בבלי/סדר מועד/שבת [עוז והדר].txt'),
    catalogIndex: index,
    excludedPaths: declared,
  });
  assert.equal(plan.groups[0].members.length, 1);
  assert.deepEqual(plan.declared, ['תלמוד בבלי/סדר מועד/שבת [וילנא].txt']);
});

test('the CSV parses in Otzaria exactly as planned', () => {
  const plan = core.planFolder({
    files: files(
      'תלמוד בבלי/סדר מועד/שבת [וילנא].txt',
      'תלמוד בבלי/סדר מועד/שבת [עוז והדר].txt',
      'הלכה/שו״ע אורח חיים [מכון, ירושלים].txt',
      '#מבוא [א].txt',
      '#מבוא [ב].txt',
      'חסידות/ליקוטי "מוהר""ן" [ברסלב].txt',
      'חסידות/ליקוטי "מוהר""ן".txt',
      'מאגר הוצאה/ספר המסד [ב].txt',
    ),
    catalogIndex: index,
  });
  const csv = core.buildVersionsCsv(plan.groups);
  assert.equal(core.isPluginCsv('﻿' + csv), true);

  const parsed = otz.parseVersions('﻿' + csv);
  assert.deepEqual(parsed.errors, []);
  const expectedRows = plan.groups.flatMap((g) => g.rows);
  assert.equal(parsed.rows.length, expectedRows.length);

  const catalog = catalogFromTree(tree);
  parsed.rows.forEach((row, i) => {
    const want = expectedRows[i];
    assert.equal(row.primary, want[0]);
    assert.equal(row.version, want[1]);
    assert.equal(row.label, want[2]);
    // הגרסה נפתרת בדיוק לקובץ שתוכנן (הקובץ יושב בשורש התיקייה)
    assert.equal(otz.resolveFromCsv('גרסאות.csv', row.version), want[1]);
    if (row.primarySource.kind === 'user') {
      assert.equal(otz.resolveFromCsv('גרסאות.csv', row.primary), want[0]);
    } else {
      const found = otz.findCatalogBook(catalog, row.primarySource, row.primary, row.primaryCategoryPath);
      assert.ok(found, 'catalog primary must resolve: ' + row.primary);
      assert.equal(found.isPdf, false);
    }
  });
});

test('an empty plan still produces a valid header-only file', () => {
  const csv = core.buildVersionsCsv([]);
  const parsed = otz.parseVersions(csv);
  assert.deepEqual(parsed, { rows: [], errors: [] });
  assert.equal(core.isPluginCsv(csv), true);
});

test('only files with the marker count as the plugin\'s own file', () => {
  assert.equal(core.isPluginCsv('ראשי,גרסה\r\n'), false);
  assert.equal(core.isPluginCsv('\r\n# הערה שלי\r\nראשי,גרסה'), false);
  assert.equal(core.isPluginCsv('﻿\r\n# merge-books:auto — x'), true);
});

test('the CSV line reader matches Otzaria on quotes and commas', () => {
  const samples = [
    '"a,b","c""d",e',
    ' x , "y" ,z',
    '"unterminated, field',
    'שו"ע,"שו""ע"',
    '',
  ];
  for (const s of samples) assert.deepEqual(core.parseCsvLine(s), otz.parseLine(s), s);
});

test('joinRelative never escapes the folder', () => {
  assert.equal(core.joinRelative('', '../x.txt'), null);
  assert.equal(core.joinRelative('a/b', '../c/./d.txt'), 'a/c/d.txt');
  assert.equal(core.joinRelative('a', 'b\\c.txt'), 'a/b/c.txt');
});

test('lone bracketed files with nothing to join are reported, only when the catalog is known', () => {
  const lone = [
    { path: 'גמרא/שבת [וילנא].txt', name: 'שבת [וילנא].txt' },
    { path: 'תלמוד בבלי/סדר מועד/שבת [עוז והדר].txt', name: 'שבת [עוז והדר].txt' },
    { path: 'חסידות/תניא.txt', name: 'תניא.txt' },
    { path: 'תורה/בראשית [מ"ג].txt', name: 'בראשית [מ"ג].txt' }
  ];
  const withCatalog = core.planFolder({ files: lone, catalogIndex: index });
  assert.deepEqual(withCatalog.unmatched.map((u) => u.path), ['גמרא/שבת [וילנא].txt']);
  assert.equal(withCatalog.ambiguous.length, 1, 'בראשית is ambiguous, not unmatched');
  assert.equal(withCatalog.groups.length, 1, 'only the file in the matching category joins שבת');
  const withoutCatalog = core.planFolder({ files: lone, catalogIndex: null });
  assert.equal(withoutCatalog.unmatched.length, 0);
});

// ---------------------------------------------------------------- שמות הקבצים (1.3.0)

const D = 'תלמוד בבלי/סדר מועד/';

/** מריץ מיזוג מלא על רשימת קבצים: תוכנית, שינויי שם לפי הסדר, ויומן. */
function mergeOnce(state, opts) {
  opts = opts || {};
  const plan = core.planFolder({
    files: files(...state.current), catalogIndex: opts.catalogIndex === undefined ? index : opts.catalogIndex,
    companionIndex: opts.companionIndex === undefined ? companions : opts.companionIndex,
    journal: state.journal, knownLabels: opts.knownLabels, preferredPrimaries: opts.chosen || {}, order: opts.order,
  });
  const names = core.planNames(plan, state.current, { journal: state.journal, keepBrackets: !!opts.keepBrackets, naming: opts.naming });
  const moves = core.planMoves(state.current, names.targets);
  for (const op of moves.ops) {
    assert.ok(state.current.includes(op.from), 'source exists: ' + op.from);
    assert.ok(!state.current.some((p) => p.toLowerCase() === op.to.toLowerCase()), 'never overwrites: ' + op.to);
    assert.ok(!/["<>:|?*]/.test(core.basenameOf(op.to)), 'a valid Windows name: ' + op.to);
    state.current = state.current.map((p) => (p === op.from ? op.to : p));
    core.recordRename(state.journal, op.from, op.to);
  }
  return { plan, names, moves };
}

const companions = core.buildCompanionIndex(tree);

/** הנתיב של עכשיו של קובץ שהנתיב שלו בזמן התוכנית היה [path] (כמו שהאפליקציה מעדכנת בחירות). */
function currentOf(state, member) {
  return state.current.find((c) => (state.journal[c] || c) === member.identity) || member.path;
}

test('companionKey is exactly Otzaria\'s normalizeBookTitle', () => {
  for (const t of ['שבת', 'שבת ', 'שבת   ', ' שבת', 'שו״ע  אורח חיים', 'ר\' חיים', '<שבת>', 'שבת  .x', 'ספר "א"']) {
    assert.equal(core.companionKey(t), otz.normalizeBookTitle(t), JSON.stringify(t));
  }
  // שם תאום: ב-Windows שמות שונים, ואצל אוצריא אותו ספר טקסט.
  assert.equal(otz.normalizeBookTitle(otz.getTitleFromPath(D + 'שבת  .pdf')), 'שבת');
  assert.notEqual(otz.getTitleFromPath(D + 'שבת  .pdf'), otz.getTitleFromPath(D + 'שבת.pdf'), 'separate identities');
});

test('twin names: the k-th name has k spaces before the extension', () => {
  assert.equal(core.twinName(D.slice(0, -1), 'שבת', 'pdf', 0), D + 'שבת.pdf');
  assert.equal(core.twinName(D.slice(0, -1), 'שבת', 'pdf', 2), D + 'שבת  .pdf');
  assert.equal(core.twinName('', 'שו"ע', 'pdf', 1), 'שו״ע .pdf');
  assert.equal(core.twinSpaces(D + 'שבת  .pdf', D.slice(0, -1), 'שבת', 'pdf'), 2);
  assert.equal(core.twinSpaces(D + 'שבת.PDF', D.slice(0, -1), 'שבת', 'pdf'), 0);
  assert.equal(core.twinSpaces(D + 'שבת [קוק].pdf', D.slice(0, -1), 'שבת', 'pdf'), -1);
  assert.equal(core.twinSpaces('אחר/שבת.pdf', D.slice(0, -1), 'שבת', 'pdf'), -1);
});

test('catalog group: every PDF gets the book name, the default exactly, the rest with spaces; texts keep theirs', () => {
  const state = { current: [D + 'שבת [עוז והדר].pdf', D + 'שבת [קוק].pdf', D + 'שבת [וילנא].pdf', D + 'שבת [וילנא].txt'], journal: {} };
  const { plan } = mergeOnce(state);
  const g = plan.groups[0];
  assert.equal(g.kind, 'official');
  assert.equal(g.commentary, true);
  assert.equal(g.primary.label, 'קוק');
  assert.deepEqual(state.current.slice().sort(), [D + 'שבת.pdf', D + 'שבת .pdf', D + 'שבת  .pdf', D + 'שבת [וילנא].txt'].sort());
  assert.equal(state.journal[D + 'שבת.pdf'], D + 'שבת [קוק].pdf');
  assert.equal(state.journal[D + 'שבת .pdf'], D + 'שבת [עוז והדר].pdf');
  assert.equal(state.journal[D + 'שבת  .pdf'], D + 'שבת [וילנא].pdf');

  // אחרי השינוי: אותה תוכנית בדיוק, שום שינוי נוסף, והשמות של הגרסאות נשמרים.
  const again = mergeOnce(state);
  assert.deepEqual(again.moves.ops, []);
  const rows = again.plan.groups[0].rows.map((r) => [r[1], r[2], r[4]]);
  assert.deepEqual(rows, [
    [D + 'שבת.pdf', 'קוק', '4'],
    [D + 'שבת .pdf', 'עוז והדר', '3'],
    [D + 'שבת [וילנא].txt', 'וילנא (TXT)', '2'],
    [D + 'שבת  .pdf', 'וילנא (PDF)', '1'],
  ]);

  // אוצריא: כל גרסה נפתרת לקובץ שלה, ולכל PDF נמצא ספר הטקסט "שבת" (המפרשים).
  const csv = core.buildVersionsCsv(again.plan.groups, state.journal, { v: 2 });
  const parsed = otz.parseVersions('﻿' + csv);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.rows.map((r) => otz.resolveFromCsv('גרסאות.csv', r.version)), rows.map((r) => r[0]));
  const shelf = [{ title: 'שבת', type: 'text', source: 'official', category: 'מועד', categoryPath: 'תלמוד בבלי, סדר מועד' },
    { title: 'שבת', type: 'text', source: 'official', category: 'ירו', categoryPath: 'תלמוד ירושלמי, סדר מועד' }];
  for (const p of state.current.filter((x) => x.endsWith('.pdf'))) {
    const pdf = { title: otz.getTitleFromPath(p), type: 'pdf', source: 'user', category: 'מועד', categoryPath: 'תלמוד בבלי, סדר מועד', hidden: true };
    const text = otz.getCompanionText(shelf, pdf);
    assert.ok(text && text.categoryPath.indexOf('בבלי') >= 0, 'commentaries for ' + JSON.stringify(p));
  }
});

test('catalog group: choosing another first edition changes the list order, not the file names', () => {
  const state = { current: [D + 'שבת [עוז והדר].pdf', D + 'שבת [קוק].pdf'], journal: {} };
  const first = mergeOnce(state);
  const g = first.plan.groups[0];
  const oz = g.members.find((m) => m.label === 'עוז והדר');
  const second = mergeOnce(state, { chosen: { [g.key]: currentOf(state, oz) } });
  assert.equal(second.plan.groups[0].primary.label, 'עוז והדר');
  assert.deepEqual(second.moves.ops, [], 'every PDF already has the book name');
  assert.equal(state.journal[D + 'שבת.pdf'], D + 'שבת [קוק].pdf');
  assert.equal(state.journal[D + 'שבת .pdf'], D + 'שבת [עוז והדר].pdf');
  assert.deepEqual(second.plan.groups[0].rows.map((r) => [r[1], r[2], r[4]]), [[D + 'שבת .pdf', 'עוז והדר', '2'], [D + 'שבת.pdf', 'קוק', '1']]);
  // קובץ שנמחק: השם המדויק מתפנה, והראשון בסדר שיש לו רווחים עובר אליו.
  state.current = state.current.filter((p) => p !== D + 'שבת.pdf');
  delete state.journal[D + 'שבת.pdf'];
  assert.deepEqual(mergeOnce(state).moves.ops, [{ from: D + 'שבת .pdf', to: D + 'שבת.pdf' }]);
  assert.equal(state.journal[D + 'שבת.pdf'], D + 'שבת [עוז והדר].pdf');
  assert.deepEqual(mergeOnce(state).moves.ops, []);
  state.current.push(D + 'שבת [וילנא].pdf');
  mergeOnce(state);
  assert.equal(state.journal[D + 'שבת .pdf'], D + 'שבת [וילנא].pdf');
  state.current.push(D + 'שבת [קוק].pdf');
  mergeOnce(state);
  assert.equal(state.journal[D + 'שבת  .pdf'], D + 'שבת [קוק].pdf');
  const undo = core.planRestore(state.current, state.journal);
  assert.deepEqual(undo.blocked, []);
  let now = state.current.slice();
  for (const op of undo.ops) now = now.map((p) => (p === op.from ? op.to : p));
  assert.deepEqual(now.sort(), [D + 'שבת [עוז והדר].pdf', D + 'שבת [וילנא].pdf', D + 'שבת [קוק].pdf'].sort());
});

test('naming "first": only the first PDF of a book gets its name; changing the first swaps the names', () => {
  const state = { current: [D + 'שבת [עוז והדר].pdf', D + 'שבת [קוק].pdf', D + 'שבת [וילנא].pdf'], journal: {} };
  const all = mergeOnce(state);
  assert.deepEqual(state.current.slice().sort(), [D + 'שבת.pdf', D + 'שבת .pdf', D + 'שבת  .pdf'].sort());
  const g = all.plan.groups[0];
  const oz = g.members.find((m) => m.label === 'עוז והדר');
  // ב-"all" עוז והדר נבחר ראשון: השמות לא זזים.
  mergeOnce(state, { chosen: { [g.key]: currentOf(state, oz) } });
  assert.equal(state.journal[D + 'שבת.pdf'], D + 'שבת [קוק].pdf');
  // מעבר ל-"first": רק הראשון (עוז והדר) נשאר בשם הספר, ובדיוק בו; השאר חוזרים לשמם.
  const first = mergeOnce(state, { chosen: { [g.key]: currentOf(state, oz) }, naming: 'first' });
  assert.deepEqual(state.current.slice().sort(), [D + 'שבת.pdf', D + 'שבת [קוק].pdf', D + 'שבת [וילנא].pdf'].sort());
  assert.equal(state.journal[D + 'שבת.pdf'], D + 'שבת [עוז והדר].pdf');
  assert.ok(first.moves.ops.length >= 3);
  assert.deepEqual(mergeOnce(state, { chosen: { [g.key]: currentOf(state, oz) }, naming: 'first' }).moves.ops, [], 'stable');
  // החלפת הראשון ב-"first": הקודם חוזר לשמו, החדש מקבל את שם הספר.
  const kook = g.members.find((m) => m.label === 'קוק');
  mergeOnce(state, { chosen: { [g.key]: currentOf(state, kook) }, naming: 'first' });
  assert.deepEqual(state.current.slice().sort(), [D + 'שבת.pdf', D + 'שבת [עוז והדר].pdf', D + 'שבת [וילנא].pdf'].sort());
  assert.equal(state.journal[D + 'שבת.pdf'], D + 'שבת [קוק].pdf');
  // ספר אישי ב-"first": רק הקובץ הראשי, גם כשיש לאוצריא ספר טקסט בשם הזה.
  const t3 = { title: 'ספריית אוצריא', path: '/', books: [], categories: [{ title: 'חסידות', path: '/חסידות', books: [], categories: [{ title: 'ספרי חסידות', path: '/חסידות/ספרי חסידות', categories: [], books: [lib('נועם אלימלך')] }] }] };
  const s2 = { current: ['ספרים/נועם אלימלך [לבוב].pdf', 'ספרים/נועם אלימלך [ירושלים].pdf'], journal: {} };
  mergeOnce(s2, { catalogIndex: core.buildCatalogIndex(t3), companionIndex: core.buildCompanionIndex(t3), naming: 'first' });
  assert.deepEqual(s2.current.slice().sort(), ['ספרים/נועם אלימלך.pdf', 'ספרים/נועם אלימלך [לבוב].pdf'].sort());
  // ובחזרה ל-"none": הכול חוזר.
  mergeOnce(state, { naming: 'none' });
  assert.deepEqual(state.current.slice().sort(), [D + 'שבת [קוק].pdf', D + 'שבת [עוז והדר].pdf', D + 'שבת [וילנא].pdf'].sort());
  assert.deepEqual(state.journal, {});
});

test('personal group: a new default takes the book name; when every PDF already has it, nothing moves', () => {
  const state = { current: ['ספרים/כוזרי [וילנא].pdf', 'ספרים/כוזרי [אבן שמואל].pdf'], journal: {} };
  const r1 = mergeOnce(state, { catalogIndex: null, companionIndex: null });
  const g = r1.plan.groups[0];
  assert.equal(g.primary.label, 'אבן שמואל');
  assert.deepEqual(state.current.slice().sort(), ['ספרים/כוזרי.pdf', 'ספרים/כוזרי [וילנא].pdf'].sort());
  const vilna = g.members.find((m) => m.label === 'וילנא');
  const r2 = mergeOnce(state, { catalogIndex: null, companionIndex: null, chosen: { [g.key]: currentOf(state, vilna) } });
  assert.equal(r2.moves.ops.length, 2, 'the old default returns to its name, then the new one takes the book name');
  assert.deepEqual(state.current.slice().sort(), ['ספרים/כוזרי.pdf', 'ספרים/כוזרי [אבן שמואל].pdf'].sort());
  assert.equal(state.journal['ספרים/כוזרי.pdf'], 'ספרים/כוזרי [וילנא].pdf');
});

test('a file the user named himself is never moved; the default then gets a twin name', () => {
  const state = { current: [D + 'שבת.pdf', D + 'שבת [קוק].pdf'], journal: {} };
  const { plan } = mergeOnce(state);
  assert.equal(plan.groups[0].primary.path, D + 'שבת.pdf', 'the user\'s own file stays the default');
  assert.deepEqual(state.current.sort(), [D + 'שבת.pdf', D + 'שבת .pdf'].sort());
  const g = plan.groups[0];
  const kook = g.members.find((m) => m.label === 'קוק');
  mergeOnce(state, { chosen: { [g.key]: D + 'שבת .pdf' } });
  assert.ok(state.current.includes(D + 'שבת.pdf'), 'own file not renamed even when another default is chosen');
  assert.ok(!state.current.some((p) => p.indexOf('גרסה אישית') >= 0), 'no [גרסה אישית] names any more');
  assert.equal(kook.label, 'קוק');
});

test('two plain files of the same book in different formats: nothing is renamed', () => {
  const state = { current: ['ספרים/תניא.txt', 'ספרים/תניא.pdf'], journal: {} };
  const { moves, plan } = mergeOnce(state, { catalogIndex: null, companionIndex: null });
  assert.equal(plan.groups[0].primary.path, 'ספרים/תניא.txt');
  assert.deepEqual(moves.ops, []);
});

test('personal group: the main file gets the book name; other PDFs only when Otzaria has a text of that name', () => {
  const state = { current: ['חסידות/נועם אלימלך [לבוב].pdf', 'חסידות/נועם אלימלך [ירושלים].pdf'], journal: {} };
  mergeOnce(state);
  assert.deepEqual(state.current.sort(), ['חסידות/נועם אלימלך.pdf', 'חסידות/נועם אלימלך [לבוב].pdf'].sort().reverse().sort());

  // יש לאוצריא ספר טקסט בשם הזה (בתיקייה אחרת): גם ה-PDF השני מקבל את השם.
  const t3 = { title: 'ספריית אוצריא', path: '/', books: [], categories: [{ title: 'חסידות', path: '/חסידות', books: [], categories: [{ title: 'ספרי חסידות', path: '/חסידות/ספרי חסידות', categories: [], books: [lib('נועם אלימלך')] }] }] };
  const s2 = { current: ['ספרים/נועם אלימלך [לבוב].pdf', 'ספרים/נועם אלימלך [ירושלים].pdf'], journal: {} };
  const r2 = mergeOnce(s2, { catalogIndex: core.buildCatalogIndex(t3), companionIndex: core.buildCompanionIndex(t3) });
  assert.equal(r2.plan.groups[0].kind, 'personal');
  assert.equal(r2.plan.groups[0].commentary, true);
  assert.deepEqual(s2.current.sort(), ['ספרים/נועם אלימלך.pdf', 'ספרים/נועם אלימלך .pdf'].sort());

  // כשהקובץ הראשי הוא טקסט באותו שם, אוצריא תצמיד אליו את ה-PDF — אין טעם לשנות את שמו.
  const s3 = { current: ['ספרים/נועם אלימלך [א].txt', 'ספרים/נועם אלימלך [ב].pdf'], journal: {} };
  const r3 = mergeOnce(s3, { catalogIndex: core.buildCatalogIndex(t3), companionIndex: core.buildCompanionIndex(t3) });
  assert.equal(r3.plan.groups[0].commentary, false);
  assert.deepEqual(s3.current.sort(), ['ספרים/נועם אלימלך.txt', 'ספרים/נועם אלימלך [ב].pdf'].sort());
});

test('no text in Otzaria (only a PDF edition), or a Yerushalmi/Bavli clash: names do not change', () => {
  const t4 = { title: 'ספריית אוצריא', path: '/', books: [], categories: [
    { title: 'אוסף', path: '/אוסף', categories: [], books: [lib('ספר צילום', { type: 'pdf' })] },
    { title: 'תלמוד בבלי', path: '/תלמוד בבלי', books: [], categories: [{ title: 'סדר נזיקין', path: '/תלמוד בבלי/סדר נזיקין', categories: [], books: [lib('נדה')] }] },
  ] };
  const idx = core.buildCatalogIndex(t4);
  const comp = core.buildCompanionIndex(t4);
  const s = { current: ['אוסף/ספר צילום [א].pdf', 'אוסף/ספר צילום [ב].pdf', 'תלמוד ירושלמי/נדה [א].pdf', 'תלמוד ירושלמי/נדה [ב].pdf'], journal: {} };
  const r = mergeOnce(s, { catalogIndex: idx, companionIndex: comp });
  const photo = r.plan.groups.find((g) => g.base === 'ספר צילום');
  assert.equal(photo.kind, 'official');
  assert.equal(photo.commentary, false);
  assert.ok(s.current.includes('אוסף/ספר צילום [א].pdf') && s.current.includes('אוסף/ספר צילום [ב].pdf'));
  const nida = r.plan.groups.find((g) => g.base === 'נדה');
  assert.equal(nida.commentary, false, 'a Yerushalmi PDF never gets the Bavli text');
  assert.ok(s.current.includes('תלמוד ירושלמי/נדה [ב].pdf'));
});

test('parts: a PDF split into volumes joins the one-volume Otzaria book, one version per part', () => {
  const T = 'תנך/תורה/';
  const tanakh = { title: 'ספריית אוצריא', path: '/', books: [], categories: [{ title: 'תנך', path: '/תנך', books: [], categories: [{ title: 'תורה', path: '/תנך/תורה', categories: [], books: [lib('בראשית'), lib('שמות')] }] }] };
  const idx = core.buildCatalogIndex(tanakh);
  const comp = core.buildCompanionIndex(tanakh);
  const s = { current: [
    T + 'בראשית חלק א [דעת מקרא – קוק].pdf', T + 'בראשית ח״ב [דעת מקרא – קוק].pdf', T + 'בראשית [דעת מקרא – קוק, חלק ג].pdf',
    T + 'בראשית [עוז והדר].pdf', T + 'שמות א [זכרון].pdf', T + 'שמות ב [זכרון].pdf',
  ], journal: {} };
  const r = mergeOnce(s, { catalogIndex: idx, companionIndex: comp });
  const bereshit = r.plan.groups.find((g) => g.base === 'בראשית');
  assert.equal(bereshit.kind, 'official');
  assert.deepEqual(bereshit.members.map((m) => m.displayLabel), ['עוז והדר', 'דעת מקרא – קוק, חלק א', 'דעת מקרא – קוק, חלק ב', 'דעת מקרא – קוק, חלק ג'],
    'a complete edition is the default; parts follow in order');
  assert.equal(r.plan.stats.parts, 5);
  assert.ok(s.current.includes(T + 'בראשית.pdf') && s.current.includes(T + 'בראשית   .pdf'));
  const shmot = r.plan.groups.find((g) => g.base === 'שמות');
  assert.deepEqual(shmot.members.map((m) => m.displayLabel), ['זכרון, חלק א', 'זכרון, חלק ב'], 'bare letters count as parts when Otzaria has the book');
  // ביטול מחזיר כל חלק לשמו המדויק.
  const undo = core.planRestore(s.current, s.journal);
  let now = s.current.slice();
  for (const op of undo.ops) now = now.map((p) => (p === op.from ? op.to : p));
  assert.ok(now.includes(T + 'בראשית ח״ב [דעת מקרא – קוק].pdf') && now.includes(T + 'שמות א [זכרון].pdf'));
});

test('parts: no part is guessed when the name is a book of its own', () => {
  const T = 'תנך/נביאים/';
  const t5 = { title: 'ספריית אוצריא', path: '/', books: [], categories: [{ title: 'תנך', path: '/תנך', books: [], categories: [{ title: 'נביאים', path: '/תנך/נביאים', categories: [], books: [lib('שמואל א'), lib('שמואל ב'), lib('שמואל')] }] }] };
  const plan = core.planFolder({ files: files(T + 'שמואל א [דעת מקרא].pdf', T + 'שמואל ב [דעת מקרא].pdf'), catalogIndex: core.buildCatalogIndex(t5) });
  assert.deepEqual(plan.groups.map((g) => g.title).sort(), ['שמואל א', 'שמואל ב']);
  // בלי ספר באוצריא: שני קבצים באותו שם מלא הם ספר אחד, לא חלקים של ספר אחר.
  const own = core.planFolder({ files: files('א/שמואל א [x].pdf', 'א/שמואל א [y].pdf', 'א/שמואל [z].pdf'), catalogIndex: null });
  assert.deepEqual(own.groups.map((g) => g.base).sort(), ['שמואל א']);
  // "חלק" מפורש עם קובץ שלם לידו: כן חלק.
  const explicit = core.planFolder({ files: files('א/ספר חלק א [x].pdf', 'א/ספר חלק ב [x].pdf', 'א/ספר [y].pdf'), catalogIndex: null });
  assert.deepEqual(explicit.groups.map((g) => [g.base, g.members.length]), [['ספר', 3]]);
  // בלי קובץ שלם ובלי ספר באוצריא: כרכים נשארים ספרים נפרדים.
  const volumes = core.planFolder({ files: files('א/ספר חלק א [x].pdf', 'א/ספר חלק א [y].pdf'), catalogIndex: null });
  assert.deepEqual(volumes.groups.map((g) => g.base), ['ספר חלק א']);
  // טווח בסוגריים אחרי החלק (סימנים, פרקים) נכנס לשם הגרסה.
  const tur = { title: 'ספריית אוצריא', path: '/', books: [], categories: [{ title: 'הלכה', path: '/הלכה', books: [], categories: [{ title: 'טור', path: '/הלכה/טור', categories: [], books: [lib('טור אורח חיים')] }] }] };
  const ranged = core.planFolder({ files: files('הלכה/טור/טור אורח חיים חלק א (א\' - קכ״ז) [שירת דבורה].pdf', 'הלכה/טור/טור אורח חיים חלק ב (קכ״ח-רמ״א) [שירת דבורה].pdf', 'הלכה/טור/טור אורח חיים [וילנא].pdf'), catalogIndex: core.buildCatalogIndex(tur) });
  assert.deepEqual(ranged.groups.map((g) => [g.title, g.members.map((m) => m.displayLabel)]), [['טור אורח חיים', ['וילנא', 'שירת דבורה, חלק א (א\' - קכ"ז)', 'שירת דבורה, חלק ב (קכ"ח - רמ"א)']]]);
  assert.equal(core.splitPart('ספר (תשנ"ט - ירושלים)'), null, 'a range without a part is not a part');
  assert.equal(core.splitPart('בראשית א (א-יז)').part.range, 'א - יז');
  // "(1)" ליד אותו שם בדיוק: עותק כפול שהורד פעמיים, לא חלק.
  const copies = core.planFolder({ files: files('תנך/תורה/בראשית [דעת מקרא].pdf', 'תנך/תורה/בראשית [דעת מקרא] (1).pdf'), catalogIndex: core.buildCatalogIndex({ title: 'ספריית אוצריא', path: '/', books: [], categories: [{ title: 'תנך', path: '/תנך', books: [], categories: [{ title: 'תורה', path: '/תנך/תורה', categories: [], books: [lib('בראשית')] }] }] }) });
  assert.deepEqual(copies.groups.map((g) => [g.base, g.members.length]), [['בראשית', 1]]);
  assert.deepEqual(copies.unmatched.map((u) => u.path), ['תנך/תורה/בראשית [דעת מקרא] (1).pdf']);
  const numbered = core.planFolder({ files: files('א/ספר [x] (1).pdf', 'א/ספר [x] (2).pdf', 'א/ספר [y].pdf'), catalogIndex: null });
  assert.deepEqual(numbered.groups.map((g) => [g.base, g.members.map((m) => m.displayLabel)]), [['ספר', ['y', 'x, חלק 1', 'x, חלק 2']]], 'numbered files without the plain one are parts');
  // "[א]" לבדו הוא שם של מהדורה.
  assert.equal(core.parseBookFileName('מבוא [א].txt').labelPart, null);
  assert.equal(core.splitPart('בבא קמא'), null);
  assert.equal(core.hebrewNumber('בא'), null);
  assert.equal(core.hebrewNumber('טז'), 16);
});

test('keeping the brackets: every renamed file goes back, nothing else moves', () => {
  const state = { current: [D + 'שבת [עוז והדר].pdf', D + 'שבת [קוק].pdf', 'א/ספר [א].txt', 'א/ספר [ב].txt'], journal: {} };
  const original = state.current.slice();
  mergeOnce(state);
  assert.notDeepEqual(state.current.slice().sort(), original.slice().sort());
  const back = mergeOnce(state, { keepBrackets: true });
  assert.deepEqual(state.current.slice().sort(), original.slice().sort());
  assert.deepEqual(state.journal, {});
  assert.deepEqual(mergeOnce(state, { keepBrackets: true }).moves.ops, []);
  assert.ok(back.plan.groups.length === 2);
});

test('a renamed file whose group is gone returns to its original name', () => {
  const state = { current: ['א/ספר [א].txt', 'א/ספר [ב].txt'], journal: {} };
  mergeOnce(state, { catalogIndex: null, companionIndex: null });
  assert.ok(state.current.includes('א/ספר.txt'));
  state.current = state.current.filter((p) => p !== 'א/ספר [ב].txt');
  mergeOnce(state, { catalogIndex: null, companionIndex: null });
  assert.deepEqual(state.current, ['א/ספר [א].txt']);
  assert.deepEqual(state.journal, {});
});

test('twin names skip a name held by a file outside the group, and never overwrite', () => {
  const state = { current: [D + 'שבת [קוק].pdf', D + 'שבת [עוז והדר].pdf', D + 'שבת .pdf'], journal: {} };
  const plan = core.planFolder({ files: files(...state.current), catalogIndex: index, companionIndex: companions, excludedPaths: new Set([D + 'שבת .pdf']) });
  const names = core.planNames(plan, state.current, {});
  assert.deepEqual(Object.values(names.targets).sort(), [D + 'שבת.pdf', D + 'שבת  .pdf'].sort());
  const blocked = core.planMoves(['א/x.pdf', 'א/y.pdf'], { 'א/x.pdf': 'א/Y.PDF' });
  assert.deepEqual(blocked.ops, []);
  assert.deepEqual(blocked.blocked, [{ from: 'א/x.pdf', to: 'א/Y.PDF' }]);
});

test('restore: missing files, taken names and a swap cycle', () => {
  const r = core.planRestore(['א/x.pdf', 'א/y.pdf', 'א/z.pdf', 'א/w.pdf'], {
    'א/x.pdf': 'א/y.pdf', 'א/y.pdf': 'א/x.pdf',      // החליפו שמות
    'א/z.pdf': 'א/w.pdf',                                // השם המקורי תפוס על ידי קובץ אחר
    'א/gone.pdf': 'א/old.pdf',                           // הקובץ כבר לא קיים
  });
  assert.deepEqual(r.missing, ['א/gone.pdf']);
  assert.deepEqual(r.blocked, [{ from: 'א/z.pdf', to: 'א/w.pdf' }]);
  const present = new Set(['א/x.pdf', 'א/y.pdf', 'א/z.pdf', 'א/w.pdf']);
  const content = { 'א/x.pdf': 'X', 'א/y.pdf': 'Y' };
  for (const op of r.ops) {
    assert.ok(present.has(op.from) && !present.has(op.to), JSON.stringify(op));
    present.delete(op.from); present.add(op.to);
    content[op.to] = content[op.from]; delete content[op.from];
  }
  assert.equal(content['א/x.pdf'], 'Y');
  assert.equal(content['א/y.pdf'], 'X');
});

test('legacy journal: rebuilt for files renamed by versions without a journal', () => {
  const j = core.legacyJournal(['א/ספר.pdf', 'א/ספר [גרסה אישית].txt', 'א/ספר [גרסה אישית 2].txt', 'א/אחר.pdf', 'א/ספר [ב].pdf'], { 'א/ספר.pdf': 'קוק' }, {});
  assert.deepEqual(j, {
    'א/ספר.pdf': 'א/ספר [קוק].pdf',
    'א/ספר [גרסה אישית].txt': 'א/ספר.txt',
    'א/ספר [גרסה אישית 2].txt': 'א/ספר.txt',
  });
  assert.deepEqual(core.legacyJournal(['א/ספר.pdf'], { 'א/ספר.pdf': 'קוק' }, { 'א/ספר.pdf': 'א/ספר [x].pdf' }), {}, 'a real journal entry wins');
});

test('the versions file: journal and settings survive a round trip; Otzaria sees only the rows', () => {
  const journal = { 'א/ספר.pdf': 'א/ספר [הו״ק] חלק א.pdf', 'א/ספר  .pdf': 'א/ספר [ב].pdf', 'א/שני, עם פסיק.txt': 'א/שני, עם פסיק [ב].txt' };
  const settings = { v: 2, keepBrackets: false, order: 'קוק\nאהבת שלום', chosen: { 'א\u0001ספר': 'א/ספר  .pdf' } };
  const text = core.buildVersionsCsv([], journal, settings);
  assert.ok(core.isPluginCsv(text));
  assert.deepEqual(core.parseJournal(text), journal, 'trailing spaces before the extension are kept');
  assert.deepEqual(core.parseBackupSettings(text), settings);
  assert.deepEqual(core.parseMemory(text), {}, 'no old-style memory lines are written');
  assert.equal(core.parseCsvRecords(text).length, 1, 'Otzaria sees only the header row');
  assert.deepEqual(otz.parseVersions(text), { rows: [], errors: [] });
  assert.deepEqual(core.parseJournal('# שם מקורי: "../x.pdf","y.pdf"\n# שם מקורי: "a.pdf","../b.pdf"'), {}, 'no paths outside the folder');
  // שורות הזיכרון של 1.1–1.2 עדיין נקראות.
  assert.deepEqual(core.parseMemory('# merge-books:auto\n# גרסה: "א/ספר.pdf","קוק"\n'), { 'א/ספר.pdf': 'קוק' });
  assert.equal(core.parseBackupSettings('# הגדרות התוסף: {פגום'), null);
});

test('the bookmarks program reads the journal lines the same way (journal.go)', () => {
  // csvFields ב-Go: שדות במירכאות בלבד, "" בתוכם, בלי trim בתוך המירכאות.
  const goFields = (s) => {
    const out = []; let i = 0;
    while (i < s.length) {
      while (i < s.length && (s[i] === ' ' || s[i] === ',')) i++;
      if (i >= s.length || s[i] !== '"') break;
      i++; let b = '';
      while (i < s.length) { if (s[i] === '"') { if (s[i + 1] === '"') { b += '"'; i += 2; continue; } i++; break; } b += s[i++]; }
      out.push(b);
    }
    return out;
  };
  const journal = { 'א/שבת  .pdf': 'א/שבת [ר"ש].pdf' };
  const line = core.buildVersionsCsv([], journal, null).split('\r\n').find((l) => l.startsWith(core.JOURNAL_PREFIX));
  assert.deepEqual(goFields(line.slice(core.JOURNAL_PREFIX.length).trim()), ['א/שבת  .pdf', 'א/שבת [ר"ש].pdf']);
});

test('merge, change defaults, keep brackets, merge again, then undo: every name comes back exactly', () => {
  const T = 'תנך/תורה/';
  const shelf = { title: 'ספריית אוצריא', path: '/', books: [], categories: [
    tree.categories[0], tree.categories[1],
    { title: 'תנך', path: '/תנך', books: [], categories: [{ title: 'תורה', path: '/תנך/תורה', categories: [], books: [lib('בראשית')] }] },
  ] };
  const idx = core.buildCatalogIndex(shelf);
  const comp = core.buildCompanionIndex(shelf);
  const original = [
    'ספרים/תניא.txt', 'ספרים/תניא.pdf',                                         // שני קבצים בלי סוגריים
    'ספרים/כוזרי [וילנא].pdf', 'ספרים/כוזרי [אבן שמואל].pdf',                    // ספר אישי בשתי גרסאות
    'ספרים/חובות הלבבות [קוק] חלק א.pdf', 'ספרים/חובות הלבבות [פלדהיים] חלק א.pdf', // טקסט אחרי הסוגריים
    'ספרים/  רווחים [א].txt', 'ספרים/  רווחים [ב].txt',                         // רווחים כפולים בשם
    D + 'שבת [עוז והדר].pdf', D + 'שבת [קוק].pdf', D + 'שבת [וילנא].txt', D + 'שבת [וילנא].pdf',
    T + 'בראשית חלק א [דעת מקרא].pdf', T + 'בראשית חלק ב [דעת מקרא].pdf', T + 'בראשית [קוק].pdf',
    'הלכה/שו״ע אורח חיים [מכון, ירושלים].pdf', 'הלכה/שו״ע אורח חיים [הו״ק].pdf',
  ];
  const state = { current: original.slice(), journal: {} };
  const opts = { catalogIndex: idx, companionIndex: comp };
  let r = mergeOnce(state, opts);
  assert.ok(state.current.includes('ספרים/כוזרי.pdf'));
  assert.ok(state.current.includes(D + 'שבת.pdf') && state.current.includes(D + 'שבת .pdf') && state.current.includes(D + 'שבת  .pdf'));
  assert.ok(state.current.includes('ספרים/תניא.pdf') && state.current.includes('ספרים/תניא.txt'), 'own plain files are not renamed');
  assert.ok(state.current.includes('הלכה/שו״ע אורח חיים.pdf') && state.current.includes('הלכה/שו״ע אורח חיים .pdf'));
  // המשתמש בוחר גרסה אחרת לכוזרי ומהדורה אחרת לשבת
  const kuzari = r.plan.groups.find((g) => g.base === 'כוזרי');
  const shabbat = r.plan.groups.find((g) => g.base === 'שבת');
  const pickK = kuzari.members.find((m) => m !== kuzari.primary);
  const pickS = shabbat.members.find((m) => m.isPdf && m !== shabbat.primary);
  const chosen = { [kuzari.key]: currentOf(state, pickK), [shabbat.key]: currentOf(state, pickS) };
  r = mergeOnce(state, Object.assign({ chosen }, opts));
  assert.equal(r.plan.groups.find((g) => g.base === 'כוזרי').primary.label, pickK.label);
  assert.equal(r.plan.groups.find((g) => g.base === 'שבת').primary.label, pickS.label);
  // הבחירה עוברת עם הקובץ: אחרי שינוי השם, הנתיב הנבחר מתעדכן כמו באפליקציה.
  const chosenNow = { [kuzari.key]: currentOf(state, pickK), [shabbat.key]: currentOf(state, pickS) };
  assert.deepEqual(mergeOnce(state, Object.assign({ chosen: chosenNow }, opts)).moves.ops, [], 'stable after the switch');
  mergeOnce(state, Object.assign({ keepBrackets: true }, opts));
  assert.deepEqual(state.current.slice().sort(), original.slice().sort(), 'brackets mode restores everything');
  mergeOnce(state, opts);
  const undo = core.planRestore(state.current, state.journal);
  assert.deepEqual(undo.blocked, []);
  for (const op of undo.ops) state.current = state.current.map((p) => (p === op.from ? op.to : p));
  assert.deepEqual(state.current.slice().sort(), original.slice().sort());
});

test('publisher order decides version priority and the default file', () => {
  const order = core.parseOrder(core.DEFAULT_ORDER_TEXT);
  assert.equal(core.rankOf('פרנקל', order), 0, 'רמב"ם פרנקל');
  assert.equal(core.rankOf('טור שירת דבורה', order), 1);
  assert.equal(core.rankOf('מהדורת פרידמן', order), 2);
  assert.equal(core.rankOf('הו"ק', order), 3);
  assert.equal(core.rankOf('מוסד הרב קוק, מנוקד', order), 3);
  assert.equal(core.rankOf('אהבת שלום', order), 4);
  assert.equal(core.rankOf('זכרון אהרן', order), 5);
  assert.equal(core.rankOf('עוז והדר', order), 6);
  assert.equal(core.rankOf('וילנא', order), 7);
  assert.equal(core.rankOf('הוקרה', order), 7, 'short alias must be a whole word');

  const official = core.planFolder({
    files: files(D + 'שבת [וילנא].pdf', D + 'שבת [עוז והדר].pdf', D + 'שבת [קוק].pdf'),
    catalogIndex: index
  }).groups[0];
  assert.deepEqual(official.rows.map((r) => [r[2], r[4]]), [['קוק', '3'], ['עוז והדר', '2'], ['וילנא', '1']]);

  const paths = ['א/ספר [וילנא].txt', 'א/ספר [זכרון].pdf', 'א/ספר [אהבת שלום].pdf'];
  let g = core.planFolder({ files: files(...paths), catalogIndex: null }).groups[0];
  assert.equal(g.primary.label, 'אהבת שלום');
  assert.deepEqual(g.rows.map((r) => r[2]), ['אהבת שלום', 'זכרון', 'וילנא']);

  // קובץ שהתוסף ניקה בעבר (יש לו שם גרסה שמור) מפנה מקום להוצאה קודמת, אלא אם המשתמש בחר בו.
  const cleaned = ['א/ספר.txt', 'א/ספר [זכרון].pdf'];
  const known = { 'א/ספר.txt': 'וילנא' };
  g = core.planFolder({ files: files(...cleaned), catalogIndex: null, knownLabels: known }).groups[0];
  assert.equal(g.primary.label, 'זכרון');
  g = core.planFolder({ files: files(...cleaned), catalogIndex: null, knownLabels: known, preferredPrimaries: { [g.key]: 'א/ספר.txt' } }).groups[0];
  assert.equal(g.primary.label, 'וילנא');
  // קובץ שהמשתמש עצמו קרא לו בלי סוגריים נשאר ברירת המחדל.
  g = core.planFolder({ files: files(...cleaned), catalogIndex: null }).groups[0];
  assert.equal(g.primary.path, 'א/ספר.txt');

  const custom = core.parseOrder('וילנא\nעוז והדר, עוז');
  g = core.planFolder({ files: files(...paths), catalogIndex: null, order: custom }).groups[0];
  assert.equal(g.primary.label, 'וילנא');
});

test('home-page folders that only personal books create', () => {
  const t = { title: 'ספריית אוצריא', path: '/', books: [], categories: [
    { title: 'תנך', path: '/תנך', books: [lib('בראשית'), { title: 'שלי', source: 'user' }], categories: [] },
    { title: 'ספרים אישיים', path: '/ספרים אישיים', books: [{ title: 'מבוא', source: 'user' }], categories: [
      { title: 'הורדות', path: '/ספרים אישיים/הורדות', books: [{ title: 'x', source: 'user' }], categories: [] },
      { title: 'ריקה', path: '/ספרים אישיים/ריקה', books: [], categories: [] },
    ] },
    { title: 'מראי מקומות', path: '/מראי מקומות', books: [{ title: 'y', source: 'user' }], categories: [] },
    { title: 'רק גרסאות מוסתרות', path: '/x', books: [], categories: [] },
  ] };
  assert.deepEqual(core.personalHomeFolders(t), [
    { title: 'ספרים אישיים', books: ['מבוא'], folders: ['הורדות'], count: 2 },
    { title: 'מראי מקומות', books: ['y'], folders: [], count: 1 },
  ]);
});

test('stray files at the folder root: found only when Otzaria shows the root as "ספרים אישיים"', () => {
  const tree = { title: 'ספריית אוצריא', path: '/', books: [], categories: [
    { title: 'ספרים אישיים', path: '/ספרים אישיים', categories: [{ title: 'אחר', path: '/ספרים אישיים/אחר', categories: [], books: [{ title: 'בתיקייה', source: 'user' }] }],
      books: [{ title: 'otzaria-file-list', source: 'user' }, { title: 'ספר רשמי', source: 'library' }] },
  ] };
  const titles = core.personalRootBookTitles(tree);
  assert.deepEqual([...titles], ['otzaria-file-list']);
  const listing = files('otzaria-file-list.txt', 'מבוא [ב].txt', 'גרסאות.csv', 'תמונה.jpg', 'תלמוד בבלי/שבת.pdf', '$x.txt');
  assert.deepEqual(core.strayRootFiles(listing, titles).slice().sort(), ['מבוא [ב].txt', 'otzaria-file-list.txt'].sort());
  // שום קובץ מהשורש לא מוצג ב"ספרים אישיים" (תיקייה שלא ממוזגת, או תת-תיקייה): לא נוגעים.
  assert.deepEqual(core.strayRootFiles(listing, new Set(['משהו אחר'])), []);
  assert.deepEqual(core.strayRootFiles(listing, new Set()), []);
  assert.deepEqual(core.strayRootFiles(listing, null), []);
  assert.deepEqual([...core.personalRootBookTitles({ categories: [] })], []);
});

test('hidden names: a dot in front of the file name, in the same folder; names Otzaria skips', () => {
  assert.equal(core.hiddenNameFor('otzaria-file-list.txt'), '.otzaria-file-list.txt');
  assert.equal(core.hiddenNameFor('א/ב/שבת.pdf'), 'א/ב/.שבת.pdf');
  for (const n of ['.x.txt', '$x.txt', '~$x.docx']) assert.ok(core.isSkippedName(n), n);
  for (const n of ['x.txt', 'x.$.txt', 'א~$.txt']) assert.ok(!core.isSkippedName(n), n);
  assert.ok(core.isSkippedPath('.לא בספרייה/x.pdf'));
  assert.ok(core.isSkippedPath('א/.ב/x.pdf'));
  assert.ok(!core.isSkippedPath('א/ב/x.pdf'));
  // הנתיב המוסתר נשמר ביומן ובשורת היומן של קובץ הגרסאות כמו כל שם אחר.
  const journal = { '.otzaria-file-list.txt': 'otzaria-file-list.txt' };
  assert.deepEqual(core.parseJournal(core.buildVersionsCsv([], journal, null)), journal);
  const restore = core.planRestore(['.otzaria-file-list.txt'], journal);
  assert.deepEqual(restore.ops, [{ from: '.otzaria-file-list.txt', to: 'otzaria-file-list.txt' }]);
});
