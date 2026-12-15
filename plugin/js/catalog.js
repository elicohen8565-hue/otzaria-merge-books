/*
 * מיזוג ספרים 2.0 — קובץ המיזוג.
 *
 * התוסף לא משנה אף שם של קובץ. במקום זה הוא כותב בשורש התיקייה קובץ אחד,
 * "מיזוג ספרים.db": מסד ספרים קטן בפורמט של אוצריא, שמצורף לאוצריא פעם אחת
 * ב"מסדי ספרים אישיים". לכל קובץ בתיקייה יש בו שורה שמצביעה עליו בנתיב יחסי,
 * עם שם ספר משלה — ולכן הקבצים נשארים בשמם, עם הסוגריים המרובעות.
 *
 * הכללים מועתקים מהקוד של אוצריא (database_library_provider.dart,
 * user_book_versions.dart, library.dart):
 *  - גרסה במסד מצורף (book_version_link) נקשרת לראשי לפי כותרת, מקור ונתיב
 *    קטגוריה (findCatalogBook). לכן לכל ספר ראשי צריך כותרת שאין לאף ספר
 *    אחר באותה קטגוריה באותו מסד.
 *  - ל-PDF אוצריא מציגה את המפרשים והקישורים של ספר הטקסט שכותרתו זהה אחרי
 *    normalizeBookTitle, שמוחק רווחים בקצוות (getCompanionBook). לכן כל הגרסאות
 *    של "חגיגה" נקראות "חגיגה", "חגיגה " (רווח בסוף) וכו': לכולן יש מפרשים,
 *    ולכל אחת מפתח זהות משלה (BookCompositeKey משווה את הכותרת כמות שהיא).
 *  - ספר מבוסס-קובץ במסד מצורף נקרא מהקובץ רק כשהוא מסמך (PDF, Word, EPUB…).
 *    קובץ טקסט (txt, md) נקרא רק משורות המסד, ולכן אינו נכלל.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./merge-core.js'));
  } else {
    root.MergeCatalog = factory(root.MergeCore);
  }
})(typeof self !== 'undefined' ? self : this, function (Core) {
  'use strict';

  /** שם הקובץ בשורש התיקייה. */
  var FILE_NAME = 'מיזוג ספרים.db';
  var FILE_STEM = 'מיזוג ספרים';
  var FILE_EXTENSION = 'db';

  /** library_id של המסד (ה-slug באוצריא): קבוע לכל תיקייה, לפי שמה. */
  var LIBRARY_ID_PREFIX = 'merge-books-';
  var DISPLAY_PREFIX = 'מיזוג ספרים – ';

  /** גרסת המבנה של הקובץ. משתנה רק כשהתוסף כותב אותו אחרת. */
  var FORMAT = '1';

  /** קבצים שאוצריא קוראת ממסד מצורף רק משורות המסד, לא מהקובץ. */
  var TEXT_ONLY = ['txt', 'text', 'md', 'markdown'];

  /** שורש הספרים האישיים בעץ של אוצריא (_kPersonalRootTitle). */
  var PERSONAL_ROOT = 'ספרים אישיים';
  var LIBRARY_ROOT = 'ספריית אוצריא';

  /** הקטגוריה הנסתרת של הגרסאות של ספר אישי. */
  var VERSIONS_SUFFIX = ' – גרסאות';

  var MAX_SPACES = 200;

  /** סימון המהדורה הראשונה ברשימת הגרסאות של אוצריא. */
  var DEFAULT_SUFFIX = ' (ברירת מחדל)';

  var SCHEMA = {
    meta: 'CREATE TABLE schema_meta(key TEXT, value TEXT)',
    category: 'CREATE TABLE category(id INTEGER PRIMARY KEY, parentId INTEGER, title TEXT NOT NULL, ' +
      'level INTEGER NOT NULL DEFAULT 0, orderIndex INTEGER NOT NULL DEFAULT 999, heShortDesc TEXT, heDesc TEXT)',
    book: 'CREATE TABLE book(id INTEGER PRIMARY KEY, categoryId INTEGER NOT NULL, sourceId INTEGER NOT NULL DEFAULT 0, ' +
      'title TEXT NOT NULL, heShortDesc TEXT, heDesc TEXT, orderIndex REAL NOT NULL DEFAULT 999, ' +
      'totalLines INTEGER NOT NULL DEFAULT 0, isContentExternal INTEGER NOT NULL DEFAULT 1, fileType TEXT, filePath TEXT)',
    author: 'CREATE TABLE author(id INTEGER PRIMARY KEY, name TEXT NOT NULL)',
    bookAuthor: 'CREATE TABLE book_author(bookId INTEGER NOT NULL, authorId INTEGER NOT NULL)',
    link: 'CREATE TABLE book_version_link(versionBookId INTEGER NOT NULL, primarySource TEXT, primaryTitle TEXT NOT NULL, ' +
      'primaryCategoryPath TEXT, versionTitle TEXT, versionNotes TEXT, priority REAL)'
  };

  // ---------------------------------------------------------------- זהויות קבועות

  /** FNV-1a של 32 סיביות על יחידות UTF-16. */
  function fnv1a(text) {
    var h = 0x811c9dc5;
    var s = String(text);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }

  function hex8(n) {
    return ('00000000' + (n >>> 0).toString(16)).slice(-8);
  }

  function folderKey(folderName) {
    return Core.normalizeTitle(folderName).toLowerCase();
  }

  /** ה-slug של המסד: אותיות לטיניות, ספרות ומקף — תקין לאוצריא (isValidSlug). */
  function libraryIdFor(folderName) {
    return LIBRARY_ID_PREFIX + hex8(fnv1a(folderKey(folderName)));
  }

  function displayNameFor(folderName) {
    return DISPLAY_PREFIX + (Core.normalizeTitle(folderName) || 'ספרים');
  }

  /**
   * מספר שורה קבוע לכל מפתח: נגזר מהמפתח עצמו, ולכן לא משתנה כשמוסיפים או
   * מוחקים קבצים אחרים. אוצריא שומרת סימניות, היסטוריה ולשוניות לפי מספר
   * הקטגוריה, ולכן גם הוא חייב להישאר קבוע. התנגשות (נדירה) נפתרת לפי הסדר.
   */
  function stableIds(keys, salt) {
    var used = new Set();
    var out = new Map();
    keys.slice().sort().forEach(function (key) {
      if (out.has(key)) return;
      var id = (fnv1a(salt + '\u0001' + key) & 0x7fffffff) || 1;
      while (used.has(id)) id = id >= 0x7fffffff ? 1 : id + 1;
      used.add(id);
      out.set(key, id);
    });
    return out;
  }

  // ---------------------------------------------------------------- קטגוריות

  /** כמו _mergeTitleKey באוצריא: קטגוריות באותו שם אחרי מחיקת גרשיים מתמזגות. */
  function mergeKey(title) {
    return String(title == null ? '' : title).replace(/['"״׳’”“`]/g, '').trim();
  }

  /** החלקים של נתיב קטגוריה כמות שהם (בלי נרמול), בלי "ספריית אוצריא". */
  function rawSegments(path) {
    var out = [];
    String(path == null ? '' : path).split(/[,/\\>]/).forEach(function (part) {
      var s = part.replace(/\s+/g, ' ').trim();
      if (s) out.push(s);
    });
    if (out.length && out[0] === LIBRARY_ROOT) out.shift();
    return out;
  }

  /** עותק של העץ בלי הספרים של המסד [slug] — כדי שהתוסף לא ימזג קבצים לעצמו. */
  function withoutLibrary(tree, slug) {
    if (!tree) return tree;
    function copy(node) {
      return {
        title: node.title,
        path: node.path,
        books: (node.books || []).filter(function (b) {
          return !(b && b.source === 'attached' && Core.slugFromBookUid(b.bookUid) === slug);
        }),
        categories: (node.categories || []).map(copy)
      };
    }
    return copy(tree);
  }

  /**
   * מתרגם נתיב של תיקייה לשמות הקטגוריות שכבר יש בעץ באותו מקום: "תנך" ←
   * "תנ״ך" כשאוצריא קוראת לה כך. אוצריא ממזגת קטגוריות לפי mergeKey, ובנתיב
   * שאחרי המיזוג מופיע השם שכבר היה בעץ — וזה הנתיב שהקישור לראשי צריך.
   */
  function canonicalizer(tree) {
    var rootChildren = tree ? (tree.categories || []) : [];
    if (tree && rootChildren.length === 1 && rootChildren[0] && rootChildren[0].title === LIBRARY_ROOT) {
      rootChildren = rootChildren[0].categories || [];
    }
    var cache = new Map();
    return function (segments) {
      var key = segments.map(mergeKey).join('\u0001');
      if (cache.has(key)) return cache.get(key);
      var out = [];
      var level = rootChildren;
      segments.forEach(function (seg) {
        var mk = mergeKey(seg);
        var found = null;
        for (var i = 0; level && i < level.length; i++) {
          if (level[i] && mergeKey(level[i].title) === mk) { found = level[i]; break; }
        }
        if (found) {
          out.push(String(found.title));
          level = found.categories || [];
        } else {
          out.push(seg);
          level = null;
        }
      });
      cache.set(key, out);
      return out;
    };
  }

  // ---------------------------------------------------------------- בניית הקטלוג

  function repeatSpaces(k) {
    return k > 0 ? new Array(k + 1).join(' ') : '';
  }

  /** שם הקובץ בלי הסיומת, כמו שאוצריא קוראת לספר אישי. */
  function stemOf(name) {
    var dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(0, dot) : name;
  }

  /**
   * שם הספר כמו שהוא כתוב בשם הקובץ, עם הגרשיים המקוריים: [base] מנורמל
   * (״ הפך ל-"), והתצוגה צריכה את "רש״י" ולא 'רש"י'. הנרמול מחליף תו בתו
   * אחרי כיווץ הרווחים, ולכן המיקום בשם המנורמל הוא המיקום בשם המקורי.
   */
  function displayBase(stem, base) {
    var raw = Core.stripLabels(stem).replace(/\s+/g, ' ').trim();
    var at = Core.normalizeTitle(raw).indexOf(base);
    return at >= 0 ? raw.slice(at, at + base.length) : Core.fileSafe(base);
  }

  /**
   * מחזיר לשם גרסה את הגרשיים שבשם הקובץ: השמות בתוכנית מנורמלים (״ הפך ל-").
   * " אסור בשם קובץ ב-Windows, ולכן כל " היה ״. ' מוחזר ל-׳ רק כשבשם הקובץ
   * יש ׳ ואין ' רגיל.
   */
  function restoreQuotes(text, rawName) {
    if (text == null) return text;
    var out = String(text).replace(/"/g, '״');
    var raw = String(rawName || '');
    if (raw.indexOf('׳') >= 0 && raw.indexOf("'") < 0) out = out.replace(/'/g, '׳');
    return out;
  }

  function editionNote(label) {
    return label ? 'מהדורה: ' + label : null;
  }

  /** שם המהדורה של קובץ בודד, כמו בשורת גרסה: "וגשל", "וגשל, חלק א", "חלק א". */
  function singleEdition(e) {
    var part = e.labelPart;
    var partText = part ? part.word + ' ' + part.text + (part.range ? ' (' + part.range + ')' : '') : '';
    var text = [e.label, partText].filter(function (t) { return !!t; }).join(', ');
    return text ? restoreQuotes(text, e.name) : null;
  }

  /**
   * ספר אחד שמחולק לחלקים: כל הקבצים בקבוצה הם חלקים (חלק א, חלק ב…) של אותה
   * מהדורה, ואין לו ספר באוצריא. בספרייה הוא קוביה אחת, והחלקים ב"גרסאות" שלה.
   */
  function isPartsBook(g) {
    if (!g || g.kind !== 'personal' || g.members.length < 2) return false;
    var label = g.members[0].label || '';
    return g.members.every(function (m) { return !!m.part && (m.label || '') === label; });
  }

  /**
   * בונה את תוכן קובץ המיזוג.
   *
   * options:
   *   files       [{ path, name }] — כל הקבצים בתיקייה, בנתיבים יחסיים עם '/'.
   *   tree        library.getTree של אוצריא (או null בלי גישה לספרייה).
   *   folderName  שם התיקייה — ממנו נגזרים ה-slug והשם בהגדרות.
   *   order       סדר הקדימות (parseOrder), preferred — ברירות המחדל שהמשתמש בחר.
   *   mode        'merged' (ברירת המחדל) או 'plain': כל קובץ ספר נפרד בשמו,
   *               בדיוק כמו בתיקיית ספרים אישיים, בלי גרסאות.
   *   spaces      { נתיב: { k: מספר רווחים, t: הכותרת } } מהפעם הקודמת, כדי
   *               שכותרות לא יזוזו (ובזכותן הסימניות וההיסטוריה של אוצריא).
   *   brackets    אילו סוגריים מסמנים מהדורה: ['['] (ברירת המחדל), '(' , '{' או כולם.
   *   version, now — נרשמים בקובץ.
   *
   * מחזיר { tables, slug, displayName, plan, entries, textOnly, spaces, stats }.
   */
  function buildCatalog(options) {
    var opts = options || {};
    var folderName = Core.normalizeTitle(opts.folderName || '') || 'ספרים';
    var slug = opts.slug || libraryIdFor(folderName);
    var displayName = opts.displayName || displayNameFor(folderName);
    var merged = opts.mode !== 'plain';
    // אילו סוגריים מסמנים מהדורה — חל על כל הפענוח של שמות הקבצים.
    var brackets = Core.setLabelBrackets(opts.brackets || ['[']);
    var tree = opts.tree ? withoutLibrary(opts.tree, slug) : null;
    var catalogIndex = tree ? Core.buildCatalogIndex(tree) : null;
    var companionIndex = tree ? Core.buildCompanionIndex(tree) : null;
    var order = opts.order || Core.parseOrder(Core.DEFAULT_ORDER_TEXT);
    var remembered = opts.spaces || {};
    var canonical = canonicalizer(tree);

    // שלב 1: הקבצים שנכנסים.
    var files = [];
    var textOnly = [];
    (opts.files || []).forEach(function (f) {
      if (!f || !f.path || Core.isSkippedPath(f.path)) return;
      var name = f.name || Core.basenameOf(f.path);
      var parsed = Core.parseBookFileName(name);
      if (!parsed) return;
      if (TEXT_ONLY.indexOf(parsed.ext) >= 0) {
        textOnly.push(f.path);
        return;
      }
      files.push({ path: f.path, name: name, parsed: parsed });
    });

    // שלב 2: מה מתמזג עם מה — אותם כללים כמו בגרסאות הקודמות.
    var plan = merged
      ? Core.planFolder({
        files: files.filter(function (f) { return !!f.parsed.base; }).map(function (f) { return { path: f.path, name: f.name }; }),
        catalogIndex: catalogIndex,
        companionIndex: companionIndex,
        order: order,
        preferredPrimaries: opts.preferred || {}
      })
      : { groups: [], declared: [], ambiguous: [], unmatched: [], stats: { groups: 0, files: 0, hidden: 0, parts: 0 } };

    var roleOf = new Map();
    plan.groups.forEach(function (g) {
      g.members.forEach(function (m, i) { roleOf.set(m.path, { group: g, member: m, index: i }); });
    });

    // שלב 3: קטגוריות. מפתח לפי mergeKey, כמו שאוצריא ממזגת.
    var cats = new Map();
    function ensureCategory(segments) {
      if (!segments.length) return null;
      var key = segments.map(mergeKey).join('/');
      if (cats.has(key)) return key;
      var parentKey = ensureCategory(segments.slice(0, -1));
      cats.set(key, {
        key: key,
        title: segments[segments.length - 1],
        parentKey: parentKey,
        level: segments.length - 1,
        segments: segments.slice()
      });
      return key;
    }
    function folderSegments(dir) {
      return canonical(rawSegments(dir));
    }
    /** נתיב הקטגוריה של ספר ראשי בתוך העץ, להשוואה של findCatalogBook. */
    function primaryPath(segments) {
      return segments.length ? segments.join('/') : PERSONAL_ROOT + '/' + displayName;
    }
    function hasCatalogBookHere(title, segments) {
      if (!catalogIndex) return false;
      var wanted = Core.categorySegments(segments.join('/')).join('/');
      return (catalogIndex.get(Core.normalizeTitle(title)) || []).some(function (b) {
        return b.segments.join('/') === wanted;
      });
    }

    var entries = [];
    var entryByPath = new Map();
    files.forEach(function (f) {
      var e = {
        path: f.path,
        key: f.path,
        name: f.name,
        ext: f.parsed.ext,
        isPdf: f.parsed.isPdf,
        stem: stemOf(f.name),
        base: f.parsed.base,
        label: f.parsed.label,
        bracketed: f.parsed.bracketed,
        labelPart: f.parsed.labelPart,
        role: 'single',
        segments: null,
        catKey: null,
        title: null,
        spaces: 0,
        link: null,
        shortDesc: null,
        desc: 'הקובץ: ' + f.path
      };
      var r = roleOf.get(f.path);
      if (r) {
        e.group = r.group;
        e.member = r.member;
        e.index = r.index;
        e.displayLabel = restoreQuotes(r.member.displayLabel, f.name);
      }
      entries.push(e);
      entryByPath.set(f.path, e);
    });

    entries.forEach(function (e) {
      var g = e.group;
      var dirSegs = folderSegments(Core.dirnameOf(e.path));
      if (g && (g.kind === 'official' || g.kind === 'attached')) {
        // גרסה של ספר באוצריא: באותה קטגוריה שלו, כדי שאוצריא תמצא את ספר
        // הטקסט שלו (המפרשים) באותה קטגוריה ולא תנחש בין ספרים בשם זהה.
        e.role = 'version';
        var officialSegs = g.kind === 'official' ? officialSegments(g) : null;
        e.segments = officialSegs && officialSegs.length ? officialSegs : dirSegs;
        e.baseTitle = g.catalog.title;
        e.shortDesc = editionNote(e.displayLabel);
        e.link = {
          primarySource: g.catalog.primarySource,
          primaryTitle: g.catalog.title,
          primaryCategoryPath: g.catalog.categoryPath || null,
          versionTitle: e.index === 0 ? e.displayLabel + DEFAULT_SUFFIX : e.displayLabel,
          priority: g.members.length - e.index
        };
      } else if (g && g.kind === 'personal') {
        var groupBase = displayBase(stemOf(g.primary.fileName), g.base);
        if (e.member === g.primary) {
          e.role = 'primary';
          e.segments = dirSegs;
          e.baseTitle = hasCatalogBookHere(g.base, dirSegs) ? e.stem : groupBase;
          if (isPartsBook(g)) {
            var edition = restoreQuotes(g.members[0].label, e.name);
            e.shortDesc = (edition ? editionNote(edition) + ' · ' : '') + g.members.length + ' חלקים';
            e.desc = 'ספר ב-' + g.members.length + ' חלקים. את החלק בוחרים ב"גרסאות". · בלחיצה נפתח: ' +
              e.displayLabel + ' · הקובץ: ' + e.path;
          } else {
            e.shortDesc = editionNote(e.displayLabel);
            e.desc = 'הקובץ: ' + e.path + ' · גרסאות נוספות: ' + (g.members.length - 1);
          }
        } else {
          // הגרסאות של ספר אישי בקטגוריה נפרדת משלהן, שאוצריא לא מציגה (כל
          // ספריה גרסאות). כך לראשי אין באותה קטגוריה ספר אחר עם אותה כותרת.
          e.role = 'own-version';
          e.segments = dirSegs.concat([groupBase + VERSIONS_SUFFIX]);
          e.baseTitle = e.isPdf && g.commentary ? groupBase : e.stem;
          e.shortDesc = isPartsBook(g) ? e.displayLabel : editionNote(e.displayLabel);
        }
      } else {
        e.role = 'single';
        e.segments = dirSegs;
        // מה שבסוגריים הוא שם המהדורה — גם כשזו המהדורה היחידה, הקוביה בשם
        // הספר בלי הסוגריים, ושם המהדורה בכפתור המידע (ⓘ) של הקוביה. כך גם
        // ל-PDF שיש באוצריא ספר טקסט בשמו מוצגים המפרשים. (כשיש באוצריא ספר
        // באותו שם באותה קטגוריה, אוצריא הייתה הופכת את הקובץ לגרסה שלו — אז
        // נשאר שם הקובץ.)
        var clean = merged && e.bracketed && e.base && !hasCatalogBookHere(e.base, dirSegs);
        e.baseTitle = clean ? displayBase(e.stem, e.base) : e.stem;
        var edition = singleEdition(e);
        e.shortDesc = edition ? editionNote(edition) : null;
        if (clean && edition) e.desc = editionNote(edition) + ' · הקובץ: ' + e.path;
      }
      e.catKey = ensureCategory(e.segments);
    });

    // אוצריא לא מראה את הספר הראשי ברשימת הגרסאות שלו. לכן לכל ספר אישי יש
    // עוד שורה לאותו קובץ, בין הגרסאות: "<מהדורה> (ברירת מחדל)", ראשונה ברשימה.
    entries.filter(function (e) { return e.role === 'primary'; }).forEach(function (p) {
      var g = p.group;
      var copy = Object.assign({}, p, {
        key: p.path + '\u0001' + 'ברירת מחדל',
        role: 'own-version',
        isDefault: true,
        index: 0,
        segments: p.segments.concat([displayBase(stemOf(g.primary.fileName), g.base) + VERSIONS_SUFFIX]),
        desc: 'הקובץ: ' + p.path
      });
      if (isPartsBook(g)) {
        // כמו שאר החלקים: בלשונית רואים "קצות השלחן חלק א", ולא רק את שם הספר.
        copy.baseTitle = p.isPdf && g.commentary ? p.baseTitle : p.stem;
        copy.shortDesc = p.displayLabel;
      }
      copy.catKey = ensureCategory(copy.segments);
      entries.push(copy);
    });

    function officialSegments(g) {
      // הנתיב של הספר באוצריא, בשמות שבעץ (עם גרשיים כמו שהם).
      var pool = catalogIndex ? (catalogIndex.get(Core.normalizeTitle(g.catalog.title)) || []) : [];
      for (var i = 0; i < pool.length; i++) {
        if (pool[i].source === 'library' && pool[i].segments.join('/') === g.catalog.categoryPath) {
          return rawSegments(pool[i].categoryPath);
        }
      }
      return rawSegments(g.catalog.categoryPath);
    }

    // שלב 4: כותרות. לכל (קטגוריה, כותרת, סוג קובץ) מספר רווחים אחר בסוף.
    // קודם מי שזוכר מהפעם הקודמת, ואחר כך השאר לפי הסדר.
    var buckets = new Map();
    function bucket(e) {
      var key = (e.catKey || '') + '\u0001' + e.baseTitle + '\u0001' + e.ext;
      if (!buckets.has(key)) buckets.set(key, new Set());
      return buckets.get(key);
    }
    function ordered() {
      var rank = { primary: 0, single: 0, version: 1, 'own-version': 1 };
      return entries.slice().sort(function (a, b) {
        return (rank[a.role] - rank[b.role]) ||
          ((a.index || 0) - (b.index || 0)) ||
          Core.compareText(a.path, b.path);
      });
    }
    var queue = ordered();
    queue.forEach(function (e) {
      // הזיכרון חל רק כשהכותרת היא אותה כותרת כמו בפעם הקודמת.
      var m = remembered[e.key];
      var k = m && typeof m === 'object' && m.t === e.baseTitle ? m.k : null;
      if (typeof k !== 'number' || k < 0 || k > MAX_SPACES || k !== Math.floor(k)) return;
      var used = bucket(e);
      if (used.has(k)) return;
      used.add(k);
      e.spaces = k;
      e.assigned = true;
    });
    queue.forEach(function (e) {
      if (e.assigned) return;
      var used = bucket(e);
      var k = 0;
      while (used.has(k)) k++;
      used.add(k);
      e.spaces = k;
    });
    entries.forEach(function (e) {
      e.title = e.baseTitle + repeatSpaces(e.spaces);
      delete e.assigned;
    });

    // קישורים לראשי אישי: הכותרת והנתיב של הראשי כפי שנקבעו.
    entries.forEach(function (e) {
      if (e.role !== 'own-version') return;
      var primary = entryByPath.get(e.group.primary.path);
      e.link = {
        primarySource: 'מסד:' + slug,
        primaryTitle: primary.title,
        primaryCategoryPath: primaryPath(primary.segments),
        // בספר שמחולק לחלקים השורה הראשונה היא פשוט "חלק א": כולם חלקים של אותו ספר.
        versionTitle: e.isDefault && !isPartsBook(e.group) ? e.displayLabel + DEFAULT_SUFFIX : e.displayLabel,
        priority: e.isDefault ? e.group.members.length : e.group.members.length - e.index
      };
    });

    // שלב 5: מספרים קבועים וסדר.
    var catIds = stableIds(Array.from(cats.keys()), 'c');
    var bookIds = stableIds(entries.map(function (e) { return e.key.toLowerCase(); }), 'b');
    entries.forEach(function (e) {
      e.id = bookIds.get(e.key.toLowerCase());
      e.categoryId = e.catKey ? catIds.get(e.catKey) : 0;
    });

    var siblings = new Map();
    cats.forEach(function (c) {
      var p = c.parentKey || '';
      if (!siblings.has(p)) siblings.set(p, []);
      siblings.get(p).push(c);
    });
    siblings.forEach(function (list) {
      list.sort(function (a, b) { return Core.compareText(a.title, b.title); });
      list.forEach(function (c, i) { c.orderIndex = i + 1; });
    });

    var shelves = new Map();
    entries.forEach(function (e) {
      if (e.role === 'version' || e.role === 'own-version') {
        e.orderIndex = 999;
        return;
      }
      var k = e.catKey || '';
      if (!shelves.has(k)) shelves.set(k, []);
      shelves.get(k).push(e);
    });
    shelves.forEach(function (list) {
      list.sort(function (a, b) { return Core.compareText(a.title.trim(), b.title.trim()) || Core.compareText(a.path, b.path); });
      list.forEach(function (e, i) { e.orderIndex = i + 1; });
    });

    // שלב 5ב: מחברים. קודם השם שכתוב בתוך הקובץ (תוכנת הסימניות כותבת אותו),
    // ואם אין — המחבר של ספר באותו שם אצל אוצריא, כשיש לו מחבר אחד והוא באותו
    // מדור עליון. כך לחיצה על שם המחבר בקוביה מביאה גם את הספרים האישיים.
    var fileAuthors = opts.authors || {};
    var authorIndex = new Map();
    (function indexAuthors(node) {
      if (!node) return;
      var top = mergeKey(rawSegments(typeof node.path === 'string' ? node.path : '')[0] || '');
      (node.books || []).forEach(function (b) {
        if (!b || !b.author || (b.source !== 'library' && b.source !== 'attached')) return;
        var k = Core.normalizeTitle(b.title || '');
        if (!k) return;
        if (!authorIndex.has(k)) authorIndex.set(k, []);
        authorIndex.get(k).push({ author: String(b.author).trim(), top: top, categoryPath: node.path || '' });
      });
      (node.categories || []).forEach(indexAuthors);
    })(tree);
    function otzariaAuthor(title, topSeg, categoryPath) {
      var list = authorIndex.get(Core.normalizeTitle(title || '')) || [];
      if (categoryPath) {
        var exact = list.filter(function (x) { return x.categoryPath === categoryPath; });
        if (exact.length) list = exact;
      } else {
        list = list.filter(function (x) { return x.top === topSeg; });
      }
      var names = new Set(list.map(function (x) { return x.author; }).filter(Boolean));
      return names.size === 1 ? Array.from(names)[0] : null;
    }
    function ownAuthor(path) {
      var a = fileAuthors[path];
      return typeof a === 'string' && a.trim() ? a.trim().slice(0, 200) : null;
    }
    entries.forEach(function (e) {
      var a = ownAuthor(e.path);
      if (!a && e.group && e.group.kind === 'personal') {
        // ספר אישי בכמה קבצים (מהדורות או חלקים): מחבר אחד לכולם
        for (var i = 0; i < e.group.members.length && !a; i++) a = ownAuthor(e.group.members[i].path);
      }
      if (!a) {
        var topSeg = mergeKey((e.segments || [])[0] || '');
        if (e.role === 'version' && e.group && e.group.catalog) {
          a = otzariaAuthor(e.group.catalog.title, topSeg, e.group.catalog.categoryPath || '');
        } else {
          a = otzariaAuthor(e.base || e.baseTitle, topSeg, null);
        }
      }
      e.author = a || null;
    });

    // שלב 6: הטבלאות.
    var categoryRows = [];
    cats.forEach(function (c) {
      categoryRows.push({
        id: catIds.get(c.key),
        parentId: c.parentKey ? catIds.get(c.parentKey) : null,
        title: c.title,
        level: c.level,
        orderIndex: c.orderIndex,
        heShortDesc: null,
        heDesc: null
      });
    });
    var bookRows = entries.map(function (e) {
      return {
        id: e.id,
        categoryId: e.categoryId,
        sourceId: 0,
        title: e.title,
        heShortDesc: e.shortDesc,
        heDesc: e.desc,
        orderIndex: e.orderIndex,
        totalLines: 0,
        isContentExternal: 1,
        fileType: e.ext,
        filePath: e.path
      };
    });
    var linkRows = [];
    entries.forEach(function (e) {
      if (!e.link) return;
      linkRows.push({
        versionBookId: e.id,
        primarySource: e.link.primarySource,
        primaryTitle: e.link.primaryTitle,
        primaryCategoryPath: e.link.primaryCategoryPath,
        versionTitle: e.link.versionTitle,
        versionNotes: 'הקובץ: ' + e.path,
        priority: e.link.priority
      });
    });
    var authorIds = new Map();
    var authorRows = [];
    var bookAuthorRows = [];
    entries.forEach(function (e) {
      if (!e.author) return;
      if (!authorIds.has(e.author)) {
        authorIds.set(e.author, authorRows.length + 1);
        authorRows.push({ id: authorRows.length + 1, name: e.author });
      }
      bookAuthorRows.push({ bookId: e.id, authorId: authorIds.get(e.author) });
    });
    var meta = [
      ['library_id', slug],
      ['library_name', displayName],
      ['db_version', (opts.version || '2') + (opts.now ? ' ' + opts.now : '')],
      ['merge_books_format', FORMAT],
      ['merge_books_mode', merged ? 'merged' : 'plain'],
      ['merge_books_folder', folderName],
      ['merge_books_brackets', brackets.join('')]
    ].map(function (kv) { return { key: kv[0], value: kv[1] }; });

    var tables = [
      { name: 'schema_meta', sql: SCHEMA.meta, columns: ['key', 'value'], rows: meta },
      { name: 'category', sql: SCHEMA.category, rowidColumn: 'id',
        columns: ['id', 'parentId', 'title', 'level', 'orderIndex', 'heShortDesc', 'heDesc'], rows: categoryRows },
      { name: 'book', sql: SCHEMA.book, rowidColumn: 'id',
        columns: ['id', 'categoryId', 'sourceId', 'title', 'heShortDesc', 'heDesc', 'orderIndex', 'totalLines',
          'isContentExternal', 'fileType', 'filePath'], rows: bookRows },
      { name: 'book_version_link', sql: SCHEMA.link,
        columns: ['versionBookId', 'primarySource', 'primaryTitle', 'primaryCategoryPath', 'versionTitle', 'versionNotes', 'priority'],
        rows: linkRows },
      { name: 'author', sql: SCHEMA.author, rowidColumn: 'id', columns: ['id', 'name'], rows: authorRows },
      { name: 'book_author', sql: SCHEMA.bookAuthor, columns: ['bookId', 'authorId'], rows: bookAuthorRows }
    ];

    // נזכרים רק בכותרות שחולקות קטגוריה וסוג קובץ עם עוד קובץ — שם הרווחים קובעים.
    var spaces = {};
    entries.forEach(function (e) {
      if (bucket(e).size > 1) spaces[e.key] = { k: e.spaces, t: e.baseTitle };
    });

    var stats = {
      files: entries.filter(function (e) { return !e.isDefault; }).length,
      versions: entries.filter(function (e) { return e.role === 'version'; }).length,
      ownVersions: entries.filter(function (e) { return e.role === 'own-version' && !e.isDefault; }).length,
      officialBooks: plan.groups.filter(function (g) { return g.kind !== 'personal'; }).length,
      personalBooks: plan.groups.filter(function (g) { return g.kind === 'personal'; }).length,
      partsBooks: plan.groups.filter(isPartsBook).length,
      visible: entries.filter(function (e) { return e.role === 'primary' || e.role === 'single'; }).length,
      textOnly: textOnly.length,
      categories: categoryRows.length,
      authors: entries.filter(function (e) { return e.author && !e.isDefault; }).length
    };

    return {
      tables: tables,
      slug: slug,
      displayName: displayName,
      plan: plan,
      entries: entries,
      textOnly: textOnly,
      spaces: spaces,
      stats: stats
    };
  }

  // ---------------------------------------------------------------- מצב בספרייה

  function walkTree(tree, visit) {
    (function go(node, segments) {
      if (!node) return;
      (node.books || []).forEach(function (b) { if (b) visit(b, segments); });
      (node.categories || []).forEach(function (c) {
        if (c) go(c, segments.concat([String(c.title)]));
      });
    })(tree, []);
  }

  /**
   * מה רואים בעץ של אוצריא אחרי המיזוג:
   *  ownBooks — כמה ספרים מהקובץ מופיעים בעץ (0 — הקובץ עוד לא מצורף לאוצריא,
   *             או שאוצריא לא מוצאת אותו);
   *  separate — ספרים מהקובץ שיש להם קטגוריה מופיעים תחת "ספרים אישיים/<שם>",
   *             כלומר בהגדרות נבחר "בנפרד" ולא "מיזוג לעץ הספרייה הכללי";
   *  leftovers — ספרים אישיים (מתיקיית ספרים אישיים) ששמם הוא שם של קובץ
   *             בתיקייה: התיקייה עדיין מוגדרת גם כתיקיית ספרים אישיים;
   *  others — מסדים אחרים של התוסף (למשל קובץ ניסיון), שמכפילים מהדורות.
   */
  function inspectTree(tree, result) {
    var out = { ownBooks: 0, separate: 0, inPlace: 0, leftovers: 0, leftoverTitles: [], others: [] };
    if (!tree || !result) return out;
    var byId = new Map();
    result.entries.forEach(function (e) { byId.set(e.id, e); });
    var stems = new Set();
    result.entries.forEach(function (e) { stems.add(e.stem); });
    var others = new Map();
    walkTree(tree, function (book, segments) {
      var slug = book.source === 'attached' ? Core.slugFromBookUid(book.bookUid) : null;
      if (slug && slug === result.slug) {
        out.ownBooks++;
        var uid = String(book.bookUid);
        var e = byId.get(Number(uid.slice(uid.lastIndexOf(':') + 1)));
        if (!e || !e.catKey) return;
        var segs = segments[0] === LIBRARY_ROOT ? segments.slice(1) : segments;
        if (segs[0] === PERSONAL_ROOT && segs[1] === result.displayName) out.separate++;
        else out.inPlace++;
      } else if (slug && slug.indexOf(LIBRARY_ID_PREFIX) === 0) {
        var other = others.get(slug) || { slug: slug, books: 0, sample: null, name: null };
        other.books++;
        if (!other.sample) other.sample = String(book.title == null ? '' : book.title).trim();
        var s2 = segments[0] === LIBRARY_ROOT ? segments.slice(1) : segments;
        if (!other.name && s2[0] === PERSONAL_ROOT && s2[1]) other.name = s2[1];
        others.set(slug, other);
      } else if (book.source === 'user') {
        var title = String(book.title == null ? '' : book.title);
        if (stems.has(title)) {
          out.leftovers++;
          if (out.leftoverTitles.length < 5) out.leftoverTitles.push(title);
        }
      }
    });
    others.forEach(function (o) { out.others.push(o); });
    return out;
  }

  return {
    FILE_NAME: FILE_NAME,
    FILE_STEM: FILE_STEM,
    FILE_EXTENSION: FILE_EXTENSION,
    FORMAT: FORMAT,
    TEXT_ONLY: TEXT_ONLY,
    PERSONAL_ROOT: PERSONAL_ROOT,
    VERSIONS_SUFFIX: VERSIONS_SUFFIX,
    fnv1a: fnv1a,
    libraryIdFor: libraryIdFor,
    displayNameFor: displayNameFor,
    stableIds: stableIds,
    mergeKey: mergeKey,
    rawSegments: rawSegments,
    withoutLibrary: withoutLibrary,
    canonicalizer: canonicalizer,
    displayBase: displayBase,
    restoreQuotes: restoreQuotes,
    isPartsBook: isPartsBook,
    buildCatalog: buildCatalog,
    inspectTree: inspectTree
  };
});
