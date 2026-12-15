/*
 * מיזוג ספרים — הלוגיקה של התוסף, בלי תלות באוצריא.
 *
 * הקובץ מקבל רשימת קבצים מתיקיית ספרים אישיים ואת עץ הספרייה, מחליט אילו
 * קבצים הם אותו ספר, אילו שמות קבצים צריך לשנות, ובונה מהם את קובץ הגרסאות
 * של אוצריא (גרסאות.csv). כללי ההשוואה מועתקים מהקוד של אוצריא עצמה, כדי
 * שהתצוגה המקדימה בתוסף תתאים בדיוק למה שאוצריא תעשה עם הקבצים.
 *
 * "זהות" של קובץ: השם המקורי שלו, לפני שהתוסף שינה אותו (מהיומן). הקיבוץ,
 * שם הגרסה והחלק נקבעים תמיד לפי הזהות, ולכן הם לא תלויים בשם הנוכחי.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.MergeCore = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** סוגי הקבצים שאוצריא טוענת כספרים מתיקייה אישית (DocumentFormat). */
  var BOOK_EXTENSIONS = [
    'txt', 'text', 'pdf', 'epub', 'md', 'markdown',
    'docx', 'docm', 'dotx', 'dotm', 'odt', 'rtf', 'doc', 'dot', 'wbk',
    'html', 'htm', 'xhtml'
  ];

  /** שמות קובץ הגרסאות שאוצריא קוראת מתיקייה אישית. */
  var VERSIONS_FILE_NAMES = ['גרסאות.csv', 'versions.csv'];

  /** סימן שמזהה קובץ שהתוסף כתב. התוסף לעולם אינו נוגע בקובץ בלי הסימן. */
  var MARKER_TOKEN = 'merge-books:auto';

  /** שם הגרסה של קובץ שאין בשמו סוגריים מרובעות. */
  var UNLABELED = 'גרסה אישית';

  /** תחילית של שורת זיכרון ישנה (עד 1.2.0): שם הגרסה של קובץ שהסוגריים הוסרו משמו. נקראת בלבד. */
  var MEMORY_PREFIX = '# גרסה:';

  /** תחילית של שורת יומן: השם המקורי של קובץ שהתוסף שינה את שמו. גם תוכנת הסימניות קוראת אותה. */
  var JOURNAL_PREFIX = '# שם מקורי:';

  /** תחילית של שורת הגיבוי של הגדרות התוסף (סדר הקדימות, שמות הקבצים, בחירות). */
  var SETTINGS_PREFIX = '# הגדרות התוסף:';

  var CSV_HEADER = ['ראשי', 'גרסה', 'שם', 'הערות', 'עדיפות', 'מקור_ראשי', 'קטגוריית_ראשי'];

  var AMBIGUOUS = { ambiguous: true };

  var collator = (function () {
    try {
      return new Intl.Collator('he', { numeric: true, sensitivity: 'base' });
    } catch (e) {
      return null;
    }
  })();

  function compareText(a, b) {
    if (collator) return collator.compare(a, b);
    return a < b ? -1 : a > b ? 1 : 0;
  }

  /** כמו normalizeVersionTitle באוצריא: גרשיים עבריים כ-ASCII ורווחים מכווצים. */
  function normalizeTitle(value) {
    return String(value == null ? '' : value)
      .replace(/״/g, '"')
      .replace(/׳/g, "'")
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * כמו normalizeBookTitle באוצריא (library.dart), שלפיו אוצריא מחפשת לספר PDF
   * את ספר הטקסט שלו (המפרשים והקישורים): קודם trim, אחר כך כיווץ רווחים, ואז
   * מחיקת מירכאות, גרשיים וסוגריים משולשים. רווחים בסוף השם נעלמים כאן — ועל
   * זה בנויים "השמות התאומים" (ראו twinName).
   */
  function companionKey(title) {
    return String(title == null ? '' : title)
      .trim()
      .replace(/\s+/g, ' ')
      .replace(/["'״׳<>]/g, '');
  }

  /**
   * שם שאפשר לכתוב בקובץ ב-Windows. ההשוואות נעשות על שם מנורמל שבו ״ הפך ל-",
   * אבל " אסור בשם קובץ — לכן מחזירים אותו לגרשיים העבריים שהיו שם במקור.
   */
  function fileSafe(value) {
    return String(value == null ? '' : value).replace(/"/g, '״');
  }

  /** כמו _categorySegments באוצריא. */
  function categorySegments(path) {
    var segments = [];
    String(path == null ? '' : path).split(/[,/\\>]/).forEach(function (part) {
      var s = normalizeTitle(part);
      if (s) segments.push(s);
    });
    if (segments.length && segments[0] === 'ספריית אוצריא') segments.shift();
    return segments;
  }

  function endsWithSegments(path, suffix) {
    if (suffix.length > path.length) return false;
    var offset = path.length - suffix.length;
    for (var i = 0; i < suffix.length; i++) {
      if (path[offset + i] !== suffix[i]) return false;
    }
    return true;
  }

  function dirnameOf(relativePath) {
    var i = relativePath.lastIndexOf('/');
    return i < 0 ? '' : relativePath.slice(0, i);
  }

  function basenameOf(relativePath) {
    var i = relativePath.lastIndexOf('/');
    return i < 0 ? relativePath : relativePath.slice(i + 1);
  }

  /** מפריד שם קובץ לשם ולסיומת. null כשאין סיומת. */
  function splitExtension(fileName) {
    var dot = fileName.lastIndexOf('.');
    if (dot <= 0 || dot === fileName.length - 1) return null;
    return { stem: fileName.slice(0, dot), ext: fileName.slice(dot + 1).toLowerCase() };
  }

  function lower(p) {
    return String(p).toLowerCase();
  }

  // ---------------------------------------------------------------- חלקים (כרכים)

  var HEB_HUNDREDS = { 'ק': 100, 'ר': 200, 'ש': 300, 'ת': 400 };
  var HEB_TENS = { 'י': 10, 'כ': 20, 'ך': 20, 'ל': 30, 'מ': 40, 'ם': 40, 'נ': 50, 'ן': 50, 'ס': 60, 'ע': 70, 'פ': 80, 'ף': 80, 'צ': 90, 'ץ': 90 };
  var HEB_UNITS = { 'א': 1, 'ב': 2, 'ג': 3, 'ד': 4, 'ה': 5, 'ו': 6, 'ז': 7, 'ח': 8, 'ט': 9 };
  var ORDINALS = {
    'ראשון': 1, 'שני': 2, 'שלישי': 3, 'רביעי': 4, 'חמישי': 5, 'שישי': 6, 'ששי': 6,
    'שביעי': 7, 'שמיני': 8, 'תשיעי': 9, 'עשירי': 10
  };
  var PART_WORDS = ['חלק', 'כרך', 'חוברת'];

  /**
   * מספר עברי כתוב: "א", "יא", "ט״ו", "כ'", "קכ״א". null כשזה לא מספר תקין
   * (למשל "בא": שתי אותיות של יחידות).
   */
  function hebrewNumber(text) {
    var s = String(text == null ? '' : text).replace(/["'״׳]/g, '');
    if (!s || s.length > 4) return null;
    if (/^[קרשת]{0,4}ט[וז]$/.test(s)) {
      return s.slice(0, -2).split('').reduce(function (sum, c) { return sum + HEB_HUNDREDS[c]; }, 0) + (s.slice(-1) === 'ו' ? 15 : 16);
    }
    var m = /^([קרשת]{0,4})([יכךלמםנןסעפףצץ]?)([אבגדהוזחט]?)$/.exec(s);
    if (!m) return null;
    var total = 0;
    m[1].split('').forEach(function (c) { total += HEB_HUNDREDS[c]; });
    if (m[2]) total += HEB_TENS[m[2]];
    if (m[3]) total += HEB_UNITS[m[3]];
    return total > 0 ? total : null;
  }

  /** מספר של חלק: עברי, ספרות, או סידורי ("שני"). null כשאין. */
  function partNumber(token) {
    var t = String(token == null ? '' : token).replace(/^\(|\)$/g, '');
    if (/^\d{1,3}$/.test(t)) return parseInt(t, 10) || null;
    if (Object.prototype.hasOwnProperty.call(ORDINALS, t)) return ORDINALS[t];
    return hebrewNumber(t);
  }

  function partOf(word, token, explicit) {
    var num = partNumber(token);
    if (!num) return null;
    var text = String(token).replace(/^\(|\)$/g, '').replace(/["']+$/, '');
    return { word: word, text: text, num: num, explicit: !!explicit };
  }

  /**
   * מספר של חלק אחרי מקף או לבד בסוף השם: עד שתי אותיות (עם גרש או גרשיים,
   * גם '' במקום " כמו בשמות קבצים ב-Windows) או עד שתי ספרות.
   */
  var PART_TOKEN = '\\(?(?:[א-ת](?:\'\'|")[א-ת]|[א-ת]{1,2}(?:\'\'|["\'])?|\\d{1,2})\\)?';
  var DASHED_PART = new RegExp('^(.*\\S)\\s+[-–—]\\s*(' + PART_TOKEN + ')$');
  var BARE_PART = new RegExp('^(' + PART_TOKEN + ')$');
  /** ח"א, ח״א, ח''א, ח'א — חלק א. */
  var ABBREVIATED_PART = /^ח(?:"|''|')([א-ת]{1,3})['"]?$/;

  /**
   * מזהה חלק בסוף שם (מנורמל). מחזיר { rest, part } או null.
   * שלוש הצורות של חלק: "שם הספר ח"א", "שם הספר - א", "שם הספר חלק א"
   * (וגם "כרך"/"חוברת", ו"(חלק ג)"). בהן part.explicit = true.
   * אות או מספר לבד בסוף ("בראשית א") — part.explicit = false: זה יכול להיות
   * גם שם של ספר ("שמואל א").
   * תיאור בסוגריים אחרי החלק נשמר ב-part.range ומוצג בשם הגרסה: טווח
   * ("טור אורח חיים חלק א (א' - קכ"ז)") או תוכן ("גור אריה - א (בראשית כרך א)").
   */
  function splitPart(text) {
    var s = normalizeTitle(text);
    var described = /^(.*\S)\s*\(([^()]+)\)$/.exec(s);
    if (described) {
      var isRange = /[-–—]/.test(described[2]);
      var inner = splitPart(described[1]);
      if (inner && (isRange || inner.part.explicit)) {
        inner.part.range = described[2].trim().replace(/\s*([-–—])\s*/g, ' $1 ');
        return inner;
      }
      // טווח בלי חלק לפניו ("ספר (תשנ"ט - ירושלים)") אינו חלק.
      if (isRange) return null;
    }
    var m = /^(.*\S)\s*\(\s*(חלק|כרך|חוברת)\s+([^\s()]+)\s*\)$/.exec(s);
    if (m) {
      var p1 = partOf(m[2], m[3], true);
      if (p1) return { rest: m[1].replace(EDGE_SEPARATORS, ''), part: p1 };
    }
    var words = s.split(' ');
    if (words.length >= 3 && PART_WORDS.indexOf(words[words.length - 2]) >= 0) {
      var p2 = partOf(words[words.length - 2], words[words.length - 1], true);
      if (p2) return { rest: words.slice(0, -2).join(' ').replace(EDGE_SEPARATORS, ''), part: p2 };
    }
    // "שם הספר - א": מקף עם רווח לפניו (כך "א-ד" נשאר טווח של כרכים בקובץ אחד).
    var dashed = DASHED_PART.exec(s);
    if (dashed) {
      var pd = partOf('חלק', dashed[2], true);
      var dashedRest = dashed[1].replace(EDGE_SEPARATORS, '');
      if (pd && pd.num <= 99 && dashedRest) return { rest: dashedRest, part: pd };
    }
    if (words.length >= 2) {
      var last = words[words.length - 1].replace(/^[-–—]+/, '');
      var abbr = ABBREVIATED_PART.exec(last);
      if (abbr) {
        var p3 = partOf('חלק', abbr[1], true);
        var abbrRest = words.slice(0, -1).join(' ').replace(EDGE_SEPARATORS, '');
        if (p3 && abbrRest) return { rest: abbrRest, part: p3 };
      }
      // אות או מספר לבד: עד שתי אותיות או שתי ספרות (חלק 1–99), כדי ש"בבא קמא" לא ייחשב "בבא" חלק 141.
      var bare = BARE_PART.exec(last);
      if (bare) {
        var p4 = partOf('חלק', bare[1], false);
        if (p4 && p4.num > 99) p4 = null;
        var rest = words.slice(0, -1).join(' ').replace(EDGE_SEPARATORS, '');
        if (p4 && rest) return { rest: rest, part: p4 };
      }
    }
    return null;
  }

  /**
   * חלק שכתוב בתוך הסוגריים: "[דעת מקרא – קוק, חלק א]", "[חלק א]", "[ח"א]".
   * רק צורה מפורשת — "[א]" לבדו הוא שם של מהדורה, לא חלק.
   */
  function splitLabelPart(label) {
    var s = normalizeTitle(label);
    var whole = /^(חלק|כרך|חוברת)\s+([^\s]+)$/.exec(s);
    if (whole) {
      var pw = partOf(whole[1], whole[2], true);
      if (pw) return { rest: '', part: pw };
    }
    var abbrWhole = ABBREVIATED_PART.exec(s);
    if (abbrWhole) {
      var pa = partOf('חלק', abbrWhole[1], true);
      if (pa) return { rest: '', part: pa };
    }
    var found = splitPart(s);
    if (found && found.part.explicit) return found;
    return null;
  }

  // ---------------------------------------------------------------- שמות קבצים

  var EDGE_SEPARATORS = /^[\s\-–—_,.;:]+|[\s\-–—_,.;:]+$/g;

  // ---------------------------------------------------------------- סוגרי המהדורה

  /** סוגי הסוגריים שאפשר לבחור לשם המהדורה. ברירת המחדל: מרובעים בלבד. */
  var BRACKET_KINDS = ['[', '(', '{'];
  var BRACKET_PATTERNS = { '[': '\\[([^\\[\\]]*)\\]', '(': '\\(([^()]*)\\)', '{': '\\{([^{}]*)\\}' };
  var labelBrackets = ['['];
  var labelRegex = buildLabelRegex(labelBrackets);
  var SQUARE_REGEX = buildLabelRegex(['[']);

  function buildLabelRegex(kinds) {
    return new RegExp(kinds.map(function (k) { return BRACKET_PATTERNS[k]; }).join('|'), 'g');
  }

  /** רשימת סוגריים תקינה מתוך ערך שמור: בסדר הקבוע, בלי כפולים; ריקה ← מרובעים. */
  function normalizeBrackets(value) {
    var list = Array.isArray(value) ? value : [];
    var out = BRACKET_KINDS.filter(function (k) { return list.indexOf(k) >= 0; });
    return out.length ? out : ['['];
  }

  /** קובע אילו סוגריים מסמנים מהדורה בכל הפענוח של שמות קבצים. */
  function setLabelBrackets(value) {
    labelBrackets = normalizeBrackets(value);
    labelRegex = buildLabelRegex(labelBrackets);
    return labelBrackets.slice();
  }

  function getLabelBrackets() {
    return labelBrackets.slice();
  }

  /** מוחק משם את כל החלקים שבסוגרי המהדורה. */
  function stripLabels(text, replacement) {
    labelRegex.lastIndex = 0;
    return String(text).replace(labelRegex, replacement == null ? ' ' : replacement);
  }

  /**
   * מפענח שם קובץ של ספר: "שבת [וילנא].txt" ← השם "שבת" והגרסה "וילנא".
   * כל מה שבתוך סוגרי המהדורה (לפי setLabelBrackets) עובר לשם הגרסה, ואינו
   * חלק משם הספר. חלק שכתוב בתוך הסוגריים ("[קוק, חלק א]") יוצא מהשם של
   * הגרסה ל-labelPart. null לקובץ שאינו ספר.
   * squareOnly: לפענוח של שמות מגרסאות 1.x, שבהן הגרסה תמיד בסוגריים מרובעים.
   */
  function parseBookFileName(fileName, squareOnly) {
    var parts = splitExtension(String(fileName));
    if (!parts || BOOK_EXTENSIONS.indexOf(parts.ext) < 0) return null;
    var labels = [];
    var labelPart = null;
    var bracketed = false;
    var regex = squareOnly ? SQUARE_REGEX : labelRegex;
    regex.lastIndex = 0;
    var withoutLabels = parts.stem.replace(regex, function () {
      bracketed = true;
      var inner = '';
      for (var i = 1; i < arguments.length - 2; i++) {
        if (typeof arguments[i] === 'string') { inner = arguments[i]; break; }
      }
      var label = normalizeTitle(inner);
      if (!label) return ' ';
      var lp = labelPart ? null : splitLabelPart(label);
      if (lp) {
        labelPart = lp.part;
        label = lp.rest;
      }
      if (label) labels.push(label);
      return ' ';
    });
    var base = normalizeTitle(withoutLabels).replace(EDGE_SEPARATORS, '');
    return {
      fileName: String(fileName),
      stem: parts.stem,
      ext: parts.ext,
      isPdf: parts.ext === 'pdf',
      base: base,
      normBase: normalizeTitle(base),
      labels: labels,
      label: labels.join(', '),
      bracketed: bracketed,
      labelPart: labelPart
    };
  }
  function isVersionsFileName(name) {
    return VERSIONS_FILE_NAMES.indexOf(String(name)) >= 0;
  }

  /** slug של מסד מצורף מתוך bookUid בצורה db:<slug>:<id>. */
  function slugFromBookUid(uid) {
    if (typeof uid !== 'string' || uid.indexOf('db:') !== 0) return null;
    var rest = uid.slice(3);
    var last = rest.lastIndexOf(':');
    return last > 0 ? rest.slice(0, last) : null;
  }

  // ---------------------------------------------------------------- הקטלוג של אוצריא

  /**
   * אינדקס של הספרים הרשמיים וספרי המסדים מתוך library.getTree, לפי כותרת
   * מנורמלת. ספרים אישיים אינם נכללים — הם הקבצים שהתוסף ממזג.
   */
  function buildCatalogIndex(tree) {
    var index = new Map();
    function visit(node) {
      if (!node) return;
      var path = typeof node.path === 'string' ? node.path : '';
      var segments = categorySegments(path);
      (node.books || []).forEach(function (book) {
        if (!book || (book.source !== 'library' && book.source !== 'attached')) return;
        var title = book.title || book.bookId;
        if (!title) return;
        var key = normalizeTitle(title);
        var entry = {
          title: title,
          source: book.source,
          type: book.type || 'text',
          slug: book.source === 'attached' ? slugFromBookUid(book.bookUid) : null,
          categoryPath: path,
          segments: segments
        };
        if (!index.has(key)) index.set(key, []);
        index.get(key).push(entry);
      });
      (node.categories || []).forEach(visit);
    }
    visit(tree);
    return index;
  }

  /**
   * ספרי הטקסט של אוצריא (רשמיים וממסדים) לפי companionKey — מהם אוצריא לוקחת
   * ל-PDF את המפרשים והקישורים, כשהשם של ה-PDF שווה לשם ספר הטקסט.
   */
  function buildCompanionIndex(tree) {
    var index = new Map();
    function visit(node) {
      if (!node) return;
      var path = typeof node.path === 'string' ? node.path : '';
      (node.books || []).forEach(function (book) {
        if (!book || (book.source !== 'library' && book.source !== 'attached')) return;
        if ((book.type || 'text') === 'pdf') return;
        var title = book.title || book.bookId;
        if (!title) return;
        var key = companionKey(title);
        if (!index.has(key)) index.set(key, []);
        index.get(key).push({ title: title, categoryPath: path });
      });
      (node.categories || []).forEach(visit);
    }
    visit(tree);
    return index;
  }

  /** כמו _isCrossTraditionConflict באוצריא: מסכתות בבלי וירושלמי אינן מלוות זו את זו. */
  function crossTradition(a, b) {
    a = String(a || '');
    b = String(b || '');
    return (a.indexOf('ירושלמי') >= 0 && b.indexOf('בבלי') >= 0) ||
      (a.indexOf('בבלי') >= 0 && b.indexOf('ירושלמי') >= 0);
  }

  /** האם לאוצריא יש ספר טקסט שיתן ל-PDF בשם [title] מפרשים, כשה-PDF בתיקייה [dir]. */
  function hasCompanionText(companionIndex, title, dir) {
    if (!companionIndex) return false;
    var entries = companionIndex.get(companionKey(title)) || [];
    return entries.some(function (e) { return !crossTradition(dir, e.categoryPath); });
  }

  /** כמו findCatalogBook באוצריא: טקסט קודם ל-PDF, וקטגוריה אחת בלבד. */
  function resolvePool(pool) {
    if (!pool.length) return null;
    var textual = pool.filter(function (b) { return b.type !== 'pdf'; });
    var chosen = textual.length ? textual : pool;
    var categories = new Set(chosen.map(function (b) { return b.categoryPath; }));
    return categories.size === 1 ? chosen[0] : AMBIGUOUS;
  }

  /**
   * הספר של אוצריא (רשמי, ואם אין — ממסד מצורף) שאליו מצטרפים קבצים בשם
   * [normBase] בתיקייה [dirSegments]. התאמה רק בתוך אותה תיקייה: קבצים
   * שבשורש התיקייה האישית אינם מותאמים לספרים של אוצריא.
   */
  function findCatalogPrimary(index, normBase, dirSegments) {
    if (!index || !dirSegments.length) return null;
    var candidates = (index.get(normBase) || []).filter(function (b) {
      return endsWithSegments(b.segments, dirSegments);
    });
    if (!candidates.length) return null;

    var official = resolvePool(candidates.filter(function (b) { return b.source === 'library'; }));
    if (official === AMBIGUOUS) return AMBIGUOUS;
    if (official) {
      return {
        kind: 'official',
        title: official.title,
        primarySource: 'רשמי',
        categoryPath: categorySegments(official.categoryPath).join('/')
      };
    }

    var bySlug = new Map();
    candidates.forEach(function (b) {
      if (b.source !== 'attached' || !b.slug) return;
      if (!bySlug.has(b.slug)) bySlug.set(b.slug, []);
      bySlug.get(b.slug).push(b);
    });
    var resolved = [];
    var ambiguous = false;
    bySlug.forEach(function (pool, slug) {
      var found = resolvePool(pool);
      if (found === AMBIGUOUS) ambiguous = true;
      else if (found) resolved.push({ slug: slug, book: found });
    });
    if (ambiguous || resolved.length > 1) return AMBIGUOUS;
    if (resolved.length === 1) {
      return {
        kind: 'attached',
        slug: resolved[0].slug,
        title: resolved[0].book.title,
        primarySource: 'מסד:' + resolved[0].slug,
        categoryPath: categorySegments(resolved[0].book.categoryPath).join('/')
      };
    }
    return null;
  }

  // ---------------------------------------------------------------- סדר הקדימות

  // סדר הקדימות של ההוצאות: שורה לכל הוצאה, השם ואחריו כינויים מופרדים בפסיקים.
  // שלוש המהדורות הראשונות שייכות כל אחת לסדרה אחת (רמב"ם, טור, שולחן ערוך),
  // ולכן הן לא משנות את הסדר בשאר הספרים.
  var DEFAULT_ORDER_TEXT = [
    'פרנקל',
    'שירת דבורה',
    'פרידמן',
    'קוק, הו"ק, הוק, מוסד הרב קוק, מוסד הרב, מה"ק',
    'אהבת שלום',
    'זכרון',
    'עוז והדר'
  ].join('\n');

  function orderKey(text) {
    return normalizeTitle(text).replace(/["'״׳.\-־]/g, '').replace(/\s+/g, ' ').toLowerCase();
  }

  /** מפענח את טקסט סדר הקדימות לרשימה: [{ name, keys: [..] }]. */
  function parseOrder(text) {
    var out = [];
    String(text == null ? '' : text).split(/\r?\n/).forEach(function (line) {
      var names = line.split(/[,،]/).map(normalizeTitle).filter(Boolean);
      if (!names.length) return;
      var keys = names.map(orderKey).filter(Boolean);
      if (keys.length) out.push({ name: names[0], keys: keys });
    });
    return out;
  }

  /** מקום ההוצאה בסדר הקדימות (0 = ראשונה), או order.length כשאינה ברשימה. */
  function rankOf(label, order) {
    var key = orderKey(label);
    if (!key) return order.length;
    var padded = ' ' + key + ' ';
    for (var i = 0; i < order.length; i++) {
      for (var j = 0; j < order[i].keys.length; j++) {
        var k = order[i].keys[j];
        // כינוי קצר (עד שלוש אותיות) חייב להיות מילה שלמה, כדי ש"הוק" לא יתפוס מילים אחרות.
        if (k.length <= 3 ? padded.indexOf(' ' + k + ' ') >= 0 : key.indexOf(k) >= 0) return i;
      }
    }
    return order.length;
  }

  /**
   * הסדר בתוך ספר: מהדורה שלמה לפני מהדורה מחולקת לחלקים (כדי שברירת המחדל
   * תכיל את כל הספר), אחר כך לפי סדר הקדימות, טקסט לפני PDF, שם ההוצאה, מספר החלק.
   */
  function memberComparator(order) {
    return function (a, b) {
      var ap = a.part ? 1 : 0;
      var bp = b.part ? 1 : 0;
      if (ap !== bp) return ap - bp;
      var byRank = rankOf(a.label, order) - rankOf(b.label, order);
      if (byRank) return byRank;
      if (a.isPdf !== b.isPdf) return a.isPdf ? 1 : -1;
      var byLabel = compareText(a.label, b.label);
      if (byLabel) return byLabel;
      if (a.part && b.part && a.part.num !== b.part.num) return a.part.num - b.part.num;
      if (!!a.plain !== !!b.plain) return a.plain ? -1 : 1;
      return compareText(a.identityName, b.identityName);
    };
  }

  /** שם הגרסה לתצוגה: "וילנא", "דעת מקרא – קוק, חלק א", "חלק ב". */
  function versionTitle(m) {
    var label = m.label || (m.part ? '' : UNLABELED);
    if (!m.part) return label;
    var part = m.part.word + ' ' + m.part.text + (m.part.range ? ' (' + m.part.range + ')' : '');
    return label ? label + ', ' + part : part;
  }

  /** שמות גרסה שונים לכל קובץ בקבוצה: "וילנא", "וילנא (PDF)", "וילנא (PDF) 2". */
  function assignDisplayLabels(members) {
    members.forEach(function (m) { m.displayLabel = versionTitle(m); });
    var counts = new Map();
    members.forEach(function (m) { counts.set(m.displayLabel, (counts.get(m.displayLabel) || 0) + 1); });
    members.forEach(function (m) {
      if (counts.get(m.displayLabel) > 1) m.displayLabel = m.displayLabel + ' (' + m.ext.toUpperCase() + ')';
    });
    var seen = new Map();
    members.forEach(function (m) {
      var n = (seen.get(m.displayLabel) || 0) + 1;
      seen.set(m.displayLabel, n);
      if (n > 1) m.displayLabel = m.displayLabel + ' ' + n;
    });
  }

  /**
   * ברירת המחדל: מה שהמשתמש בחר; אחרת קובץ שהמשתמש עצמו קרא לו בשם הספר
   * (בלי סוגריים, והתוסף לא שינה אותו); אחרת הראשון בסדר.
   */
  function choosePrimary(members, preferredPath, compare) {
    if (preferredPath) {
      var preferred = members.filter(function (m) { return m.path === preferredPath; })[0];
      if (preferred) return preferred;
    }
    var own = members.filter(function (m) { return m.plain && m.own; });
    if (own.length) return own.slice().sort(compare)[0];
    return members.slice().sort(compare)[0];
  }

  // ---------------------------------------------------------------- תוכנית המיזוג

  /**
   * התוכנית לתיקייה אחת.
   * files: [{ path, name }] — נתיבים יחסיים לשורש התיקייה, מופרדים ב-'/'.
   * journal: { נתיב נוכחי: נתיב מקורי } — קבצים שהתוסף שינה את שמם.
   * catalogIndex / companionIndex: מעץ הספרייה, או null כשאין גישה לספרייה.
   * excludedPaths: Set של קבצים שכבר מוגדרים בקובץ גרסאות של המשתמש.
   * knownLabels: { נתיב: שם גרסה } — לקבצים בלי סוגריים שהשם שלהם ידוע.
   * preferredPrimaries: { [groupKey]: path } — ברירת מחדל שבחר המשתמש.
   */
  function planFolder(options) {
    var files = options.files || [];
    var index = options.catalogIndex || null;
    var companions = options.companionIndex || null;
    var excluded = options.excludedPaths || new Set();
    var preferred = options.preferredPrimaries || {};
    var knownLabels = options.knownLabels || {};
    var journal = options.journal || {};
    var order = options.order || parseOrder(DEFAULT_ORDER_TEXT);
    var compareMembers = memberComparator(order);

    // שלב 1: פענוח כל קובץ לפי הזהות שלו (השם המקורי).
    var parsedFiles = [];
    var declared = [];
    var fullBases = new Map();
    files.forEach(function (file) {
      if (excluded.has(file.path)) {
        if (parseBookFileName(file.name || basenameOf(file.path))) declared.push(file.path);
        return;
      }
      var identity = journal[file.path] && journal[file.path] !== file.path ? journal[file.path] : file.path;
      var parsed = parseBookFileName(basenameOf(identity));
      var current = parseBookFileName(file.name || basenameOf(file.path));
      if (!parsed || !parsed.base || !current) return;
      var dir = dirnameOf(file.path);
      parsed.path = file.path;
      parsed.fileName = file.name || basenameOf(file.path);
      parsed.identity = identity;
      parsed.identityName = basenameOf(identity);
      parsed.own = identity === file.path;
      parsed.dir = dir;
      parsed.plain = !parsed.bracketed && !parsed.label;
      // קובץ בלי סוגריים ששם הגרסה שלו ידוע: התוסף ניקה אותו בעבר, ולא המשתמש.
      if (parsed.plain && knownLabels[file.path] && !isPlaceholderLabel(knownLabels[file.path])) {
        parsed.label = normalizeTitle(knownLabels[file.path]);
        parsed.own = false;
      }
      parsed.part = parsed.labelPart || null;
      var key = dir + '\u0001' + parsed.normBase;
      fullBases.set(key, (fullBases.get(key) || 0) + 1);
      parsedFiles.push(parsed);
    });

    // שלב 2: חלק שכתוב בסוף שם הספר ("בראשית חלק א"). החלק יוצא מהשם רק כשיש
    // לכך עדות: השם בלי החלק הוא ספר של אוצריא באותה תיקייה, או ספר של קובץ
    // אחר באותה תיקייה, או שיש באותה תיקייה עוד חלק מפורש של אותו ספר
    // ("קצות השלחן חלק א" ליד "קצות השלחן חלק ב") — ואז החלקים הם ספר אחד.
    var namesHere = new Set();
    parsedFiles.forEach(function (p) { namesHere.add(lower(p.dir + '/' + p.identityName)); });
    var candidates = [];
    var explicitParts = new Map();
    parsedFiles.forEach(function (p) {
      if (p.part) return;
      // "שם (1).pdf" ליד "שם.pdf" הוא עותק שהורד פעמיים (כך הדפדפן ו-Windows קוראים לעותק), לא חלק 1.
      var copy = /^(.*\S) \(\d{1,2}\)(\.[^.]+)$/.exec(p.identityName);
      if (copy && namesHere.has(lower(p.dir + '/' + copy[1] + copy[2]))) return;
      var split = splitPart(p.base);
      if (!split || !split.rest) return;
      var dirSegments = categorySegments(p.dir);
      if (findCatalogPrimary(index, p.normBase, dirSegments)) return;
      var restNorm = normalizeTitle(split.rest);
      candidates.push({ p: p, split: split, restNorm: restNorm, dirSegments: dirSegments });
      if (split.part.explicit) {
        var family = p.dir + '\u0001' + restNorm;
        if (!explicitParts.has(family)) explicitParts.set(family, new Set());
        explicitParts.get(family).add(split.part.num);
      }
    });
    candidates.forEach(function (c) {
      var p = c.p;
      var split = c.split;
      var restNorm = c.restNorm;
      var inCatalog = !!findCatalogPrimary(index, restNorm, c.dirSegments);
      var asFile = fullBases.has(p.dir + '\u0001' + restNorm);
      // לפחות שני חלקים שונים: "חלק א" בשתי מהדורות הוא עדיין ספר אחד בשם "… חלק א".
      var parts = explicitParts.get(p.dir + '\u0001' + restNorm);
      var asParts = split.part.explicit && !!parts && parts.size > 1;
      if (!inCatalog && !asFile && !asParts) return;
      // אות או מספר לבד, בלי עדות מהקטלוג: רק כשאין עוד קובץ באותו שם מלא
      // (אחרת "שמואל א" הוא שם של ספר, לא חלק).
      if (!inCatalog && !split.part.explicit && fullBases.get(p.dir + '\u0001' + p.normBase) > 1) return;
      p.base = split.rest;
      p.normBase = restNorm;
      p.part = split.part;
      p.plain = false;
    });

    var groupsByKey = new Map();
    parsedFiles.forEach(function (p) {
      var key = p.dir + '\u0001' + p.normBase;
      if (!groupsByKey.has(key)) groupsByKey.set(key, { key: key, dir: p.dir, normBase: p.normBase, base: p.base, files: [] });
      groupsByKey.get(key).files.push(p);
    });

    var groups = [];
    var ambiguous = [];
    var unmatched = [];
    groupsByKey.forEach(function (group) {
      var members = group.files.slice().sort(compareMembers);
      var dirSegments = categorySegments(group.dir);
      var catalog = findCatalogPrimary(index, group.normBase, dirSegments);
      var anyLabel = members.some(function (m) { return !!m.label || !!m.part; });

      if (catalog && !catalog.ambiguous) {
        assignDisplayLabels(members);
        var head = choosePrimary(members, preferred[group.key], compareMembers);
        var ordered = [head].concat(members.filter(function (m) { return m !== head; }));
        groups.push({
          key: group.key,
          dir: group.dir,
          base: group.base,
          title: catalog.title,
          kind: catalog.kind,
          catalog: catalog,
          // ברירת המחדל: הראשונה ברשימת הגרסאות ובלחצן "פתח מהדורה מקבילה".
          primary: head,
          members: ordered,
          commentary: hasCompanionText(companions, catalog.title, group.dir),
          // עדיפות גבוהה = קודם ברשימת הגרסאות.
          rows: ordered.map(function (m, i) {
            return [catalog.title, m.path, m.displayLabel, '', String(ordered.length - i), catalog.primarySource, catalog.categoryPath];
          })
        });
        return;
      }

      if (catalog && catalog.ambiguous && anyLabel) {
        ambiguous.push({ dir: group.dir, title: group.base, files: members.map(function (m) { return m.path; }) });
      } else if (index && members.length === 1 && !members[0].plain) {
        // קובץ עם סוגריים שאין לו עם מי להתמזג — כדי שהמשתמש יבין למה.
        unmatched.push({ dir: group.dir, title: group.base, path: members[0].path, fileName: members[0].fileName });
      }
      if (members.length < 2) return;

      assignDisplayLabels(members);
      var primary = choosePrimary(members, preferred[group.key], compareMembers);
      var others = members.filter(function (m) { return m !== primary; });
      var rows = [[primary.path, primary.path, primary.displayLabel, '', String(members.length), '', '']];
      others.forEach(function (m, i) {
        rows.push([primary.path, m.path, m.displayLabel, '', String(others.length - i), '', '']);
      });
      groups.push({
        key: group.key,
        dir: group.dir,
        base: group.base,
        title: primary.stem,
        kind: 'personal',
        catalog: null,
        primary: primary,
        members: [primary].concat(others),
        // אוצריא תצמיד ל-PDF את ספר הטקסט רק כשהקובץ הראשי (שמופיע בספרייה) אינו טקסט באותו שם.
        commentary: primary.isPdf && hasCompanionText(companions, group.base, group.dir),
        rows: rows
      });
    });

    groups.sort(function (a, b) {
      return compareText(a.dir, b.dir) || compareText(a.base, b.base);
    });

    var fileCount = groups.reduce(function (sum, g) { return sum + g.members.length; }, 0);
    var hiddenCount = groups.reduce(function (sum, g) {
      return sum + (g.kind === 'personal' ? g.members.length - 1 : g.members.length);
    }, 0);
    var partCount = groups.reduce(function (sum, g) {
      return sum + g.members.filter(function (m) { return !!m.part; }).length;
    }, 0);
    return {
      groups: groups,
      declared: declared,
      ambiguous: ambiguous,
      unmatched: unmatched.sort(function (a, b) { return compareText(a.path, b.path); }),
      stats: { groups: groups.length, files: fileCount, hidden: hiddenCount, parts: partCount }
    };
  }

  // ---------------------------------------------------------------- שמות תאומים

  /** אפשרויות שמות הקבצים: לכל הגרסאות, רק לראשונה, או בלי שינוי. */
  var NAMINGS = ['all', 'first', 'none'];

  /**
   * שם הספר עם [k] רווחים לפני הסיומת: "שבת.pdf", "שבת .pdf", "שבת  .pdf".
   * ב-Windows אלה שמות שונים, ולכן הם יכולים לשבת באותה תיקייה; אוצריא מוחקת
   * את הרווחים שבסוף השם כשהיא מחפשת לספר את ספר הטקסט שלו (companionKey).
   */
  function twinName(dir, base, ext, k) {
    return (dir ? dir + '/' : '') + fileSafe(base) + new Array(k + 1).join(' ') + '.' + ext;
  }

  /** כמה רווחים יש בשם הנוכחי אחרי שם הספר (k), או -1 כשהשם אינו בצורה הזו. */
  function twinSpaces(path, dir, base, ext) {
    var name = basenameOf(path);
    if (lower(dirnameOf(path)) !== lower(dir)) return -1;
    var stemBase = fileSafe(base);
    var suffix = '.' + ext;
    if (lower(name.slice(-suffix.length)) !== suffix) return -1;
    var stem = name.slice(0, -suffix.length);
    if (lower(stem.slice(0, stemBase.length)) !== lower(stemBase)) return -1;
    var rest = stem.slice(stemBase.length);
    return /^ *$/.test(rest) ? rest.length : -1;
  }

  /**
   * לאן כל קובץ צריך להגיע. בספר שיש לו ספר טקסט באוצריא, כל ה-PDF מקבלים
   * את שם הספר (אחד בלי רווחים, האחרים עם רווח אחד או יותר) — ולכן לכולם
   * יוצגו המפרשים. בספר אישי, הקובץ הראשי מקבל את שם הספר, כי זה השם של
   * הקוביה בספרייה. כל קובץ אחר שהתוסף שינה בעבר חוזר לשמו המקורי.
   *
   * קובץ שכבר יש לו שם תאום של הספר שומר עליו: החלפת ברירת המחדל או סדר
   * הגרסאות לא משנה שמות בלי צורך (כל שינוי שם מנתק סימניות ומפעיל סריקה).
   * קובץ חדש מקבל את השם הפנוי הקצר ביותר, לפי סדר הגרסאות.
   * קובץ שהמשתמש עצמו קרא לו בשם הספר (בלי סוגריים) לעולם לא זז.
   * existingPaths: כל הקבצים שבתיקייה.
   * opts.naming: 'all' (ברירת המחדל) — כמו שמתואר כאן; 'first' — רק הגרסה הראשונה
   * (ובספר אישי הקובץ הראשי) מקבלת את שם הספר; 'none' — אף קובץ לא מקבל שם חדש.
   * מחזיר { נתיב נוכחי: נתיב יעד } רק לקבצים שצריכים לזוז, ו-named: הקבצים עם שם הספר.
   */
  function planNames(plan, existingPaths, opts) {
    opts = opts || {};
    var journal = opts.journal || {};
    var naming = opts.keepBrackets ? 'none' : (NAMINGS.indexOf(opts.naming) >= 0 ? opts.naming : 'all');
    var existing = new Map();
    (existingPaths || []).forEach(function (p) { existing.set(lower(p), p); });
    var targets = {};
    var covered = new Set();
    var named = new Set();

    (plan.groups || []).forEach(function (g) {
      var wanted = [];
      if (naming !== 'none') {
        if (g.kind === 'personal') wanted.push(g.primary);
        if (g.commentary) {
          var pdfs = g.members.filter(function (m) { return m.isPdf; });
          // 'first': בספר אישי הקובץ הראשי כבר ברשימה; בספר של אוצריא — ה-PDF הראשון בסדר הגרסאות.
          if (naming === 'first') pdfs = g.kind === 'personal' ? [] : pdfs.slice(0, 1);
          pdfs.forEach(function (m) { if (wanted.indexOf(m) < 0) wanted.push(m); });
        }
      }
      wanted.sort(function (a, b) { return g.members.indexOf(a) - g.members.indexOf(b); });
      var memberPaths = new Set(g.members.map(function (m) { return lower(m.path); }));

      var byExt = new Map();
      wanted.forEach(function (m) {
        if (!byExt.has(m.ext)) byExt.set(m.ext, []);
        byExt.get(m.ext).push(m);
      });
      byExt.forEach(function (list, ext) {
        var used = new Set();
        // קובץ שאינו בקבוצה (למשל מוגדר בקובץ גרסאות של המשתמש) שתופס שם תאום.
        for (var k = 0; k < 64; k++) {
          var holder = existing.get(lower(twinName(g.dir, g.base, ext, k)));
          if (holder && !memberPaths.has(lower(holder))) used.add(k);
        }
        // קבצים של המשתמש בשם הספר — נשארים במקומם.
        var fixed = new Set();
        g.members.forEach(function (m) {
          if (m.ext !== ext || !m.own || !m.plain) return;
          var k = twinSpaces(m.path, g.dir, g.base, ext);
          if (k >= 0) used.add(k);
          fixed.add(m);
        });
        var assigned = new Map();
        function free(k) { return !used.has(k) && !Array.from(assigned.values()).some(function (x) { return x === k; }); }
        function smallestFree(from) {
          for (var k = from; k < 1000; k++) if (free(k)) return k;
          return -1;
        }
        // קודם: מי שכבר יש לו שם תאום פנוי נשאר בו. אחר כך: השאר, לפי הסדר, לשם הפנוי הקצר ביותר.
        list.forEach(function (m) {
          if (fixed.has(m)) return;
          var current = twinSpaces(m.path, g.dir, g.base, ext);
          if (current >= 0 && free(current)) assigned.set(m, current);
        });
        list.forEach(function (m) {
          if (fixed.has(m) || assigned.has(m)) return;
          var k = smallestFree(0);
          if (k >= 0) assigned.set(m, k);
        });
        // השם המדויק התפנה (הקובץ שהיה בו נמחק או חזר לשמו): הראשון בסדר שיש לו רווחים עובר אליו.
        if (free(0)) {
          var first = list.filter(function (m) { return assigned.has(m) && assigned.get(m) > 0; })[0];
          if (first) assigned.set(first, 0);
        }
        assigned.forEach(function (k, m) {
          named.add(m.path);
          var to = twinName(g.dir, g.base, ext, k);
          if (to !== m.path) targets[m.path] = to;
        });
        fixed.forEach(function (m) { if (list.indexOf(m) >= 0) named.add(m.path); });
      });

      g.members.forEach(function (m) {
        covered.add(m.path);
        if (!named.has(m.path) && m.identity !== m.path) targets[m.path] = m.identity;
      });
    });

    // קובץ שהתוסף שינה ושכבר אינו חלק מספר ממוזג — חוזר לשמו המקורי.
    Object.keys(journal).forEach(function (p) {
      if (covered.has(p) || !existing.has(lower(p))) return;
      if (journal[p] && journal[p] !== p) targets[p] = journal[p];
    });
    return { targets: targets, named: named };
  }

  /**
   * סדר ביצוע של העברות { from: to } בתיקייה שבה existingPaths. שם שמתפנה
   * משמש את ההעברה הבאה; מעגל (קבצים שמחליפים שמות) נפתח דרך שם זמני.
   * מחזיר { ops: [{from, to}], blocked: [{from, to}], missing: [from] }.
   */
  function planMoves(existingPaths, moves) {
    var taken = new Set();
    (existingPaths || []).forEach(function (p) { taken.add(lower(p)); });
    var pending = [];
    var missing = [];
    Object.keys(moves || {}).forEach(function (from) {
      var to = moves[from];
      if (!to || to === from) return;
      if (!taken.has(lower(from))) missing.push(from);
      // שינוי של אותיות גדולות/קטנות בלבד: ב-Windows זה אותו שם.
      else if (lower(to) !== lower(from)) pending.push({ from: from, to: to });
    });
    pending.sort(function (a, b) { return compareText(a.from, b.from); });
    var ops = [];
    var tempSeq = 0;
    while (pending.length) {
      var progress = false;
      pending = pending.filter(function (item) {
        if (taken.has(lower(item.to))) return true;
        taken.delete(lower(item.from));
        taken.add(lower(item.to));
        ops.push({ from: item.from, to: item.to });
        progress = true;
        return false;
      });
      if (progress) continue;
      // מעגל: קובץ שהשם שהוא צריך תפוס על ידי קובץ אחר שגם הוא מחכה.
      var holders = new Set(pending.map(function (item) { return lower(item.from); }));
      var cycle = pending.filter(function (item) { return holders.has(lower(item.to)); })[0];
      if (!cycle) break;
      var dot = cycle.from.lastIndexOf('.');
      var temp;
      do {
        tempSeq++;
        temp = cycle.from.slice(0, dot) + ' (' + tempSeq + ')' + cycle.from.slice(dot);
      } while (taken.has(lower(temp)) && tempSeq < 1000);
      taken.delete(lower(cycle.from));
      taken.add(lower(temp));
      ops.push({ from: cycle.from, to: temp });
      cycle.from = temp;
    }
    return { ops: ops, blocked: pending, missing: missing };
  }

  /** החזרת השמות המקוריים לפי היומן. */
  function planRestore(existingPaths, journal) {
    return planMoves(existingPaths, journal);
  }

  /** רושם ביומן שינוי שם אחד שבוצע: הקובץ זוכר תמיד את שמו המקורי הראשון. */
  function recordRename(journal, from, to) {
    var original = journal[from] || from;
    delete journal[from];
    if (original !== to) journal[to] = original;
    return journal;
  }

  /**
   * יומן משוחזר לקבצים ששמם שונה בגרסאות קודמות של התוסף, שלא שמרו יומן:
   * קובץ בלי סוגריים ששם הגרסה שלו ידוע ← "שם [גרסה].סיומת";
   * קובץ ששם הגרסה שלו "גרסה אישית" (שם שהתוסף המציא) ← "שם.סיומת".
   */
  function legacyJournal(paths, labels, journal) {
    var out = {};
    var have = journal || {};
    (paths || []).forEach(function (p) {
      if (have[p]) return;
      var parsed = parseBookFileName(basenameOf(p), true);
      if (!parsed || !parsed.base) return;
      var prefix = dirnameOf(p) ? dirnameOf(p) + '/' : '';
      if (!parsed.bracketed) {
        var label = labels && labels[p];
        if (label && !isPlaceholderLabel(label)) {
          out[p] = prefix + fileSafe(parsed.base) + ' [' + fileSafe(normalizeTitle(label)) + '].' + parsed.ext;
        }
      } else if (parsed.labels.length === 1 && isPlaceholderLabel(parsed.label)) {
        out[p] = prefix + fileSafe(parsed.base) + '.' + parsed.ext;
      }
    });
    return out;
  }

  // ---------------------------------------------------------------- קובץ הגרסאות

  function csvField(value) {
    return '"' + String(value == null ? '' : value).replace(/"/g, '""') + '"';
  }

  /**
   * תוכן קובץ הגרסאות. בלי BOM — הוא נוסף בכתיבה.
   * אוצריא קוראת רק את שורות הגרסאות. שורות ההערה (#), שאוצריא מדלגת עליהן,
   * הן גיבוי של זיכרון התוסף: השם המקורי של כל קובץ שהתוסף שינה (journal),
   * ושורה אחת של ההגדרות (settings). בזכותן התקנה מחדש של התוסף — או מחיקה
   * שלו בלי "בטל מיזוג" — לא מאבדת את השמות המקוריים, ותוכנת הסימניות מוצאת
   * קבצים ששמם שונה.
   */
  function buildVersionsCsv(groups, journal, settings) {
    var lines = [
      '# ' + MARKER_TOKEN + ' — הקובץ נוצר על ידי התוסף "מיזוג ספרים" לאוצריא. בזכותו אוצריא מציגה כמה קבצים כגרסאות של ספר אחד.',
      '# אין למחוק או לערוך אותו. כדי לבטל את המיזוג ולהחזיר את שמות הקבצים, לחץ בתוסף "בטל מיזוג".'
    ];
    if (settings) lines.push(SETTINGS_PREFIX + ' ' + JSON.stringify(settings));
    var renamed = Object.keys(journal || {}).filter(function (p) { return journal[p] && journal[p] !== p; }).sort(compareText);
    if (renamed.length) {
      lines.push('# השמות המקוריים של קבצים שהתוסף שינה את שמם:');
      renamed.forEach(function (p) {
        lines.push(JOURNAL_PREFIX + ' ' + csvField(p) + ',' + csvField(journal[p]));
      });
    }
    lines.push(CSV_HEADER.map(csvField).join(','));
    (groups || []).forEach(function (group) {
      group.rows.forEach(function (row) { lines.push(row.map(csvField).join(',')); });
    });
    return lines.join('\r\n') + '\r\n';
  }

  function commentLines(text, prefix) {
    var out = [];
    String(text == null ? '' : text).replace(/^﻿/, '').split(/\r\n|\r|\n/).forEach(function (raw) {
      var line = raw.replace(/^\s+/, '');
      if (line.indexOf(prefix) === 0) out.push(line.slice(prefix.length).replace(/^\s+/, ''));
    });
    return out;
  }

  /** שמות הגרסאות השמורים בשורות הזיכרון הישנות (עד 1.2.0). */
  function parseMemory(text) {
    var result = {};
    commentLines(text, MEMORY_PREFIX).forEach(function (rest) {
      var cells = parseCsvLine(rest);
      var path = cells[0];
      var label = normalizeTitle(cells[1]);
      if (path && label && !isPlaceholderLabel(label)) result[path] = label;
    });
    return result;
  }

  /** השמות המקוריים השמורים בשורות היומן של הקובץ: { נתיב נוכחי: נתיב מקורי }. */
  function parseJournal(text) {
    var result = {};
    commentLines(text, JOURNAL_PREFIX).forEach(function (rest) {
      var cells = parseCsvLineRaw(rest);
      var current = cells[0];
      var original = cells[1];
      if (current && original && current !== original && joinRelative('', current) === current && joinRelative('', original) === original) {
        result[current] = original;
      }
    });
    return result;
  }

  /** שורת הגיבוי של ההגדרות, או null. */
  function parseBackupSettings(text) {
    var found = null;
    commentLines(text, SETTINGS_PREFIX).some(function (rest) {
      try {
        var value = JSON.parse(rest);
        if (value && typeof value === 'object' && !Array.isArray(value)) found = value;
      } catch (e) {
        // שורה פגומה — מתעלמים ממנה.
      }
      return !!found;
    });
    return found;
  }

  /** "גרסה אישית", "גרסה אישית (PDF) 2" — שם שהתוסף המציא, לא שם אמיתי. */
  function isPlaceholderLabel(label) {
    return normalizeTitle(label).indexOf(UNLABELED) === 0;
  }

  /** "עוז והדר (PDF) 2" ← "עוז והדר": מסיר את התוספות של assignDisplayLabels. */
  function baseLabel(displayLabel) {
    return normalizeTitle(displayLabel).replace(/ \([A-Z0-9]{2,5}\)( \d+)?$/, '');
  }

  /**
   * שמות גרסה של קבצים בלי סוגריים, מתוך שורות הגרסאות שהתוסף כתב קודם —
   * לכל השורות, גם של ספרים שיש להם ספר באוצריא.
   */
  function labelsFromRecords(records) {
    var result = {};
    (records || []).forEach(function (rec) {
      var cells = rec.cells || rec;
      var path = cells[1];
      var label = cells[2];
      if (!path || !label || isPlaceholderLabel(label)) return;
      var parsed = parseBookFileName(basenameOf(path), true);
      if (!parsed || parsed.bracketed) return;
      var clean = baseLabel(label);
      if (clean) result[path] = clean;
    });
    return result;
  }

  /** האם התוכן נכתב על ידי התוסף (הסימן בשורה הראשונה שאינה ריקה). */
  function isPluginCsv(text) {
    var lines = String(text == null ? '' : text).replace(/^﻿/, '').split(/\r\n|\r|\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      return line.charAt(0) === '#' && line.indexOf(MARKER_TOKEN) >= 0;
    }
    return false;
  }

  /** מפענח CSV בדיוק כמו UserImportParser._parseCsv באוצריא. */
  function parseCsvRecords(content) {
    var clean = String(content == null ? '' : content).replace('﻿', '');
    var lines = clean.split(/\r\n|\r|\n/);
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    var records = [];
    lines.forEach(function (rawLine, i) {
      if (!rawLine.trim()) return;
      if (rawLine.replace(/^\s+/, '').charAt(0) === '#') return;
      records.push({ lineNumber: i + 1, cells: parseCsvLine(rawLine) });
    });
    return records;
  }

  /** כמו _parseLine באוצריא: כל שדה נחתך (trim) בקצוות. */
  function parseCsvLine(line) {
    return splitCsvLine(line, true);
  }

  /** בלי trim — לשורות היומן, שבהן רווח בסוף שם (שם תאום) הוא חלק מהשם. */
  function parseCsvLineRaw(line) {
    return splitCsvLine(line, false);
  }

  function splitCsvLine(line, trim) {
    var fields = [];
    var buf = '';
    var i = 0;
    var atFieldStart = true;
    var quoted = false;
    function push() {
      fields.push(trim || !quoted ? buf.trim() : buf);
      buf = '';
      quoted = false;
    }
    while (i < line.length) {
      var c = line[i];
      if (atFieldStart && c === '"') {
        quoted = true;
        i++;
        while (i < line.length) {
          if (line[i] === '"') {
            if (i + 1 < line.length && line[i + 1] === '"') {
              buf += '"';
              i += 2;
              continue;
            }
            i++;
            break;
          }
          buf += line[i];
          i++;
        }
        while (i < line.length && line[i] !== ',') i++;
        atFieldStart = false;
        continue;
      }
      if (c === ',') {
        push();
        atFieldStart = true;
        i++;
        continue;
      }
      buf += c;
      atFieldStart = false;
      i++;
    }
    push();
    return fields;
  }

  function headerIndex(cells, names) {
    for (var i = 0; i < cells.length; i++) {
      if (names.indexOf(cells[i].trim()) >= 0) return i;
    }
    return -1;
  }

  /** מחבר נתיב יחסי לתיקייה. null כשהתוצאה יוצאת משורש התיקייה. */
  function joinRelative(dir, relative) {
    var parts = dir ? dir.split('/') : [];
    var segments = String(relative).replace(/\\/g, '/').split('/');
    for (var i = 0; i < segments.length; i++) {
      var s = segments[i];
      if (!s || s === '.') continue;
      if (s === '..') {
        if (!parts.length) return null;
        parts.pop();
        continue;
      }
      parts.push(s);
    }
    return parts.join('/');
  }

  /**
   * הקבצים שקובץ גרסאות של המשתמש (שלא נכתב על ידי התוסף) כבר מגדיר — גרסאות
   * וספרים ראשיים אישיים. התוסף לא נוגע בהם, כדי לא לסתור את מה שהמשתמש קבע.
   */
  function declaredPathsInUserCsv(csvRelativePath, content) {
    var result = new Set();
    var records = parseCsvRecords(content);
    if (!records.length) return result;
    var header = records[0].cells;
    var primaryCol = headerIndex(header, ['ראשי', 'ספר_ראשי']);
    var versionCol = headerIndex(header, ['גרסה', 'ספר_גרסה']);
    var sourceCol = headerIndex(header, ['מקור_ראשי']);
    if (primaryCol < 0 || versionCol < 0) return result;
    var dir = dirnameOf(csvRelativePath);
    records.slice(1).forEach(function (record) {
      var cells = record.cells;
      var primary = cells[primaryCol] || '';
      var version = cells[versionCol] || '';
      var source = sourceCol >= 0 ? (cells[sourceCol] || '').trim().toLowerCase() : '';
      var userPrimary = source === '' || source === 'אישי' || source === 'user';
      if (version) {
        var v = joinRelative(dir, version);
        if (v) result.add(v);
      }
      if (primary && userPrimary) {
        var p = joinRelative(dir, primary);
        if (p) result.add(p);
      }
    });
    return result;
  }

  // ---------------------------------------------------------------- עמוד הבית של אוצריא

  /**
   * תיקיות בעמוד הבית של אוצריא שכל הספרים בהן אישיים — כלומר תיקיות שהספרים
   * האישיים הוסיפו לספרייה. לכל אחת: הספרים שיושבים בה ישירות ותתי-התיקיות.
   */
  // ---------------------------------------------------------------- קבצים בתיקייה הראשית

  /** הכותרת שהתיקייה הנפרדת מקבלת בעמוד הבית של אוצריא. */
  var PERSONAL_ROOT_TITLE = 'ספרים אישיים';

  /**
   * שם שאוצריא מדלגת עליו בסריקת הספרים (isHiddenOrSystem): מתחיל בנקודה,
   * ב-$ או ב-~$. רשימת התיקייה שהתוסף מקבל כבר מסתירה שמות שמתחילים בנקודה.
   */
  function isSkippedName(name) {
    var n = String(name || '');
    return n.charAt(0) === '.' || n.charAt(0) === '$' || n.indexOf('~$') === 0;
  }

  /** האם אחד החלקים בנתיב הוא שם שאוצריא מדלגת עליו. */
  function isSkippedPath(path) {
    return String(path || '').split('/').some(isSkippedName);
  }

  /** השם שמסתיר קובץ מאוצריא: נקודה בתחילת שם הקובץ, באותה תיקייה. */
  function hiddenNameFor(path) {
    var slash = path.lastIndexOf('/');
    return path.slice(0, slash + 1) + '.' + path.slice(slash + 1);
  }

  /** כותרות הספרים שיושבים ישר בתיקייה "ספרים אישיים" שבעמוד הבית (ולא בתת-תיקייה שלה). */
  function personalRootBookTitles(tree) {
    var root = (tree && tree.categories || []).filter(function (c) { return c && c.title === PERSONAL_ROOT_TITLE; })[0];
    var titles = new Set();
    (root && root.books || []).forEach(function (b) {
      if (b && b.source === 'user' && b.title != null) titles.add(String(b.title));
    });
    return titles;
  }

  /**
   * קבצים שיושבים ישר בתיקייה הראשית, כשאוצריא מציגה אותם בתיקייה "ספרים
   * אישיים" בעמוד הבית — כלומר התיקייה ממוזגת לעץ הספרייה, ולפחות אחד מהם
   * מופיע שם (ההתאמה לפי הכותרת שאוצריא נותנת לקובץ: שם בלי סיומת, בלי trim).
   * אז כל קובצי הספרים שבשורש נכללים, גם גרסאות מוסתרות של ספר שבשורש.
   * תיקייה שלא ממוזגת (הקבצים תחת "ספרים אישיים/<שם התיקייה>") לא נוגעת.
   */
  function strayRootFiles(files, rootTitles) {
    if (!rootTitles || !rootTitles.size) return [];
    var root = (files || []).map(function (f) { return f.path; }).filter(function (path) {
      if (path.indexOf('/') >= 0 || isSkippedName(path)) return false;
      var dot = path.lastIndexOf('.');
      return dot > 0 && BOOK_EXTENSIONS.indexOf(path.slice(dot + 1).toLowerCase()) >= 0;
    });
    var shown = root.some(function (path) { return rootTitles.has(path.slice(0, path.lastIndexOf('.'))); });
    return shown ? root.sort(compareText) : [];
  }

  function personalHomeFolders(tree) {
    var out = [];
    (tree && tree.categories || []).forEach(function (cat) {
      var stats = { user: 0, other: 0 };
      (function count(node) {
        (node.books || []).forEach(function (b) {
          if (b && b.source === 'user') stats.user++;
          else stats.other++;
        });
        (node.categories || []).forEach(count);
      })(cat);
      if (!stats.user || stats.other) return;
      out.push({
        title: cat.title,
        books: (cat.books || []).filter(function (b) { return b && b.source === 'user'; }).map(function (b) { return b.title || b.bookId; }),
        folders: (cat.categories || []).filter(function (c) {
          var has = false;
          (function any(node) {
            if (has) return;
            if ((node.books || []).length) has = true;
            (node.categories || []).forEach(any);
          })(c);
          return has;
        }).map(function (c) { return c.title; }),
        count: stats.user
      });
    });
    return out;
  }

  return {
    BOOK_EXTENSIONS: BOOK_EXTENSIONS,
    VERSIONS_FILE_NAMES: VERSIONS_FILE_NAMES,
    MARKER_TOKEN: MARKER_TOKEN,
    UNLABELED: UNLABELED,
    CSV_HEADER: CSV_HEADER,
    MEMORY_PREFIX: MEMORY_PREFIX,
    JOURNAL_PREFIX: JOURNAL_PREFIX,
    SETTINGS_PREFIX: SETTINGS_PREFIX,
    normalizeTitle: normalizeTitle,
    companionKey: companionKey,
    categorySegments: categorySegments,
    endsWithSegments: endsWithSegments,
    dirnameOf: dirnameOf,
    basenameOf: basenameOf,
    parseBookFileName: parseBookFileName,
    BRACKET_KINDS: BRACKET_KINDS,
    normalizeBrackets: normalizeBrackets,
    setLabelBrackets: setLabelBrackets,
    getLabelBrackets: getLabelBrackets,
    stripLabels: stripLabels,
    hebrewNumber: hebrewNumber,
    splitPart: splitPart,
    splitLabelPart: splitLabelPart,
    isVersionsFileName: isVersionsFileName,
    slugFromBookUid: slugFromBookUid,
    buildCatalogIndex: buildCatalogIndex,
    buildCompanionIndex: buildCompanionIndex,
    hasCompanionText: hasCompanionText,
    findCatalogPrimary: findCatalogPrimary,
    planFolder: planFolder,
    DEFAULT_ORDER_TEXT: DEFAULT_ORDER_TEXT,
    parseOrder: parseOrder,
    rankOf: rankOf,
    twinName: twinName,
    twinSpaces: twinSpaces,
    planNames: planNames,
    NAMINGS: NAMINGS,
    planMoves: planMoves,
    planRestore: planRestore,
    recordRename: recordRename,
    legacyJournal: legacyJournal,
    parseJournal: parseJournal,
    parseBackupSettings: parseBackupSettings,
    fileSafe: fileSafe,
    buildVersionsCsv: buildVersionsCsv,
    parseMemory: parseMemory,
    labelsFromRecords: labelsFromRecords,
    isPlaceholderLabel: isPlaceholderLabel,
    baseLabel: baseLabel,
    isPluginCsv: isPluginCsv,
    parseCsvRecords: parseCsvRecords,
    parseCsvLine: parseCsvLine,
    joinRelative: joinRelative,
    declaredPathsInUserCsv: declaredPathsInUserCsv,
    personalHomeFolders: personalHomeFolders,
    PERSONAL_ROOT_TITLE: PERSONAL_ROOT_TITLE,
    isSkippedName: isSkippedName,
    isSkippedPath: isSkippedPath,
    hiddenNameFor: hiddenNameFor,
    personalRootBookTitles: personalRootBookTitles,
    strayRootFiles: strayRootFiles,
    compareText: compareText
  };
});
