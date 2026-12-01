#!/usr/bin/env node
// בדיקת התוסף לפי הכללים של אוצריא עצמה (PluginManifestValidator ו-PluginExtendedValidator),
// מועתקים כאן אחד לאחד. נתוני ה-API נקראים מקוד המקור של אוצריא בגרסת הפיתוח
// ובגרסאות שיצאו, כדי לוודא שכל קריאה קיימת כבר ב-minAppVersion.
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const PLUGIN = path.resolve(process.argv[2] || path.join(__dirname, '..', 'plugin'));
const OTZARIA = path.resolve(process.argv[3] || '/home/claude/otzaria/otzaria');
const RELEASES = ['0.9.98+801', '0.9.98.3+809'];

const errors = [];
const warnings = [];
const ok = [];

function gitShow(ref, file) {
  try {
    return execFileSync('git', ['-C', OTZARIA, 'show', `${ref}:${file}`], { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) {
    return null;
  }
}
function readSource(file) {
  return fs.readFileSync(path.join(OTZARIA, file), 'utf8');
}
function compareCore(a, b) {
  const pa = a.split(/[.+]/).slice(0, 4).map(Number);
  const pb = b.split(/[.+]/).slice(0, 4).map(Number);
  for (let i = 0; i < 4; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

// ---------------------------------------------------------------- קבצי התוסף
function walk(dir, base = '') {
  const out = {};
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const rel = base ? `${base}/${name}` : name;
    if (fs.statSync(full).isDirectory()) Object.assign(out, walk(full, rel));
    else out[rel] = full;
  }
  return out;
}
const files = walk(PLUGIN);
const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'manifest.json'), 'utf8'));

// ---------------------------------------------------------------- מניפסט
const validPermsSrc = readSource('lib/plugins/models/plugin_valid_permissions.dart');
/** מחרוזות ושמות קבועים בתוך רשימה של Dart, אחרי הסרת הערות. */
function dartList(src, pattern) {
  const block = (src.match(pattern) || [, ''])[1].replace(/\/\/[^\n]*/g, '');
  const consts = new Map([...src.matchAll(/const (\w+) = '([^']+)';/g)].map((m) => [m[1], m[2]]));
  const out = new Set();
  for (const m of block.matchAll(/'([^']+)'|\b([a-z]\w*Permission)\b/g)) {
    if (m[1]) out.add(m[1]);
    else if (consts.has(m[2])) out.add(consts.get(m[2]));
  }
  return out;
}
const validPermissions = dartList(validPermsSrc, /const pluginValidPermissions = <String>\[([\s\S]*?)\];/);
const baseline = dartList(validPermsSrc, /const pluginBaselinePermissions = <String>\{([\s\S]*?)\};/);

if (manifest.schemaVersion !== 1) errors.push('schemaVersion חייב להיות 1');
if (!/^[a-z0-9_.-]+$/.test(manifest.id) || /^\.+$/.test(manifest.id)) errors.push('מזהה תוסף לא תקין');
if ([...manifest.name.trim()].length > 14) errors.push('השם ארוך מ-14 תווים');
if ([...manifest.description.trim()].length > 150) errors.push('התיאור ארוך מ-150 תווים');
if (!['stable', 'beta', 'experimental'].includes(manifest.stability || 'stable')) errors.push('stability לא תקין');
const tabTitle = ((manifest.contributes || {}).toolTab || {}).title || manifest.name;
if (tabTitle.trim() !== manifest.name.trim()) errors.push('toolTab.title שונה מ-name');
if (!/^\d+\.\d+\.\d+(?:\+.*)?$/.test(manifest.version)) errors.push('version אינו SemVer');
if (!files[manifest.entrypoint]) errors.push('קובץ הכניסה חסר: ' + manifest.entrypoint);
for (const perm of manifest.permissions || []) {
  if (!validPermissions.has(perm)) errors.push('הרשאה לא מוכרת: ' + perm);
  if (baseline.has(perm)) warnings.push('הרשאת בסיס מיותרת במניפסט: ' + perm);
}
ok.push(`רשימות אוצריא: ${validPermissions.size} הרשאות, ${baseline.size} הרשאות בסיס`);
ok.push(`מניפסט: name=${[...manifest.name].length} תווים, description=${[...manifest.description].length} תווים, ${manifest.permissions.length} הרשאות`);

