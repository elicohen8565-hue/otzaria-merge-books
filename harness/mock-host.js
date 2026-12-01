// אוצריא מדומה לבדיקת התוסף בדפדפן: מזריק window.Otzaria לפני קוד התוסף,
// מחזיק תיקייה אישית וירטואלית ועץ ספרייה, ומחיל את גרסאות.csv כמו אוצריא.
(function () {
  'use strict';
  var cfg = window.__mockConfig || {};
  var log = (window.__mockLog = []);

  var LIGHT = {
    mode: 'light',
    colorScheme: {
      primary: '#7c5635', onPrimary: '#ffffff', primaryContainer: '#ffdcc2', onPrimaryContainer: '#2e1500',
      secondary: '#735948', onSecondary: '#ffffff', secondaryContainer: '#ffdcc7', onSecondaryContainer: '#2a170a',
      tertiary: '#5f6135', onTertiary: '#ffffff', tertiaryContainer: '#e5e6ae', onTertiaryContainer: '#1c1d00',
      surface: '#fff8f5', onSurface: '#221a15', onSurfaceVariant: '#52443c',
      surfaceContainerLowest: '#ffffff', surfaceContainerLow: '#fff1ea', surfaceContainer: '#fceae1',
      surfaceContainerHigh: '#f6e5db', surfaceContainerHighest: '#f0dfd5',
      error: '#ba1a1a', onError: '#ffffff', errorContainer: '#ffdad6', onErrorContainer: '#410002',
      outline: '#85746a', outlineVariant: '#d7c3b8', inverseSurface: '#382e29', onInverseSurface: '#ffede5',
      inversePrimary: '#f0bc8f', shadow: '#000000', scrim: '#000000', surfaceTint: '#7c5635'
    },
    typography: { fontFamily: 'FrankRuhlCLM', fontSize: 25, lineHeight: 1.5, commentatorsFontFamily: 'NotoRashiHebrew', commentatorsFontSize: 22, uiFontFamily: 'Rubik' },
    radius: 8,
    density: { compact: false, topBarHeight: 56, fieldHeight: 48 }
  };
  var DARK = {
    mode: 'dark',
    colorScheme: {
      primary: '#d0bcff', onPrimary: '#381e72', primaryContainer: '#4f378b', onPrimaryContainer: '#eaddff',
      secondary: '#ccc2dc', onSecondary: '#332d41', secondaryContainer: '#4a4458', onSecondaryContainer: '#e8def8',
      tertiary: '#efb8c8', onTertiary: '#492532', tertiaryContainer: '#633b48', onTertiaryContainer: '#ffd8e4',
      surface: '#141218', onSurface: '#e6e0e9', onSurfaceVariant: '#cac4d0',
      surfaceContainerLowest: '#0f0d13', surfaceContainerLow: '#1d1b20', surfaceContainer: '#211f26',
      surfaceContainerHigh: '#2b2930', surfaceContainerHighest: '#36343b',
      error: '#f2b8b5', onError: '#601410', errorContainer: '#8c1d18', onErrorContainer: '#f9dedc',
      outline: '#938f99', outlineVariant: '#49454f', inverseSurface: '#e6e0e9', onInverseSurface: '#322f35',
      inversePrimary: '#6750a4', shadow: '#000000', scrim: '#000000', surfaceTint: '#d0bcff'
    },
    typography: { fontFamily: 'FrankRuhlCLM', fontSize: 25, lineHeight: 1.5, uiFontFamily: 'Rubik' },
    surfaces: { reader: '#141218', panel: '#1d1b20', card: '#211f26', topBar: '#2b2930' },
    radius: 8,
    density: { compact: false, topBarHeight: 56, fieldHeight: 48 }
  };

  // ---------- תיקייה אישית וירטואלית ----------
  var folders = {
    f1: {
      name: 'הספרים שלי',
      path: 'D:\\ספרים\\הספרים שלי',
      files: cfg.files ? Object.assign({}, cfg.files) : Object.assign({
        'תלמוד בבלי/סדר מועד/שבת [וילנא].txt': 'טקסט',
        'תלמוד בבלי/סדר מועד/שבת [עוז והדר].txt': 'טקסט',
        'תלמוד בבלי/סדר מועד/שבת [צילום].pdf': '%PDF',
        'תלמוד בבלי/סדר מועד/עירובין.txt': 'טקסט',
        'חסידות/נועם אלימלך [לבוב].txt': 'טקסט',
        'חסידות/נועם אלימלך [ירושלים].pdf': '%PDF',
        'חסידות/תניא.txt': 'טקסט',
        'הלכה/שו״ע אורח חיים [מכון ירושלים].docx': 'docx',
        'מבוא [א].txt': 'טקסט',
        'מבוא [ב].txt': 'טקסט',
        'תורה/בראשית [מקראות גדולות].txt': 'טקסט',
        'תמונות/שער.jpg': 'jpg',
        'גמרא/שבת [ישן].txt': 'טקסט'
      }, cfg.extraFiles || {})
    }
  };
  var tokens = {};
  var tokenSeq = 0;
  var pickIndex = 0;
  var revoked = (window.__mockRevoked = []);
  var uploads = {};
  var storage = {};
  if (!cfg.firstRun) storage.welcomed = true;
  // בתרחישים הרגילים ההחלטה על קבצים בתיקייה הראשית כבר התקבלה ("השאר"), כדי
  // שהשאלה לא תופיע בכל מיזוג; תרחישים שבודקים אותה מבקשים rootFilesAsk.
  if (!cfg.rootFilesAsk && !cfg.storage) storage.settings = { naming: 'all', keepBrackets: false, rootFiles: 'show' };
  if (cfg.storage) Object.keys(cfg.storage).forEach(function (k) { storage[k] = cfg.storage[k]; });
  window.__mockStorage = storage;
  if (cfg.preselectFolder) storage.folders = [{ folderToken: 'f1', name: folders.f1.name, path: folders.f1.path }];
  var granted = cfg.permissions || [
    'plugin.storage.read', 'plugin.storage.write', 'app.info.read', 'ui.feedback', 'notifications.send',
    'events.subscribe:theme.changed', 'library.books.read', 'library.refresh', 'fs.user_files.read', 'fs.user_files.write'
  ];

  var official = [
    { title: 'שבת', type: 'text', cat: 'תלמוד בבלי/סדר מועד' },
    { title: 'שבת', type: 'pdf', cat: 'תלמוד בבלי/סדר מועד' },
    { title: 'עירובין', type: 'text', cat: 'תלמוד בבלי/סדר מועד' },
    { title: 'שו"ע אורח חיים', type: 'text', cat: 'הלכה' },
    { title: 'בראשית', type: 'text', cat: 'תנך/תורה' },
    { title: 'בראשית', type: 'text', cat: 'מפרשים/תורה' }
  ].concat(cfg.extraOfficial || []);
  var hiddenUser = new Set();

  function stemOf(p) {
    var name = p.slice(p.lastIndexOf('/') + 1);
    var dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(0, dot) : name;
  }
  var BOOK_EXT = /\.(txt|text|pdf|epub|md|markdown|docx|docm|dotx|dotm|odt|rtf|doc|dot|wbk|html|htm|xhtml)$/i;

  function buildTree() {
    var root = { title: 'ספריית אוצריא', path: '/', categories: [], books: [] };
    function ensure(path) {
      var node = root;
      var acc = '';
      path.split('/').filter(Boolean).forEach(function (seg) {
        acc += '/' + seg;
        var next = node.categories.filter(function (c) { return c.title === seg; })[0];
        if (!next) {
          next = { title: seg, path: acc, categories: [], books: [] };
          node.categories.push(next);
        }
        node = next;
      });
      return node;
    }
    official.forEach(function (b, i) {
      ensure(b.cat).books.push({ id: i + 1, bookId: b.title, title: b.title, type: b.type, source: 'library', bookUid: 'id:' + (i + 1) });
    });
    var uid = 100;
    Object.keys(folders.f1.files).forEach(function (p) {
      if (!BOOK_EXT.test(p)) return;
      uid++;
      // כמו isHiddenOrSystem בסורק של אוצריא: שם (של קובץ או של תיקייה) שמתחיל בנקודה, ב-$ או ב-~$.
      if (p.split('/').some(function (seg) { return seg.charAt(0) === '.' || seg.charAt(0) === '$' || seg.indexOf('~$') === 0; })) return;
      if (hiddenUser.has(p)) return;
      var dir = p.indexOf('/') >= 0 ? p.slice(0, p.lastIndexOf('/')) : 'ספרים אישיים';
      var ext = p.slice(p.lastIndexOf('.') + 1).toLowerCase();
      ensure(dir).books.push({ id: uid, bookId: stemOf(p), title: stemOf(p), type: ext === 'pdf' ? 'pdf' : ext === 'txt' ? 'text' : ext, source: 'user', bookUid: 'uid:' + uid });
    });
    return root;
  }

  // ---------- פענוח גרסאות.csv כמו אוצריא ----------
  function parseLine(line) {
    var fields = [], buf = '', i = 0, start = true;
    while (i < line.length) {
      var c = line[i];
      if (start && c === '"') {
        i++;
        while (i < line.length) {
          if (line[i] === '"') {
            if (line[i + 1] === '"') { buf += '"'; i += 2; continue; }
            i++; break;
          }
          buf += line[i++];
        }
        while (i < line.length && line[i] !== ',') i++;
        start = false; continue;
      }
      if (c === ',') { fields.push(buf.trim()); buf = ''; start = true; i++; continue; }
      buf += c; start = false; i++;
    }
    fields.push(buf.trim());
    return fields;
  }
  function norm(t) { return t.replace(/״/g, '"').replace(/׳/g, "'").replace(/\s+/g, ' ').trim(); }
  function segs(p) {
    var s = String(p || '').split(/[,/\\>]/).map(norm).filter(Boolean);
    if (s[0] === 'ספריית אוצריא') s.shift();
    return s;
  }
  function endsWith(a, b) {
    if (b.length > a.length) return false;
    var o = a.length - b.length;
    return b.every(function (x, i) { return a[o + i] === x; });
  }
  function applyVersions() {
    var errors = [];
    hiddenUser = new Set();
    Object.keys(folders.f1.files).forEach(function (p) {
      var name = p.slice(p.lastIndexOf('/') + 1);
      if (name !== 'גרסאות.csv' && name !== 'versions.csv') return;
      var dir = p.indexOf('/') >= 0 ? p.slice(0, p.lastIndexOf('/')) : '';
      var lines = folders.f1.files[p].replace('\uFEFF', '').split(/\r\n|\r|\n/);
      var records = [];
      lines.forEach(function (l, i) {
        if (!l.trim() || l.trim().charAt(0) === '#') return;
        records.push({ n: i + 1, cells: parseLine(l) });
      });
      if (!records.length) return;
      var h = records[0].cells;
      var col = function (names) { for (var i = 0; i < h.length; i++) if (names.indexOf(h[i]) >= 0) return i; return -1; };
      var pc = col(['ראשי']), vc = col(['גרסה']), sc = col(['מקור_ראשי']), cc = col(['קטגוריית_ראשי']);
      var resolve = function (rel) {
        var parts = dir ? dir.split('/') : [];
        rel.replace(/\\/g, '/').split('/').forEach(function (s) {
          if (!s || s === '.') return;
          if (s === '..') parts.pop(); else parts.push(s);
        });
        var full = parts.join('/');
        return Object.prototype.hasOwnProperty.call(folders.f1.files, full) && BOOK_EXT.test(full) ? full : null;
      };
      records.slice(1).forEach(function (r) {
        var primary = r.cells[pc] || '', version = r.cells[vc] || '';
        var source = sc >= 0 ? (r.cells[sc] || '') : '';
        var v = resolve(version);
        if (!v) { errors.push(name + ' שורה ' + r.n + ': הספר "' + version + '" לא נמצא'); return; }
        if (source === 'רשמי') {
          var wanted = segs(cc >= 0 ? r.cells[cc] : '');
          var cands = official.filter(function (b) { return norm(b.title) === norm(primary) && endsWith(segs(b.cat), wanted); });
          var textual = cands.filter(function (b) { return b.type !== 'pdf'; });
          var pool = textual.length ? textual : cands;
          var cats = new Set(pool.map(function (b) { return b.cat; }));
          if (cats.size === 1) hiddenUser.add(v);
          return;
        }
        var pr = resolve(primary);
        if (!pr) { errors.push(name + ' שורה ' + r.n + ': הספר "' + primary + '" לא נמצא'); return; }
        if (pr !== v) hiddenUser.add(v);
      });
    });
    return errors;
  }

  // ---------- תיקיות וקבצים ----------
  function listing(folder, path) {
    var prefix = path ? path + '/' : '';
    var dirs = new Set(), files = [];
    Object.keys(folder.files).forEach(function (p) {
      if (prefix && p.indexOf(prefix) !== 0) return;
      var rest = p.slice(prefix.length);
      var slash = rest.indexOf('/');
      if (slash >= 0) dirs.add(rest.slice(0, slash));
      else files.push(rest);
    });
    var entries = [];
    // כמו isHiddenUserFolderEntry באוצריא: שמות שמתחילים בנקודה או ב-~$ לא מוחזרים לתוסף.
    var shown = function (n) { return n.charAt(0) !== '.' && n.indexOf('~$') !== 0; };
    Array.from(dirs).sort().filter(shown).forEach(function (d) { entries.push({ name: d, path: prefix + d, type: 'dir', size: 0, modified: null }); });
    files.sort().filter(shown).forEach(function (f) { entries.push({ name: f, path: prefix + f, type: 'file', size: folder.files[prefix + f].length, modified: null }); });
    return entries;
  }

  var methods = {
    'app.getGrantedPermissions': function () { return { permissions: granted }; },
    'storage.get': function (a) { return Object.prototype.hasOwnProperty.call(storage, a.key) ? JSON.parse(JSON.stringify(storage[a.key])) : null; },
    'storage.set': function (a) { storage[a.key] = JSON.parse(JSON.stringify(a.value)); return true; },
    'fs.pickUserFolder': function () {
      if (cfg.pickForbidden) throw { code: 'error.forbidden', message: 'protected folder' };
      if (cfg.picks) {
        var pick = cfg.picks[Math.min(pickIndex++, cfg.picks.length - 1)];
        return { cancelled: false, folderToken: pick.token, name: pick.name, path: pick.path };
      }
      return { cancelled: false, folderToken: 'f1', name: folders.f1.name, path: folders.f1.path };
    },
    'fs.revokeFolder': function (a) { revoked.push(a.folderToken); return true; },
    'fs.listUserFolder': function (a) {
      var f = folders[a.folderToken];
      if (!f) throw { code: 'error.not_found', message: 'unknown folder token' };
      var exts = (a.extensions || []).map(function (e) { return e.replace('.', '').toLowerCase(); });
      var entries = listing(f, a.path || '').filter(function (e) {
        if (e.type === 'dir' || !exts.length) return true;
        return exts.indexOf(e.name.slice(e.name.lastIndexOf('.') + 1).toLowerCase()) >= 0;
      });
      return { folderToken: a.folderToken, name: f.name, path: a.path || '', entries: entries, truncated: false };
    },
    'fs.openFolderFile': function (a) {
      var f = folders[a.folderToken];
      if (!f || !Object.prototype.hasOwnProperty.call(f.files, a.path)) throw { code: 'error.not_found', message: 'file not found' };
      var token = 'tok-' + a.folderToken + ':' + a.path;
      tokens[token] = { folder: a.folderToken, path: a.path };
      return { cancelled: false, token: token, url: 'http://127.0.0.1:1/f/' + token, name: a.path, size: f.files[a.path].length, access: a.access || 'read' };
    },
    'fs.readTextFile': function (a) {
      var t = tokens[a.token];
      if (!t) throw { code: 'error.not_found', message: 'token' };
      return folders[t.folder].files[t.path];
    },
    'fs.beginBinaryWrite': function () {
      var w = 'w' + (++tokenSeq);
      return { writeToken: w, uploadUrl: 'http://127.0.0.1:1/w/' + w, expiresAt: null, maxBytes: 104857600 };
    },
    'fs.commitUserFileWrite': function (a) {
      var content = uploads[a.writeToken];
      if (content == null) throw { code: 'error.not_found', message: 'upload not found' };
      if (a.targetToken) {
        var t = tokens[a.targetToken];
        folders[t.folder].files[t.path] = content;
        log.push({ write: t.path });
        return { cancelled: false, token: a.targetToken, name: t.path, size: content.length };
      }
      var mode = window.__mockSaveMode || 'correct';
      log.push({ saveAs: a.suggestedName + '.' + a.extension, title: a.title, mode: mode });
      if (mode === 'cancel') return { cancelled: true };
      var target = mode === 'misplaced' ? 'חסידות/' + a.suggestedName + '.' + a.extension : a.suggestedName + '.' + a.extension;
      folders.f1.files[target] = content;
      var token = 'tok-f1:' + target;
      tokens[token] = { folder: 'f1', path: target };
      return { cancelled: false, token: token, name: target.slice(target.lastIndexOf('/') + 1), size: content.length };
    },
    'fs.moveEntry': function (a) {
      var rootPath = folders.f1.path.toLowerCase() + '\\';
      var rel = function (abs) {
        if (String(abs).toLowerCase().indexOf(rootPath) !== 0) throw { code: 'error.forbidden', message: 'path outside a user-selected folder' };
        return abs.slice(rootPath.length).split('\\').join('/');
      };
      var from = rel(a.from), to = rel(a.to);
      var files = folders.f1.files;
      if (!Object.prototype.hasOwnProperty.call(files, from)) throw { code: 'error.not_found', message: 'source does not exist' };
      // כמו ב-Windows: שמות בלי הבדל בין אותיות גדולות לקטנות.
      if (Object.keys(files).some(function (k) { return k.toLowerCase() === to.toLowerCase(); })) throw { code: 'error.invalid_params', message: 'destination already exists' };
      // כמו ב-Windows: " ועוד כמה תווים אסורים בשם קובץ, ושם לא יכול להסתיים ברווח או בנקודה.
      var leaf = to.split('/').pop();
      if (/["<>:|?*]/.test(leaf) || /[ .]$/.test(leaf)) throw { code: 'error.internal', message: 'invalid file name' };
      if (cfg.lockedFile && from === cfg.lockedFile) throw { code: 'error.internal', message: 'file is in use' };
      files[to] = files[from];
      delete files[from];
      log.push({ move: from, to: to });
      window.__mockMoves = (window.__mockMoves || 0) + 1;
      return true;
    },
    'fs.deleteFile': function (a) {
      if (cfg.noDelete) throw { code: 'error.unknown_method', message: 'fs.deleteFile' };
      var rootPath = folders.f1.path.toLowerCase() + '\\';
      if (String(a.path).toLowerCase().indexOf(rootPath) !== 0) throw { code: 'error.forbidden', message: 'path outside a user-selected folder' };
      var rel = a.path.slice(rootPath.length).split('\\').join('/');
      delete folders.f1.files[rel];
      log.push({ deleted: rel });
      return true;
    },
    'library.getTree': function () { return buildTree(); },
    'library.refreshUserBooks': function () {
      if (cfg.notRegistered) return { addedBooks: 0, updatedBooks: 0, errors: [] };
      var errors = applyVersions();
      log.push({ refresh: true, errors: errors.length });
      return { addedBooks: 0, updatedBooks: 0, errors: errors.concat(['תיקייה לא קיימת: אחרת']) };
    }
  };

  var listeners = {};
  var callCount = 0;
  // כמו באוצריא: דלי של 50 קריאות שמתמלא בקריאה אחת לכל 10ms.
  var BUCKET = cfg.bucketSize || 50;
  var bucket = BUCKET;
  var bucketAt = Date.now();
  window.__mockRateLimited = 0;
  function takeToken() {
    var now = Date.now();
    bucket = Math.min(BUCKET, bucket + (now - bucketAt) / (cfg.refillMs || 10));
    bucketAt = now;
    if (bucket < 1) return false;
    bucket -= 1;
    return true;
  }
  window.__mockFolders = folders;
  // כמו getCompanionText באוצריא: ספר הטקסט שמוצג ליד PDF אישי — לפי שם הקובץ בלי
  // הרווחים שבקצוות, בלי מירכאות, וקודם באותה קטגוריה. מחזיר את הקטגוריה, או null.
  window.__mockCompanion = function (path) {
    var key = function (t) { return String(t).trim().replace(/\s+/g, ' ').replace(/["'״׳<>]/g, ''); };
    var title = key(stemOf(path));
    var dir = path.indexOf('/') >= 0 ? path.slice(0, path.lastIndexOf('/')) : 'ספרים אישיים';
    var texts = official.filter(function (b) { return b.type === 'text' && key(b.title) === title; });
    var same = texts.filter(function (b) { return b.cat === dir; });
    var hit = (same.length ? same : texts)[0];
    return hit ? hit.cat : null;
  };
  window.__mockState = function () { return { hidden: Array.from(hiddenUser), calls: callCount, storage: storage }; };
  // התיקיות שבעמוד הבית של אוצריא (רמה עליונה של העץ, כולל "ספרים אישיים" כשיש בה ספרים גלויים).
  window.__mockHome = function () {
    return buildTree().categories.filter(function (c) {
      var visible = false;
      (function walk(n) {
        if (visible) return;
        if ((n.books || []).length) visible = true;
        (n.categories || []).forEach(walk);
      })(c);
      return visible;
    }).map(function (c) { return c.title; });
  };

  var realFetch = window.fetch.bind(window);
  window.fetch = function (url, init) {
    var m = /\/w\/([^/?#]+)$/.exec(String(url));
    if (m && init && init.method === 'PUT') {
      // כמו בדיסק: הבייטים נשמרים כמו שהם, כולל ה-BOM.
      return init.body.arrayBuffer().then(function (buf) {
        uploads[m[1]] = new TextDecoder('utf-8', { ignoreBOM: true }).decode(buf);
        return new Response(null, { status: 204 });
      });
    }
    return realFetch(url, init);
  };

  window.Otzaria = {
    call: function (method, payload) {
      callCount++;
      if (cfg.rateLimit && !takeToken()) {
        window.__mockRateLimited++;
        return Promise.resolve({ success: false, data: null, error: { code: 'error.rate_limited', message: 'Too many calls' } });
      }
      // אוצריא נסגרה באמצע: שינוי השם הבא לא מסתיים לעולם.
      if (method === 'fs.moveEntry' && cfg.hangAfterMoves !== undefined && (window.__mockMoves || 0) >= cfg.hangAfterMoves) {
        window.__mockHung = true;
        return new Promise(function () {});
      }
      return new Promise(function (resolve) {
        setTimeout(function () {
          var fn = methods[method];
          if (!fn) return resolve({ success: false, error: { code: 'error.unknown_method', message: method } });
          try {
            resolve({ success: true, data: fn(payload || {}) });
          } catch (e) {
            resolve({ success: false, data: null, error: { code: e.code || 'error.internal', message: e.message || String(e) } });
          }
        }, 2);
      });
    },
    on: function (event, cb) { (listeners[event] = listeners[event] || []).push(cb); },
    off: function (event, cb) { listeners[event] = (listeners[event] || []).filter(function (x) { return x !== cb; }); }
  };
  window.__mockEmit = function (event, data) { (listeners[event] || []).forEach(function (cb) { cb(data); }); };

  window.addEventListener('load', function () {
    setTimeout(function () {
      window.__mockEmit('plugin.boot', {
        plugin: { id: 'community.merge-books', version: '1.0.0' },
        app: { version: '0.9.98.3', platform: 'windows', locale: 'he-IL', textDirection: 'rtl', runMode: 'foreground' },
        theme: cfg.dark ? DARK : LIGHT,
        permissions: granted
      });
      window.__mockEmit('plugin.ready', null);
    }, 30);
  });
})();
