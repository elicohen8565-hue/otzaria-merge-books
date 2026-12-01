/* מיזוג ספרים — הממשק והחיבור לאוצריא. הלוגיקה עצמה ב-merge-core.js. */
(function () {
  'use strict';

  var Core = window.MergeCore;
  var STORAGE_FOLDERS = 'folders';
  var STORAGE_LABELS = 'labels';
  var STORAGE_JOURNAL = 'journal';
  var STORAGE_ORDER = 'order';
  var STORAGE_CHOSEN = 'chosen';
  var STORAGE_WELCOMED = 'welcomed';
  var STORAGE_SETTINGS = 'settings';
  // שינויי שם שהתחילו ועוד לא נשמרו ביומן המלא: { תיקייה: { נתיב חדש: נתיב מקורי } }.
  var STORAGE_PENDING = 'pending';
  // תיקיות שהוסרו מהרשימה כשהיה בהן מיזוג: { נתיב באותיות קטנות: שם }.
  var STORAGE_DETACHED = 'detached';
  var STORAGE_SCHEMA = 'schema';
  var SCHEMA = 2;
  var MAX_GROUPS_SHOWN = 300;
  var MAX_RENAMES_SHOWN = 200;
  var MAX_SCAN_DIRS = 20000;
  var MAX_SCAN_DEPTH = 40;
  var SAVE_EVERY = 10;
  // בכל כמה שינויי שם מעדכנים גם את הגיבוי שבקובץ הגרסאות, כשמשנים הרבה שמות.
  var BACKUP_EVERY = 250;
  var LIST_EXTENSIONS = Core.BOOK_EXTENSIONS.concat(['csv']);
  // מסך הכלים, בתפריט של אריח התוסף.
  var SETTINGS_PATH = 'מסך "כלים", בתפריט של "מיזוג ספרים" ← "ניהול הרשאות"';
  var DELETE_PATH = 'מסך "כלים", בתפריט של "מיזוג ספרים" ← "מחק תוסף"';
  var USER_FOLDERS_PATH = 'הגדרות ← ספרייה ← ספרים אישיים';

  var PERMISSIONS = {
    read: 'fs.user_files.read',
    write: 'fs.user_files.write',
    tree: 'library.books.read',
    refresh: 'library.refresh'
  };

  var state = {
    folders: [],
    granted: null,
    busy: false,
    activeFolders: new Set(),
    // הרשימה שמוצגת עכשיו: { scan, afterMerge }.
    shown: null,
    pending: {},
    // לכל תיקייה: { נתיב: שם גרסה } של קבצים בלי סוגריים ששם הגרסה שלהם ידוע.
    labels: {},
    // לכל תיקייה: { נתיב נוכחי: נתיב מקורי } של כל קובץ שהתוסף שינה את שמו.
    journal: {},
    orderText: Core.DEFAULT_ORDER_TEXT,
    // לכל תיקייה: { מפתח ספר: נתיב הגרסה שהמשתמש בחר כברירת מחדל }.
    chosen: {},
    // naming: 'all' — שם הספר לכל הגרסאות; 'first' — רק לראשונה; 'none' — שמות הקבצים לא משתנים.
    // rootFiles: קבצים שיושבים ישר בתיקייה הראשית ויוצרים "ספרים אישיים" בעמוד הבית —
    // 'ask' (עוד לא נשאל), 'hide' (מוסתרים מאוצריא בכל מיזוג) או 'show'.
    settings: { naming: 'all', rootFiles: 'ask' },
    detached: {},
    // האם הערכים האלה כבר היו באחסון (אחרת אפשר לשחזר אותם מהגיבוי שבתיקייה).
    stored: { order: false, settings: false },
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
    el.scanBtn = byId('scanBtn');
    el.mergeBtn = byId('mergeBtn');
    el.undoBtn = byId('undoBtn');
    el.uninstallBtn = byId('uninstallBtn');
    el.uninstallNote = byId('uninstallNote');
    el.status = byId('status');
    el.statusTitle = byId('statusTitle');
    el.statusText = byId('statusText');
    el.result = byId('result');
    el.preview = byId('preview');
    el.content = document.querySelector('.app-content');
    el.namingClean = byId('namingClean');
    el.namingFirst = byId('namingFirst');
    el.namingBrackets = byId('namingBrackets');
    el.rootFilesHide = byId('rootFilesHide');
    el.orderInput = byId('orderInput');
    el.orderNote = byId('orderNote');

    el.addFolderBtn.addEventListener('click', function () { guarded(addFolder); });
    el.scanBtn.addEventListener('click', function () { guarded(runScan); });
    el.mergeBtn.addEventListener('click', function () { guarded(function () { return runMerge({}); }); });
    el.undoBtn.addEventListener('click', function () { guarded(function () { return runUndo(false); }); });
    el.uninstallBtn.addEventListener('click', function () { guarded(function () { return runUndo(true); }); });
    byId('orderSaveBtn').addEventListener('click', function () { guarded(function () { return saveOrder(false); }); });
    byId('orderResetBtn').addEventListener('click', function () { guarded(function () { return saveOrder(true); }); });
    el.namingClean.addEventListener('change', function () { guarded(function () { return changeNaming('all'); }); });
    el.namingFirst.addEventListener('change', function () { guarded(function () { return changeNaming('first'); }); });
    el.namingBrackets.addEventListener('change', function () { guarded(function () { return changeNaming('none'); }); });
    el.rootFilesHide.addEventListener('change', function () {
      var hide = el.rootFilesHide.checked;
      guarded(function () { return changeRootFiles(hide); });
    });

    var version = byId('versionLine');
    if (version && state.version) version.textContent = 'מיזוג ספרים · גרסה ' + state.version;

    loadState().then(function () {
      renderFolders();
      renderSettings();
      updatePermissionNotice();
      updateButtons();
      return checkActiveMerges();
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
    'fs.pickUserFolder': function (a) { return Otzaria.call('fs.pickUserFolder', a); },
    'fs.revokeFolder': function (a) { return Otzaria.call('fs.revokeFolder', a); },
    'fs.listUserFolder': function (a) { return Otzaria.call('fs.listUserFolder', a); },
    'fs.readTextFile': function (a) { return Otzaria.call('fs.readTextFile', a); },
    'fs.openFolderFile': function (a) { return Otzaria.call('fs.openFolderFile', a); },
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
    if (code === 'error.unknown_method') return 'גרסת אוצריא שלך ישנה מדי לתוסף הזה. עדכן את אוצריא לגרסה 0.9.98 ומעלה.';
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
    state.labels = plainObject(await call('storage.get', { key: STORAGE_LABELS }));
    state.journal = plainObject(await call('storage.get', { key: STORAGE_JOURNAL }));
    state.pending = plainObject(await call('storage.get', { key: STORAGE_PENDING }));
    state.detached = plainObject(await call('storage.get', { key: STORAGE_DETACHED }));
    state.chosen = plainObject(await call('storage.get', { key: STORAGE_CHOSEN }));
    var order = await call('storage.get', { key: STORAGE_ORDER });
    state.stored.order = typeof order === 'string';
    if (typeof order === 'string' && Core.parseOrder(order).length) state.orderText = order;
    var settings = await call('storage.get', { key: STORAGE_SETTINGS });
    state.stored.settings = !!(settings && (Core.NAMINGS.indexOf(settings.naming) >= 0 || typeof settings.keepBrackets === 'boolean'));
    state.settings.naming = namingOf(settings);
    state.settings.rootFiles = rootFilesOf(settings);
    el.orderInput.value = state.orderText;
    var schema = await call('storage.get', { key: STORAGE_SCHEMA });
    if (schema !== SCHEMA) await call('storage.set', { key: STORAGE_SCHEMA, value: SCHEMA });
  }

  /** אפשרות השמות מתוך הגדרות שמורות (גם של גרסה קודמת, שבה היה רק keepBrackets). */
  function namingOf(settings) {
    if (settings && Core.NAMINGS.indexOf(settings.naming) >= 0) return settings.naming;
    return settings && settings.keepBrackets === true ? 'none' : 'all';
  }

  var ROOT_FILES_CHOICES = ['ask', 'hide', 'show'];

  function rootFilesOf(settings) {
    return settings && ROOT_FILES_CHOICES.indexOf(settings.rootFiles) >= 0 ? settings.rootFiles : 'ask';
  }

  function saveSettings() {
    state.stored.settings = true;
    // keepBrackets נשמר גם הוא, בשביל גרסה ישנה של התוסף אם תותקן שוב.
    return call('storage.set', { key: STORAGE_SETTINGS, value: {
      naming: state.settings.naming,
      keepBrackets: state.settings.naming === 'none',
      rootFiles: state.settings.rootFiles
    } });
  }

  function saveFolders() {
    return call('storage.set', { key: STORAGE_FOLDERS, value: state.folders });
  }

  function savePending() {
    return call('storage.set', { key: STORAGE_PENDING, value: state.pending });
  }

  function saveDetached() {
    return call('storage.set', { key: STORAGE_DETACHED, value: state.detached });
  }

  function pathKey(path) {
    return String(path || '').replace(/[\\/]+$/, '').toLowerCase();
  }

  /** שמות התיקיות שהוסרו מהרשימה כשעוד היה בהן מיזוג. */
  function detachedNames() {
    return Object.keys(state.detached).map(function (k) { return String(state.detached[k] || k); });
  }

  function saveChosen() {
    return call('storage.set', { key: STORAGE_CHOSEN, value: state.chosen });
  }

  /** שומר את שמות הגרסאות ואת יומן השמות של כל התיקיות. */
  async function saveMemory() {
    await call('storage.set', { key: STORAGE_LABELS, value: state.labels });
    await call('storage.set', { key: STORAGE_JOURNAL, value: state.journal });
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
    el.orderNote.textContent = 'הסדר נשמר: ' + parsed.map(function (o) { return o.name; }).join(' ← ') + ' ← כל השאר. הוא ייכנס לתוקף במיזוג הבא.';
    // הרשימה "מה יתמזג" מתעדכנת מיד לפי הסדר החדש.
    if (state.shown && !state.shown.afterMerge) redrawPreview(null);
  }

  /** ההגדרות שנשמרות כגיבוי בקובץ הגרסאות של התיקייה. */
  function settingsBackup(token) {
    return {
      v: SCHEMA,
      naming: state.settings.naming,
      keepBrackets: state.settings.naming === 'none',
      rootFiles: state.settings.rootFiles,
      order: state.orderText,
      chosen: state.chosen[token] || {}
    };
  }

  /**
   * התוסף הותקן מחדש (או שהנתונים שלו אופסו) ובתיקייה יש מיזוג קודם שלו:
   * ההגדרות חוזרות מהגיבוי שבקובץ הגרסאות — רק מה שלא נשמר באחסון מאז.
   */
  async function adoptBackup(token, backup) {
    if (!backup) return;
    if (!state.stored.order && typeof backup.order === 'string' && Core.parseOrder(backup.order).length) {
      state.orderText = backup.order;
      el.orderInput.value = state.orderText;
      await call('storage.set', { key: STORAGE_ORDER, value: state.orderText });
      state.stored.order = true;
    }
    if (!state.stored.settings && (Core.NAMINGS.indexOf(backup.naming) >= 0 || typeof backup.keepBrackets === 'boolean')) {
      state.settings.naming = namingOf(backup);
      state.settings.rootFiles = rootFilesOf(backup);
      await saveSettings();
      renderSettings();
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

  /** בפתיחה הראשונה אחרי ההתקנה: מציע לבחור תיקייה ומראה מה יתמזג, בלי לשנות דבר. */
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
          'התוסף ממזג קבצים אישיים באותו שם לספר אחד עם גרסאות, וקבצים שיש לאוצריא ספר בשמם מצטרפים אליו כגרסאות.',
          'צריך לבחור פעם אחת את התיקייה של הספרים האישיים שלך. אחר כך תראה מה עומד להתמזג, לפני שמשהו משתנה.',
          'אם כבר מיזגת בעבר בתיקייה הזו, התוסף ימצא את המיזוג הקודם ויזכור אותו.'
        ],
        okText: 'בחר תיקייה',
        cancelText: 'לא עכשיו'
      });
      if (!go) return;
      var before = state.folders.length;
      await addFolder();
      if (state.folders.length > before) await runScan();
    });
  }

  async function addFolder() {
    var picked = await call('fs.pickUserFolder', { title: 'בחר תיקיית ספרים אישיים' });
    if (!picked || picked.cancelled) return;
    var exists = state.folders.some(function (f) { return f.folderToken === picked.folderToken; });
    // תיקייה בתוך תיקייה שברשימה (או להפך) הייתה מקבלת שני קובצי גרסאות על אותם קבצים.
    var overlap = exists ? null : state.folders.filter(function (f) {
      return isInsidePath(picked.path, f.path) || isInsidePath(f.path, picked.path);
    })[0];
    if (overlap) {
      clearOutput();
      showResult('error', 'התיקייה לא נוספה', [isInsidePath(picked.path, overlap.path)
        ? 'התיקייה ' + q(picked.name) + ' נמצאת בתוך ' + q(overlap.name) + ', שכבר ברשימה. אין צורך להוסיף אותה: התוסף בודק גם את כל התיקיות שבתוך ' + q(overlap.name) + '.'
        : 'התיקייה ' + q(picked.name) + ' מכילה את ' + q(overlap.name) + ', שכבר ברשימה. כדי לעבוד עם התיקייה הגדולה, הסר קודם את ' + q(overlap.name) + ' מהרשימה. אם כבר מיזגת בה, לחץ קודם "בטל מיזוג".']);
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
      if (state.detached[pathKey(picked.path)] !== undefined) {
        delete state.detached[pathKey(picked.path)];
        await saveDetached();
      }
    }
    renderFolders();
    clearOutput();
    updateButtons();
    await checkActiveMerges();
  }

  async function removeFolder(folder) {
    var token = folder.folderToken;
    var lines = ['התיקייה ' + q(folder.name) + ' תוסר מהרשימה של התוסף. הקבצים עצמם לא יימחקו ולא ישתנו.'];
    if (state.activeFolders.has(token)) {
      lines.push('המיזוג שכבר נעשה בתיקייה הזו יישאר בתוקף, והשמות המקוריים נשארים שמורים בקובץ הגרסאות שבה. כדי לבטל את המיזוג ולהחזיר את שמות הקבצים, לחץ קודם "בטל מיזוג".');
    }
    var ok = await confirmDialog({ title: 'הסרת תיקייה', lines: lines, okText: 'הסר' });
    if (!ok) return;
    state.folders = state.folders.filter(function (f) { return f.folderToken !== token; });
    if (state.activeFolders.has(token)) {
      // כדי להזכיר אותה כשמכינים את התוסף להסרה.
      state.detached[pathKey(folder.path || folder.name)] = folder.name;
      await saveDetached();
    }
    state.activeFolders.delete(token);
    // היומן וההגדרות שמורים גם בקובץ הגרסאות שבתיקייה, ולכן לא הולכים לאיבוד.
    delete state.labels[token];
    delete state.journal[token];
    delete state.chosen[token];
    delete state.pending[token];
    await saveFolders();
    await saveMemory();
    await saveChosen();
    await savePending();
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
      var badge = node('span', 'folder-badge', 'ממוזגת');
      badge.hidden = !state.activeFolders.has(folder.folderToken);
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

  // ---------------------------------------------------------------- סריקה

  /** כל הקבצים בתיקייה, רמה אחר רמה. */
  async function listFolderTree(folder, onProgress) {
    var files = [];
    var versionFiles = [];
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
          if (Core.isVersionsFileName(entry.name)) versionFiles.push(entry);
          else files.push({ path: entry.path, name: entry.name });
        }
      });
      if (onProgress) onProgress(dirs, files.length);
    }
    return { files: files, versionFiles: versionFiles, truncated: truncated };
  }

  async function readFolderText(folder, relativePath) {
    var opened = await call('fs.openFolderFile', { folderToken: folder.folderToken, path: relativePath });
    return call('fs.readTextFile', { token: opened.token });
  }

  /**
   * קובצי הגרסאות שבתיקייה: הקובץ של התוסף (בשורש בלבד), קבצים של המשתמש
   * — שהתוסף לא נוגע בקבצים שהם מגדירים — וקבצים של התוסף במקום לא נכון.
   */
  async function inspectVersionFiles(folder, versionFiles) {
    var info = {
      pluginPath: null, pluginRows: 0, records: [], csvLabels: {}, journal: {}, backup: null,
      takenNames: [], excluded: new Set(), misplaced: [], nested: [], nestedJournal: {}, nestedLabels: {}, unreadable: []
    };
    for (var i = 0; i < versionFiles.length; i++) {
      var entry = versionFiles[i];
      var atRoot = entry.path.indexOf('/') < 0;
      var text;
      try {
        text = await readFolderText(folder, entry.path);
      } catch (e) {
        info.unreadable.push(entry.path);
        if (atRoot) info.takenNames.push(entry.name);
        continue;
      }
      if (Core.isPluginCsv(text)) {
        if (atRoot && !info.pluginPath) {
          info.pluginPath = entry.path;
          var records = Core.parseCsvRecords(text).slice(1);
          info.records = records;
          info.pluginRows = records.length;
          // שמות הגרסה של קבצים בלי סוגריים: משורות הזיכרון הישנות, ומשורות הגרסאות עצמן.
          info.csvLabels = Object.assign(Core.labelsFromRecords(records), Core.parseMemory(text));
          info.journal = Core.parseJournal(text);
          info.backup = Core.parseBackupSettings(text);
        } else {
          // קובץ של התוסף בתת-תיקייה: נשמר שם בטעות, או נשאר ממיזוג שנעשה בתת-התיקייה
          // כשהיא הייתה ברשימה בפני עצמה. השמות המקוריים שבו נשמרים, ביחס לתיקייה שברשימה.
          info.misplaced.push(entry.path);
          var prefix = entry.path.slice(0, entry.path.lastIndexOf('/') + 1);
          var nestedJournal = Core.parseJournal(text);
          var nestedLabels = Object.assign(Core.labelsFromRecords(Core.parseCsvRecords(text).slice(1)), Core.parseMemory(text));
          Object.keys(nestedJournal).forEach(function (to) { info.nestedJournal[prefix + to] = prefix + nestedJournal[to]; });
          Object.keys(nestedLabels).forEach(function (p) { info.nestedLabels[prefix + p] = nestedLabels[p]; });
          info.nested.push({ path: entry.path, names: Object.keys(nestedJournal).length });
        }
        continue;
      }
      if (atRoot) info.takenNames.push(entry.name);
      Core.declaredPathsInUserCsv(entry.path, text).forEach(function (p) { info.excluded.add(p); });
    }
    return info;
  }

  /** עץ הספרייה, פעם אחת לכל פעולה: האינדקסים של התוכנית, והתיקיות שבעמוד הבית. */
  async function loadCatalog() {
    if (!hasPermission(PERMISSIONS.tree)) return { index: null, companions: null, home: [] };
    try {
      var tree = await call('library.getTree', { includeBooks: true });
      return {
        index: Core.buildCatalogIndex(tree),
        companions: Core.buildCompanionIndex(tree),
        home: Core.personalHomeFolders(tree),
        rootTitles: Core.personalRootBookTitles(tree),
        tree: tree
      };
    } catch (e) {
      return { index: null, companions: null, home: [] };
    }
  }

  /**
   * הזיכרון של תיקייה: יומן השמות המקוריים, ושמות גרסה של קבצים בלי סוגריים.
   * האחסון של התוסף הוא העיקר; הגיבוי שבקובץ הגרסאות משמש כשהאחסון ריק
   * (התקנה מחדש של התוסף, איפוס הנתונים שלו, או תיקייה שנוספה מחדש).
   * לקבצים ששמם שונה בגרסה ישנה של התוסף, שלא שמרה יומן, היומן משוחזר.
   */
  function folderMemory(folder, files, versions) {
    var token = folder.folderToken;
    var fromStorage = state.journal[token] !== undefined;
    var labels = Object.assign({}, versions.nestedLabels, state.labels[token] !== undefined ? state.labels[token] : versions.csvLabels);
    var journal = Object.assign({}, versions.nestedJournal, fromStorage ? state.journal[token] : versions.journal);
    // שינויי שם שנרשמו מראש ולא הגיעו ליומן (הפעולה נקטעה): הם חדשים יותר מהיומן.
    // רישום של שינוי שלא בוצע בפועל מצביע על קובץ שלא קיים, וההחזרה מדלגת עליו.
    var pending = state.pending[token] || {};
    Object.keys(pending).forEach(function (to) {
      if (pending[to] !== to) journal[to] = pending[to];
    });
    var history = !!(versions.pluginPath || versions.misplaced.length ||
      Object.keys(state.labels[token] || {}).length || Object.keys(journal).length);
    if (history) {
      var paths = files.map(function (f) { return f.path; });
      Object.assign(journal, Core.legacyJournal(paths, labels, journal));
    }
    var recovered = !fromStorage && !!versions.pluginPath &&
      (Object.keys(versions.journal).length > 0 || versions.pluginRows > 0 || !!versions.backup);
    return { labels: labels, journal: journal, recovered: recovered };
  }

  function chosenFor(token) {
    var chosen = state.chosen[token] || {};
    var paths = {};
    Object.keys(chosen).forEach(function (key) {
      if (typeof chosen[key] === 'string') paths[key] = chosen[key];
    });
    return paths;
  }

  /** סורק תיקייה אחת. withPlan: גם תוכנית מיזוג (בביטול אין בה צורך). */
  async function scanFolder(folder, catalog, withPlan) {
    var result = { folder: folder, plan: null, error: null };
    try {
      setStatus('סורק את ' + q(folder.name) + '…');
      var tree = await listFolderTree(folder, function (dirs, files) {
        setStatus('סורק את ' + q(folder.name) + '… ' + files + ' קבצים ב-' + dirs + ' תיקיות');
      });
      var versions = await inspectVersionFiles(folder, tree.versionFiles);
      var memory = folderMemory(folder, tree.files, versions);
      result.versions = versions;
      result.truncated = tree.truncated;
      result.files = tree.files;
      result.labels = memory.labels;
      result.journal = memory.journal;
      result.targetName = chooseTargetName(versions);
      if (memory.recovered) {
        await adoptBackup(folder.folderToken, versions.backup);
        result.recovered = true;
      }
      if (withPlan) {
        planFor(result, catalog);
        if (memory.recovered && !versions.backup) inferChosen(result, catalog);
      }
      if (memory.recovered) await rememberRecovered(result);
    } catch (e) {
      result.error = e;
    }
    return result;
  }

  /** הזיכרון שנמצא בגיבוי נשמר מעכשיו באחסון של התוסף. */
  async function rememberRecovered(r) {
    var token = r.folder.folderToken;
    state.journal[token] = Object.assign({}, r.journal);
    var kept = {};
    Object.keys(r.labels || {}).forEach(function (p) {
      var parsed = Core.parseBookFileName(Core.basenameOf(p));
      if (parsed && !parsed.bracketed && r.labels[p] && !Core.isPlaceholderLabel(r.labels[p])) kept[p] = r.labels[p];
    });
    state.labels[token] = kept;
    await saveMemory();
    if (state.chosen[token] === undefined) {
      state.chosen[token] = {};
      await saveChosen();
    }
  }

  /**
   * קובץ גרסאות ישן (בלי שורת הגדרות): ברירת המחדל שהייתה בו — הספר הראשי
   * בספר אישי, או הגרסה הראשונה בספר של אוצריא — נשארת ברירת המחדל.
   */
  function inferChosen(r, catalog) {
    var previous = new Set();
    var best = {};
    (r.versions.records || []).forEach(function (rec) {
      var cells = rec.cells || [];
      var primary = cells[0];
      var version = cells[1];
      var source = (cells[5] || '').trim();
      if (!version) return;
      if (!source || source === 'אישי' || source === 'user') {
        if (primary === version) previous.add(version);
        return;
      }
      var priority = parseFloat(cells[4]);
      var key = primary + '\u0001' + (cells[6] || '');
      if (!best[key] || (priority || 0) > best[key].priority) best[key] = { path: version, priority: priority || 0 };
    });
    Object.keys(best).forEach(function (k) { previous.add(best[k].path); });
    var token = r.folder.folderToken;
    var chosen = Object.assign({}, state.chosen[token] || {});
    var changed = false;
    r.plan.groups.forEach(function (g) {
      if (chosen[g.key]) return;
      var prev = g.members.filter(function (m) { return previous.has(m.path); })[0];
      if (prev && prev !== g.primary) {
        chosen[g.key] = prev.path;
        changed = true;
      }
    });
    if (changed) {
      state.chosen[token] = chosen;
      planFor(r, catalog);
    }
  }

  /** מחשב את תוכנית המיזוג ואת שינויי השם של תיקייה מתוך סריקה שכבר נעשתה. */
  function planFor(r, catalog) {
    catalog = catalog || {};
    // קבצים שהתוסף הסתיר מאוצריא (נקודה בתחילת השם): רשימת התיקייה לא מראה אותם,
    // אבל הם עדיין שם, והיומן יודע להחזיר אותם.
    r.hiddenPaths = hiddenJournalPaths(r.journal);
    r.stray = Core.strayRootFiles(r.files, catalog.rootTitles);
    var hide = state.settings.rootFiles === 'hide';
    var strayNow = hide ? new Set(r.stray) : new Set();
    r.plan = Core.planFolder({
      files: hide ? r.files.filter(function (f) { return !strayNow.has(f.path); }) : r.files,
      journal: r.journal,
      catalogIndex: catalog.index || null,
      companionIndex: catalog.companions || null,
      excludedPaths: r.versions.excluded,
      knownLabels: r.labels,
      order: Core.parseOrder(state.orderText),
      preferredPrimaries: chosenFor(r.folder.folderToken)
    });
    var paths = r.files.map(function (f) { return f.path; });
    r.names = Core.planNames(r.plan, paths, { journal: r.journal, naming: state.settings.naming });
    if (hide) {
      r.stray.forEach(function (p) { r.names.targets[p] = Core.hiddenNameFor(p); });
    } else {
      r.hiddenPaths.forEach(function (p) { r.names.targets[p] = r.journal[p]; });
    }
    r.moves = Core.planMoves(paths.concat(r.hiddenPaths), r.names.targets);
  }

  /** הקבצים שהתוסף הסתיר מאוצריא: ביומן, ושמם (בלי התיקייה) מתחיל בנקודה. */
  function hiddenJournalPaths(journal) {
    return Object.keys(journal || {}).filter(function (p) {
      return Core.basenameOf(p).charAt(0) === '.' && journal[p] !== p;
    });
  }

  /** מצייר מחדש את הרשימה שמוצגת עכשיו, בלי לסרוק שוב ובלי לזוז במקום בעמוד. */
  function redrawPreview(replanToken) {
    var shown = state.shown;
    if (!shown) return;
    shown.scan.results.forEach(function (r) {
      if (!r.error && r.plan && (!replanToken || r.folder.folderToken === replanToken)) planFor(r, shown.scan.catalog);
    });
    var y = el.content.scrollTop;
    renderPreview(shown.scan, shown.afterMerge);
    el.content.scrollTop = y;
  }

  /** המקום בעמוד של ספר ברשימה, כדי להחזיר אותו לאותו מקום אחרי שהרשימה מצוירת מחדש. */
  function groupAnchor(key) {
    var node = groupNodeByKey(key);
    return node ? { key: key, top: node.getBoundingClientRect().top } : null;
  }

  function restoreGroupAnchor(anchor) {
    var node = anchor && groupNodeByKey(anchor.key);
    if (node) el.content.scrollTop += node.getBoundingClientRect().top - anchor.top;
  }

  function groupNodeByKey(key) {
    var nodes = el.preview.querySelectorAll('.group');
    for (var i = 0; i < nodes.length; i++) if (nodes[i].dataset.key === key) return nodes[i];
    return null;
  }

  /** מביא לתצוגה את התוצאה של פעולה שהתחילה בחלק אחר של העמוד. */
  function revealResult() {
    if (!el.result.firstChild) return;
    var box = el.result.getBoundingClientRect();
    var view = el.content.getBoundingClientRect();
    if (box.top >= view.top && box.top <= view.bottom - 80) return;
    el.result.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  /** סורק את כל התיקיות. */
  async function scanAll() {
    setStatus('קורא את עץ הספרייה…');
    var catalog = await loadCatalog();
    var results = [];
    for (var i = 0; i < state.folders.length; i++) {
      results.push(await scanFolder(state.folders[i], catalog, true));
    }
    return { results: results, catalogAvailable: !!catalog.index, catalog: catalog };
  }

  /** שם הקובץ שהתוסף יכתוב בשורש התיקייה. null כששני השמות תפוסים. */
  function chooseTargetName(versions) {
    if (versions.pluginPath) return versions.pluginPath;
    for (var i = 0; i < Core.VERSIONS_FILE_NAMES.length; i++) {
      var name = Core.VERSIONS_FILE_NAMES[i];
      if (versions.takenNames.indexOf(name) < 0) return name;
    }
    return null;
  }

  /** בדיקה קלה: באילו תיקיות כבר יש מיזוג (קובץ של התוסף, או שמות שהוא שינה). */
  async function checkActiveMerges() {
    if (!hasPermission(PERMISSIONS.read)) return;
    var active = new Set();
    for (var i = 0; i < state.folders.length; i++) {
      var folder = state.folders[i];
      if (Object.keys(state.journal[folder.folderToken] || {}).length || Object.keys(state.pending[folder.folderToken] || {}).length) {
        active.add(folder.folderToken);
        continue;
      }
      try {
        var listing = await call('fs.listUserFolder', { folderToken: folder.folderToken, path: '', extensions: ['csv'] });
        var roots = (listing.entries || []).filter(function (e) {
          return e.type === 'file' && Core.isVersionsFileName(e.name);
        });
        for (var j = 0; j < roots.length; j++) {
          if (pluginCsvInUse(await readFolderText(folder, roots[j].path))) active.add(folder.folderToken);
        }
      } catch (e) {
        // התיקייה לא זמינה כרגע — נטפל בזה בסריקה.
      }
    }
    state.activeFolders = active;
    renderFolders();
    updateButtons();
  }

  /** קובץ של התוסף שיש בו מיזוג: שורות גרסאות, או שמות מקוריים לשחזור. */
  function pluginCsvInUse(text) {
    if (!Core.isPluginCsv(text)) return false;
    return Core.parseCsvRecords(text).length > 1 ||
      Object.keys(Core.parseJournal(text)).length > 0 ||
      Object.keys(Core.parseMemory(text)).length > 0;
  }

  // ---------------------------------------------------------------- שינויי שם

  function absolutePath(folder, relative) {
    var root = String(folder.path || '');
    var sep = root.indexOf('\\') >= 0 ? '\\' : '/';
    return root.replace(/[\\/]+$/, '') + sep + relative.split('/').join(sep);
  }

  var RENAME_FAILED = 'לא הצלחתי לשנות את שם הקובץ. אם הספר פתוח באוצריא או בתוכנה אחרת, סגור אותו ונסה שוב.';

  function renameProblem(fileName, error) {
    return q(fileName) + ': ' + (error && error.code === 'error.forbidden' ? describeError(error) : RENAME_FAILED);
  }

  /**
   * מבצע שינוי שם אחד ומעדכן מיד את כל מה שתלוי בו: רשימת הקבצים, היומן,
   * שמות הגרסאות והבחירות של המשתמש. כך כל שינוי שבוצע — גם אם הפעולה
   * נקטעה באמצע — נשאר רשום ואפשר להחזיר אותו.
   */
  async function renameTracked(r, from, to) {
    var token = r.folder.folderToken;
    // רישום מראש, לפני השינוי עצמו: גם אם אוצריא תיסגר באמצע, השינוי הזה ידוע.
    var original = r.journal[from] || from;
    var pending = state.pending[token] || (state.pending[token] = {});
    var logged = original !== to;
    if (logged) {
      pending[to] = original;
      await savePending();
    }
    await pace();
    try {
      await call('fs.moveEntry', { from: absolutePath(r.folder, from), to: absolutePath(r.folder, to) });
    } catch (e) {
      if (logged) {
        delete pending[to];
        try { await savePending(); } catch (ignored) { /* הרישום יתנקה בשמירה הבאה */ }
      }
      throw e;
    }
    r.files.forEach(function (f) {
      if (f.path === from) {
        f.path = to;
        f.name = Core.basenameOf(to);
      }
    });
    Core.recordRename(r.journal, from, to);
    if (r.labels[from] !== undefined) {
      if (Core.parseBookFileName(Core.basenameOf(to)) && !Core.parseBookFileName(Core.basenameOf(to)).bracketed) r.labels[to] = r.labels[from];
      delete r.labels[from];
    }
    var chosen = state.chosen[token];
    if (chosen) {
      Object.keys(chosen).forEach(function (key) {
        if (chosen[key] === from) chosen[key] = to;
      });
    }
    r.renamed = (r.renamed || 0) + 1;
    if (r.renamed % SAVE_EVERY === 0) await persistFolderMemory(r);
  }

  /** שומר באחסון את הזיכרון של התיקייה: היומן, ושמות גרסה של קבצים בלי סוגריים. */
  async function persistFolderMemory(r) {
    var token = r.folder.folderToken;
    var kept = {};
    Object.keys(r.labels).forEach(function (p) {
      var parsed = Core.parseBookFileName(Core.basenameOf(p));
      if (parsed && !parsed.bracketed && r.labels[p] && !Core.isPlaceholderLabel(r.labels[p])) kept[p] = r.labels[p];
    });
    state.labels[token] = kept;
    state.journal[token] = Object.assign({}, r.journal);
    await saveMemory();
    // היומן המלא נשמר, ולכן הרישום המוקדם כבר לא נחוץ.
    if (state.pending[token]) {
      delete state.pending[token];
      await savePending();
    }
    if (state.chosen[token]) await saveChosen();
  }

  /**
   * מבצע רשימת שינויי שם לפי הסדר. קובץ שלא הצליח (למשל פתוח באוצריא) לא
   * עוצר את השאר; שינוי שהיעד שלו עדיין תפוס בגללו נדחה לפעם הבאה.
   */
  async function executeMoves(r, planned, verb) {
    var problems = [];
    var done = 0;
    var deferred = 0;
    var occupied = new Set(r.files.map(function (f) { return f.path.toLowerCase(); }));
    (r.hiddenPaths || hiddenJournalPaths(r.journal)).forEach(function (p) { occupied.add(p.toLowerCase()); });
    var total = planned.ops.length;
    if (total && !r.folder.path) {
      problems.push(iso(r.folder.name) + ': הנתיב של התיקייה לא ידוע. הסר אותה מהרשימה והוסף אותה שוב.');
      return { changed: false, done: 0, problems: problems, complete: false };
    }
    for (var i = 0; i < total; i++) {
      var op = planned.ops[i];
      if (!occupied.has(op.from.toLowerCase()) || occupied.has(op.to.toLowerCase())) {
        deferred++;
        continue;
      }
      try {
        setStatus(verb + ' ' + (i + 1) + ' מתוך ' + total + ': ' + q(Core.basenameOf(op.from)));
        await renameTracked(r, op.from, op.to);
        occupied.delete(op.from.toLowerCase());
        occupied.add(op.to.toLowerCase());
        done++;
        if (r.backupEvery && done % r.backupEvery === 0) await backupDuringMoves(r);
      } catch (e) {
        // קובץ שהתוסף הסתיר ושכבר לא קיים (המשתמש מחק אותו): אין מה להחזיר.
        if (Core.basenameOf(op.from).charAt(0) === '.' && r.journal[op.from] && isNotFound(e)) {
          delete r.journal[op.from];
          continue;
        }
        problems.push(renameProblem(Core.basenameOf(op.from), e));
      }
    }
    planned.blocked.forEach(function (b) {
      problems.push(q(Core.basenameOf(b.from)) + ': לא קיבל את השם ' + q(Core.basenameOf(b.to)) + ', כי כבר יש קובץ בשם הזה.');
    });
    if (deferred) {
      problems.push(deferred === 1
        ? 'קובץ אחד לא קיבל את שמו החדש, כי השם עדיין תפוס בגלל קובץ שלא הצליח. הוא יקבל אותו במיזוג הבא.'
        : deferred + ' קבצים לא קיבלו את שמם החדש, כי השם עדיין תפוס בגלל קובץ שלא הצליח. הם יקבלו אותו במיזוג הבא.');
    }
    await persistFolderMemory(r);
    return { changed: done > 0, done: done, problems: problems, complete: !problems.length };
  }

  /** באמצע הרבה שינויי שם: מעדכן את קובץ הגרסאות לפי השמות של עכשיו. */
  async function backupDuringMoves(r) {
    if (!r.versions || !r.versions.pluginPath) return;
    try {
      var snapshot = { folder: r.folder, files: r.files, journal: r.journal, labels: r.labels, versions: r.versions };
      planFor(snapshot, r.catalog);
      await writeVersionsFile(r, versionsCsvFor(r, snapshot.plan.groups));
    } catch (e) {
      // הגיבוי באמצע אינו חיוני: הקובץ נכתב שוב בסוף המיזוג.
    }
  }

  /** נותן לכל קובץ את השם שלו לפי התוכנית: שם הספר, או שמו המקורי. */
  function applyNames(r) {
    r.backupEvery = BACKUP_EVERY;
    return executeMoves(r, r.moves, 'משנה שם');
  }

  function isNotFound(e) {
    var text = String(e && (e.code || '') + ' ' + (e.message || e) || '');
    return /not_found|does not exist|cannot find/i.test(text);
  }

  /** מחזיר לכל קובץ שהתוסף שינה את שמו את השם המקורי שלו. */
  async function restoreNames(r) {
    r.hiddenPaths = hiddenJournalPaths(r.journal);
    var paths = r.files.map(function (f) { return f.path; }).concat(r.hiddenPaths);
    var planned = Core.planRestore(paths, r.journal);
    planned.missing.forEach(function (p) { delete r.journal[p]; });
    r.backupEvery = 0;
    return executeMoves(r, planned, 'מחזיר שם');
  }

  // ---------------------------------------------------------------- הגדרות

  function renderSettings() {
    el.namingClean.checked = state.settings.naming === 'all';
    el.namingFirst.checked = state.settings.naming === 'first';
    el.namingBrackets.checked = state.settings.naming === 'none';
    el.rootFilesHide.checked = state.settings.rootFiles === 'hide';
  }

  /** להסתיר מאוצריא קבצים שיושבים ישר בתיקייה הראשית, או להחזיר אותם. */
  async function changeRootFiles(hide) {
    var next = hide ? 'hide' : 'show';
    if (state.settings.rootFiles === next) return;
    if (!state.activeFolders.size) {
      // עוד אין מיזוג: הבחירה תחול ב"מזג עכשיו".
      state.settings.rootFiles = next;
      await saveSettings();
      renderSettings();
      redrawPreview(null);
      return;
    }
    var ok = await confirmDialog({
      title: hide ? 'הסתרת קבצים מהתיקייה הראשית' : 'החזרת הקבצים מהתיקייה הראשית',
      lines: [hide
        ? 'קבצים שיושבים ישר בתיקייה הראשית יקבלו נקודה בתחילת השם, ואוצריא לא תציג אותם. כך התיקייה "ספרים אישיים" לא תופיע בעמוד הבית. מעכשיו זה יקרה לבד בכל "מזג עכשיו".'
        : 'הקבצים שהתוסף הסתיר יחזרו לשמם, ואוצריא תציג אותם שוב בתיקייה "ספרים אישיים" שבעמוד הבית.',
        'השינוי יחול עכשיו, יחד עם מיזוג מחדש.'],
      okText: 'החל ומזג'
    });
    if (!ok) {
      renderSettings();
      return;
    }
    state.settings.rootFiles = next;
    await saveSettings();
    renderSettings();
    await runMerge({ confirmed: true });
    revealResult();
  }

  var NAMING_DIALOGS = {
    all: {
      title: 'שם הספר לכל הגרסאות',
      lines: [
        'כל PDF של ספר שיש לו ספר טקסט באוצריא יקבל את שם הספר, ולכן לכל הגרסאות יוצגו המפרשים והקישורים. כשיש כמה גרסאות באותה תיקייה, הן מקבלות רווח אחד או יותר לפני הסיומת. בספר אישי, הקובץ הראשי יקבל את שם הספר.',
        'שם המהדורה לא נמחק: הוא נשמר ברשימת הגרסאות, ו"בטל מיזוג" מחזיר את שם הקובץ המקורי.'
      ]
    },
    first: {
      title: 'שם הספר רק לגרסה הראשונה',
      lines: [
        'רק ה-PDF הראשון בסדר הגרסאות של כל ספר (ובספר אישי, הקובץ הראשי) יקבל את שם הספר, ואיתו את המפרשים והקישורים. לשאר הגרסאות יחזור השם עם הסוגריים, ולהן לא יוצגו המפרשים.',
        'שם המהדורה לא נמחק: הוא נשמר ברשימת הגרסאות, ו"בטל מיזוג" מחזיר את שם הקובץ המקורי.'
      ]
    },
    none: {
      title: 'שמות הקבצים לא משתנים',
      lines: [
        'כל קובץ שהתוסף שינה את שמו יחזור לשם המקורי שלו, והתוסף לא ישנה יותר שמות של קבצים.',
        'שים לב: לקובץ PDF ששמו כולל סוגריים, אוצריא לא מציגה את המפרשים והקישורים של ספר הטקסט.'
      ]
    }
  };

  /** בחירה איך התוסף קורא לקבצים: שם הספר לכל הגרסאות, רק לראשונה, או בלי שינוי. */
  async function changeNaming(naming) {
    if (state.settings.naming === naming) return;
    if (!state.activeFolders.size) {
      // עוד אין מיזוג: שומרים את הבחירה, והיא תחול ב"מזג עכשיו".
      state.settings.naming = naming;
      await saveSettings();
      renderSettings();
      redrawPreview(null);
      return;
    }
    var dialog = NAMING_DIALOGS[naming];
    var ok = await confirmDialog({
      title: dialog.title,
      lines: dialog.lines.concat(['השינוי יחול עכשיו, יחד עם מיזוג מחדש. אם אחד הספרים פתוח באוצריא, סגור אותו קודם.']),
      okText: 'החל ומזג'
    });
    if (!ok) {
      renderSettings();
      return;
    }
    state.settings.naming = naming;
    await saveSettings();
    renderSettings();
    await runMerge({ confirmed: true });
    revealResult();
  }

  // ---------------------------------------------------------------- פעולות

  async function runScan() {
    clearOutput();
    setStatusTitle('בודק');
    var scan = await scanAll();
    clearStatus();
    updateActiveFromScan(scan);
    renderPreview(scan, false);
    showHomeFolders(scan.catalog.home);
  }

  function updateActiveFromScan(scan) {
    scan.results.forEach(function (r) {
      if (r.error) return;
      var token = r.folder.folderToken;
      var hidden = hiddenJournalPaths(r.journal);
      var journal = Object.keys(r.journal || {}).filter(function (p) {
        return hidden.indexOf(p) >= 0 || r.files.some(function (f) { return f.path === p; });
      });
      if (r.versions.pluginRows > 0 || journal.length) state.activeFolders.add(token);
      else state.activeFolders.delete(token);
    });
    renderFolders();
    updateButtons();
  }

  /** סיכום של שינויי השם המתוכננים בכל התיקיות. */
  function renameSummary(results) {
    var summary = { files: 0, commentary: 0, main: 0, toOriginal: 0, twins: 0, hidden: 0, examples: [] };
    results.forEach(function (r) {
      if (r.error || !r.plan || r.skip || !r.names) return;
      var targets = r.names.targets;
      var owner = new Map();
      r.plan.groups.forEach(function (g) {
        g.members.forEach(function (m) { owner.set(m.path, { group: g, member: m }); });
      });
      Object.keys(targets).forEach(function (from) {
        var to = targets[from];
        summary.files++;
        var original = r.journal[from] || from;
        var o = owner.get(from);
        if (Core.basenameOf(to).charAt(0) === '.') summary.hidden++;
        else if (to === original || !o) summary.toOriginal++;
        else if (o.group.commentary && o.member.isPdf) summary.commentary++;
        else summary.main++;
        if (/ \.[^.]+$/.test(Core.basenameOf(to))) summary.twins++;
        if (summary.examples.length < MAX_RENAMES_SHOWN) summary.examples.push({ from: from, to: to });
      });
    });
    return summary;
  }

  /** לפני שמשנים שמות של קבצים: חלון שמסביר בדיוק מה עומד לקרות. */
  async function confirmRenames(scan) {
    var s = renameSummary(scan.results);
    if (!s.files) return true;
    // הסתרת קבצים מהתיקייה הראשית כבר אושרה בבחירה "להסתיר" — היא קורה לבד.
    if (s.files === s.hidden && state.settings.rootFiles === 'hide') return true;
    var lines = [];
    if (s.commentary) {
      lines.push((s.commentary === 1 ? 'קובץ PDF אחד יקבל' : s.commentary + ' קבצי PDF יקבלו') + ' את שם הספר, בלי הסוגריים, כדי שאוצריא תציג ' + (s.commentary === 1 ? 'לו' : 'להם') + ' את המפרשים והקישורים של ספר הטקסט.');
    }
    if (s.main) {
      lines.push((s.main === 1 ? 'בספר אישי אחד, הקובץ הראשי יקבל' : 'ב-' + s.main + ' ספרים אישיים, הקובץ הראשי יקבל') + ' את שם הספר בלי הסוגריים, וזה השם שיוצג בספרייה.');
    }
    if (s.toOriginal) {
      lines.push((s.toOriginal === 1 ? 'קובץ אחד יחזור' : s.toOriginal + ' קבצים יחזרו') + ' לשם המקורי שלהם.');
    }
    if (s.hidden) {
      lines.push((s.hidden === 1 ? 'קובץ אחד מהתיקייה הראשית יוסתר' : s.hidden + ' קבצים מהתיקייה הראשית יוסתרו') +
        ' מאוצריא (נקודה בתחילת השם), כדי שבעמוד הבית לא תופיע התיקייה "ספרים אישיים".');
    }
    if (s.twins) {
      lines.push('כשיש כמה גרסאות של ספר באותה תיקייה, הן מקבלות רווח אחד או יותר לפני הסיומת (למשל ' + q('שבת .pdf') + '), כי ב-Windows אין שני קבצים בשם זהה. בסייר הקבצים הן ייראו כמעט אותו דבר; ברשימה של התוסף, במעבר עם העכבר על גרסה, רואים את שם הקובץ שלה.');
    }
    lines.push('שם המהדורה לא הולך לאיבוד: הוא מופיע ברשימת הגרסאות באוצריא, ו"בטל מיזוג" מחזיר כל קובץ לשמו המקורי.');
    lines.push('סימניות והערות שכבר שמרת באוצריא על הקבצים האלה קשורות לשם הקובץ. אחרי שינוי השם הן לא ימצאו את הספר, ואחרי "בטל מיזוג" הן יעבדו שוב.');
    var list = node('ul', 'rename-list selectable');
    s.examples.forEach(function (e) {
      var li = node('li');
      li.title = e.from;
      li.appendChild(node('bdi', null, Core.basenameOf(e.from)));
      li.appendChild(document.createTextNode(' ← '));
      li.appendChild(node('bdi', null, fileLabel(e.to)));
      list.appendChild(li);
    });
    if (s.files > s.examples.length) list.appendChild(node('li', 'muted', 'ועוד ' + (s.files - s.examples.length) + '.'));
    lines.push(list);
    lines.push('אם אחד הספרים פתוח עכשיו באוצריא, סגור אותו קודם. אחרי השינוי אוצריא סורקת מחדש את הקבצים, ובספרייה גדולה זה לוקח קצת זמן.');
    return confirmDialog({ title: 'שינוי שמות של קבצים', lines: lines, okText: 'מזג ושנה שמות' });
  }

  /** שאלה אחת: להסתיר מאוצריא את הקבצים שיושבים ישר בתיקייה הראשית? */
  function askRootFiles(stray) {
    var n = stray.length;
    var list = node('ul', 'rename-list selectable');
    stray.slice(0, MAX_RENAMES_SHOWN).forEach(function (p) {
      var li = node('li');
      li.appendChild(node('bdi', null, p));
      list.appendChild(li);
    });
    if (n > MAX_RENAMES_SHOWN) list.appendChild(node('li', 'muted', 'ועוד ' + (n - MAX_RENAMES_SHOWN) + '.'));
    return confirmDialog({
      title: 'קבצים בתיקייה הראשית',
      lines: [
        (n === 1 ? 'קובץ אחד יושב' : n + ' קבצים יושבים') + ' ישר בתיקייה הראשית, ולא בתוך תיקייה של קטגוריה. בגלל זה אוצריא מציגה בעמוד הבית תיקייה נוספת בשם "ספרים אישיים":',
        list,
        'התוסף יכול להסתיר ' + (n === 1 ? 'אותו' : 'אותם') + ' מאוצריא: לשם הקובץ תתווסף נקודה בהתחלה (למשל ' +
          q(Core.hiddenNameFor(stray[0])) + '), ואוצריא מדלגת על קבצים כאלה. הקובץ עצמו נשאר במקומו ולא נמחק.',
        'אם תבחר להסתיר, זה יקרה מעכשיו לבד בכל "מזג עכשיו", גם לקבצים חדשים שיגיעו לתיקייה הראשית. "בטל מיזוג" מחזיר את השמות, ואפשר לשנות את הבחירה בכל זמן בכרטיס "קבצים בתיקייה הראשית".',
        'אם אלה ספרים שאתה רוצה לראות באוצריא, בחר "השאר אותם".'
      ],
      okText: n === 1 ? 'הסתר אותו' : 'הסתר אותם',
      cancelText: n === 1 ? 'השאר אותו' : 'השאר אותם'
    });
  }

  async function runMerge(options) {
    options = options || {};
    clearOutput();
    if (!hasPermission(PERMISSIONS.write)) {
      showResult('error', 'אין לתוסף הרשאה לשמור קבצים', ['כדי למזג צריך את ההרשאה "שמירה לקבצים אישיים". אפשר להפעיל אותה ב' + SETTINGS_PATH + '.']);
      return;
    }
    setStatusTitle('ממזג');
    var scan = await scanAll();
    var renameProblems = [];
    var outcomes = [];
    var renamedTotal = 0;
    // קבצים בתיקייה הראשית שיוצרים "ספרים אישיים" בעמוד הבית: שואלים פעם אחת.
    if (state.settings.rootFiles === 'ask') {
      var stray = [];
      scan.results.forEach(function (r) {
        if (!r.error && r.stray) r.stray.forEach(function (p) { stray.push(p); });
      });
      if (stray.length) {
        state.settings.rootFiles = (await askRootFiles(stray)) ? 'hide' : 'show';
        await saveSettings();
        renderSettings();
        scan.results.forEach(function (r) { if (!r.error && r.plan) planFor(r, scan.catalog); });
      }
    }
    if (!options.confirmed && !(await confirmRenames(scan))) {
      clearStatus();
      renderPreview(scan, false);
      return;
    }
    for (var k = 0; k < scan.results.length; k++) {
      var current = scan.results[k];
      if (current.error || !current.plan) continue;
      current.catalog = scan.catalog;
      var pending = Object.keys(current.journal).length > 0;
      if (!current.plan.groups.length && !current.versions.pluginPath && !pending) continue;
      // בפעם הראשונה יוצרים קודם את קובץ הרשימה, כדי שביטול של חלון השמירה
      // לא ישאיר קבצים ששמם כבר שונה.
      if (!current.versions.pluginPath) {
        var first;
        try {
          first = await writeVersionsFile(current, versionsCsvFor(current, []));
        } catch (e) {
          outcomes.push({ result: current, error: e });
          current.skip = true;
          continue;
        }
        if (!first.written) {
          outcomes.push({ result: current, write: first });
          current.skip = true;
          continue;
        }
        current.versions.pluginPath = current.targetName;
      }
      if (current.moves.ops.length || current.moves.blocked.length) {
        var applied = await applyNames(current);
        applied.problems.forEach(function (line) { renameProblems.push(line); });
        renamedTotal += applied.done;
        if (applied.changed) {
          var again = await scanFolder(current.folder, scan.catalog, true);
          if (!again.error) {
            again.catalog = scan.catalog;
            scan.results[k] = again;
          }
        }
      }
    }
    var toWrite = scan.results.filter(function (r) {
      return !r.error && !r.skip && r.plan && r.versions.pluginPath;
    });
    if (!toWrite.length && !outcomes.length) {
      clearStatus();
      if (renameProblems.length) showResult('error', 'שמות קבצים שלא שונו', renameProblems);
      renderPreview(scan, false);
      if (!scan.results.some(function (r) { return r.error; })) {
        showResult('info', 'לא נמצאו קבצים למיזוג', ['אין בתיקיות קבצים באותו שם באותה תיקייה, ואין קבצים שמצטרפים לספר של אוצריא.']);
      }
      showHomeFolders(scan.catalog.home);
      return;
    }

    for (var i = 0; i < toWrite.length; i++) {
      var r = toWrite[i];
      setStatus('שומר את רשימת הגרסאות ב-' + q(r.folder.name) + '…');
      try {
        var write = await writeVersionsFile(r, versionsCsvFor(r, r.plan.groups));
        outcomes.push({ result: r, write: write });
        // היומן של קבצים כאלה כבר נכתב לקובץ שבשורש, ולכן אפשר למחוק אותם.
        if (write.written && r.versions.misplaced.length) await removeVersionsFiles(r, true);
      } catch (e) {
        outcomes.push({ result: r, error: e });
      }
    }

    var written = outcomes.filter(function (o) { return o.write && o.write.written; });
    var refresh = written.length ? await refreshLibrary() : null;
    var after = refresh && refresh.data ? await inspectLibrary(written) : null;
    clearStatus();
    reportMerge(outcomes, refresh, after && after.unapplied, renamedTotal);
    if (renameProblems.length) showResult('error', 'שמות קבצים שלא שונו', renameProblems);
    // אם רשימה לא נשמרה (חלון השמירה בוטל, או נשמרה במקום אחר), מוצג מה עוד מחכה למיזוג.
    renderPreview(scan, written.length > 0 && written.length === outcomes.length);
    showHomeFolders(after ? after.home : scan.catalog.home);
    await checkActiveMerges();
  }

  /** לחיצה על גרסה ברשימה: היא הופכת לברירת המחדל של הספר. */
  async function chooseDefault(r, group, member) {
    var folder = r.folder;
    var token = folder.folderToken;
    var chosen = Object.assign({}, state.chosen[token] || {});
    var personal = group.kind === 'personal';
    chosen[group.key] = member.path;

    // לפני מיזוג זו רק בחירה לתצוגה: שום קובץ לא משתנה עד "מזג עכשיו".
    if (!state.activeFolders.has(token)) {
      state.chosen[token] = chosen;
      await saveChosen();
      redrawPreview(token);
      return;
    }

    // מה ישתנה בשמות הקבצים של הספר הזה אם הגרסה הזו תהיה ברירת המחדל.
    var saved = state.chosen[token];
    state.chosen[token] = chosen;
    var trial = { folder: folder, files: r.files, journal: r.journal, labels: r.labels, versions: r.versions };
    planFor(trial, state.shown && state.shown.scan.catalog);
    state.chosen[token] = saved;
    var members = new Set(group.members.map(function (m) { return m.path; }));
    var ops = Object.keys(trial.names.targets).filter(function (from) { return members.has(from); });

    var lines = [personal
      ? 'הגרסה ' + q(member.displayLabel) + ' תהיה מעכשיו ברירת המחדל של ' + q(group.base) + ': הקוביה בספרייה תפתח אותה.'
      : 'המהדורה ' + q(member.displayLabel) + ' תהיה מעכשיו הראשונה ברשימת הגרסאות של ' + q(group.title) + ', וזו שנפתחת בלחצן "פתח מהדורה מקבילה".'];
    if (!ops.length) {
      lines.push('שמות הקבצים לא ישתנו.');
    } else {
      // קודם השם החדש של הגרסה שנבחרה, ואחריו מה שקורה לשאר הקבצים.
      ops.sort(function (a, b) { return (b === member.path) - (a === member.path); }).forEach(function (from) {
        var to = trial.names.targets[from];
        var original = r.journal[from] || from;
        if (from === member.path) lines.push('שם הקובץ שלה ישתנה ל-' + q(fileLabel(to)) + '.');
        else if (to === original) lines.push('הקובץ ' + q(fileLabel(from)) + ' יחזור לשם המקורי שלו, ' + q(Core.basenameOf(to)) + '.');
        else lines.push('הקובץ ' + q(fileLabel(from)) + ' ייקרא מעכשיו ' + q(fileLabel(to)) + '.');
      });
    }
    lines.push('השינוי יחול מיד, יחד עם מיזוג מחדש של התיקיות.');
    if (ops.length) lines.push('אם הספר הזה פתוח כרגע באוצריא, סגור אותו קודם.');
    var ok = await confirmDialog({
      title: personal ? 'החלפת ברירת המחדל' : 'החלפת הגרסה הראשונה',
      lines: lines,
      okText: 'החלף'
    });
    if (!ok) return;
    // בחירה מפורשת של המשתמש גוברת מעכשיו על סדר הקדימות הכללי בספר הזה.
    state.chosen[token] = chosen;
    await saveChosen();
    var anchor = groupAnchor(group.key);
    await runMerge({ confirmed: true });
    // הספר נשאר באותו מקום על המסך; אם משהו השתבש, ההודעה חשובה יותר.
    restoreGroupAnchor(anchor);
    if (el.result.querySelector('.notice-error')) revealResult();
  }

  /**
   * "בטל מיזוג": כל קובץ חוזר לשמו המקורי, וקובץ הגרסאות של התוסף נמחק.
   * forUninstall: אותו דבר, לפני מחיקת התוסף — עם הסבר מה לעשות אחר כך.
   */
  async function runUndo(forUninstall) {
    clearOutput();
    if (!hasPermission(PERMISSIONS.write)) {
      showResult('error', 'אין לתוסף הרשאה לשמור קבצים', ['אפשר להפעיל את ההרשאה ב' + SETTINGS_PATH + '.']);
      return;
    }
    if (forUninstall && !state.activeFolders.size) {
      var away = detachedNames();
      if (away.length) {
        showResult('error', 'יש עוד מיזוג בתיקייה שהוסרה מהרשימה', [detachedLine(away)]);
      } else {
        showResult('success', 'אפשר למחוק את התוסף', [
          'אין בתיקיות שברשימה מיזוג של התוסף, ולכן אין מה להחזיר.',
          'למחיקת התוסף: ' + DELETE_PATH + '.'
        ]);
      }
      revealResult();
      return;
    }
    var ok = await confirmDialog(forUninstall ? {
      title: 'הכנה להסרת התוסף',
      lines: [
        'כל קובץ שהתוסף שינה את שמו יחזור לשם המקורי שלו, וקובץ הגרסאות של התוסף יימחק מהתיקייה.',
        'אחר כך כל הקבצים יופיעו שוב בספרייה כקוביות נפרדות, ואפשר למחוק את התוסף.',
        'אם אחד הספרים פתוח כרגע באוצריא, סגור אותו קודם.'
      ],
      okText: 'החזר הכול',
      danger: true
    } : {
      title: 'ביטול המיזוג',
      lines: [
        'כל קובץ שהתוסף שינה את שמו יחזור לשם המקורי שלו, ורשימת הגרסאות של התוסף תימחק מהתיקייה.',
        'אחר כך כל הקבצים יופיעו שוב בספרייה כקוביות נפרדות. אפשר למזג שוב בכל זמן.',
        'אם אחד הספרים פתוח כרגע באוצריא, סגור אותו קודם.'
      ],
      okText: 'בטל מיזוג',
      danger: true
    });
    if (!ok) return;
    setStatusTitle(forUninstall ? 'מחזיר את השמות' : 'מבטל את המיזוג');

    var outcomes = [];
    var problems = [];
    for (var i = 0; i < state.folders.length; i++) {
      var folder = state.folders[i];
      var r = await scanFolder(folder, null, false);
      if (r.error) {
        outcomes.push({ folder: folder, error: r.error });
        continue;
      }
      var hasJournal = Object.keys(r.journal).length > 0;
      if (!r.versions.pluginPath && !r.versions.misplaced.length && !hasJournal) continue;
      setStatus('מבטל את המיזוג ב-' + q(folder.name) + '…');
      var restored = await restoreNames(r);
      restored.problems.forEach(function (line) { problems.push(line); });
      var outcome = { folder: folder, restored: restored.done, complete: restored.complete };
      try {
        if (restored.complete) {
          await removeVersionsFiles(r);
          delete state.labels[folder.folderToken];
          delete state.journal[folder.folderToken];
          delete state.chosen[folder.folderToken];
          delete state.pending[folder.folderToken];
          await saveMemory();
          await saveChosen();
          await savePending();
        } else if (r.versions.pluginPath) {
          // חלק מהשמות לא הוחזרו: הרשימה מתרוקנת, אבל היומן נשמר כדי שאפשר יהיה לנסות שוב.
          await writeVersionsFile(r, versionsCsvFor(r, []));
        }
        outcome.removed = restored.complete;
      } catch (e) {
        outcome.error = e;
      }
      outcomes.push(outcome);
    }
    var touched = outcomes.filter(function (o) { return !o.error || o.restored; });
    var refresh = touched.length ? await refreshLibrary() : null;
    clearStatus();
    reportUndo(outcomes, refresh, problems, forUninstall);
    await checkActiveMerges();
    if (forUninstall) revealResult();
  }

  function detachedLine(names) {
    return (names.length === 1 ? 'התיקייה ' + q(names[0]) + ' הוסרה' : 'התיקיות ' + names.map(q).join(', ') + ' הוסרו') +
      ' מהרשימה של התוסף כשעוד היה בהן מיזוג, ולכן שמות הקבצים שם לא הוחזרו. כדי להחזיר אותם: "הוסף תיקייה", בחר ' +
      (names.length === 1 ? 'אותה' : 'אותן') + ', ולחץ שוב "החזר הכול לפני הסרה". אחר כך אפשר למחוק את התוסף: ' + DELETE_PATH + '.';
  }

  function reportUndo(outcomes, refresh, problems, forUninstall) {
    var lines = [];
    var failures = [];
    var restored = 0;
    outcomes.forEach(function (o) {
      restored += o.restored || 0;
      if (o.error) failures.push(iso(o.folder.name) + ': ' + describeError(o.error));
    });
    if (!outcomes.length) {
      showResult(forUninstall ? 'success' : 'info', forUninstall ? 'אפשר למחוק את התוסף' : 'אין מיזוג לבטל',
        forUninstall ? ['לא נמצא בתיקיות מיזוג של התוסף.', 'למחיקת התוסף: ' + DELETE_PATH + '.'] : ['לא נמצא בתיקיות מיזוג של התוסף.']);
      return;
    }
    var complete = outcomes.every(function (o) { return o.complete && !o.error; });
    if (restored) lines.push(restored === 1 ? 'קובץ אחד חזר לשם המקורי שלו.' : restored + ' קבצים חזרו לשם המקורי שלהם.');
    if (complete) {
      lines.push(refresh && refresh.skipped
        ? 'כדי לראות את השינוי, סרוק מחדש ב' + USER_FOLDERS_PATH + ', או הפעל מחדש את אוצריא.'
        : 'כל הקבצים מופיעים שוב בספרייה כקוביות נפרדות.');
      var away = forUninstall ? detachedNames() : [];
      if (forUninstall && !away.length) lines.push('עכשיו אפשר למחוק את התוסף: ' + DELETE_PATH + '.');
      showResult('success', forUninstall ? (away.length ? 'התיקיות שברשימה חזרו למקומן' : 'הכול חזר למקומו') : 'המיזוג בוטל', lines);
      if (away.length) showResult('error', 'יש עוד מיזוג בתיקייה שהוסרה מהרשימה', [detachedLine(away)]);
    } else {
      if (refresh && refresh.error) failures.push('רענון הספרייה נכשל: ' + describeError(refresh.error));
      lines.push('חלק מהקבצים לא חזרו לשמם. אחרי שתטפל בהם, לחץ שוב "' + (forUninstall ? 'החזר הכול לפני הסרה' : 'בטל מיזוג') + '" כדי להשלים.');
      if (forUninstall) lines.push('אל תמחק את התוסף לפני שהפעולה מסתיימת בהצלחה.');
      showResult('error', forUninstall ? 'לא כל השמות חזרו' : 'ביטול המיזוג לא הושלם', lines.concat(failures));
    }
    if (problems.length) showResult('error', 'קבצים שלא חזרו לשמם', problems);
  }

  // ---------------------------------------------------------------- קובץ הגרסאות

  function versionsCsvFor(r, groups) {
    return Core.buildVersionsCsv(groups, r.journal, settingsBackup(r.folder.folderToken));
  }

  /**
   * כותב את קובץ הגרסאות לשורש התיקייה. קובץ קיים של התוסף נכתב במקום;
   * קובץ חדש נוצר דרך חלון השמירה של אוצריא, אחרי הסבר למשתמש.
   */
  async function writeVersionsFile(result, content) {
    var folder = result.folder;
    var targetName = result.targetName;
    if (!targetName) {
      return { written: false, blocked: true };
    }
    var blob = new Blob(['﻿' + content], { type: 'text/csv' });

    if (result.versions && result.versions.pluginPath) {
      var opened = await call('fs.openFolderFile', {
        folderToken: folder.folderToken,
        path: result.versions.pluginPath,
        access: 'readwrite'
      });
      var upload = await uploadBlob(blob);
      await call('fs.commitUserFileWrite', { writeToken: upload.writeToken, targetToken: opened.token });
      return { written: true, created: false };
    }

    var stem = targetName.replace(/\.csv$/i, '');
    var pathLine = node('p', 'path-line selectable');
    pathLine.appendChild(pathNode(folder.path || folder.name));
    var go = await confirmDialog({
      title: 'שמירת רשימת הגרסאות',
      lines: [
        'בפעם הראשונה צריך לשמור בתיקייה ' + q(folder.name) + ' קובץ קטן: הרשימה שממנה אוצריא יודעת אילו קבצים הם גרסאות של אותו ספר. אחר כך התוסף יעדכן אותו לבד.',
        'הקובץ לא מופיע בספרייה של אוצריא. אין למחוק אותו: בלעדיו הגרסאות נפרדות שוב.',
        'בחלון שייפתח, בחר את התיקייה הזו עצמה (לא תיקייה שבתוכה):',
        pathLine,
        'השאר את השם ' + q(targetName) + ' ולחץ "שמור".'
      ],
      okText: 'המשך'
    });
    if (!go) return { written: false, cancelled: true };

    var newUpload = await uploadBlob(blob);
    var saved = await call('fs.commitUserFileWrite', {
      writeToken: newUpload.writeToken,
      suggestedName: stem,
      extension: 'csv',
      title: 'רשימת הגרסאות של "' + folder.name + '"'
    });
    if (!saved || saved.cancelled) return { written: false, cancelled: true };

    var root = await call('fs.listUserFolder', { folderToken: folder.folderToken, path: '', extensions: ['csv'] });
    var placed = (root.entries || []).some(function (e) { return e.type === 'file' && e.name === targetName; });
    if (placed && saved.name === targetName) return { written: true, created: true };

    // נשמר במקום אחר או בשם אחר. מרוקנים את הקובץ שנשמר, כדי שלא יפריע.
    try {
      var cleanup = await uploadBlob(new Blob(['﻿' + Core.buildVersionsCsv([], {}, null)], { type: 'text/csv' }));
      await call('fs.commitUserFileWrite', { writeToken: cleanup.writeToken, targetToken: saved.token });
    } catch (e) {
      // הקובץ השגוי אינו מזיק אם לא הצלחנו לרוקן אותו.
    }
    return { written: false, misplaced: true, savedName: saved.name };
  }

  /**
   * מוחק את קובצי הגרסאות של התוסף בתיקייה (בביטול המיזוג). אם המחיקה לא
   * אפשרית, הקובץ מתרוקן — לקובץ ריק אין שום השפעה על הספרייה.
   */
  async function removeVersionsFiles(r, nestedOnly) {
    var paths = (r.versions.pluginPath && !nestedOnly ? [r.versions.pluginPath] : []).concat(r.versions.misplaced);
    for (var i = 0; i < paths.length; i++) {
      var relative = paths[i];
      try {
        if (!r.folder.path) throw new HostError({ code: 'error.internal' });
        await call('fs.deleteFile', { path: absolutePath(r.folder, relative) });
      } catch (e) {
        var opened = await call('fs.openFolderFile', { folderToken: r.folder.folderToken, path: relative, access: 'readwrite' });
        var upload = await uploadBlob(new Blob(['﻿' + Core.buildVersionsCsv([], {}, null)], { type: 'text/csv' }));
        await call('fs.commitUserFileWrite', { writeToken: upload.writeToken, targetToken: opened.token });
      }
    }
  }

  async function uploadBlob(blob) {
    var begin = await call('fs.beginBinaryWrite', { purpose: 'user-file', expectedSize: blob.size });
    var response = await fetch(begin.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/csv' },
      body: blob
    });
    if (!response.ok) {
      throw new HostError({ code: 'error.internal', message: 'upload failed (' + response.status + ')' });
    }
    return begin;
  }

  async function refreshLibrary() {
    if (!hasPermission(PERMISSIONS.refresh)) return { skipped: true };
    setStatus('אוצריא סורקת מחדש את התיקיות האישיות… זה עשוי לקחת קצת זמן.');
    try {
      return { data: await call('library.refreshUserBooks') };
    } catch (e) {
      return { error: e };
    }
  }

  /**
   * אחרי הרענון: תיקייה שכל הקבצים שהיו אמורים לרדת מהעץ עדיין מופיעים בה
   * — סימן שאוצריא לא קוראת את קובץ הגרסאות שלה (בדרך כלל: התיקייה אינה
   * מוגדרת כתיקיית ספרים אישיים). ההשוואה לפי השם המדויק של הקובץ, כי לגרסאות
   * יש עכשיו שמות שנבדלים רק ברווחים בסוף. וגם: התיקיות שבעמוד הבית.
   */
  async function inspectLibrary(written) {
    if (!hasPermission(PERMISSIONS.tree)) return { unapplied: new Set(), home: [] };
    setStatus('בודק את התוצאה…');
    var tree;
    try {
      tree = await call('library.getTree', { includeBooks: true });
    } catch (e) {
      return { unapplied: new Set(), home: [] };
    }
    var visible = new Set();
    (function visit(n) {
      if (!n) return;
      (n.books || []).forEach(function (b) {
        if (b && b.source === 'user') visible.add(String(b.title || b.bookId || ''));
      });
      (n.categories || []).forEach(visit);
    })(tree);

    var unapplied = new Set();
    written.forEach(function (o) {
      var expected = [];
      o.result.plan.groups.forEach(function (g) {
        g.members.forEach(function (m) {
          if (!(g.kind === 'personal' && m === g.primary)) expected.push(m);
        });
      });
      if (expected.length && expected.every(function (m) { return visible.has(stemOf(m.path)); })) {
        unapplied.add(o.result.folder.folderToken);
      }
    });
    return { unapplied: unapplied, home: Core.personalHomeFolders(tree) };
  }

  function stemOf(path) {
    var name = Core.basenameOf(path);
    var dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(0, dot) : name;
  }

  function reportMerge(outcomes, refresh, unapplied, renamed) {
    var problems = [];
    var applied = [];

    outcomes.forEach(function (o) {
      var name = o.result.folder.name;
      if (o.error) {
        problems.push(iso(name) + ': ' + describeError(o.error));
      } else if (o.write.blocked) {
        problems.push(iso(name) + ': בשורש התיקייה כבר יש שני קובצי גרסאות שלך (גרסאות.csv ו-versions.csv), ולכן התוסף לא יכול לשמור את הרשימה שלו.');
      } else if (o.write.cancelled) {
        problems.push(iso(name) + ': השמירה בוטלה, ולכן התיקייה הזו לא מוזגה.');
      } else if (o.write.misplaced) {
        problems.push(iso(name) + ': הקובץ נשמר בשם או במקום אחר (' + q(o.write.savedName || '') + '), ולכן לא ישפיע. מחק אותו, לחץ שוב "מזג עכשיו", ושמור אותו ישירות בתיקייה ' + q(name) + ' בשם שהוצע.');
      } else if (o.write.written && unapplied && unapplied.has(o.result.folder.folderToken)) {
        problems.push(iso(name) + ': הרשימה נשמרה, אבל אוצריא עדיין מציגה את הקבצים כקוביות נפרדות. ודא שהתיקייה הזו (או תיקייה שמעליה) מוגדרת באוצריא ב' + USER_FOLDERS_PATH + '.');
      } else if (o.write.written) {
        applied.push(o);
      }
    });

    if (refresh && refresh.error) {
      problems.push('רענון הספרייה נכשל: ' + describeError(refresh.error) + ' אפשר לסרוק מחדש ב' + USER_FOLDERS_PATH + ', או להפעיל מחדש את אוצריא.');
    }

    if (applied.length) {
      var books = 0;
      var hidden = 0;
      applied.forEach(function (o) {
        books += o.result.plan.stats.groups;
        hidden += o.result.plan.stats.hidden;
      });
      var lines = [books
        ? (books === 1 ? 'ספר אחד מוזג' : books + ' ספרים מוזגו') + '. ' + (hidden === 1 ? 'קובץ אחד מופיע' : hidden + ' קבצים מופיעים') + ' עכשיו כגרסאות, ולא כקוביות נפרדות.'
        : 'רשימת הגרסאות עודכנה. כרגע אין קבצים למיזוג.'];
      if (renamed) lines.push(renamed === 1 ? 'שם של קובץ אחד שונה.' : 'שמות של ' + renamed + ' קבצים שונו.');
      if (books) lines.push('כדי לבחור גרסה: בספרייה, בתפריט של הספר ← "גרסאות". בזמן קריאה: הכפתור "הצג נוסחאות נוספות".');
      if (refresh && refresh.skipped) {
        lines.push('לתוסף אין הרשאה לרענן את הספרייה. כדי לראות את השינוי, סרוק מחדש ב' + USER_FOLDERS_PATH + ', או הפעל מחדש את אוצריא.');
      }
      showResult('success', problems.length ? 'המיזוג הושלם בחלק מהתיקיות' : 'המיזוג הושלם', lines);
    }
    if (problems.length) {
      showResult('error', applied.length ? 'כדאי לבדוק' : 'המיזוג לא נכנס לתוקף', problems);
    }

    // הודעות של אוצריא על קובצי גרסאות (גם של המשתמש עצמו), בנפרד מהתוצאה.
    if (refresh && refresh.data && Array.isArray(refresh.data.errors)) {
      var messages = refresh.data.errors.filter(function (message) {
        return Core.VERSIONS_FILE_NAMES.some(function (n) { return String(message).indexOf(n) === 0; });
      });
      if (messages.length) {
        var shown = messages.slice(0, 10).map(function (m) { return String(m); });
        if (messages.length > 10) shown.push('ועוד ' + (messages.length - 10) + ' הודעות.');
        showResult('info', 'הודעות מאוצריא על קובצי גרסאות', shown);
      }
    }
  }

  // ---------------------------------------------------------------- תיקיות בעמוד הבית

  /**
   * תיקיות בעמוד הבית של אוצריא שכל הספרים בהן אישיים: מה גורם להן, ומה
   * אפשר לעשות. קובץ הגרסאות עצמו לא מופיע בספרייה ואינו יוצר תיקייה.
   */
  function showHomeFolders(home) {
    if (!home || !home.length) return;
    var lines = [];
    home.forEach(function (h) {
      var count = h.count === 1 ? 'ספר אחד' : h.count + ' ספרים';
      if (h.title === 'ספרים אישיים') {
        if (h.books.length) {
          var sample = h.books.slice(0, 3).map(function (t) { return q(t); }).join(', ');
          lines.push(q(h.title) + ' (' + count + '): ' + (h.books.length === 1 ? 'קובץ אחד יושב' : h.books.length + ' קבצים יושבים') +
            ' ישר בתיקייה הראשית ולא בתוך תיקייה של קטגוריה, למשל ' + sample + (h.books.length > 3 ? ' ועוד' : '') +
            '. אוצריא מציגה קבצים כאלה בתיקייה "ספרים אישיים". ' + (state.settings.rootFiles === 'hide'
              ? 'הם יוסתרו מאוצריא ב"מזג עכשיו" הבא.'
              : 'אם הם לא ספרים (למשל רשימה או קובץ זמני), סמן בכרטיס "קבצים בתיקייה הראשית" את "להסתיר מאוצריא" — מאז זה קורה לבד בכל "מזג עכשיו". אם הם ספרים, העבר אותם לתיקייה בשם של הקטגוריה המתאימה באוצריא.'));
        }
        if (h.folders.length) {
          lines.push('בתוך ' + q(h.title) + ' יש ' + (h.folders.length === 1 ? 'תיקייה שמוצגת' : h.folders.length + ' תיקיות שמוצגות') + ' בנפרד ולא בתוך עץ הספרייה: ' +
            h.folders.slice(0, 3).map(function (t) { return q(t); }).join(', ') + '. אפשר למזג אותן לעץ הספרייה ב' + USER_FOLDERS_PATH + '.');
        }
      } else {
        lines.push(q(h.title) + ' (' + count + '): תיקייה בשם הזה אין בספרייה של אוצריא, ולכן היא נוספת בעמוד הבית. אם הספרים שבה שייכים לקטגוריה של אוצריא, העבר אותם לתיקייה בשם של הקטגוריה.');
      }
    });
    if (!lines.length) return;
    lines.push('קובץ הגרסאות של התוסף עצמו לא מופיע בספרייה ואינו יוצר תיקייה.');
    var details = node('details', 'more-details home-folders');
    details.appendChild(node('summary', null, 'תיקיות נוספות בעמוד הבית של אוצריא (' + home.length + ')'));
    var ul = node('ul', 'selectable');
    lines.forEach(function (t) { ul.appendChild(node('li', null, t)); });
    details.appendChild(ul);
    el.preview.appendChild(details);
  }

  // ---------------------------------------------------------------- תצוגה

  /** שם קובץ לתצוגה: הרווחים לפני הסיומת (בשם תאום) נכתבים במילים. */
  function fileLabel(path) {
    var name = Core.basenameOf(path);
    var m = /^(.*?)( +)(\.[^.]+)$/.exec(name);
    if (!m) return name;
    var n = m[2].length;
    return m[1] + m[3] + ' (' + (n === 1 ? 'רווח אחד' : n + ' רווחים') + ' לפני הסיומת)';
  }

  function renderPreview(scan, afterMerge) {
    el.preview.textContent = '';
    state.shown = { scan: scan, afterMerge: afterMerge };
    if (!state.folders.length) {
      showResult('info', 'עוד לא נבחרה תיקייה', ['לחץ "הוסף תיקייה" ובחר תיקיית ספרים אישיים.']);
      return;
    }

    var totals = scan.results.reduce(function (acc, r) {
      if (r.plan) {
        acc.groups += r.plan.stats.groups;
        acc.hidden += r.plan.stats.hidden;
        acc.renames += r.names ? Object.keys(r.names.targets).length : 0;
      }
      return acc;
    }, { groups: 0, hidden: 0, renames: 0 });

    var head = node('div', 'preview-head');
    head.appendChild(node('h3', 'preview-title', afterMerge ? 'הספרים הממוזגים' : 'מה יתמזג'));
    var summary = node('div', 'summary');
    summary.appendChild(node('span', 'stat', totals.groups === 1 ? 'ספר אחד' : totals.groups + ' ספרים'));
    summary.appendChild(node('span', 'stat', (totals.hidden === 1 ? 'קובץ אחד' : totals.hidden + ' קבצים') + (afterMerge ? ' כגרסאות' : ' יהפכו לגרסאות')));
    if (!afterMerge && totals.renames) {
      summary.appendChild(node('span', 'stat', totals.renames === 1 ? 'שם אחד ישתנה' : totals.renames + ' שמות ישתנו'));
    }
    head.appendChild(summary);
    el.preview.appendChild(head);
    if (totals.groups) {
      el.preview.appendChild(node('p', 'muted preview-hint', 'הגרסה המסומנת ב-✓ היא ברירת המחדל. כדי לבחור אחרת, לחץ על שמה. מעבר עם העכבר על גרסה מראה את שם הקובץ שלה.'));
    }
    if (!scan.catalogAvailable) {
      el.preview.appendChild(noticeNode('info', null, [
        'התוסף לא קרא את עץ הספרייה (חסרה ההרשאה "רשימת ספרים"), ולכן מוצגים רק קבצים שלך שמתמזגים זה עם זה. קבצים שאמורים להצטרף לספרים של אוצריא לא יזוהו, וגם לא יקבלו את שם הספר.'
      ]));
    }

    scan.results.forEach(function (r) {
      var block = node('div', 'folder-block');
      if (state.folders.length > 1) block.appendChild(node('h4', 'folder-block-title', r.folder.name));
      if (r.error) {
        block.appendChild(noticeNode('error', null, [describeError(r.error)]));
        el.preview.appendChild(block);
        return;
      }
      if (r.recovered) {
        var journalSize = Object.keys(r.journal || {}).length;
        block.appendChild(noticeNode('info', null, [
          'בתיקייה הזו נמצא מיזוג קודם של התוסף, והזיכרון שלו שוחזר מקובץ הגרסאות' +
            (journalSize ? ': השמות המקוריים של ' + (journalSize === 1 ? 'קובץ אחד' : journalSize + ' קבצים') + '.' : '.') +
            ' "בטל מיזוג" יחזיר אותם בדיוק.'
        ]));
      }
      if (!r.targetName) {
        block.appendChild(noticeNode('error', null, [
          'בשורש התיקייה יש כבר שני קובצי גרסאות שלך (גרסאות.csv ו-versions.csv). התוסף לא נוגע בהם, ולכן לא יוכל לשמור את הרשימה שלו.'
        ]));
      }
      if (r.versions && r.versions.nested.length) {
        block.appendChild(noticeNode('info', null, r.versions.nested.map(function (n) {
          return 'קובץ גרסאות של התוסף נמצא בתת-תיקייה ולא בשורש התיקייה: ' + q(n.path) + ' (נשמר שם בטעות, או נשאר ממיזוג שנעשה בתת-התיקייה בנפרד). ' +
            (n.names
              ? 'השמות המקוריים של ' + (n.names === 1 ? 'קובץ אחד' : n.names + ' קבצים') + ' שרשומים בו לא הולכים לאיבוד: במיזוג הבא הם יעברו לקובץ שבשורש, והוא יימחק. אל תמחק אותו בעצמך.'
              : 'אין בו שמות מקוריים, והוא יימחק במיזוג הבא או ב"בטל מיזוג".');
        })));
      }
      // קבצים ששמם שונה במיזוג קודם ולא הוחזר (למשל בביטול של גרסה ישנה של התוסף).
      var leftovers = Object.keys(r.journal || {}).filter(function (p) {
        return r.journal[p] !== p && r.files.some(function (f) { return f.path === p; });
      }).length;
      if (!afterMerge && leftovers && !r.versions.pluginRows) {
        block.appendChild(noticeNode('info', null, [
          (leftovers === 1 ? 'קובץ אחד בתיקייה הזו עדיין נקרא בשם' : leftovers + ' קבצים בתיקייה הזו עדיין נקראים בשם') +
            ' שהתוסף נתן במיזוג קודם. "בטל מיזוג" יחזיר כל קובץ לשם המקורי שלו.'
        ]));
      }
      var groups = r.plan.groups;
      if (!groups.length) {
        block.appendChild(node('p', 'empty', afterMerge ? 'אין קבצים למיזוג.' : 'לא נמצאו קבצים באותו שם באותה תיקייה.'));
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
  }

  function groupNode(g, r) {
    var li = node('li', 'group');
    li.dataset.key = g.key;
    var personal = g.kind === 'personal';
    var naming = state.settings.naming;
    var keep = naming === 'none';
    var targets = r.names ? r.names.targets : {};
    var head = node('div', 'group-head');
    // שם הקוביה בספרייה: שם הספר, או שם הקובץ של ברירת המחדל כששמות הקבצים לא משתנים.
    head.appendChild(node('bdi', 'group-title selectable', personal && !keep ? g.base : g.title));
    if (!personal) {
      head.appendChild(node('span', 'tag', g.kind === 'official' ? 'ספר של אוצריא' : 'ספר מהמסד ' + g.catalog.slug));
    }
    head.appendChild(node('span', 'group-dir', g.dir ? g.dir.split('/').join(' › ') : 'בשורש התיקייה'));
    li.appendChild(head);

    var pdfs = g.members.filter(function (m) { return m.isPdf; });
    var note = '';
    if (!personal) {
      note = g.members.length === 1 ? 'הקובץ מצטרף כגרסה. ' : 'הקבצים מצטרפים כגרסאות. ';
      if (!pdfs.length) note += g.members.length === 1 ? 'הוא לא PDF, ולכן שמו לא משתנה.' : 'אין ביניהם PDF, ולכן השמות לא משתנים.';
      else if (keep) note += 'שמות הקבצים לא משתנים, ולכן ל-PDF לא יוצגו המפרשים של אוצריא.';
      else if (!g.commentary) note += 'לאוצריא אין ספר טקסט בשם הזה, ולכן שמות הקבצים לא משתנים.';
      else if (pdfs.length === 1) note += 'ה-PDF מקבל את שם הספר, ואיתו את המפרשים והקישורים של אוצריא.';
      else if (naming === 'first') note += 'ה-PDF הראשון מקבל את שם הספר, ואיתו את המפרשים והקישורים של אוצריא. לשאר ה-PDF לא יוצגו המפרשים.';
      else note += 'כל ה-PDF מקבלים את שם הספר, ואיתו את המפרשים והקישורים של אוצריא.';
    } else if (naming === 'all' && g.commentary && pdfs.length > 1) {
      note = 'כל ה-PDF מקבלים את שם הספר, ואיתו את המפרשים והקישורים של אוצריא.';
    }
    if (g.members.some(function (m) { return !!m.part; })) {
      note += (note ? ' ' : '') + 'כל חלק של מהדורה מחולקת נכנס כגרסה נפרדת של הספר.';
    }
    if (note) li.appendChild(node('div', 'group-note', note));

    var chips = node('div', 'chips');
    g.members.forEach(function (m) {
      var isMarked = m === g.primary;
      var selectable = !isMarked;
      var chip = node(selectable ? 'button' : 'span', 'chip' + (isMarked ? ' chip-main' : '') + (selectable ? ' chip-btn' : ''));
      var finalPath = targets[m.path] || m.path;
      var fileLine = (afterNameChange(m, targets) ? 'שם הקובץ אחרי המיזוג: ' : 'שם הקובץ: ') + fileLabel(finalPath);
      chip.title = (selectable ? (personal ? 'קבע כברירת מחדל' : 'קבע כגרסה הראשונה') + '\n' : '') + fileLine;
      if (selectable) {
        chip.type = 'button';
        chip.addEventListener('click', function () {
          guarded(function () { return chooseDefault(r, g, m); });
        });
      }
      if (isMarked) chip.appendChild(svgIcon('check', 'chip-icon'));
      chip.appendChild(node('bdi', null, m.displayLabel));
      chips.appendChild(chip);
    });
    li.appendChild(chips);
    return li;
  }

  function afterNameChange(m, targets) {
    return !!targets[m.path];
  }

  function extraDetails(r) {
    var items = [];
    r.plan.ambiguous.forEach(function (a) {
      items.push(q(a.title) + ' (' + iso(a.dir || 'שורש') + '): יש באוצריא כמה ספרים בשם הזה, ולכן לא ברור לאיזה מהם לצרף את הקבצים.');
    });
    if (r.plan.unmatched && r.plan.unmatched.length) {
      var sample = r.plan.unmatched.slice(0, 5).map(function (u) { return q(u.path); }).join(', ');
      items.push((r.plan.unmatched.length === 1 ? 'קובץ אחד עם סוגריים לא מוזג' : r.plan.unmatched.length + ' קבצים עם סוגריים לא מוזגו') + ', כי אין לידם קובץ באותו שם וגם אין לאוצריא ספר בשם הזה באותה תיקייה: ' + sample + (r.plan.unmatched.length > 5 ? ' ועוד.' : '.'));
    }
    if (r.plan.declared.length) {
      items.push(r.plan.declared.length + ' קבצים כבר מוגדרים בקובץ גרסאות שלך, והתוסף לא נוגע בהם.');
    }
    if (r.moves && r.moves.blocked.length) {
      items.push(r.moves.blocked.length + ' קבצים לא יוכלו לקבל את שמם, כי כבר יש קובץ בשם הזה: ' + r.moves.blocked.slice(0, 3).map(function (b) { return q(Core.basenameOf(b.to)); }).join(', ') + '.');
    }
    if (r.versions && r.versions.unreadable.length) {
      items.push('לא הצלחתי לקרוא את: ' + r.versions.unreadable.map(iso).join(', '));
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

  function showResult(kind, title, lines) {
    el.result.appendChild(noticeNode(kind, title, lines));
  }

  function noticeNode(kind, title, lines) {
    var box = node('div', 'notice selectable' + (kind === 'success' ? ' notice-success' : kind === 'error' ? ' notice-error' : ''));
    if (title) box.appendChild(node('p', 'notice-title', title));
    if (lines.length === 1) {
      box.appendChild(node('p', null, lines[0]));
    } else if (lines.length > 1) {
      var ul = node('ul');
      lines.forEach(function (line) { ul.appendChild(node('li', null, line)); });
      box.appendChild(ul);
    }
    return box;
  }

  function clearOutput() {
    el.result.textContent = '';
    el.preview.textContent = '';
    state.shown = null;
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
    if (!hasPermission(PERMISSIONS.write)) missing.push('"שמירה לקבצים אישיים" — בלעדיה אפשר רק לבדוק, לא למזג.');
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
    el.addFolderBtn.disabled = state.busy || !canRead;
    el.scanBtn.disabled = state.busy || !canRead || !hasFolders;
    el.mergeBtn.disabled = state.busy || !canRead || !hasFolders || !canWrite;
    el.undoBtn.hidden = state.activeFolders.size === 0;
    el.undoBtn.disabled = state.busy || !canWrite;
    el.uninstallBtn.disabled = state.busy || !canRead || !canWrite;
    if (el.uninstallNote) {
      var away = detachedNames();
      el.uninstallNote.textContent = state.activeFolders.size
        ? 'יש מיזוג פעיל ב' + (state.activeFolders.size === 1 ? 'תיקייה אחת' : '-' + state.activeFolders.size + ' תיקיות') + '.'
        : away.length
          ? 'אין מיזוג פעיל בתיקיות שברשימה, אבל ' + (away.length === 1 ? 'בתיקייה ' + q(away[0]) + ', שהוסרה מהרשימה,' : 'בתיקיות ' + away.map(q).join(', ') + ', שהוסרו מהרשימה,') + ' נשאר מיזוג.'
          : 'אין כרגע מיזוג פעיל בתיקיות שברשימה, ולכן אפשר למחוק את התוסף בלי לעשות דבר נוסף.';
    }
    Array.prototype.forEach.call(document.querySelectorAll('.folder-list button, .chip-btn, #orderSaveBtn, #orderResetBtn, #namingClean, #namingFirst, #namingBrackets, #rootFilesHide'), function (b) {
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
    check: 'M5 12.5l4.2 4.2L19 7'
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