// ---------------------------------------------------------------- סריקת API (העתק של _scanCodeForApiUsage)
function stripCommentsForScan(text) {
  let stripped = text.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const placeholders = [];
  stripped = stripped.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, (m) => {
    placeholders.push(m);
    return `__OTZ_STR_${placeholders.length - 1}__`;
  });
  stripped = stripped.replace(
    /(^|[=(,;:!?~&|+\-*/%<>{}[\]]|=>|\breturn\b|\bthrow\b|\bin\b|\bof\b|\btypeof\b|\bdelete\b|\bvoid\b|\binstanceof\b|\bnew\b)(\s*)(\/(?:\\.|\[(?:\\.|[^\]\\\n\r])*\]|[^/\\\n\r[])+?\/[gimsuyd]*)/gm,
    (m, a, b) => `${a}${b} `
  );
  stripped = stripped.replace(/\/\/[^\n\r]*/g, '');
  return stripped.replace(/__OTZ_STR_(\d+)__/g, (m, i) => placeholders[Number(i)]);
}
const callRe = /Otzaria\s*\.\s*call\s*\(\s*['"]([a-zA-Z][\w.]*)['"]/g;
const onRe = /Otzaria\s*\.\s*(?:on|off)\s*\(\s*['"]([a-zA-Z][\w.]*)['"]/g;
const shorthandRe = /Otzaria\s*\.\s*([a-z][a-zA-Z0-9_]*)\s*\.\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\(/g;
const methods = new Map();
const events = new Map();
let rawCallCount = 0;
for (const [rel, full] of Object.entries(files)) {
  if (!/\.(?:js|mjs|cjs|html?|vue|svelte)$/i.test(rel)) continue;
  const raw = fs.readFileSync(full, 'utf8');
  rawCallCount += (raw.match(/Otzaria\.call\(/g) || []).length;
  const cleaned = stripCommentsForScan(raw);
  for (const m of cleaned.matchAll(callRe)) methods.set(m[1], rel);
  for (const m of cleaned.matchAll(shorthandRe)) methods.set(`${m[1]}.${m[2]}`, rel);
  for (const m of cleaned.matchAll(onRe)) events.set(m[1], rel);
}
const scannedCalls = [...Object.entries(files)]
  .filter(([rel]) => /\.js$/.test(rel))
  .reduce((n, [, full]) => n + (stripCommentsForScan(fs.readFileSync(full, 'utf8')).match(callRe) || []).length, 0);
if (scannedCalls !== rawCallCount) {
  errors.push(`יש ${rawCallCount} קריאות Otzaria.call אבל רק ${scannedCalls} עם שם שיטה מילולי — הבודק של אוצריא לא יראה את כולן`);
}

// נתוני ה-API מגרסת הפיתוח
const catalog = readSource('lib/plugins/models/plugin_api_catalog.dart');
const devApi = new Map();
for (const m of catalog.matchAll(/'([a-zA-Z][\w.]*)':\s*PluginApiMethod\(\s*([^,)]+)\s*,\s*([^,)]+)/g)) {
  devApi.set(m[1], { perm: m[2].trim().replace(/^'|'$/g, ''), since: m[3].trim().replace(/^'|'$/g, '') });
}
const declared = new Set(manifest.permissions || []);
for (const [method, rel] of methods) {
  const api = devApi.get(method);
  if (!api) {
    errors.push(`API לא מוכר: ${method} (${rel})`);
    continue;
  }
  if (api.since !== 'null' && compareCore(api.since, manifest.minAppVersion) > 0) {
    errors.push(`${method} קיים רק מ-${api.since}, אבל minAppVersion הוא ${manifest.minAppVersion}`);
  }
  const perm = api.perm;
  if (perm && perm !== 'null' && !baseline.has(perm) && !declared.has(perm) && !perm.startsWith('plugin')) {
    errors.push(`${method} דורש את ההרשאה ${perm}, שלא הוצהרה`);
  }
}
const extValidatorSrc = readSource('lib/plugins/services/plugin_extended_validator.dart');
const knownEvents = dartList(extValidatorSrc, /const Set<String> _knownEvents = \{([\s\S]*?)\};/);
for (const [ev, rel] of events) {
  if (!knownEvents.has(ev)) errors.push(`אירוע לא מוכר: ${ev} (${rel})`);
  const perm = `events.subscribe:${ev}`;
  if (validPermissions.has(perm) && !baseline.has(perm) && !declared.has(perm)) {
    errors.push(`האירוע ${ev} דורש את ההרשאה ${perm}`);
  }
}
ok.push(`API: ${methods.size} שיטות (${[...methods.keys()].sort().join(', ')}); אירועים: ${[...events.keys()].join(', ')}`);

// בכל גרסה שיצאה: כל שיטה קיימת עם אותה הרשאה, וגרסת המינימום שלה לא חדשה מ-minAppVersion.
for (const tag of RELEASES) {
  const sources = [
    'lib/plugins/models/plugin_api_catalog.dart',
    'lib/plugins/services/plugin_extended_validator.dart',
    'lib/plugins/bridge/plugin_bridge_handler.dart',
    'lib/plugins/models/plugin_valid_permissions.dart'
  ].map((f) => gitShow(tag, f) || '').join('\n');
  const missing = [];
  for (const method of methods.keys()) {
    const re = new RegExp(`'${method.replace(/\./g, '\\.')}'`);
    if (!re.test(sources)) missing.push(method);
    const sinceMatch = sources.match(new RegExp(`'${method.replace(/\./g, '\\.')}':\\s*(?:PluginApiMethod\\(\\s*[^,]+,\\s*)?'(\\d[\\d.]*)'`));
    if (sinceMatch && /^\d+\.\d+\.\d+/.test(sinceMatch[1]) && compareCore(sinceMatch[1], manifest.minAppVersion) > 0) {
      errors.push(`${tag}: ${method} מסומן כקיים רק מ-${sinceMatch[1]}`);
    }
  }
  if (missing.length) errors.push(`${tag}: שיטות שלא נמצאו: ${missing.join(', ')}`);
  else ok.push(`${tag}: כל השיטות קיימות`);
  const tagPerms = gitShow(tag, 'lib/plugins/models/plugin_valid_permissions.dart') || '';
  for (const perm of manifest.permissions) {
    if (!tagPerms.includes(`'${perm}'`)) errors.push(`${tag}: ההרשאה ${perm} לא מוכרת בגרסה הזו`);
  }
  const icon = ((manifest.contributes || {}).toolTab || {}).iconName;
  if (icon) {
    let found = false;
    try {
      found = execFileSync('git', ['-C', OTZARIA, 'grep', '-l', icon, tag, '--', 'lib'], { encoding: 'utf8' }).trim().length > 0;
    } catch (e) {
      found = false;
    }
    if (!found) warnings.push(`${tag}: האייקון ${icon} לא נמצא בקוד`);
  }
}

// ---------------------------------------------------------------- תאימות עיצוב (העתק של _checkDesignCompliance)
const allowedColorKeywords = new Set(['inherit', 'initial', 'unset', 'revert', 'currentcolor', 'transparent', 'none']);
const namedColorRe = /\b(black|white|red|green|blue|yellow|gray|grey|purple|orange|pink|brown|cyan|magenta|silver|gold|maroon|navy|teal|olive|aqua|fuchsia|lime|violet|indigo|coral|crimson|salmon|khaki|beige|ivory|wheat|tan|chocolate|tomato|turquoise|orchid)\b/i;
const hexColorRe = /#[0-9a-fA-F]{3,8}\b/g;
const rgbHslRe = /\b(?:rgb|rgba|hsl|hsla)\s*\(/i;
const colorPropRe = /(?:^|[\s;{])(color|background(?:-color)?|border(?:-(?:top|right|bottom|left))?(?:-color)?|outline(?:-color)?|fill|stroke)\s*:\s*([^;}]+)/gi;
function selectorAtOffset(css, index) {
  const open = css.lastIndexOf('{', index);
  if (open <= 0) return '';
  const start = Math.max(css.lastIndexOf('}', open - 1), css.lastIndexOf('{', open - 1));
  return css.substring(start + 1, open).trim();
}
const design = [];
const chunks = [];
for (const [rel, full] of Object.entries(files)) {
  if (/\.css$/i.test(rel)) chunks.push([rel, fs.readFileSync(full, 'utf8')]);
  else if (/\.html?$/i.test(rel)) {
    const html = fs.readFileSync(full, 'utf8');
    const root = html.match(/<html\b([^>]*)>/i);
    if (root) {
      if (!/\bdir\s*=\s*['"]\s*rtl\s*['"]/i.test(root[1])) design.push(`${rel}: חסר dir="rtl"`);
      if (!/\blang\s*=\s*['"]\s*he\s*['"]/i.test(root[1])) design.push(`${rel}: חסר lang="he"`);
    }
    for (const m of html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) chunks.push([`${rel} (<style>)`, m[1]]);
  }
}
for (const [name, css] of chunks) {
  let stripped = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[a-zA-Z_][\w-]*\s*:\s*[^;}]+;?/g, '');
  const hex = stripped.match(hexColorRe);
  if (hex) design.push(`${name}: hex מקודד (${[...new Set(hex)].slice(0, 3).join(', ')})`);
  if (rgbHslRe.test(stripped)) design.push(`${name}: rgb/hsl מקודד`);
  for (const m of stripped.matchAll(colorPropRe)) {
    const value = m[2].trim();
    if (/var\s*\(/.test(value)) continue;
    const first = value.split(/[\s,]/)[0].toLowerCase();
    if (allowedColorKeywords.has(first)) continue;
    if (/^[\d.]+(px|em|rem|%)?$/.test(first)) continue;
    if (namedColorRe.test(value)) {
      design.push(`${name}: שם צבע באנגלית ("${value}")`);
      break;
    }
  }
  for (const m of stripped.matchAll(/font-family\s*:\s*([^;}]+)/gi)) {
    if (!/var\s*\(\s*--font/i.test(m[1])) {
      design.push(`${name}: font-family מקודד ("${m[1].trim()}")`);
      break;
    }
  }
  for (const m of stripped.matchAll(/font-size\s*:\s*([^;}]+)/gi)) {
    const value = m[1].trim();
    if (/var\s*\(/.test(value)) continue;
    if (/^\d+(?:\.\d+)?\s*(?:em|rem|%)$/i.test(value)) continue;
    if (/^0(?:px)?$/.test(value)) continue;
    if (/top-?bar/i.test(selectorAtOffset(stripped, m.index))) continue;
    if (/\d+\s*px/i.test(value)) {
      design.push(`${name}: font-size ב-px ("${value}") בסלקטור "${selectorAtOffset(stripped, m.index)}"`);
      break;
    }
  }
  for (const m of stripped.matchAll(/border-radius\s*:\s*([^;}]+)/gi)) {
    const value = m[1].trim();
    if (/var\s*\(/.test(value)) continue;
    if (/^0(?:px)?(?:\s+0(?:px)?)*$/.test(value)) continue;
    if (/^\d+(?:\.\d+)?\s*%$/.test(value)) continue;
    if (/\d+\s*px/i.test(value)) {
      design.push(`${name}: border-radius ב-px ("${value}")`);
      break;
    }
  }
}
if (!chunks.some(([, css]) => /var\s*\(\s*--color-/i.test(css))) design.push('אין שימוש ב-var(--color-*)');
if (design.length) errors.push(...design.map((d) => 'עיצוב: ' + d));
else ok.push(`עיצוב: ${chunks.length} קובצי CSS תקינים`);

// ---------------------------------------------------------------- סיכום
for (const line of ok) console.log('✓ ' + line);
for (const line of warnings) console.log('! ' + line);
for (const line of errors) console.log('✗ ' + line);
console.log(errors.length ? `\n${errors.length} שגיאות` : '\nהתוסף עומד בכל הבדיקות');
process.exit(errors.length ? 1 : 0);
