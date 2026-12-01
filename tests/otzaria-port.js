// העתקה נאמנה של הקוד שאוצריא מריצה על גרסאות.csv, כדי לבדוק את הקובץ
// שהתוסף כותב מול אותה לוגיקה:
//   lib/user_content_import/services/user_import_parser.dart  (parseVersions)
//   lib/user_content_import/services/user_sidecar_sync.dart   (_bookAtRelativePath)
//   lib/user_content_import/services/user_book_versions.dart  (findCatalogBook)
'use strict';

function parseCsv(content) {
  const clean = content.replace('﻿', '');
  const lines = clean.split(/\r\n|\r|\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const records = [];
  let lineNumber = 0;
  for (const rawLine of lines) {
    lineNumber++;
    if (rawLine.trim() === '') continue;
    if (rawLine.trimStart().startsWith('#')) continue;
    records.push({ lineNumber, cells: parseLine(rawLine) });
  }
  return records;
}

function parseLine(line) {
  const fields = [];
  let buf = '';
  let i = 0;
  let atFieldStart = true;
  while (i < line.length) {
    const c = line[i];
    if (atFieldStart && c === '"') {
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
      fields.push(buf.trim());
      buf = '';
      atFieldStart = true;
      i++;
      continue;
    }
    buf += c;
    atFieldStart = false;
    i++;
  }
  fields.push(buf.trim());
  return fields;
}

function indexHeader(headerCells, spec) {
  const normalized = headerCells.map((c) => c.trim());
  const result = {};
  for (const [key, names] of Object.entries(spec)) {
    for (let i = 0; i < normalized.length; i++) {
      if (names.includes(normalized[i])) {
        result[key] = i;
        break;
      }
    }
  }
  return result;
}

const at = (cells, col) => (col != null && col >= 0 && col < cells.length ? cells[col] : '');
const nullable = (v) => (v.trim() === '' ? null : v.trim());
const SLUG = /^[\p{L}\p{N}._-]{1,64}$/u;

function parseSource(raw) {
  const value = raw.trim();
  switch (value.toLowerCase()) {
    case '':
    case 'אישי':
    case 'user':
      return { kind: 'user' };
    case 'רשמי':
    case 'official':
      return { kind: 'official' };
  }
  const sep = value.indexOf(':');
  if (sep <= 0) return null;
  const prefix = value.slice(0, sep).trim().toLowerCase();
  if (prefix !== 'מסד' && prefix !== 'db') return null;
  const slug = value.slice(sep + 1).trim();
  return SLUG.test(slug) ? { kind: 'attached', slug } : null;
}

function parseVersions(content) {
  const rows = [];
  const errors = [];
  const records = parseCsv(content);
  if (!records.length) return { rows, errors };
  const header = indexHeader(records[0].cells, {
    primary: ['ראשי', 'ספר_ראשי'],
    version: ['גרסה', 'ספר_גרסה'],
    label: ['שם', 'שם_גרסה'],
    notes: ['הערות'],
    priority: ['עדיפות'],
    primarySource: ['מקור_ראשי'],
    primaryCategory: ['קטגוריית_ראשי'],
    versionDb: ['מסד_גרסה', 'versionDb'],
  });
  if (header.primary == null || header.version == null) {
    errors.push({ line: 1, message: 'missing columns' });
    return { rows, errors };
  }
  for (const record of records.slice(1)) {
    const cells = record.cells;
    const primary = at(cells, header.primary);
    const version = at(cells, header.version);
    if (primary === '' && version === '') continue;
    if (primary === '' || version === '') {
      errors.push({ line: record.lineNumber, message: 'missing primary/version' });
      continue;
    }
    const priorityRaw = at(cells, header.priority);
    const priority = priorityRaw === '' ? null : Number(priorityRaw);
    if (priorityRaw !== '' && Number.isNaN(priority)) {
      errors.push({ line: record.lineNumber, message: 'bad priority' });
      continue;
    }
    const sourceRaw = at(cells, header.primarySource);
    const primarySource = parseSource(sourceRaw);
    if (!primarySource) {
      errors.push({ line: record.lineNumber, message: 'bad source ' + sourceRaw });
      continue;
    }
    rows.push({
      line: record.lineNumber,
      primary,
      version,
      label: nullable(at(cells, header.label)),
      notes: nullable(at(cells, header.notes)),
      priority,
      primarySource,
      primaryCategoryPath:
        primarySource.kind === 'user' ? null : nullable(at(cells, header.primaryCategory)),
    });
  }
  return { rows, errors };
}

// _bookAtRelativePath: p.normalize(p.join(p.dirname(sidecar), relative.replaceAll('\\', '/')))
function resolveFromCsv(csvRelativePath, relative) {
  const dir = csvRelativePath.includes('/') ? csvRelativePath.slice(0, csvRelativePath.lastIndexOf('/')) : '';
  const parts = dir ? dir.split('/') : [];
  for (const s of relative.replace(/\\/g, '/').split('/')) {
    if (!s || s === '.') continue;
    if (s === '..') parts.pop();
    else parts.push(s);
  }
  return parts.join('/');
}

const normalizeVersionTitle = (t) =>
  t.replace(/״/g, '"').replace(/׳/g, "'").replace(/\s+/g, ' ').trim();

function categorySegments(path) {
  const segments = (path || '')
    .split(/[,/\\>]/)
    .map(normalizeVersionTitle)
    .filter((s) => s);
  if (segments.length && segments[0] === 'ספריית אוצריא') segments.shift();
  return segments;
}

function endsWith(path, suffix) {
  if (suffix.length > path.length) return false;
  const offset = path.length - suffix.length;
  return suffix.every((s, i) => path[offset + i] === s);
}

// catalog: [{ title, source: 'official'|'attached', slug?, isPdf, categoryPath: 'א, ב' }]
function findCatalogBook(catalog, source, title, categoryPath) {
  const wanted = categorySegments(categoryPath);
  const candidates = catalog.filter(
    (b) =>
      normalizeVersionTitle(b.title) === normalizeVersionTitle(title) &&
      b.source === source.kind &&
      (source.kind !== 'attached' || b.slug === source.slug) &&
      endsWith(categorySegments(b.categoryPath), wanted),
  );
  const textual = candidates.filter((b) => !b.isPdf);
  const pool = textual.length ? textual : candidates;
  const categories = new Set(pool.map((b) => b.categoryPath || ''));
  return categories.size === 1 ? pool[0] : null;
}

// lib/library/models/library.dart — normalizeBookTitle: הכותרת שלפיה PDF מוצא את ספר הטקסט שלו.
// הסדר חשוב: trim, כיווץ רווחים, ורק אחר כך מחיקת מירכאות, גרשיים וסוגריים משולשים.
function normalizeBookTitle(title) {
  return title
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/"/g, '')
    .replace(/'/g, '')
    .replace(/״/g, '')
    .replace(/׳/g, '')
    .replace(/</g, '')
    .replace(/>/g, '');
}

// lib/utils/text/text_manipulation.dart — getTitleFromPath: שם הקובץ בלי הסיומת, בלי trim.
function getTitleFromPath(path) {
  const start = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1;
  const dot = path.lastIndexOf('.');
  return dot < start ? path.slice(start) : path.slice(start, dot);
}

function isCrossTraditionConflict(bookCat, candCat) {
  if (bookCat.includes('ירושלמי') && candCat.includes('בבלי')) return true;
  if (bookCat.includes('בבלי') && candCat.includes('ירושלמי')) return true;
  return false;
}

// Library.getCompanionBook(book, TextBook): קודם אותה קטגוריה (ספרים גלויים בלבד), אחר כך כל הספרייה.
// books: [{ title, type: 'text'|'pdf', source, category, categoryPath, hidden }]
function getCompanionText(books, book) {
  const key = normalizeBookTitle(book.title);
  const sameSource = (c) => c.source === book.source;
  const inCategory = books.filter((b) => !b.hidden && b.category === book.category && b.type === 'text' && normalizeBookTitle(b.title) === key);
  const same = inCategory.filter(sameSource);
  if (same.length === 1) return same[0];
  if (inCategory.length > 1) return null;
  if (inCategory.length) return inCategory[0];
  const global = books.filter((b) => !b.hidden && b.type === 'text' && normalizeBookTitle(b.title) === key && !isCrossTraditionConflict(book.categoryPath, b.categoryPath));
  return global.find(sameSource) || global[0] || null;
}

module.exports = { parseCsv, parseLine, parseVersions, resolveFromCsv, findCatalogBook, categorySegments, normalizeBookTitle, getTitleFromPath, getCompanionText };
