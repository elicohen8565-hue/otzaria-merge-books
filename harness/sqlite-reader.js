// קורא SQLite מינימלי — לבדיקות בלבד: טבלאות rowid בלי דפי גלישה, כמו שהתוסף כותב.
(function (root) {
  'use strict';
  function varint(b, o) {
    var v = 0;
    for (var i = 0; i < 8; i++) {
      var c = b[o + i];
      v = v * 128 + (c & 0x7f);
      if (!(c & 0x80)) return [v, i + 1];
    }
    return [v * 256 + b[o + 8], 9];
  }
  var dec = new TextDecoder('utf-8');
  function record(b, o) {
    var hv = varint(b, o);
    var p = o + hv[1];
    var end = o + hv[0];
    var types = [];
    while (p < end) {
      var t = varint(b, p);
      types.push(t[0]);
      p += t[1];
    }
    var q = end;
    return types.map(function (t) {
      if (t === 0) return null;
      if (t === 8) return 0;
      if (t === 9) return 1;
      if (t >= 1 && t <= 6) {
        var len = [0, 1, 2, 3, 4, 6, 8][t];
        var v = 0;
        for (var i = 0; i < len; i++) v = v * 256 + b[q + i];
        if (b[q] & 0x80) v -= Math.pow(2, 8 * len);
        q += len;
        return v;
      }
      if (t === 7) {
        var dv = new DataView(b.buffer, b.byteOffset + q, 8);
        q += 8;
        return dv.getFloat64(0, false);
      }
      var l = t >= 13 && t % 2 ? (t - 13) / 2 : (t - 12) / 2;
      var s = b.subarray(q, q + l);
      q += l;
      return t % 2 ? dec.decode(s) : s;
    });
  }
  function u16(b, o) { return (b[o] << 8) | b[o + 1]; }
  function u32(b, o) { return ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3]; }
  function walk(b, size, page, cb) {
    var start = (page - 1) * size;
    var h = start + (page === 1 ? 100 : 0);
    var type = b[h];
    var n = u16(b, h + 3);
    var ptrs = h + (type === 0x05 ? 12 : 8);
    for (var i = 0; i < n; i++) {
      var c = start + u16(b, ptrs + 2 * i);
      if (type === 0x05) {
        walk(b, size, u32(b, c), cb);
      } else {
        var pl = varint(b, c);
        var rid = varint(b, c + pl[1]);
        cb(rid[0], record(b, c + pl[1] + rid[1]));
      }
    }
    if (type === 0x05) walk(b, size, u32(b, h + 8), cb);
  }
  function read(bytes) {
    var b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (dec.decode(b.subarray(0, 15)) !== 'SQLite format 3') throw new Error('not sqlite');
    var size = u16(b, 16);
    if (size === 1) size = 65536;
    var tables = {};
    walk(b, size, 1, function (rowid, v) {
      if (v[0] === 'table') tables[v[1]] = { root: v[3], sql: v[4] };
    });
    function rows(name) {
      var t = tables[name];
      if (!t) return [];
      var cols = /\(([\s\S]*)\)/.exec(t.sql)[1].split(',').map(function (s) { return s.trim().split(/\s+/)[0]; });
      var pk = /INTEGER PRIMARY KEY/i.test(t.sql) ? cols[0] : null;
      var out = [];
      walk(b, size, t.root, function (rowid, vals) {
        var o = {};
        cols.forEach(function (c, i) { o[c] = vals[i] === undefined ? null : vals[i]; });
        if (pk && o[pk] == null) o[pk] = rowid;
        out.push(o);
      });
      return out;
    }
    return { rows: rows, tables: Object.keys(tables) };
  }
  root.SqliteReader = { read: read };
})(typeof window !== 'undefined' ? window : this);
