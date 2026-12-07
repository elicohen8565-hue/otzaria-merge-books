/*
 * כותב קובץ SQLite קטן, בלי ספריות חיצוניות.
 *
 * תומך במה שהקטלוג צריך: טבלאות רגילות (rowid), עמודה INTEGER PRIMARY KEY
 * אחת לכל היותר, וערכים מסוג NULL, מספר שלם, מספר עשרוני וטקסט. אין אינדקסים,
 * אין דפי גלישה (overflow): שורה ארוכה מדי נדחית בשגיאה.
 *
 * הפורמט לפי https://www.sqlite.org/fileformat2.html.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SqliteWriter = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var PAGE_SIZE = 4096;
  var SQLITE_VERSION_NUMBER = 3045000;

  // ---------------------------------------------------------------- קידוד

  function utf8(text) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text);
    return Uint8Array.from(Buffer.from(text, 'utf8'));
  }

  /** varint של SQLite: עד 9 בתים, הגדול קודם. */
  function varint(value) {
    var v = BigInt(value);
    if (v < 0n) v = v + (1n << 64n);
    if (v <= 0x7fn) return [Number(v)];
    if (v > 0x00ffffffffffffffn) {
      var out9 = new Array(9);
      out9[8] = Number(v & 0xffn);
      v >>= 8n;
      for (var i = 7; i >= 0; i--) {
        out9[i] = Number(v & 0x7fn) | 0x80;
        v >>= 7n;
      }
      return out9;
    }
    var bytes = [];
    while (v > 0n) {
      bytes.unshift(Number(v & 0x7fn));
      v >>= 7n;
    }
    for (var j = 0; j < bytes.length - 1; j++) bytes[j] |= 0x80;
    return bytes;
  }

  function intSerial(n) {
    if (n === 0) return { type: 8, bytes: [] };
    if (n === 1) return { type: 9, bytes: [] };
    var big = BigInt(n);
    var sizes = [[1, 1], [2, 2], [3, 3], [4, 4], [5, 6], [6, 8]];
    for (var i = 0; i < sizes.length; i++) {
      var len = sizes[i][1];
      var limit = 1n << BigInt(len * 8 - 1);
      if (big >= -limit && big < limit) {
        var v = big < 0n ? big + (1n << BigInt(len * 8)) : big;
        var out = new Array(len);
        for (var k = len - 1; k >= 0; k--) {
          out[k] = Number(v & 0xffn);
          v >>= 8n;
        }
        return { type: sizes[i][0], bytes: out };
      }
    }
    throw new Error('integer out of range: ' + n);
  }

  function floatSerial(x) {
    var buf = new ArrayBuffer(8);
    new DataView(buf).setFloat64(0, x, false);
    return { type: 7, bytes: Array.from(new Uint8Array(buf)) };
  }

  /** ערך אחד ברשומה: סוג (serial type) ובתים. */
  function serial(value) {
    if (value === null || value === undefined) return { type: 0, bytes: [] };
    if (typeof value === 'boolean') return intSerial(value ? 1 : 0);
    if (typeof value === 'number') {
      if (!isFinite(value)) throw new Error('non-finite number');
      return Number.isInteger(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER
        ? intSerial(value)
        : floatSerial(value);
    }
    if (typeof value === 'object' && value && value.real !== undefined) return floatSerial(Number(value.real));
    var bytes = utf8(String(value));
    return { type: bytes.length * 2 + 13, bytes: Array.from(bytes) };
  }

  /** רשומה: כותרת (אורכה וסוגי הערכים) ואחריה הערכים. */
  function record(values) {
    var parts = values.map(serial);
    var types = [];
    parts.forEach(function (p) { types = types.concat(varint(p.type)); });
    var headerLen = types.length + 1;
    var lenBytes = varint(headerLen);
    if (lenBytes.length > 1) {
      headerLen = types.length + lenBytes.length;
      lenBytes = varint(headerLen);
    }
    var out = lenBytes.concat(types);
    parts.forEach(function (p) { out = out.concat(p.bytes); });
    return out;
  }

  // ---------------------------------------------------------------- דפים

  function u16(arr, offset, v) { arr[offset] = (v >> 8) & 0xff; arr[offset + 1] = v & 0xff; }
  function u32(arr, offset, v) {
    arr[offset] = (v >>> 24) & 0xff; arr[offset + 1] = (v >>> 16) & 0xff;
    arr[offset + 2] = (v >>> 8) & 0xff; arr[offset + 3] = v & 0xff;
  }

  /**
   * דף B-tree. cells: מערכי בתים, בסדר המפתחות. headerAt: 100 בדף הראשון.
   * rightChild: בדף פנימי בלבד.
   */
  function writePage(page, headerAt, leaf, cells, rightChild) {
    var headerSize = leaf ? 8 : 12;
    var pointerAt = headerAt + headerSize;
    var contentEnd = page.length;
    var pointers = [];
    for (var i = 0; i < cells.length; i++) {
      var c = cells[i];
      contentEnd -= c.length;
      page.set(c, contentEnd);
      pointers.push(contentEnd);
    }
    if (pointerAt + cells.length * 2 > contentEnd) throw new Error('page overflow');
    page[headerAt] = leaf ? 0x0d : 0x05;
    u16(page, headerAt + 1, 0);
    u16(page, headerAt + 3, cells.length);
    u16(page, headerAt + 5, cells.length ? contentEnd : page.length);
    page[headerAt + 7] = 0;
    if (!leaf) u32(page, headerAt + 8, rightChild);
    pointers.forEach(function (p, idx) { u16(page, pointerAt + idx * 2, p); });
  }

  function leafCell(rowid, payload) {
    return Uint8Array.from(varint(payload.length).concat(varint(rowid), payload));
  }

  function interiorCell(child, key) {
    var c = [0, 0, 0, 0].concat(varint(key));
    u32(c, 0, child);
    return Uint8Array.from(c);
  }

  /**
   * מחלק את התאים לדפים לפי המקום הפנוי. מחזיר [{ cells, maxKey }] — לפחות
   * דף אחד (גם לטבלה ריקה).
   */
  function packCells(entries, capacity, headerSize) {
    var pages = [];
    var current = { cells: [], maxKey: null };
    var used = headerSize;
    entries.forEach(function (e) {
      var need = e.cell.length + 2;
      if (current.cells.length && used + need > capacity) {
        pages.push(current);
        current = { cells: [], maxKey: null };
        used = headerSize;
      }
      if (headerSize + need > capacity) throw new Error('row too large for a page');
      current.cells.push(e.cell);
      current.maxKey = e.key;
      used += need;
    });
    pages.push(current);
    return pages;
  }

  /**
   * בונה עץ לטבלה אחת. allocate() נותן מספר דף פנוי. מחזיר { root, pages:
   * [{ number, leaf, cells, right }] }.
   */
  function buildTree(rows, allocate, pageSize) {
    var maxLocal = pageSize - 35;
    var entries = rows.map(function (r) {
      var payload = record(r.values);
      if (payload.length > maxLocal) throw new Error('row too large (' + payload.length + ' bytes)');
      return { key: r.rowid, cell: leafCell(r.rowid, payload) };
    });
    var out = [];
    var level = packCells(entries, pageSize, 8).map(function (p) {
      var number = allocate();
      out.push({ number: number, leaf: true, cells: p.cells, right: 0 });
      return { number: number, maxKey: p.maxKey };
    });
    while (level.length > 1) {
      // דף פנימי: תא לכל ילד חוץ מהאחרון, שהוא המצביע הימני.
      var next = [];
      var i = 0;
      while (i < level.length) {
        var used = 12;
        var cells = [];
        var start = i;
        while (i < level.length - 1) {
          var cell = interiorCell(level[i].number, level[i].maxKey);
          if (used + cell.length + 2 > pageSize && cells.length) break;
          cells.push(cell);
          used += cell.length + 2;
          i++;
          // השאר מקום לילד שיהיה המצביע הימני של הדף הזה.
          if (used + 16 > pageSize) break;
        }
        var right = level[i];
        i++;
        var number = allocate();
        out.push({ number: number, leaf: false, cells: cells, right: right.number });
        next.push({ number: number, maxKey: right.maxKey });
        if (start === i) throw new Error('interior packing failed');
      }
      level = next;
    }
    return { root: level[0].number, pages: out };
  }

  // ---------------------------------------------------------------- מסד

  /**
   * tables: [{ name, sql, columns: [שמות], rowidColumn?: שם העמודה INTEGER
   * PRIMARY KEY, rows: [{...}] }]. מחזיר Uint8Array של הקובץ כולו.
   */
  function build(tables, opts) {
    opts = opts || {};
    var pageSize = opts.pageSize || PAGE_SIZE;
    var next = 2;
    function allocate() { return next++; }

    var schemaRows = [];
    var allPages = [];
    tables.forEach(function (t, ti) {
      var rowidCol = t.rowidColumn || null;
      var seen = new Set();
      var rows = (t.rows || []).map(function (row, idx) {
        var rowid = rowidCol ? row[rowidCol] : idx + 1;
        if (!Number.isInteger(rowid)) throw new Error(t.name + ': rowid must be an integer');
        if (seen.has(rowid)) throw new Error(t.name + ': duplicate rowid ' + rowid);
        seen.add(rowid);
        var values = t.columns.map(function (c) { return c === rowidCol ? null : row[c]; });
        return { rowid: rowid, values: values };
      }).sort(function (a, b) { return a.rowid - b.rowid; });
      var tree = buildTree(rows, allocate, pageSize);
      tree.pages.forEach(function (p) { allPages.push(p); });
      schemaRows.push({ rowid: ti + 1, values: ['table', t.name, t.name, tree.root, t.sql] });
    });

    var total = next - 1;
    var bytes = new Uint8Array(total * pageSize);

    // דף 1: כותרת הקובץ וטבלת הסכמה.
    var page1 = bytes.subarray(0, pageSize);
    var magic = utf8('SQLite format 3\u0000');
    page1.set(magic, 0);
    u16(page1, 16, pageSize === 65536 ? 1 : pageSize);
    page1[18] = 1; page1[19] = 1; page1[20] = 0;
    page1[21] = 64; page1[22] = 32; page1[23] = 32;
    u32(page1, 24, 1);
    u32(page1, 28, total);
    u32(page1, 32, 0); u32(page1, 36, 0);
    u32(page1, 40, 1);
    u32(page1, 44, 4);
    u32(page1, 48, 0); u32(page1, 52, 0);
    u32(page1, 56, 1);
    u32(page1, 60, opts.userVersion || 0);
    u32(page1, 64, 0); u32(page1, 68, 0);
    u32(page1, 92, 1);
    u32(page1, 96, SQLITE_VERSION_NUMBER);
    var schemaCells = schemaRows.map(function (r) { return leafCell(r.rowid, record(r.values)); });
    var schemaUsed = 100 + 8 + schemaCells.reduce(function (s, c) { return s + c.length + 2; }, 0);
    if (schemaUsed > pageSize) throw new Error('schema does not fit in page 1');
    writePage(page1, 100, true, schemaCells, 0);

    allPages.forEach(function (p) {
      var page = bytes.subarray((p.number - 1) * pageSize, p.number * pageSize);
      writePage(page, 0, p.leaf, p.cells, p.right);
    });
    return bytes;
  }

  return { build: build, record: record, varint: varint, PAGE_SIZE: PAGE_SIZE };
}));
