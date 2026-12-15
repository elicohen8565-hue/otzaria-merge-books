/*
 * מיזוג ספרים 2.0 — הממשק והחיבור לאוצריא.
 *
 * לחיצה אחת על "מיזוג": התוסף סורק את התיקייה, מחליט אילו קבצים הם מהדורות
 * של אותו ספר (merge-core.js), בונה את קובץ המיזוג (catalog.js) ושומר אותו
 * בתיקייה בשם "מיזוג ספרים.db". שמות הקבצים לא משתנים לעולם.
 * את ההגדרות של אוצריא תוסף לא יכול לשנות; לכן בפעם הראשונה התוסף בודק מה
 * חסר (צירוף הקובץ, מיזוג לעץ, הסרת התיקייה מהספרים האישיים) ומראה בדיוק
 * מה ללחוץ.
 */
(function () {
  'use strict';

  var Core = window.MergeCore;
  var Catalog = window.MergeCatalog;
  var Sqlite = window.SqliteWriter;

  // ההגדרות והבחירות נשמרות באותם מפתחות כמו בגרסאות 1.x, ולכן עוברות בעדכון.
  var STORAGE_FOLDERS = 'folders';
  var STORAGE_ORDER = 'order';
  var STORAGE_CHOSEN = 'chosen';
  var STORAGE_WELCOMED = 'welcomed';
  var STORAGE_SPACES = 'spaces';
  var STORAGE_MODE = 'mode';
  var STORAGE_SCHEMA = 'schema';
  var STORAGE_BRACKETS = 'brackets';
  // הזיכרון של גרסאות 1.x: השמות המקוריים של קבצים שהתוסף שינה. נקרא רק כדי
  // להחזיר את השמות, ונמחק אחרי שהם חזרו.
  var STORAGE_JOURNAL = 'journal';
  var STORAGE_PENDING = 'pending';
  var STORAGE_LABELS = 'labels';
  // שמות המחברים שנקראו מסוף קובצי ה-PDF, לפי תיקייה: נתיב → "גודל|תאריך|מחבר"
  var STORAGE_AUTHORS = 'authors';
  var SCHEMA = 3;

  var MAX_GROUPS_SHOWN = 300;
  var MAX_SCAN_DIRS = 20000;
  var MAX_SCAN_DEPTH = 40;
  var LIST_EXTENSIONS = Core.BOOK_EXTENSIONS.concat(['csv', Catalog.FILE_EXTENSION]);
  // ניסיונות חוזרים כשאוצריא מחזיקה את קובץ המיזוג פתוח (שניות עד הניסיון הבא).
  var RETRY_DELAYS = [2, 4, 8, 15, 30];

  var SETTINGS_PATH = 'מסך "כלים", בתפריט של "מיזוג ספרים" ← "ניהול הרשאות"';

  var PERMISSIONS = {
    read: 'fs.user_files.read',
    write: 'fs.user_files.write',
    tree: 'library.books.read',
    refresh: 'library.refresh',
    navigate: 'navigation.write'
  };

  var state = {
    folders: [],
    granted: null,
    busy: false,
    orderText: Core.DEFAULT_ORDER_TEXT,
    // אילו סוגריים מסמנים מהדורה בשם הקובץ.
    brackets: ['['],
    stored: { order: false },
    // לכל תיקייה: { מפתח ספר: נתיב המהדורה שהמשתמש בחר כראשונה }.
    chosen: {},
    // לכל תיקייה: { נתיב: מספר הרווחים בסוף הכותרת } — כדי שכותרות לא יזוזו.
    spaces: {},
    // לכל תיקייה: 'merged' או 'plain' (אחרי "בטל מיזוג").
    mode: {},
    journal: {},
    pending: {},
    labels: {},
    // לכל תיקייה: האם יש בה קובץ מיזוג.
    catalogs: {},
    // מה שמוצג עכשיו ברשימה: { results, afterMerge }.
    shown: null,
    // הבדיקה האחרונה של ההגדרות באוצריא.
    setup: null,
    version: ''
  };

  var el = {};

  // ---------------------------------------------------------------- אתחול

  if (!window.Otzaria) {
    document.addEventListener('DOMContentLoaded', function () {
      var notice = document.getElementById('permNotice');
      notice.textContent = 'התוסף פועל רק מתוך אוצריא.';
      notice.hidden = false;
    });
    return;
  }

  // ההרשמה לאירועים נעשית מיד, לפני שאוצריא שולחת אותם.
  Otzaria.on('plugin.boot', function (payload) {
    applyTheme(payload && payload.theme);
    state.granted = payload && Array.isArray(payload.permissions) ? new Set(payload.permissions) : null;
    state.version = (payload && payload.plugin && payload.plugin.version) || '';
    start();
  });
  Otzaria.on('theme.changed', function (theme) {
    applyTheme(theme);
  });
  Otzaria.on('plugin.resumed', function () {
    refreshPermissions();
  });

  function start() {
    el.permNotice = byId('permNotice');
    el.folderList = byId('folderList');
    el.folderEmpty = byId('folderEmpty');
    el.addFolderBtn = byId('addFolderBtn');
    el.mergeBtn = byId('mergeBtn');
    el.previewBtn = byId('previewBtn');
    el.undoBtn = byId('undoBtn');
    el.undoNote = byId('undoNote');
    el.status = byId('status');
    el.statusTitle = byId('statusTitle');
    el.statusText = byId('statusText');
    el.result = byId('result');
    el.setup = byId('setup');
    el.preview = byId('preview');
    el.orderInput = byId('orderInput');
    el.orderNote = byId('orderNote');
    el.bracketOptions = byId('bracketOptions');
    el.bracketsNote = byId('bracketsNote');

    el.addFolderBtn.addEventListener('click', function () { guarded(addFolder); });
    el.mergeBtn.addEventListener('click', function () { guarded(function () { return runMerge('merged'); }); });
    el.previewBtn.addEventListener('click', function () { guarded(runPreview); });
    el.undoBtn.addEventListener('click', function () { guarded(runUndo); });
    el.bracketOptions.addEventListener('change', function (e) { guarded(function () { return saveBrackets(e.target); }); });
    byId('orderSaveBtn').addEventListener('click', function () { guarded(function () { return saveOrder(false); }); });
    byId('orderResetBtn').addEventListener('click', function () { guarded(function () { return saveOrder(true); }); });

    var version = byId('versionLine');
    if (version && state.version) version.textContent = 'מיזוג ספרים · גרסה ' + state.version;

    loadState().then(function () {
      renderFolders();
      updatePermissionNotice();
      updateButtons();
      return detectCatalogs();
    }).catch(function (error) {
      showResult('error', 'טעינת התוסף נכשלה', [describeError(error)]);
    }).then(function () {
      document.body.classList.add('is-ready');
      return maybeFirstRun();
    });
  }

  // ---------------------------------------------------------------- ערכת נושא

  function applyTheme(theme) {
    if (!theme || !theme.colorScheme) return;
    var cs = theme.colorScheme;
    var root = document.documentElement;
    var set = function (name, value) {
      if (typeof value === 'string' && value) root.style.setProperty(name, value);
    };
    set('--color-primary', cs.primary);
    set('--color-on-primary', cs.onPrimary);
    set('--color-primary-container', cs.primaryContainer);
    set('--color-on-primary-container', cs.onPrimaryContainer);
    set('--color-secondary', cs.secondary);
    set('--color-on-secondary', cs.onSecondary);
    set('--color-secondary-container', cs.secondaryContainer);
    set('--color-on-secondary-container', cs.onSecondaryContainer);
    set('--color-surface', cs.surface);
    set('--color-on-surface', cs.onSurface);
    set('--color-on-surface-variant', cs.onSurfaceVariant);
    set('--color-surface-container-low', cs.surfaceContainerLow || cs.surfaceContainer);
    set('--color-surface-container', cs.surfaceContainer);
    set('--color-surface-container-high', cs.surfaceContainerHigh);
    set('--color-surface-container-highest', cs.surfaceContainerHighest);
    set('--color-error', cs.error);
    set('--color-on-error', cs.onError);
    set('--color-error-container', cs.errorContainer);
    set('--color-on-error-container', cs.onErrorContainer);
    set('--color-outline', cs.outline);
    set('--color-outline-variant', cs.outlineVariant || cs.outline);
    set('--color-primary-subtle', withAlpha(cs.primary, 0.1));
    set('--color-primary-strong', withAlpha(cs.primary, 0.18));
    set('--color-secondary-subtle', withAlpha(cs.secondary, 0.1));
    set('--color-error-subtle', withAlpha(cs.error, 0.09));
    set('--color-scrim-overlay', withAlpha(cs.scrim || '#000000', 0.32));

    // רקע הטאב, הכרטיסים והפס — מ-0.9.99. במארח ישן נשארים ערכי ה-CSS.
    if (theme.surfaces) {
      set('--surface-panel', theme.surfaces.panel);
      set('--surface-card', theme.surfaces.card);
      set('--surface-top-bar', theme.surfaces.topBar);
    } else {
      set('--surface-panel', cs.surfaceContainerLow || cs.surface);
      set('--surface-card', cs.surface);
      set('--surface-top-bar', cs.surfaceContainerHigh);
    }

    var t = theme.typography;
    if (t) {
      if (t.uiFontFamily) root.style.setProperty('--font-ui', "'" + t.uiFontFamily + "', system-ui, sans-serif");
      if (t.fontFamily) root.style.setProperty('--font-main', "'" + t.fontFamily + "', 'David', serif");
    }
    if (theme.radius != null) root.style.setProperty('--radius', theme.radius + 'px');
    if (theme.density && theme.density.topBarHeight) {
      root.style.setProperty('--top-bar-height', theme.density.topBarHeight + 'px');
    }
    document.body.classList.toggle('dark-mode', theme.mode === 'dark');
  }

  function withAlpha(hex, alpha) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return null;
    var n = parseInt(m[1], 16);
    return 'rgba(' + ((n >> 16) & 255) + ', ' + ((n >> 8) & 255) + ', ' + (n & 255) + ', ' + alpha + ')';
  }

  // ---------------------------------------------------------------- קריאות לאוצריא

  function HostError(error) {
    this.code = (error && error.code) || 'error.internal';
    this.message = (error && error.message) || '';
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  /** מריץ קריאה לאוצריא ומחזיר את data, או זורק HostError. */
  async function rpc(invoke) {
    for (var attempt = 0; attempt < 10; attempt++) {
      var response;
      try {
        response = await invoke();
      } catch (e) {
        response = { success: false, error: { code: 'error.internal', message: String((e && e.message) || e) } };
      }
      if (response && response.success) return response.data;
      var error = (response && response.error) || {};
      if (error.code === 'error.rate_limited') {
        await sleep(120 * (attempt + 1));
        continue;
      }
      throw new HostError(error);
    }
    throw new HostError({ code: 'error.rate_limited' });
  }

  // כל קריאות ה-API של התוסף, כל אחת בשם מפורש — כך הבודק של אוצריא רואה
  // בדיוק באילו שיטות התוסף משתמש, ובודק את ההרשאות ואת גרסת המינימום שלהן.
  var API = {
    'app.getGrantedPermissions': function (a) { return Otzaria.call('app.getGrantedPermissions', a); },
    'storage.get': function (a) { return Otzaria.call('storage.get', a); },
    'storage.set': function (a) { return Otzaria.call('storage.set', a); },
    'library.getTree': function (a) { return Otzaria.call('library.getTree', a); },
    'library.refreshUserBooks': function (a) { return Otzaria.call('library.refreshUserBooks', a); },
    'navigation.goTo': function (a) { return Otzaria.call('navigation.goTo', a); },
    'fs.pickUserFolder': function (a) { return Otzaria.call('fs.pickUserFolder', a); },
    'fs.revokeFolder': function (a) { return Otzaria.call('fs.revokeFolder', a); },
    'fs.listUserFolder': function (a) { return Otzaria.call('fs.listUserFolder', a); },
    'fs.readTextFile': function (a) { return Otzaria.call('fs.readTextFile', a); },
    'fs.openFolderFile': function (a) { return Otzaria.call('fs.openFolderFile', a); },
    'fs.revokeFile': function (a) { return Otzaria.call('fs.revokeFile', a); },
    'fs.beginBinaryWrite': function (a) { return Otzaria.call('fs.beginBinaryWrite', a); },
    'fs.commitUserFileWrite': function (a) { return Otzaria.call('fs.commitUserFileWrite', a); },
    'fs.moveEntry': function (a) { return Otzaria.call('fs.moveEntry', a); },
    'fs.deleteFile': function (a) { return Otzaria.call('fs.deleteFile', a); }
  };

  function call(method, args) {
    var invoke = API[method];
    if (!invoke) return Promise.reject(new HostError({ code: 'error.unknown_method', message: method }));
    return rpc(function () { return invoke(args); });
  }

  // אוצריא מגבילה פרצי קריאות (50 בבת אחת, 100 בשנייה). סריקה של תיקייה
  // גדולה שולחת מאות קריאות, ולכן הן מפוזרות מעט בזמן.
  var lastCallAt = 0;
  async function pace() {
    var wait = lastCallAt + 12 - Date.now();
    if (wait > 0) await sleep(wait);
    lastCallAt = Date.now();
  }

  function hasPermission(name) {
    return !state.granted || state.granted.has(name);
  }

  async function refreshPermissions() {
    try {
      var data = await call('app.getGrantedPermissions');
      if (data && Array.isArray(data.permissions)) state.granted = new Set(data.permissions);
    } catch (e) {
      // אם הבדיקה נכשלת נשארים עם הרשימה הקודמת.
    }
    if (el.permNotice) {
      updatePermissionNotice();
      updateButtons();
    }
  }

  function describeError(error) {
    var code = (error && error.code) || '';
    var message = (error && error.message) || '';
    if (code === 'permission_denied' || code === 'error.permission_denied') {
      return 'חסרה הרשאה לתוסף. אפשר להפעיל אותה ב' + SETTINGS_PATH + '.';
    }
    if (code === 'error.forbidden') {
      return 'אוצריא לא מאפשרת לתוסף לגשת לתיקייה הזו. אסור לתוספים לגשת לתיקיות של אוצריא עצמה, לשורש של כונן, לתיקיית הבית או לתיקיית רשת.';
    }
    if (code === 'error.not_found') {
      if (/unknown folder token/i.test(message)) return 'הגישה לתיקייה בוטלה. הסר אותה מהרשימה והוסף אותה שוב.';
      if (/no longer exists/i.test(message)) return 'התיקייה לא נמצאה. ייתכן שהכונן שלה מנותק.';
      return 'הקובץ או התיקייה לא נמצאו.';
    }
    if (code === 'error.timeout') return 'הפעולה לקחה יותר מדי זמן. נסה שוב.';
    if (code === 'error.rate_limited') return 'יותר מדי פעולות בבת אחת. נסה שוב בעוד רגע.';
    if (code === 'error.unknown_method') return 'גרסת אוצריא שלך ישנה מדי לתוסף הזה. עדכן את אוצריא.';
    return 'אירעה שגיאה' + (message ? ': ' + message : '.');
  }

  // ---------------------------------------------------------------- אחסון

  function plainObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  }

  async function loadState() {
    var saved = await call('storage.get', { key: STORAGE_FOLDERS });
    state.folders = Array.isArray(saved)
      ? saved.filter(function (f) { return f && typeof f.folderToken === 'string'; })
      : [];
    state.chosen = plainObject(await call('storage.get', { key: STORAGE_CHOSEN }));
    state.spaces = plainObject(await call('storage.get', { key: STORAGE_SPACES }));
    state.mode = plainObject(await call('storage.get', { key: STORAGE_MODE }));
    state.journal = plainObject(await call('storage.get', { key: STORAGE_JOURNAL }));
    state.pending = plainObject(await call('storage.get', { key: STORAGE_PENDING }));
    state.labels = plainObject(await call('storage.get', { key: STORAGE_LABELS }));
    var order = await call('storage.get', { key: STORAGE_ORDER });
    state.stored.order = typeof order === 'string';
    if (typeof order === 'string' && Core.parseOrder(order).length) state.orderText = order;
    el.orderInput.value = state.orderText;
    state.brackets = Core.normalizeBrackets(await call('storage.get', { key: STORAGE_BRACKETS }));
    renderBrackets();
    var schema = await call('storage.get', { key: STORAGE_SCHEMA });
    if (schema !== SCHEMA) await call('storage.set', { key: STORAGE_SCHEMA, value: SCHEMA });
  }

  function saveFolders() {
    return call('storage.set', { key: STORAGE_FOLDERS, value: state.folders });
  }

  function saveChosen() {
    return call('storage.set', { key: STORAGE_CHOSEN, value: state.chosen });
  }

  async function saveCatalogMemory() {
    await call('storage.set', { key: STORAGE_SPACES, value: state.spaces });
    await call('storage.set', { key: STORAGE_MODE, value: state.mode });
  }

  /** מוחק את הזיכרון של 1.x לתיקייה, אחרי שהשמות המקוריים חזרו. */
  async function forgetOldMemory(token) {
    var changed = false;
    [state.journal, state.pending, state.labels].forEach(function (map) {
      if (map[token] !== undefined) {
        delete map[token];
        changed = true;
      }
    });
    if (!changed) return;
    await call('storage.set', { key: STORAGE_JOURNAL, value: state.journal });
    await call('storage.set', { key: STORAGE_PENDING, value: state.pending });
    await call('storage.set', { key: STORAGE_LABELS, value: state.labels });
  }

  /** שומר את סדר הקדימות של ההוצאות. הוא נכנס לתוקף במיזוג הבא. */
  async function saveOrder(reset) {
    var text = reset ? Core.DEFAULT_ORDER_TEXT : String(el.orderInput.value || '');
    var parsed = Core.parseOrder(text);
    if (!parsed.length) {
      el.orderNote.textContent = 'הרשימה ריקה. כתוב לפחות הוצאה אחת, או לחץ "שחזר ברירת מחדל".';
      return;
    }
    state.orderText = text.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean).join('\n');
    el.orderInput.value = state.orderText;
    await call('storage.set', { key: STORAGE_ORDER, value: state.orderText });
    state.stored.order = true;
    el.orderNote.textContent = 'הסדר נשמר: ' + parsed.map(function (o) { return o.name; }).join(' ← ') + ' ← כל השאר. הוא ייכנס לתוקף בלחיצה הבאה על "מיזוג".';
    if (state.shown) rebuildShown();
  }

  function renderBrackets() {
    Array.prototype.forEach.call(el.bracketOptions.querySelectorAll('input'), function (input) {
      input.checked = state.brackets.indexOf(input.value) >= 0;
    });
  }

  /** שומר את סוגי הסוגריים של שם המהדורה. נכנס לתוקף במיזוג הבא. */
  async function saveBrackets(changed) {
    var chosen = Array.prototype.filter.call(el.bracketOptions.querySelectorAll('input'), function (i) { return i.checked; })
      .map(function (i) { return i.value; });
    if (!chosen.length) {
      if (changed) changed.checked = true;
      el.bracketsNote.textContent = 'צריך לבחור לפחות סוג אחד של סוגריים.';
      return;
    }
    state.brackets = Core.normalizeBrackets(chosen);
    await call('storage.set', { key: STORAGE_BRACKETS, value: state.brackets });
    var note = state.folders.some(function (f) { return state.catalogs[f.folderToken]; })
      ? 'נשמר. כדי שאוצריא יתעדכן, לחץ "מיזוג".'
      : 'נשמר.';
    // סוגריים עגולים משמשים הרבה פעמים גם לדברים אחרים, כמו "(מהדורה חדשה)" או "(טור - חושן משפט)".
    if (state.brackets.indexOf('(') >= 0 && !state.shown) note += ' כדאי ללחוץ "הצג מה מתמזג" ולבדוק שהכול נכון.';
    el.bracketsNote.textContent = note;
    if (state.shown) rebuildShown();
  }

  /** ההגדרות מהגיבוי שבקובץ הגרסאות של 1.x, כשהן לא שמורות באחסון. */
  async function adoptBackup(token, backup) {
    if (!backup) return;
    if (!state.stored.order && typeof backup.order === 'string' && Core.parseOrder(backup.order).length) {
      state.orderText = backup.order;
      el.orderInput.value = state.orderText;
      await call('storage.set', { key: STORAGE_ORDER, value: state.orderText });
      state.stored.order = true;
    }
    if (state.chosen[token] === undefined && backup.chosen && typeof backup.chosen === 'object' && !Array.isArray(backup.chosen)) {
      var chosen = {};
      Object.keys(backup.chosen).forEach(function (key) {
        if (typeof backup.chosen[key] === 'string') chosen[key] = backup.chosen[key];
      });
      state.chosen[token] = chosen;
      await saveChosen();
    }
  }

  // ---------------------------------------------------------------- תיקיות

  /** בפתיחה הראשונה אחרי ההתקנה: מציע לבחור תיקייה ומראה מה יתמזג. */
  async function maybeFirstRun() {
    if (state.folders.length || !hasPermission(PERMISSIONS.read)) return;
    var welcomed = false;
    try {
      welcomed = await call('storage.get', { key: STORAGE_WELCOMED });
    } catch (e) {
      return;
    }
    if (welcomed) return;
    await guarded(async function () {
      await call('storage.set', { key: STORAGE_WELCOMED, value: true });
      var go = await confirmDialog({
        title: 'ברוכים הבאים למיזוג ספרים',
        lines: [
          'התוסף מאחד כמה מהדורות של אותו ספר לספר אחד באוצריא, עם רשימת מהדורות — בלי לשנות אף שם של קובץ.',
          'צריך לבחור פעם אחת את התיקייה של הספרים שלך. אחר כך תראה מה מתמזג, ולחיצה על "מיזוג" עושה את השאר.'
        ],
        okText: 'בחר תיקייה',
        cancelText: 'לא עכשיו'
      });
      if (!go) return;
      var before = state.folders.length;
      await addFolder();
      if (state.folders.length > before) await runPreview();
    });
  }

  async function addFolder() {
    var picked = await call('fs.pickUserFolder', { title: 'בחר את התיקייה של הספרים' });
    if (!picked || picked.cancelled) return;
    var exists = state.folders.some(function (f) { return f.folderToken === picked.folderToken; });
    // תיקייה בתוך תיקייה שברשימה (או להפך) הייתה מקבלת שני קובצי מיזוג על אותם קבצים.
    var overlap = exists ? null : state.folders.filter(function (f) {
      return isInsidePath(picked.path, f.path) || isInsidePath(f.path, picked.path);
    })[0];
    if (overlap) {
      clearOutput();
      showResult('error', 'התיקייה לא נוספה', [isInsidePath(picked.path, overlap.path)
        ? 'התיקייה ' + q(picked.name) + ' נמצאת בתוך ' + q(overlap.name) + ', שכבר ברשימה. אין צורך להוסיף אותה: התוסף בודק גם את כל התיקיות שבתוך ' + q(overlap.name) + '.'
        : 'התיקייה ' + q(picked.name) + ' מכילה את ' + q(overlap.name) + ', שכבר ברשימה. כדי לעבוד עם התיקייה הגדולה, הסר קודם את ' + q(overlap.name) + ' מהרשימה.']);
      try {
        await call('fs.revokeFolder', { folderToken: picked.folderToken });
      } catch (e) {
        // לא קריטי: הגישה לתיקייה פשוט תישאר רשומה בהגדרות התוסף.
      }
      return;
    }
    if (!exists) {
      state.folders.push({ folderToken: picked.folderToken, name: picked.name, path: picked.path });
      await saveFolders();
    }
    renderFolders();
    clearOutput();
    updateButtons();
    await detectCatalogs();
  }

  async function removeFolder(folder) {
    var token = folder.folderToken;
    var lines = ['התיקייה ' + q(folder.name) + ' תוסר מהרשימה של התוסף. הקבצים עצמם לא יימחקו ולא ישתנו.'];
    if (state.catalogs[token]) {
      lines.push('קובץ המיזוג שבתיקייה נשאר, ואוצריא ממשיכה להשתמש בו. כדי להפסיק לגמרי, הסר אותו בהגדרות של אוצריא (הגדרות ← ספרייה ← מסדי ספרים אישיים ← ⋮ ← "הסר מסד").');
    }
    var ok = await confirmDialog({ title: 'הסרת תיקייה', lines: lines, okText: 'הסר' });
    if (!ok) return;
    state.folders = state.folders.filter(function (f) { return f.folderToken !== token; });
    delete state.catalogs[token];
    delete state.chosen[token];
    delete state.spaces[token];
    delete state.mode[token];
    await saveFolders();
    await saveChosen();
    await saveCatalogMemory();
    try {
      await call('fs.revokeFolder', { folderToken: token });
    } catch (e) {
      // ההרשאה תוסר ממילא כשהמשתמש ינקה אותה בהגדרות.
    }
    renderFolders();
    clearOutput();
    updateButtons();
  }

  function renderFolders() {
    el.folderList.textContent = '';
    state.folders.forEach(function (folder) {
      var li = node('li', 'folder-item');
      li.appendChild(svgIcon('folder', 'folder-icon'));
      var text = node('div', 'folder-text');
      text.appendChild(node('span', 'folder-name', folder.name));
      var path = node('span', 'folder-path selectable');
      path.appendChild(pathNode(folder.path || ''));
      path.title = folder.path || '';
      text.appendChild(path);
      li.appendChild(text);
      var merged = state.catalogs[folder.folderToken] && state.mode[folder.folderToken] !== 'plain';
      var badge = node('span', 'folder-badge', 'ממוזגת');
      badge.hidden = !merged;
      li.appendChild(badge);
      var remove = node('button', 'icon-btn');
      remove.type = 'button';
      remove.title = 'הסר מהרשימה';
      remove.setAttribute('aria-label', 'הסר את ' + folder.name + ' מהרשימה');
      remove.appendChild(svgIcon('close'));
      remove.addEventListener('click', function () { guarded(function () { return removeFolder(folder); }); });
      li.appendChild(remove);
      el.folderList.appendChild(li);
    });
    el.folderEmpty.hidden = state.folders.length > 0;
  }

  /** לכל תיקייה: האם יש בשורש שלה קובץ מיזוג. */
  async function detectCatalogs() {
    if (!hasPermission(PERMISSIONS.read)) return;
    for (var i = 0; i < state.folders.length; i++) {
      var folder = state.folders[i];
      try {
        var listing = await call('fs.listUserFolder', { folderToken: folder.folderToken, path: '', extensions: [Catalog.FILE_EXTENSION] });
        state.catalogs[folder.folderToken] = (listing.entries || []).some(isCatalogEntry);
      } catch (e) {
        // תיקייה לא נגישה (כונן מנותק): המצב יתברר בסריקה.
      }
    }
    renderFolders();
    updateButtons();
  }

  function isCatalogEntry(entry) {
    return entry && entry.type === 'file' && String(entry.path || entry.name).toLowerCase() === Catalog.FILE_NAME.toLowerCase();
  }

  // ---------------------------------------------------------------- סריקה

  /** כל הקבצים בתיקייה, רמה אחר רמה. */
  async function listFolderTree(folder, onProgress) {
    var files = [];
    var csvFiles = [];
    var catalogFile = null;
    var truncated = [];
    var queue = [{ path: '', depth: 0 }];
    var dirs = 0;
    while (queue.length) {
      var current = queue.shift();
      if (dirs >= MAX_SCAN_DIRS) {
        truncated.push(current.path);
        continue;
      }
      await pace();
      var listing = await call('fs.listUserFolder', {
        folderToken: folder.folderToken,
        path: current.path,
        extensions: LIST_EXTENSIONS
      });
      dirs++;
      if (listing.truncated) truncated.push(current.path);
      (listing.entries || []).forEach(function (entry) {
        // אוצריא לא סורקת שם שמתחיל בנקודה, ב-$ או ב-~$ — גם התוסף לא.
        if (Core.isSkippedName(entry.name)) return;
        if (entry.type === 'dir') {
          if (current.depth + 1 <= MAX_SCAN_DEPTH) queue.push({ path: entry.path, depth: current.depth + 1 });
        } else if (entry.type === 'file') {
          var ext = String(entry.name).slice(String(entry.name).lastIndexOf('.') + 1).toLowerCase();
          if (ext === 'csv') {
            if (Core.isVersionsFileName(entry.name)) csvFiles.push(entry);
          } else if (ext === Catalog.FILE_EXTENSION) {
            if (isCatalogEntry(entry)) catalogFile = entry;
          } else {
            files.push({ path: entry.path, name: entry.name, size: entry.size || 0, modified: entry.modified || '' });
          }
        }
      });
      if (onProgress) onProgress(dirs, files.length);
    }
    return { files: files, csvFiles: csvFiles, catalogFile: catalogFile, truncated: truncated };
  }

  async function readFolderText(folder, relativePath) {
    var opened = await call('fs.openFolderFile', { folderToken: folder.folderToken, path: relativePath });
    return call('fs.readTextFile', { token: opened.token });
  }

  /**
   * קובצי הגרסאות של גרסאות 1.x של התוסף: בשורש (עם השמות המקוריים והגיבוי של
   * ההגדרות), ובתתי-תיקיות. קבצים של המשתמש עצמו לא נוגעים בהם.
   */
  async function inspectOldCsv(folder, csvFiles) {
    var info = { pluginPath: null, journal: {}, backup: null, nested: [], nestedJournal: {} };
    for (var i = 0; i < csvFiles.length; i++) {
      var entry = csvFiles[i];
      var text;
      try {
        text = await readFolderText(folder, entry.path);
      } catch (e) {
        continue;
      }
      if (!Core.isPluginCsv(text)) continue;
      if (entry.path.indexOf('/') < 0 && !info.pluginPath) {
        info.pluginPath = entry.path;
        info.journal = Core.parseJournal(text);
        info.backup = Core.parseBackupSettings(text);
      } else {
        info.nested.push(entry.path);
        var prefix = entry.path.slice(0, entry.path.lastIndexOf('/') + 1);
        var nested = Core.parseJournal(text);
        Object.keys(nested).forEach(function (to) { info.nestedJournal[prefix + to] = prefix + nested[to]; });
      }
    }
    return info;
  }

  /** עץ הספרייה של אוצריא, או null בלי ההרשאה. */
  async function loadTree() {
    if (!hasPermission(PERMISSIONS.tree)) return null;
    try {
      return await call('library.getTree', { includeBooks: true });
    } catch (e) {
      return null;
    }
  }

  /**
   * קבצים ששמם שונה בגרסה 1.x של התוסף ועוד לא חזרו לשמם: לכל אחד, השם
   * המקורי שלו — רק כשהקובץ קיים בשמו הנוכחי והשם המקורי פנוי.
   */
  function oldRenames(token, files, csv) {
    var journal = Object.assign({}, csv.nestedJournal,
      state.journal[token] !== undefined ? state.journal[token] : csv.journal);
    var pending = state.pending[token] || {};
    Object.keys(pending).forEach(function (to) {
      if (pending[to] !== to) journal[to] = pending[to];
    });
    var existing = new Set(files.map(function (f) { return f.path.toLowerCase(); }));
    var wanted = {};
    Object.keys(journal).forEach(function (current) {
      var original = journal[current];
      if (!original || original === current) return;
      if (!existing.has(current.toLowerCase())) return;
      if (existing.has(original.toLowerCase())) return;
      wanted[current] = original;
    });
    return Core.planRestore(files.map(function (f) { return f.path; }), wanted);
  }

  function chosenFor(token) {
    var chosen = state.chosen[token] || {};
    var paths = {};
    Object.keys(chosen).forEach(function (key) {
      if (typeof chosen[key] === 'string') paths[key] = chosen[key];
    });
    return paths;
  }

  // ---------------------------------------------------------------- מחברים

  var AUTHOR_KEY = '%PdfAuthor ';
  var TAIL_BYTES = 4096;

  /** שם המחבר מסוף הקובץ (תוכנת הסימניות כותבת שם שורה "%PdfAuthor <base64>"). */
  function authorFromTail(bytes) {
    var text = '';
    for (var i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
    var at = text.lastIndexOf(AUTHOR_KEY);
    if (at < 0) return '';
    var token = text.slice(at + AUTHOR_KEY.length).split(/[\s]/)[0] || '';
    if (!token || token === '-') return '';
    try {
      var raw = atob(token);
      var arr = new Uint8Array(raw.length);
      for (var j = 0; j < raw.length; j++) arr[j] = raw.charCodeAt(j);
      return new TextDecoder('utf-8', { fatal: true }).decode(arr).trim().slice(0, 200);
    } catch (e) {
      return '';
    }
  }

  async function readTail(folder, path) {
    var opened = await call('fs.openFolderFile', { folderToken: folder.folderToken, path: path });
    try {
      var size = Number(opened.size) || 0;
      if (!opened.url || size <= 0) return new Uint8Array(0);
      var from = Math.max(0, size - TAIL_BYTES);
      var response = await fetch(opened.url, { headers: { Range: 'bytes=' + from + '-' + (size - 1) } });
      if (response.status !== 206 && size > TAIL_BYTES * 4) {
        // בלי תמיכה בקריאה חלקית — לא מורידים קובץ שלם רק בשביל השם
        try { if (response.body) await response.body.cancel(); } catch (e) { /* */ }
        return null;
      }
      var buf = new Uint8Array(await response.arrayBuffer());
      return buf.length > TAIL_BYTES ? buf.slice(buf.length - TAIL_BYTES) : buf;
    } finally {
      try { await call('fs.revokeFile', { token: opened.token }); } catch (e) { /* */ }
    }
  }

  /**
   * שמות המחברים שבתוך קובצי ה-PDF של התיקייה. קובץ שלא השתנה (אותו גודל
   * ותאריך) לא נקרא שוב — התשובה שמורה מהפעם הקודמת.
   */
  async function readFileAuthors(folder, files) {
    var token = folder.folderToken;
    var all = plainObject(await call('storage.get', { key: STORAGE_AUTHORS }));
    var old = plainObject(all[token]);
    var cache = {};
    var authors = {};
    var pdfs = files.filter(function (f) { return /\.pdf$/i.test(f.name || f.path); });
    var todo = [];
    pdfs.forEach(function (f) {
      var stamp = f.size + '|' + f.modified;
      var prev = typeof old[f.path] === 'string' ? old[f.path] : null;
      if (prev !== null && prev.indexOf(stamp + '|') === 0) {
        cache[f.path] = prev;
        var a = prev.slice(stamp.length + 1);
        if (a) authors[f.path] = a;
      } else {
        todo.push(f);
      }
    });
    var noRange = false;
    for (var i = 0; i < todo.length && !noRange; i++) {
      var f = todo[i];
      if (i % 20 === 0) setStatus('קורא שמות מחברים מתוך הקבצים… ' + (i + 1) + ' מתוך ' + todo.length);
      await pace();
      try {
        var tail = await readTail(folder, f.path);
        if (tail === null) { noRange = true; break; }
        var name = authorFromTail(tail);
        cache[f.path] = f.size + '|' + f.modified + '|' + name;
        if (name) authors[f.path] = name;
      } catch (e) {
        // קובץ שלא נפתח — בלי מחבר, וננסה שוב בפעם הבאה
      }
    }
    all[token] = cache;
    try { await call('storage.set', { key: STORAGE_AUTHORS, value: all }); } catch (e) { /* */ }
    return authors;
  }

  /** בונה את קובץ המיזוג של תיקייה, מהקבצים ומהעץ שכבר נקראו. */
  function buildFor(r, mode) {
    var token = r.folder.folderToken;
    r.mode = mode;
    r.catalog = Catalog.buildCatalog({
      files: r.files,
      tree: r.tree,
      folderName: r.folder.name,
      order: Core.parseOrder(state.orderText),
      preferred: chosenFor(token),
      mode: mode,
      brackets: state.brackets,
      spaces: plainObject(state.spaces[token]),
      authors: r.authors || {},
      version: state.version || '2',
      now: new Date().toISOString()
    });
    r.catalog.byPath = new Map();
    r.catalog.entries.forEach(function (e) { if (!e.isDefault) r.catalog.byPath.set(e.path, e); });
    return r.catalog;
  }

  /** סורק תיקייה אחת ובונה את קובץ המיזוג שלה (בלי לכתוב). */
  async function scanFolder(folder, tree, mode) {
    var r = { folder: folder, tree: tree, error: null };
    try {
      setStatus('סורק את ' + q(folder.name) + '…');
      var listing = await listFolderTree(folder, function (dirs, files) {
        setStatus('סורק את ' + q(folder.name) + '… ' + files + ' קבצים ב-' + dirs + ' תיקיות');
      });
      r.files = listing.files;
      r.truncated = listing.truncated;
      r.catalogFile = listing.catalogFile;
      r.csv = await inspectOldCsv(folder, listing.csvFiles);
      if (r.csv.backup) await adoptBackup(folder.folderToken, r.csv.backup);
      r.restore = oldRenames(folder.folderToken, r.files, r.csv);
      state.catalogs[folder.folderToken] = !!r.catalogFile;
      r.authors = await readFileAuthors(folder, r.files);
      buildFor(r, mode);
    } catch (e) {
      r.error = e;
    }
    return r;
  }

  async function scanAll(mode) {
    setStatus('קורא את רשימת הספרים של אוצריא…');
    var tree = await loadTree();
    var results = [];
    for (var i = 0; i < state.folders.length; i++) {
      results.push(await scanFolder(state.folders[i], tree, mode));
    }
    return { results: results, tree: tree };
  }

  // ---------------------------------------------------------------- כתיבה

  function absolutePath(folder, relative) {
    var root = String(folder.path || '');
    var sep = root.indexOf('\\') >= 0 ? '\\' : '/';
    return root.replace(/[\\/]+$/, '') + sep + relative.split('/').join(sep);
  }

  async function upload(blob) {
    var begin = await call('fs.beginBinaryWrite', { purpose: 'user-file', expectedSize: blob.size });
    var response = await fetch(begin.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: blob
    });
    if (!response.ok) {
      throw new HostError({ code: 'error.internal', message: 'upload failed (' + response.status + ')' });
    }
    return begin;
  }

  /** כותב לקובץ קיים בתיקייה. כל ניסיון שולח את הבייטים מחדש — ההעלאה נצרכת בכתיבה. */
  async function writeExisting(folder, relativePath, blob) {
    var opened = await call('fs.openFolderFile', { folderToken: folder.folderToken, path: relativePath, access: 'readwrite' });
    var begin = await upload(blob);
    await call('fs.commitUserFileWrite', { writeToken: begin.writeToken, targetToken: opened.token });
  }

  function isAccessError(e) {
    return e && (e.code === 'error.permission_denied' || e.code === 'permission_denied' || e.code === 'error.forbidden');
  }

  /**
   * כתיבה לקובץ המיזוג הקיים. כשאוצריא מחזיקה אותו פתוח (ספר מהמיזוג נפתח
   * בדקות האחרונות), Windows לא מאפשר להחליף אותו — מנסים שוב כמה פעמים.
   */
  async function writeWithRetry(folder, relativePath, blob) {
    var lastError = null;
    for (var attempt = 0; attempt <= RETRY_DELAYS.length; attempt++) {
      if (attempt > 0) {
        var wait = RETRY_DELAYS[attempt - 1];
        setStatus('אוצריא משתמשת כרגע בקובץ המיזוג. מנסה שוב בעוד ' + wait + ' שניות…');
        await sleep(wait * 1000);
        setStatus('שומר את קובץ המיזוג…');
      }
      try {
        await writeExisting(folder, relativePath, blob);
        return { written: true };
      } catch (e) {
        if (isAccessError(e)) throw e;
        lastError = e;
      }
    }
    return { written: false, locked: true, error: lastError };
  }

  /**
   * שומר את קובץ המיזוג בשורש התיקייה:
   *  - כשהוא כבר קיים — כותבים עליו;
   *  - כשיש בשורש את קובץ הגרסאות של 1.x — הוא עצמו הופך לקובץ המיזוג (שינוי
   *    שם ואז כתיבה), כך שלא צריך חלון שמירה;
   *  - אחרת — חלון השמירה של אוצריא, פעם אחת, אחרי הסבר.
   */
  async function saveCatalog(r, bytes) {
    var folder = r.folder;
    var blob = new Blob([bytes], { type: 'application/octet-stream' });
    if (r.catalogFile) {
      var existing = await writeWithRetry(folder, r.catalogFile.path, blob);
      existing.method = 'existing';
      return existing;
    }
    if (r.csv.pluginPath && folder.path) {
      try {
        await call('fs.moveEntry', { from: absolutePath(folder, r.csv.pluginPath), to: absolutePath(folder, Catalog.FILE_NAME) });
        r.csv.pluginPath = null;
        r.catalogFile = { path: Catalog.FILE_NAME, name: Catalog.FILE_NAME };
        var converted = await writeWithRetry(folder, Catalog.FILE_NAME, blob);
        converted.method = 'converted';
        return converted;
      } catch (e) {
        if (isAccessError(e)) throw e;
        // נכשל — ממשיכים לחלון השמירה.
      }
    }
    return saveWithDialog(r, blob);
  }

  async function saveWithDialog(r, blob) {
    var folder = r.folder;
    var pathLine = node('p', 'path-line selectable');
    pathLine.appendChild(pathNode(folder.path || folder.name));
    var go = await confirmDialog({
      title: 'שמירת קובץ המיזוג',
      lines: [
        'בפעם הראשונה צריך לשמור בתיקייה ' + q(folder.name) + ' את הקובץ ' + q(Catalog.FILE_NAME) + ': הרשימה שממנה אוצריא יודעת אילו קבצים הם מהדורות של אותו ספר. אחר כך התוסף יעדכן אותו לבד.',
        'בחלון שייפתח, בחר את התיקייה הזו עצמה (לא תיקייה שבתוכה):',
        pathLine,
        'השאר את השם ' + q(Catalog.FILE_STEM) + ' ולחץ "שמור".'
      ],
      okText: 'המשך'
    });
    if (!go) return { written: false, cancelled: true };
    var begin = await upload(blob);
    var saved = await call('fs.commitUserFileWrite', {
      writeToken: begin.writeToken,
      suggestedName: Catalog.FILE_STEM,
      extension: Catalog.FILE_EXTENSION,
      title: 'קובץ המיזוג של "' + folder.name + '"'
    });
    if (!saved || saved.cancelled) return { written: false, cancelled: true };
    var root = await call('fs.listUserFolder', { folderToken: folder.folderToken, path: '', extensions: [Catalog.FILE_EXTENSION] });
    var placed = (root.entries || []).filter(isCatalogEntry)[0];
    if (placed && String(saved.name).toLowerCase() === Catalog.FILE_NAME.toLowerCase()) {
      r.catalogFile = placed;
      return { written: true, method: 'dialog' };
    }
    return { written: false, misplaced: true, savedName: saved.name };
  }

  /** מוחק את קובצי הגרסאות של 1.x שנשארו (אם אי אפשר — מרוקן אותם). */
  async function removeOldCsv(r) {
    var paths = (r.csv.pluginPath ? [r.csv.pluginPath] : []).concat(r.csv.nested);
    var empty = '﻿' + Core.buildVersionsCsv([], {}, null);
    for (var i = 0; i < paths.length; i++) {
      var relative = paths[i];
      try {
        if (!r.folder.path) throw new HostError({ code: 'error.internal' });
        await call('fs.deleteFile', { path: absolutePath(r.folder, relative) });
      } catch (e) {
        try {
          await writeExisting(r.folder, relative, new Blob([empty], { type: 'text/csv' }));
        } catch (ignored) {
          // קובץ גרסאות ישן שלא נמחק לא מפריע לקובץ המיזוג.
        }
      }
    }
    r.csv.pluginPath = null;
    r.csv.nested = [];
  }

  /** מחזיר לשמם קבצים ששמם שונה בגרסה 1.x. מחזיר כמה חזרו, וכמה נכשלו. */
  async function restoreOldNames(r) {
    var ops = r.restore.ops;
    var done = 0;
    var failed = [];
    for (var i = 0; i < ops.length; i++) {
      var op = ops[i];
      setStatus('מחזיר שמות מקוריים… ' + (i + 1) + ' מתוך ' + ops.length);
      await pace();
      try {
        await call('fs.moveEntry', { from: absolutePath(r.folder, op.from), to: absolutePath(r.folder, op.to) });
        r.files.forEach(function (f) {
          if (f.path === op.from) {
            f.path = op.to;
            f.name = Core.basenameOf(op.to);
          }
        });
        done++;
      } catch (e) {
        failed.push(op.from);
      }
    }
    return { done: done, failed: failed };
  }

  async function refreshLibrary() {
    if (!hasPermission(PERMISSIONS.refresh)) return { skipped: true };
    setStatus('אוצריא טוענת מחדש את הספרייה… זה עשוי לקחת קצת זמן.');
    try {
      return { data: await call('library.refreshUserBooks') };
    } catch (e) {
      return { error: e };
    }
  }

  // ---------------------------------------------------------------- פעולות

  async function runPreview() {
    clearOutput();
    setStatusTitle('בודק');
    var scan = await scanAll('merged');
    clearStatus();
    state.shown = { results: scan.results, afterMerge: false, treeAvailable: !!scan.tree };
    renderPreview();
  }

  /**
   * "מיזוג" (mode 'merged') או "בטל מיזוג" (mode 'plain'): סריקה, החזרת שמות
   * של 1.x, בניית הקובץ, שמירה, רענון ובדיקה של מה שנשאר לעשות באוצריא.
   */
  async function runMerge(mode) {
    clearOutput();
    setStatusTitle(mode === 'plain' ? 'מבטל את המיזוג' : 'ממזג');
    var scan = await scanAll(mode);
    clearStatus();

    // שמות שגרסה 1.x שינתה: חוזרים לשמם לפני הכול, באישור.
    var renamed = scan.results.filter(function (r) { return !r.error && r.restore.ops.length; });
    if (renamed.length) {
      var count = renamed.reduce(function (s, r) { return s + r.restore.ops.length; }, 0);
      var sample = [];
      renamed.forEach(function (r) {
        r.restore.ops.forEach(function (op) {
          if (sample.length < 8) sample.push(Core.basenameOf(op.from) + '  ←  ' + Core.basenameOf(op.to));
        });
      });
      var list = node('ul', 'rename-list selectable');
      sample.forEach(function (s) { list.appendChild(node('li', null, s)); });
      var ok = await confirmDialog({
        title: 'החזרת השמות המקוריים',
        lines: [
          (count === 1 ? 'קובץ אחד עדיין נקרא בשם' : count + ' קבצים עדיין נקראים בשם') + ' שגרסה קודמת של התוסף נתנה לו. בגרסה הזו שמות הקבצים לא משתנים, ולכן קודם כל ' + (count === 1 ? 'הוא יחזור' : 'הם יחזרו') + ' לשם המקורי, עם הסוגריים:',
          list,
          count > sample.length ? 'ועוד ' + (count - sample.length) + '.' : '',
          'אם ספר מהם פתוח באוצריא, סגור אותו קודם.'
        ].filter(Boolean),
        okText: 'החזר שמות והמשך'
      });
      if (!ok) {
        showResult('info', 'לא בוצע שינוי', ['המיזוג לא בוצע. כשתרצה, לחץ שוב "מיזוג".']);
        return;
      }
    }

    var outcomes = [];
    for (var i = 0; i < scan.results.length; i++) {
      var r = scan.results[i];
      var outcome = { r: r };
      outcomes.push(outcome);
      if (r.error) continue;
      var token = r.folder.folderToken;
      try {
        if (r.restore.ops.length) {
          setStatusTitle('מחזיר שמות');
          outcome.restored = await restoreOldNames(r);
          buildFor(r, mode);
        }
        setStatusTitle(mode === 'plain' ? 'מבטל את המיזוג' : 'ממזג');
        if (mode === 'plain' && !r.catalogFile) {
          outcome.nothing = true;
          continue;
        }
        setStatus('בונה את קובץ המיזוג של ' + q(r.folder.name) + '…');
        var bytes = Sqlite.build(r.catalog.tables);
        setStatus('שומר את קובץ המיזוג…');
        var saved = await saveCatalog(r, bytes);
        outcome.saved = saved;
        if (!saved.written) continue;
        state.catalogs[token] = true;
        if (mode === 'merged') state.spaces[token] = r.catalog.spaces;
        state.mode[token] = mode;
        await saveCatalogMemory();
        await removeOldCsv(r);
        if (!outcome.restored || !outcome.restored.failed.length) await forgetOldMemory(token);
      } catch (e) {
        outcome.error = e;
      }
    }

    var wrote = outcomes.some(function (o) { return o.saved && o.saved.written; });
    var refresh = wrote ? await refreshLibrary() : { skipped: true };
    if (wrote && mode === 'merged') {
      setStatus('בודק איך זה נראה באוצריא…');
      state.setup = await checkSetup(outcomes);
    } else {
      state.setup = null;
    }
    clearStatus();
    renderFolders();
    reportMerge(outcomes, mode, refresh);
    if (mode === 'merged') {
      state.shown = { results: scan.results.filter(function (r) { return !r.error; }), afterMerge: true, treeAvailable: !!scan.tree };
      renderSetup();
      renderPreview();
    }
  }

  async function runUndo() {
    var active = state.folders.filter(function (f) { return state.catalogs[f.folderToken]; });
    if (!active.length) {
      clearOutput();
      showResult('info', 'אין מה לבטל', ['בתיקיות שברשימה אין קובץ מיזוג.']);
      return;
    }
    var ok = await confirmDialog({
      title: 'ביטול המיזוג',
      lines: [
        'כל קובץ יופיע שוב באוצריא כספר נפרד, בשם הקובץ שלו — כמו בתיקיית ספרים אישיים.',
        'שום קובץ לא משתנה. כדי למזג שוב, לוחצים "מיזוג".'
      ],
      okText: 'בטל מיזוג'
    });
    if (!ok) return;
    await runMerge('plain');
  }

  /** בחירת המהדורה הראשונה של ספר. בתיקייה ממוזגת — חלה מיד. */
  async function chooseDefault(r, group, member) {
    var token = r.folder.folderToken;
    var chosen = state.chosen[token] || (state.chosen[token] = {});
    chosen[group.key] = member.path;
    await saveChosen();
    buildFor(r, 'merged');
    var applied = false;
    if (state.catalogs[token] && state.mode[token] !== 'plain' && r.catalogFile && hasPermission(PERMISSIONS.write)) {
      setStatusTitle('מעדכן');
      setStatus('שומר את קובץ המיזוג…');
      var saved = await writeWithRetry(r.folder, r.catalogFile.path, new Blob([Sqlite.build(r.catalog.tables)], { type: 'application/octet-stream' }));
      if (saved.written) {
        state.spaces[token] = r.catalog.spaces;
        await saveCatalogMemory();
        await refreshLibrary();
        applied = true;
      }
      clearStatus();
    }
    var anchor = groupAnchor(group.key);
    el.result.textContent = '';
    var head = group.kind === 'personal' ? entryFor(r, member.path) : null;
    var bookTitle = head ? head.title.trim() : group.title;
    var message = Catalog.isPartsBook(group)
      ? (applied
        ? 'הקוביה של ' + q(bookTitle) + ' נפתחת עכשיו ב' + q(member.displayLabel) + '.'
        : 'בלחיצה הבאה על "מיזוג" הקוביה של ' + q(bookTitle) + ' תיפתח ב' + q(member.displayLabel) + '.')
      : (applied
        ? q(member.displayLabel) + ' היא עכשיו המהדורה הראשונה של ' + q(bookTitle) + '.'
        : q(member.displayLabel) + ' תהיה המהדורה הראשונה של ' + q(bookTitle) + ' בלחיצה הבאה על "מיזוג".');
    showResult(applied ? 'success' : 'info', null, [message]);
    renderPreview();
    restoreGroupAnchor(anchor);
  }

  /** בונה מחדש את הרשימה המוצגת (למשל אחרי שינוי סדר הקדימות). */
  function rebuildShown() {
    if (!state.shown) return;
    // אחרי שינוי הגדרה, הרשימה מראה מה יתמזג בלחיצה הבאה — לא מה שכבר באוצריא.
    state.shown.afterMerge = false;
    state.shown.results.forEach(function (r) {
      if (!r.error) buildFor(r, 'merged');
    });
    renderPreview();
  }

  // ---------------------------------------------------------------- מה נשאר לעשות באוצריא

  /** לכל תיקייה שנשמרה: מה רואים בעץ של אוצריא. */
  async function checkSetup(outcomes) {
    var tree = await loadTree();
    return outcomes.filter(function (o) { return o.saved && o.saved.written; }).map(function (o) {
      return { r: o.r, seen: tree ? Catalog.inspectTree(tree, o.r.catalog) : null };
    });
  }

  async function recheckSetup() {
    if (!state.setup) return;
    setStatusTitle('בודק');
    setStatus('בודק את ההגדרות של אוצריא…');
    var tree = await loadTree();
    state.setup.forEach(function (s) {
      s.seen = tree ? Catalog.inspectTree(tree, s.r.catalog) : null;
    });
    clearStatus();
    renderSetup();
  }

  async function openSettings() {
    try {
      await call('navigation.goTo', { target: 'settings' });
    } catch (e) {
      showResult('error', null, ['לא הצלחתי לפתוח את ההגדרות. פתח אותן בעצמך: הגדרות ← ספרייה.']);
    }
  }

  /** השלבים שנשארו לתיקייה אחת, לפי מה שרואים בעץ. */
  function setupSteps(s) {
    var r = s.r;
    var seen = s.seen;
    var cat = r.catalog;
    var steps = [];
    var filePath = node('span', 'selectable');
    filePath.appendChild(pathNode(absolutePath(r.folder, Catalog.FILE_NAME)));
    steps.push({ done: true, title: 'קובץ המיזוג נשמר בתיקייה', lines: [filePath] });
    if (!seen) {
      steps.push({ done: false, title: 'צרף את קובץ המיזוג לאוצריא (פעם אחת)', lines: attachLines(r, cat), unknown: true });
      return steps;
    }
    var attached = seen.ownBooks > 0;
    if (!attached && !cat.stats.visible) {
      // כל הקבצים הם מהדורות של ספרים אחרים, ומהדורות לא מופיעות בעץ — אי אפשר לדעת.
      steps.push({
        done: false,
        title: 'צרף את קובץ המיזוג לאוצריא (פעם אחת)',
        lines: attachLines(r, cat).concat(['אם כבר צירפת אותו, אין צורך לעשות דבר: כל הקבצים בתיקייה הם מהדורות של ספרים אחרים, ולכן התוסף לא רואה אותם בעץ ולא יכול לבדוק.'])
      });
      return steps;
    }
    steps.push(attached
      ? { done: true, title: 'הקובץ מצורף לאוצריא' }
      : { done: false, title: 'צרף את קובץ המיזוג לאוצריא (פעם אחת)', lines: attachLines(r, cat) });
    if (attached && seen.separate > 0 && seen.inPlace === 0) {
      steps.push({
        done: false,
        title: 'בחר שהספרים יוצגו במקומם בעץ',
        lines: [
          'בהגדרות ← ספרייה ← "מסדי ספרים אישיים", בכרטיס ' + q(cat.displayName) + ': בחר "ממוזג" (מיזוג לעץ הספרייה הכללי).',
          'בלי זה, הספרים שאין להם ספר באוצריא מופיעים בתיקייה נפרדת "ספרים אישיים ← ' + cat.displayName + '", ולא במקומם.'
        ]
      });
    } else if (attached && seen.inPlace > 0) {
      steps.push({ done: true, title: 'הספרים מוצגים במקומם בעץ' });
    }
    if (seen.leftovers > 0) {
      steps.push({
        done: false,
        title: 'הסר את התיקייה מ"ספרים אישיים" (פעם אחת)',
        lines: [
          'התיקייה ' + q(r.folder.name) + ' עדיין מוגדרת גם כתיקיית ספרים אישיים, ולכן כל ספר מופיע פעמיים (' + seen.leftovers + ' ספרים, למשל ' + seen.leftoverTitles.slice(0, 2).map(q).join(', ') + ').',
          'בהגדרות ← ספרייה ← בכרטיס "ספרים אישיים": בשורה של ' + q(r.folder.name) + ' לחץ ⋮ ← "הסר תיקייה" ← "הסר".',
          'הקבצים עצמם לא נמחקים ולא משתנים — רק אוצריא מפסיקה לקרוא אותם כספרים נפרדים. מעכשיו היא קוראת אותם דרך קובץ המיזוג.'
        ]
      });
    } else if (attached) {
      steps.push({ done: true, title: 'כל ספר מופיע פעם אחת' });
    }
    if (seen.others.length) {
      steps.push({
        done: false,
        title: 'הסר קובץ מיזוג ישן',
        lines: [
          'באוצריא מצורף עוד קובץ מיזוג' + (seen.others.length > 1 ? ' (' + seen.others.length + ')' : '') + ', שמכפיל את המהדורות' +
            seen.others.map(function (o) { return o.name ? ': ' + q(o.name) : (o.sample ? ' (למשל הספר ' + q(o.sample) + ')' : ''); }).join(',') + '.',
          'בהגדרות ← ספרייה ← "מסדי ספרים אישיים": בכרטיס שלו לחץ ⋮ ← "הסר מסד".'
        ]
      });
    }
    return steps;
  }

  function attachLines(r, cat) {
    var file = node('p', 'path-line selectable');
    file.appendChild(pathNode(absolutePath(r.folder, Catalog.FILE_NAME)));
    var ol = node('ol', 'setup-how');
    ['פתח את ההגדרות של אוצריא, לשונית "ספרייה".',
      'בכרטיס "מסדי ספרים אישיים" לחץ "צירוף מסד" ← "הוסף קובץ מסד".',
      'בחר את הקובץ:'
    ].forEach(function (t) { ol.appendChild(node('li', null, t)); });
    ol.lastChild.appendChild(file);
    ol.appendChild(node('li', null, 'בכרטיס החדש, ' + q(cat.displayName) + ', בחר "ממוזג" (מיזוג לעץ הספרייה הכללי).'));
    return [ol];
  }

  function renderSetup() {
    el.setup.textContent = '';
    if (!state.setup || !state.setup.length) return;
    var allDone = true;
    var box = node('div', 'setup');
    state.setup.forEach(function (s) {
      var steps = setupSteps(s);
      if (steps.some(function (st) { return !st.done; })) allDone = false;
      if (state.setup.length > 1) box.appendChild(node('h4', 'folder-block-title', s.r.folder.name));
      var ul = node('ul', 'setup-list');
      steps.forEach(function (st) {
        var li = node('li', 'setup-item' + (st.done ? ' is-done' : ' is-todo'));
        var icon = node('span', 'setup-icon');
        icon.appendChild(svgIcon(st.done ? 'check' : 'dot'));
        li.appendChild(icon);
        var body = node('div', 'setup-body');
        body.appendChild(node('p', 'setup-title', st.title));
        (st.lines || []).forEach(function (line) {
          body.appendChild(typeof line === 'string' ? node('p', 'muted', line) : line);
        });
        li.appendChild(body);
        ul.appendChild(li);
      });
      box.appendChild(ul);
      if (s.seen === null) {
        box.appendChild(node('p', 'muted', 'התוסף לא יכול לבדוק מה כבר הוגדר באוצריא (חסרה ההרשאה "רשימת ספרים"). אם כבר צירפת את הקובץ, אין צורך לעשות דבר.'));
      }
    });
    var head = node('div', 'setup-head');
    head.appendChild(node('h3', 'preview-title', allDone ? 'הכול מוכן באוצריא' : 'מה נשאר לעשות באוצריא — פעם אחת בלבד'));
    if (!allDone) {
      head.appendChild(node('p', 'muted', 'את ההגדרות של אוצריא תוסף לא יכול לשנות בעצמו. אחרי שתעשה את מה שכתוב כאן, חזור לכאן ולחץ "בדוק שוב".'));
    }
    el.setup.appendChild(head);
    el.setup.appendChild(box);
    if (!allDone) {
      var actions = node('div', 'actions');
      if (hasPermission(PERMISSIONS.navigate)) {
        var open = node('button', 'btn btn-primary', 'פתח את ההגדרות של אוצריא');
        open.type = 'button';
        open.addEventListener('click', function () { guarded(openSettings); });
        actions.appendChild(open);
      }
      var again = node('button', 'btn btn-secondary', 'בדוק שוב');
      again.type = 'button';
      again.addEventListener('click', function () { guarded(recheckSetup); });
      actions.appendChild(again);
      el.setup.appendChild(actions);
    }
    updateButtons();
  }

  // ---------------------------------------------------------------- דיווח

  function reportMerge(outcomes, mode, refresh) {
    var lines = [];
    var problems = [];
    var wrote = 0;
    outcomes.forEach(function (o) {
      var r = o.r;
      var name = q(r.folder.name);
      if (r.error || o.error) {
        problems.push(name + ': ' + describeError(r.error || o.error));
        return;
      }
      if (o.restored) {
        if (o.restored.done) lines.push((o.restored.done === 1 ? 'קובץ אחד חזר' : o.restored.done + ' קבצים חזרו') + ' לשם המקורי שלו.');
        if (o.restored.failed.length) {
          problems.push(name + ': ' + (o.restored.failed.length === 1 ? 'לקובץ אחד' : 'ל-' + o.restored.failed.length + ' קבצים') +
            ' לא הצלחתי להחזיר את השם (אולי הוא פתוח באוצריא או בתוכנה אחרת): ' + o.restored.failed.slice(0, 3).map(function (p) { return q(Core.basenameOf(p)); }).join(', ') + '. לחץ שוב "מיזוג" כדי לנסות שוב.');
        }
      }
      if (o.nothing) {
        lines.push(name + ': אין קובץ מיזוג, ולכן אין מה לבטל.');
        return;
      }
      var saved = o.saved || {};
      if (saved.cancelled) {
        problems.push(name + ': קובץ המיזוג לא נשמר, כי חלון השמירה נסגר. לחץ שוב "' + (mode === 'plain' ? 'בטל מיזוג' : 'מיזוג') + '" כשתרצה.');
        return;
      }
      if (saved.misplaced) {
        problems.push(name + ': הקובץ נשמר בשם ' + q(saved.savedName) + ' או במקום אחר, ולא בתיקייה ' + name + ' עצמה בשם ' + q(Catalog.FILE_NAME) + '. אפשר למחוק את מה שנשמר. לחץ שוב "מיזוג" ושמור בתיקייה עצמה, בלי לשנות את השם.');
        return;
      }
      if (saved.locked) {
        problems.push(name + ': אוצריא משתמשת כרגע בקובץ המיזוג, ולכן לא הצלחתי לעדכן אותו. זה קורה כשספר מהמיזוג נפתח בדקות האחרונות. סגור את הספרים האלה, או בהגדרות ← ספרייה ← "מסדי ספרים אישיים" לחץ ⋮ ליד ' + q(r.catalog.displayName) + ' ← "שחרר קובץ", ולחץ שוב "' + (mode === 'plain' ? 'בטל מיזוג' : 'מיזוג') + '". (אוצריא משחררת את הקובץ לבד אחרי כמה דקות.)');
        return;
      }
      if (!saved.written) return;
      wrote++;
      var st = r.catalog.stats;
      if (mode === 'plain') {
        lines.push(name + ': המיזוג בוטל. כל ' + st.files + ' הקבצים מופיעים כספרים נפרדים, בשמות הקבצים.');
      } else {
        var books = st.officialBooks + st.personalBooks;
        lines.push(name + ': ' + (books === 1 ? 'ספר אחד' : books + ' ספרים') + ' עם מהדורות (' +
          (st.versions + st.ownVersions) + ' קבצים הם מהדורות של ספר אחר). שמות הקבצים לא השתנו.');
        if (st.partsBooks) {
          lines.push((st.partsBooks === 1 ? 'ספר אחד שמחולק לחלקים מופיע' : st.partsBooks + ' ספרים שמחולקים לחלקים מופיעים') +
            ' בספרייה כקוביה אחת. את החלק בוחרים ב"גרסאות" (בתפריט ⋮ של הקוביה, או בתוך הספר).');
        }
        if (saved.method === 'converted') lines.push('קובץ הגרסאות של הגרסה הקודמת (גרסאות.csv) הפך לקובץ המיזוג החדש.');
      }
      if (r.catalog.textOnly.length) {
        problems.push(name + ': ' + (r.catalog.textOnly.length === 1 ? 'קובץ טקסט אחד (txt/md) לא נכלל' : r.catalog.textOnly.length + ' קובצי טקסט (txt/md) לא נכללו') +
          ' — אוצריא לא קוראת קובצי טקסט מתוך קובץ מיזוג. למשל: ' + r.catalog.textOnly.slice(0, 3).map(function (p) { return q(Core.basenameOf(p)); }).join(', ') + '.');
      }
      if (r.truncated && r.truncated.length) problems.push(name + ': בחלק מהתיקיות יש יותר מ-2000 קבצים, ולכן חלק מהקבצים לא נכללו.');
    });
    if (refresh && refresh.error) {
      problems.push('אוצריא לא הצליחה לטעון מחדש את הספרייה: ' + describeError(refresh.error));
    } else if (refresh && refresh.skipped && wrote) {
      problems.push('כדי לראות את השינוי, סרוק מחדש את הספרייה של אוצריא (חסרה לתוסף ההרשאה "רענון הספרים האישיים").');
    }
    if (lines.length) showResult(wrote ? 'success' : 'info', wrote ? (mode === 'plain' ? 'המיזוג בוטל' : 'המיזוג עודכן') : null, lines);
    if (problems.length) showResult('error', wrote ? 'שים לב' : 'לא הצלחתי', problems);
  }

  // ---------------------------------------------------------------- התצוגה

  function renderPreview() {
    el.preview.textContent = '';
    var shown = state.shown;
    if (!shown) return;
    if (!state.folders.length) {
      showResult('info', 'עוד לא נבחרה תיקייה', ['לחץ "הוסף תיקייה" ובחר את התיקייה של הספרים.']);
      return;
    }
    var results = shown.results;
    var totals = results.reduce(function (acc, r) {
      if (r.catalog) {
        acc.books += r.catalog.stats.officialBooks + r.catalog.stats.personalBooks;
        acc.versions += r.catalog.stats.versions + r.catalog.stats.ownVersions;
        acc.authors += r.catalog.stats.authors || 0;
      }
      return acc;
    }, { books: 0, versions: 0, authors: 0 });

    var head = node('div', 'preview-head');
    head.appendChild(node('h3', 'preview-title', shown.afterMerge ? 'הספרים הממוזגים' : 'מה יתמזג'));
    var summary = node('div', 'summary');
    summary.appendChild(node('span', 'stat', totals.books === 1 ? 'ספר אחד' : totals.books + ' ספרים'));
    summary.appendChild(node('span', 'stat', (totals.versions === 1 ? 'קובץ אחד' : totals.versions + ' קבצים') + ' כמהדורות'));
    if (totals.authors) summary.appendChild(node('span', 'stat', (totals.authors === 1 ? 'לקובץ אחד' : 'ל-' + totals.authors + ' קבצים') + ' יש שם מחבר'));
    summary.appendChild(node('span', 'stat', 'אף שם של קובץ לא משתנה'));
    head.appendChild(summary);
    el.preview.appendChild(head);
    if (totals.books) {
      el.preview.appendChild(node('p', 'muted preview-hint', 'המהדורה המסומנת ב-✓ היא הראשונה ברשימת הגרסאות. כדי לבחור אחרת, לחץ על שמה. מעבר עם העכבר על מהדורה מראה את שם הקובץ שלה.'));
    }
    if (!shown.treeAvailable) {
      el.preview.appendChild(noticeNode('info', null, [
        'התוסף לא קרא את רשימת הספרים של אוצריא (חסרה ההרשאה "רשימת ספרים"), ולכן מוצגים רק קבצים שלך שמתמזגים זה עם זה. קבצים שאמורים להצטרף לספרים של אוצריא לא יזוהו.'
      ]));
    }

    results.forEach(function (r) {
      var block = node('div', 'folder-block');
      if (state.folders.length > 1) block.appendChild(node('h4', 'folder-block-title', r.folder.name));
      if (r.error) {
        block.appendChild(noticeNode('error', null, [describeError(r.error)]));
        el.preview.appendChild(block);
        return;
      }
      if (!shown.afterMerge && r.restore && r.restore.ops.length) {
        block.appendChild(noticeNode('info', null, [
          (r.restore.ops.length === 1 ? 'קובץ אחד עדיין נקרא בשם' : r.restore.ops.length + ' קבצים עדיין נקראים בשם') +
            ' שגרסה קודמת של התוסף נתנה. "מיזוג" יחזיר אותם קודם לשם המקורי.'
        ]));
      }
      var groups = r.catalog.plan.groups;
      if (!groups.length) {
        block.appendChild(node('p', 'empty', 'לא נמצאו מהדורות של אותו ספר.'));
      } else {
        var list = node('ul', 'group-list');
        groups.slice(0, MAX_GROUPS_SHOWN).forEach(function (g) { list.appendChild(groupNode(g, r)); });
        block.appendChild(list);
        if (groups.length > MAX_GROUPS_SHOWN) {
          block.appendChild(node('p', 'empty', 'ועוד ' + (groups.length - MAX_GROUPS_SHOWN) + ' ספרים.'));
        }
      }
      var extra = extraDetails(r);
      if (extra) block.appendChild(extra);
      el.preview.appendChild(block);
    });
    updateButtons();
  }

  function entryFor(r, path) {
    return r.catalog.byPath ? r.catalog.byPath.get(path) || null : null;
  }

  function groupNode(g, r) {
    var li = node('li', 'group');
    li.dataset.key = g.key;
    var personal = g.kind === 'personal';
    var head = node('div', 'group-head');
    var primaryEntry = entryFor(r, g.primary.path);
    var title = personal ? (primaryEntry ? primaryEntry.title.trim() : g.base) : g.title;
    head.appendChild(node('bdi', 'group-title selectable', title));
    if (!personal) {
      head.appendChild(node('span', 'tag', g.kind === 'official' ? 'ספר של אוצריא' : 'ספר ממסד אחר'));
    }
    head.appendChild(node('span', 'group-dir', g.dir ? g.dir.split('/').join(' › ') : 'בשורש התיקייה'));
    li.appendChild(head);

    var pdfs = g.members.filter(function (m) { return m.isPdf; });
    var partsBook = Catalog.isPartsBook(g);
    var note = partsBook
      ? 'ספר אחד ב-' + g.members.length + ' חלקים: בספרייה קוביה אחת, ואת החלק בוחרים ב"גרסאות".'
      : personal
        ? (g.members.length === 1 ? '' : 'ספר אחד עם ' + g.members.length + ' מהדורות.')
        : (g.members.length === 1 ? 'הקובץ מצטרף כמהדורה של הספר של אוצריא.' : 'הקבצים מצטרפים כמהדורות של הספר של אוצריא.');
    if (pdfs.length && g.commentary) {
      note += (note ? ' ' : '') + (pdfs.length === 1 ? 'ל-PDF מוצגים' : 'לכל ה-PDF מוצגים') + ' המפרשים והקישורים של אוצריא.';
    }
    if (!partsBook && g.members.some(function (m) { return !!m.part; })) {
      note += (note ? ' ' : '') + 'כל חלק של מהדורה מחולקת נכנס כמהדורה נפרדת.';
    }
    if (note) li.appendChild(node('div', 'group-note', note));

    var chips = node('div', 'chips');
    g.members.forEach(function (m) {
      var isMarked = m === g.primary;
      var entry = entryFor(r, m.path);
      var label = entry && entry.displayLabel ? entry.displayLabel : m.displayLabel;
      var chip = node(isMarked ? 'span' : 'button', 'chip' + (isMarked ? ' chip-main' : ' chip-btn'));
      chip.title = (isMarked ? '' : (partsBook ? 'הקוביה תיפתח בחלק הזה' : 'קבע כמהדורה הראשונה') + '\n') + 'הקובץ: ' + Core.basenameOf(m.path);
      if (!isMarked) {
        chip.type = 'button';
        chip.addEventListener('click', function () {
          guarded(function () { return chooseDefault(r, g, Object.assign({}, m, { displayLabel: label })); });
        });
      }
      if (isMarked) chip.appendChild(svgIcon('check', 'chip-icon'));
      chip.appendChild(node('bdi', null, label));
      chips.appendChild(chip);
    });
    li.appendChild(chips);
    return li;
  }

  function extraDetails(r) {
    var items = [];
    r.catalog.plan.ambiguous.forEach(function (a) {
      items.push(q(a.title) + ' (' + iso(a.dir || 'שורש') + '): יש באוצריא כמה ספרים בשם הזה, ולכן לא ברור לאיזה מהם לצרף את הקבצים. הם נשארים ספר משלך.');
    });
    if (r.catalog.textOnly.length) {
      items.push((r.catalog.textOnly.length === 1 ? 'קובץ טקסט אחד (txt/md) לא נכלל' : r.catalog.textOnly.length + ' קובצי טקסט (txt/md) לא נכללים') + ': אוצריא לא קוראת קובצי טקסט מתוך קובץ מיזוג.');
    }
    if (r.truncated && r.truncated.length) {
      items.push('בחלק מהתיקיות יש יותר מ-2000 קבצים, ולכן חלק מהקבצים לא נבדקו.');
    }
    if (!items.length) return null;
    var details = node('details', 'more-details');
    details.appendChild(node('summary', null, 'הערות (' + items.length + ')'));
    var ul = node('ul', 'selectable');
    items.forEach(function (t) { ul.appendChild(node('li', null, t)); });
    details.appendChild(ul);
    return details;
  }

  function groupAnchor(key) {
    var n = groupNodeByKey(key);
    return n ? { key: key, top: n.getBoundingClientRect().top } : null;
  }

  function restoreGroupAnchor(anchor) {
    if (!anchor) return;
    var n = groupNodeByKey(anchor.key);
    var content = document.querySelector('.app-content');
    if (n && content) content.scrollTop += n.getBoundingClientRect().top - anchor.top;
  }

  function groupNodeByKey(key) {
    var nodes = el.preview.querySelectorAll('.group');
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].dataset.key === key) return nodes[i];
    }
    return null;
  }

  function showResult(kind, title, lines) {
    el.result.appendChild(noticeNode(kind, title, lines));
  }

  function noticeNode(kind, title, lines) {
    var box = node('div', 'notice selectable' + (kind === 'success' ? ' notice-success' : kind === 'error' ? ' notice-error' : ''));
    if (title) box.appendChild(node('p', 'notice-title', title));
    if (lines.length === 1) {
      box.appendChild(typeof lines[0] === 'string' ? node('p', null, lines[0]) : lines[0]);
    } else if (lines.length > 1) {
      var ul = node('ul');
      lines.forEach(function (line) {
        var li = node('li');
        if (typeof line === 'string') li.textContent = line;
        else li.appendChild(line);
        ul.appendChild(li);
      });
      box.appendChild(ul);
    }
    return box;
  }

  function clearOutput() {
    el.result.textContent = '';
    el.setup.textContent = '';
    el.preview.textContent = '';
    state.shown = null;
    state.setup = null;
  }

  function setStatusTitle(text) {
    el.statusTitle.textContent = text + '…';
  }

  function setStatus(text) {
    el.statusText.textContent = text;
    el.status.hidden = false;
  }

  function clearStatus() {
    el.status.hidden = true;
    el.statusText.textContent = '';
  }

  function updatePermissionNotice() {
    var missing = [];
    if (!hasPermission(PERMISSIONS.read)) missing.push('"קבצים אישיים" — בלעדיה אי אפשר לבחור תיקייה ולסרוק אותה.');
    if (!hasPermission(PERMISSIONS.write)) missing.push('"שמירה לקבצים אישיים" — בלעדיה אפשר רק לראות מה מתמזג, לא לשמור את קובץ המיזוג.');
    if (!hasPermission(PERMISSIONS.tree)) missing.push('"רשימת ספרים" — בלעדיה קבצים שלך לא יצטרפו לספרים של אוצריא.');
    if (!hasPermission(PERMISSIONS.refresh)) missing.push('"רענון הספרים האישיים" — בלעדיה צריך לסרוק מחדש ידנית אחרי כל מיזוג.');
    el.permNotice.textContent = '';
    if (!missing.length) {
      el.permNotice.hidden = true;
      return;
    }
    el.permNotice.appendChild(node('p', 'notice-title', 'חלק מההרשאות של התוסף כבויות'));
    var ul = node('ul');
    missing.forEach(function (m) { ul.appendChild(node('li', null, m)); });
    el.permNotice.appendChild(ul);
    el.permNotice.appendChild(node('p', null, 'אפשר להפעיל אותן ב' + SETTINGS_PATH + '.'));
    el.permNotice.hidden = false;
  }

  function updateButtons() {
    var canRead = hasPermission(PERMISSIONS.read);
    var canWrite = hasPermission(PERMISSIONS.write);
    var hasFolders = state.folders.length > 0;
    var active = state.folders.filter(function (f) { return state.catalogs[f.folderToken]; });
    var merged = active.filter(function (f) { return state.mode[f.folderToken] !== 'plain'; });
    el.addFolderBtn.disabled = state.busy || !canRead;
    el.previewBtn.disabled = state.busy || !canRead || !hasFolders;
    el.mergeBtn.disabled = state.busy || !canRead || !hasFolders || !canWrite;
    el.undoBtn.disabled = state.busy || !canWrite || !merged.length;
    if (el.undoNote) {
      el.undoNote.textContent = !active.length
        ? 'עוד אין קובץ מיזוג בתיקיות שברשימה.'
        : merged.length
          ? ''
          : 'המיזוג מבוטל כרגע: כל קובץ מופיע כספר נפרד.';
    }
    Array.prototype.forEach.call(document.querySelectorAll('.folder-list button, .chip-btn, #orderSaveBtn, #orderResetBtn, #setup button, #bracketOptions input'), function (b) {
      b.disabled = state.busy;
    });
  }

  /** מריץ פעולה אחת בכל פעם, ומציג שגיאה במקום לזרוק. */
  async function guarded(action) {
    if (state.busy) return;
    state.busy = true;
    updateButtons();
    try {
      await action();
    } catch (error) {
      clearStatus();
      showResult('error', 'הפעולה נכשלה', [describeError(error)]);
    } finally {
      state.busy = false;
      clearStatus();
      updateButtons();
    }
  }

  // ---------------------------------------------------------------- דיאלוג אישור

  function confirmDialog(options) {
    var modal = byId('modal');
    var title = byId('modalTitle');
    var body = byId('modalBody');
    var ok = byId('modalOk');
    var cancel = byId('modalCancel');
    title.textContent = options.title;
    body.textContent = '';
    options.lines.forEach(function (line) {
      body.appendChild(typeof line === 'string' ? node('p', null, line) : line);
    });
    ok.textContent = options.okText || 'אישור';
    cancel.textContent = options.cancelText || 'ביטול';
    ok.classList.toggle('btn-danger', !!options.danger);
    ok.disabled = false;
    cancel.disabled = false;
    var statusWasHidden = el.status.hidden;
    el.status.hidden = true;
    modal.hidden = false;
    body.scrollTop = 0;
    ok.focus();
    return new Promise(function (resolve) {
      function done(value) {
        modal.hidden = true;
        if (state.busy) el.status.hidden = statusWasHidden;
        ok.removeEventListener('click', onOk);
        cancel.removeEventListener('click', onCancel);
        document.removeEventListener('keydown', onKey, true);
        resolve(value);
      }
      function onOk() { done(true); }
      function onCancel() { done(false); }
      function onKey(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          done(false);
        }
      }
      ok.addEventListener('click', onOk);
      cancel.addEventListener('click', onCancel);
      document.addEventListener('keydown', onKey, true);
    });
  }

  // ---------------------------------------------------------------- עזרי DOM

  function byId(id) {
    return document.getElementById(id);
  }

  /** מבודד שם קובץ או נתיב בתוך משפט, כדי שהנקודה והסוגריים לא יזוזו. */
  function iso(text) {
    return '⁨' + text + '⁩';
  }

  /** האם [child] נמצאת בתוך [parent] (ולא זהה לה). בלי הבדל בין אותיות גדולות לקטנות, כמו ב-Windows. */
  function isInsidePath(child, parent) {
    var norm = function (p) { return String(p || '').replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase(); };
    var c = norm(child);
    var p = norm(parent);
    return !!p && c !== p && c.indexOf(p + '/') === 0;
  }

  /** שם במירכאות, מבודד מהמשפט שסביבו. */
  function q(text) {
    return iso('"' + text + '"');
  }

  /** נתיב של Windows משמאל לימין, וכל חלק עברי בו נשאר קריא. */
  function pathNode(path) {
    var span = document.createElement('span');
    span.setAttribute('dir', 'ltr');
    String(path).split(/([\\/])/).forEach(function (part) {
      if (part === '\\' || part === '/') span.appendChild(document.createTextNode(part));
      else if (part) span.appendChild(node('bdi', null, part));
    });
    return span;
  }

  function node(tag, className, text) {
    var n = document.createElement(tag);
    if (className) n.className = className;
    if (text != null) n.textContent = text;
    return n;
  }

  var ICONS = {
    folder: 'M3.5 7A2.5 2.5 0 0 1 6 4.5h3.4a1.5 1.5 0 0 1 1.06.44L12.2 6.7h5.8A2.5 2.5 0 0 1 20.5 9.2v8.3a2.5 2.5 0 0 1-2.5 2.5H6a2.5 2.5 0 0 1-2.5-2.5V7Z',
    close: 'M6.5 6.5l11 11M17.5 6.5l-11 11',
    check: 'M5 12.5l4.2 4.2L19 7',
    dot: 'M12 8.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7Z'
  };

  function svgIcon(name, className) {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', name === 'check' ? '2.4' : '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    if (className) svg.setAttribute('class', className);
    var path = document.createElementNS(ns, 'path');
    path.setAttribute('d', ICONS[name]);
    svg.appendChild(path);
    return svg;
  }
})();
