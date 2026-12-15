// אוצריא מדומה לבדיקת מיזוג ספרים 2.0 בדפדפן: מזריק window.Otzaria לפני קוד
// התוסף, מחזיק תיקייה וירטואלית ועץ ספרייה, וקורא את "מיזוג ספרים.db" כמו
// שאוצריא קוראת מסד מצורף (בצירוף "בנפרד" או "ממוזג"). דורש sqlite-reader.js.
(function () {
  'use strict';
  var cfg = window.__mockConfig || {};
  var log = (window.__mockLog = []);
  var CATALOG = 'מיזוג ספרים.db';

  var LIGHT = {
    mode: 'light',
    colorScheme: {
      primary: '#7c5635', onPrimary: '#ffffff', primaryContainer: '#ffdcc2', onPrimaryContainer: '#2e1500',
      secondary: '#735948', onSecondary: '#ffffff', secondaryContainer: '#ffdcc7', onSecondaryContainer: '#2a170a',
      surface: '#fff8f5', onSurface: '#221a15', onSurfaceVariant: '#52443c',
      surfaceContainerLow: '#fff1ea', surfaceContainer: '#fceae1', surfaceContainerHigh: '#f6e5db', surfaceContainerHighest: '#f0dfd5',
      error: '#ba1a1a', onError: '#ffffff', errorContainer: '#ffdad6', onErrorContainer: '#410002',
      outline: '#85746a', outlineVariant: '#d7c3b8', scrim: '#000000'
    },
    typography: { fontFamily: 'FrankRuhlCLM', uiFontFamily: 'Rubik' },
    radius: 8,
    density: { compact: false, topBarHeight: 56, fieldHeight: 48 }
  };
  var DARK = {
    mode: 'dark',
    colorScheme: {
      primary: '#d0bcff', onPrimary: '#381e72', primaryContainer: '#4f378b', onPrimaryContainer: '#eaddff',
      secondary: '#ccc2dc', onSecondary: '#332d41', secondaryContainer: '#4a4458', onSecondaryContainer: '#e8def8',
      surface: '#141218', onSurface: '#e6e0e9', onSurfaceVariant: '#cac4d0',
      surfaceContainerLow: '#1d1b20', surfaceContainer: '#211f26', surfaceContainerHigh: '#2b2930', surfaceContainerHighest: '#36343b',
      error: '#f2b8b5', onError: '#601410', errorContainer: '#8c1d18', onErrorContainer: '#f9dedc',
      outline: '#938f99', outlineVariant: '#49454f', scrim: '#000000'
    },
    typography: { fontFamily: 'FrankRuhlCLM', uiFontFamily: 'Rubik' },
    surfaces: { reader: '#141218', panel: '#1d1b20', card: '#211f26', topBar: '#2b2930' },
    radius: 8,
    density: { compact: false, topBarHeight: 56, fieldHeight: 48 }
  };

  var folders = {
    f1: {
      name: 'הספרים שלי',
      path: 'D:\\ספרים\\הספרים שלי',
      files: Object.assign(cfg.files ? {} : {
        'תלמוד בבלי/סדר מועד/שבת [וילנא].pdf': '%PDF',
        'תלמוד בבלי/סדר מועד/שבת [עוז והדר].pdf': '%PDF',
        'תלמוד בבלי/סדר מועד/עירובין [עוז והדר].pdf': '%PDF',
        'תנ״ך/תורה/בראשית א [דעת מקרא - קוק].pdf': '%PDF',
        'תנ״ך/תורה/בראשית ב [דעת מקרא - קוק].pdf': '%PDF',
        'תנ״ך/תורה/בראשית [מקראות גדולות].pdf': '%PDF',
        'חסידות/נועם אלימלך [לבוב].pdf': '%PDF-1.4\n%OtzariaBookmarks 01234567\n%PdfAuthor 16jXkdeZINeQ15zXmdee15zXmiDXntec15nXltez16DXoden 1234\nstartxref\n9\n%%EOF\n',
        'חסידות/נועם אלימלך [ירושלים].pdf': '%PDF',
        'חסידות/תניא.pdf': '%PDF',
        'הלכה/שו״ע אורח חיים [מכון ירושלים].docx': 'docx',
        'תמונות/שער.jpg': 'jpg'
      }, cfg.files || {}, cfg.extraFiles || {})
    }
  };
  var settings = (window.__mockOtzaria = {
    attached: !!cfg.attached,
    placement: cfg.placement || 'separate',
    personalRegistered: cfg.personalRegistered !== false,
    otherCatalog: !!cfg.otherCatalog
  });
  window.__mockSettings = function (changes) { Object.assign(settings, changes || {}); };

  var tokens = {};
  var tokenSeq = 0;
  var pickIndex = 0;
  var uploads = {};
  var storage = {};
  var lockLeft = cfg.lockWrites || 0;
  if (!cfg.firstRun) storage.welcomed = true;
  if (cfg.storage) Object.keys(cfg.storage).forEach(function (k) { storage[k] = cfg.storage[k]; });
  window.__mockStorage = storage;
  if (cfg.preselectFolder) storage.folders = [{ folderToken: 'f1', name: folders.f1.name, path: folders.f1.path }];
  var granted = cfg.permissions || [
    'plugin.storage.read', 'plugin.storage.write', 'app.info.read', 'navigation.write',
    'events.subscribe:theme.changed', 'library.books.read', 'library.refresh', 'fs.user_files.read', 'fs.user_files.write'
  ];

  var official = [
    { title: 'שבת', type: 'text', cat: 'תלמוד בבלי/סדר מועד' },
    { title: 'עירובין', type: 'text', cat: 'תלמוד בבלי/סדר מועד' },
    { title: 'שו"ע אורח חיים', type: 'text', cat: 'הלכה' },
    { title: 'בראשית', type: 'text', cat: 'תנ״ך/תורה' },
    { title: 'תניא', type: 'text', cat: 'חסידות/חב״ד' }
  ].concat(cfg.extraOfficial || []);

  function stemOf(p) {
    var name = p.slice(p.lastIndexOf('/') + 1);
    var dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(0, dot) : name;
  }
  var BOOK_EXT = /\.(txt|text|pdf|epub|md|markdown|docx|docm|dotx|dotm|odt|rtf|doc|dot|wbk|html|htm|xhtml)$/i;
  function mergeKey(t) { return String(t).replace(/['"״׳’”“`]/g, '').trim(); }
  function asText(v) { return typeof v === 'string' ? v : new TextDecoder('utf-8').decode(v); }

  /** העץ של אוצריא: רשמי, ספרים אישיים מהתיקייה (כשהיא מוגדרת), והמסד המצורף. */
  function buildTree() {
    var root = { title: 'ספריית אוצריא', path: '/', categories: [], books: [] };
    function child(node, title) {
      var found = node.categories.filter(function (c) { return mergeKey(c.title) === mergeKey(title); })[0];
      if (!found) {
        found = { title: title, path: (node.path === '/' ? '' : node.path) + '/' + title, categories: [], books: [] };
        node.categories.push(found);
      }
      return found;
    }
    function ensure(path, from) {
      var node = from || root;
      path.split('/').filter(Boolean).forEach(function (seg) { node = child(node, seg); });
      return node;
    }
    official.forEach(function (b, i) {
      ensure(b.cat).books.push({ id: i + 1, bookId: b.title, title: b.title, type: b.type, source: 'library', bookUid: 'o:' + (i + 1) });
    });
    if (settings.personalRegistered) {
      var uid = 1000;
      Object.keys(folders.f1.files).forEach(function (p) {
        if (!BOOK_EXT.test(p)) return;
        uid++;
        if (p.split('/').some(function (seg) { return seg.charAt(0) === '.' || seg.charAt(0) === '$' || seg.indexOf('~$') === 0; })) return;
        var dir = p.indexOf('/') >= 0 ? p.slice(0, p.lastIndexOf('/')) : 'ספרים אישיים';
        var ext = p.slice(p.lastIndexOf('.') + 1).toLowerCase();
        ensure(dir).books.push({ id: uid, bookId: stemOf(p), title: stemOf(p), type: ext === 'pdf' ? 'pdf' : ext === 'txt' ? 'text' : ext, source: 'user', bookUid: 'u:' + uid });
      });
    }
    if (settings.attached && folders.f1.files[CATALOG] instanceof Uint8Array) {
      try {
        var db = window.SqliteReader.read(folders.f1.files[CATALOG]);
        var meta = {};
        db.rows('schema_meta').forEach(function (r) { meta[r.key] = r.value; });
        var slug = meta.library_id;
        var name = meta.library_name || 'מסד';
        var cats = {};
        db.rows('category').forEach(function (c) { cats[c.id] = c; });
        var hidden = new Set(db.rows('book_version_link').map(function (l) { return l.versionBookId; }));
        var personalRoot = function () { return ensure('ספרים אישיים/' + name); };
        var nodeFor = function (catId) {
          var chain = [];
          var c = cats[catId];
          while (c) {
            chain.unshift(c.title);
            c = c.parentId != null ? cats[c.parentId] : null;
          }
          if (!chain.length) return personalRoot();
          return ensure(chain.join('/'), settings.placement === 'merge' ? root : personalRoot());
        };
        db.rows('book').forEach(function (b) {
          if (hidden.has(b.id)) return;
          nodeFor(b.categoryId).books.push({ id: b.id, bookId: b.title, title: b.title, type: b.fileType === 'pdf' ? 'pdf' : b.fileType, source: 'attached', bookUid: 'db:' + slug + ':' + b.id });
        });
        log.push({ attachedRead: db.rows('book').length });
      } catch (e) {
        log.push({ attachedError: String(e) });
      }
    }
    if (settings.otherCatalog) {
      ensure('ספרים אישיים/ניסיון מיזוג ספרים').books.push({ id: 1, bookId: 'ריטב״א על מכות', title: 'ריטב״א על מכות', type: 'pdf', source: 'attached', bookUid: 'db:merge-books-trial:3' });
    }
    return root;
  }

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
    var shown = function (n) { return n.charAt(0) !== '.' && n.indexOf('~$') !== 0; };
    Array.from(dirs).sort().filter(shown).forEach(function (d) { entries.push({ name: d, path: prefix + d, type: 'dir', size: 0, modified: null }); });
    files.sort().filter(shown).forEach(function (f) { entries.push({ name: f, path: prefix + f, type: 'file', size: folder.files[prefix + f].length, modified: null }); });
    return entries;
  }

  function relOf(abs) {
    var rootPath = folders.f1.path.toLowerCase() + '\\';
    if (String(abs).toLowerCase().indexOf(rootPath) !== 0) throw { code: 'error.forbidden', message: 'path outside a user-selected folder' };
    return abs.slice(rootPath.length).split('\\').join('/');
  }

  var methods = {
    'app.getGrantedPermissions': function () { return { permissions: granted }; },
    'storage.get': function (a) { return Object.prototype.hasOwnProperty.call(storage, a.key) ? JSON.parse(JSON.stringify(storage[a.key])) : null; },
    'storage.set': function (a) { storage[a.key] = JSON.parse(JSON.stringify(a.value)); return true; },
    'navigation.goTo': function (a) { log.push({ goTo: a.target }); return true; },
    'fs.pickUserFolder': function () {
      if (cfg.picks) {
        var pick = cfg.picks[Math.min(pickIndex++, cfg.picks.length - 1)];
        return { cancelled: false, folderToken: pick.token, name: pick.name, path: pick.path };
      }
      return { cancelled: false, folderToken: 'f1', name: folders.f1.name, path: folders.f1.path };
    },
    'fs.revokeFolder': function () { return true; },
    'fs.revokeFile': function (a) { delete tokens[a.token]; return true; },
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
      tokens[token] = { folder: a.folderToken, path: a.path, writable: a.access === 'readwrite' };
      return { cancelled: false, token: token, url: 'http://127.0.0.1:1/f/' + token, name: a.path, size: f.files[a.path].length, access: a.access || 'read' };
    },
    'fs.readTextFile': function (a) {
      var t = tokens[a.token];
      if (!t) throw { code: 'error.not_found', message: 'token' };
      return asText(folders[t.folder].files[t.path]);
    },
    'fs.beginBinaryWrite': function () {
      var w = 'w' + (++tokenSeq);
      return { writeToken: w, uploadUrl: 'http://127.0.0.1:1/w/' + w, expiresAt: null, maxBytes: 104857600 };
    },
    'fs.commitUserFileWrite': function (a) {
      var content = uploads[a.writeToken];
      delete uploads[a.writeToken];
      if (content == null) throw { code: 'error.not_found', message: 'unknown or incomplete upload' };
      if (a.targetToken) {
        var t = tokens[a.targetToken];
        if (!t) throw { code: 'error.not_found', message: 'unknown file token' };
        if (!t.writable) throw { code: 'error.permission_denied', message: 'file token is read-only' };
        if (t.path === CATALOG && lockLeft > 0) {
          lockLeft--;
          log.push({ locked: t.path });
          throw { code: 'error.internal', message: 'The process cannot access the file because it is being used by another process.' };
        }
        folders[t.folder].files[t.path] = content;
        log.push({ write: t.path, size: content.length });
        return { cancelled: false, token: a.targetToken, name: t.path, size: content.length };
      }
      var mode = window.__mockSaveMode || 'correct';
      log.push({ saveAs: a.suggestedName + '.' + a.extension, title: a.title, mode: mode });
      if (mode === 'cancel') return { cancelled: true };
      var target = mode === 'misplaced' ? 'חסידות/' + a.suggestedName + '.' + a.extension
        : mode === 'renamed' ? a.suggestedName + ' (1).' + a.extension
          : a.suggestedName + '.' + a.extension;
      folders.f1.files[target] = content;
      var token = 'tok-f1:' + target;
      tokens[token] = { folder: 'f1', path: target, writable: true };
      return { cancelled: false, token: token, name: target.slice(target.lastIndexOf('/') + 1), size: content.length };
    },
    'fs.moveEntry': function (a) {
      var from = relOf(a.from), to = relOf(a.to);
      var files = folders.f1.files;
      if (!Object.prototype.hasOwnProperty.call(files, from)) throw { code: 'error.not_found', message: 'source does not exist' };
      if (Object.keys(files).some(function (k) { return k.toLowerCase() === to.toLowerCase(); })) throw { code: 'error.invalid_params', message: 'destination already exists' };
      if (cfg.lockedFile && from === cfg.lockedFile) throw { code: 'error.internal', message: 'file is in use' };
      files[to] = files[from];
      delete files[from];
      log.push({ move: from, to: to });
      return true;
    },
    'fs.deleteFile': function (a) {
      var rel = relOf(a.path);
      delete folders.f1.files[rel];
      log.push({ deleted: rel });
      return true;
    },
    'library.getTree': function () { return buildTree(); },
    'library.refreshUserBooks': function () {
      log.push({ refresh: true });
      return { addedBooks: 0, updatedBooks: 0, errors: [] };
    }
  };

  window.__mockFolders = folders;
  window.__mockTree = buildTree;
  window.__mockCatalogBase64 = function () {
    var b = folders.f1.files[CATALOG];
    if (!(b instanceof Uint8Array)) return null;
    var s = '';
    for (var i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
    return btoa(s);
  };

  var realFetch = window.fetch.bind(window);
  window.fetch = function (url, init) {
    var m = /\/w\/([^/?#]+)$/.exec(String(url));
    if (m && init && init.method === 'PUT') {
      return init.body.arrayBuffer().then(function (buf) {
        uploads[m[1]] = new Uint8Array(buf);
        return new Response(null, { status: 204 });
      });
    }
    var f = /\/f\/([^?#]+)$/.exec(String(url));
    if (f) {
      var t = tokens[decodeURIComponent(f[1])] || tokens[f[1]];
      if (!t) return Promise.resolve(new Response(null, { status: 404 }));
      var data = folders[t.folder].files[t.path];
      var bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
      var range = init && init.headers && (init.headers.Range || init.headers.range);
      var mr = range && /bytes=(\d+)-(\d+)/.exec(range);
      if (mr) {
        log.push({ ranged: t.path });
        return Promise.resolve(new Response(bytes.slice(+mr[1], +mr[2] + 1), { status: 206 }));
      }
      return Promise.resolve(new Response(bytes, { status: 200 }));
    }
    return realFetch(url, init);
  };

  var listeners = {};
  window.Otzaria = {
    call: function (method, payload) {
      return new Promise(function (resolve) {
        setTimeout(function () {
          var fn = methods[method];
          if (!fn) return resolve({ success: false, error: { code: 'error.unknown_method', message: method } });
          try {
            resolve({ success: true, data: fn(payload || {}) });
          } catch (e) {
            resolve({ success: false, data: null, error: { code: e.code || 'error.internal', message: e.message || String(e) } });
          }
        }, 1);
      });
    },
    on: function (event, cb) { (listeners[event] = listeners[event] || []).push(cb); },
    off: function () {}
  };
  window.__mockEmit = function (event, data) { (listeners[event] || []).forEach(function (cb) { cb(data); }); };

  window.addEventListener('load', function () {
    setTimeout(function () {
      window.__mockEmit('plugin.boot', {
        plugin: { id: 'community.merge-books', version: '2.1.2' },
        app: { version: '0.9.98.3', platform: 'windows', locale: 'he-IL', textDirection: 'rtl', runMode: 'foreground' },
        theme: cfg.dark ? DARK : LIGHT,
        permissions: granted
      });
    }, 5);
  });
})();
