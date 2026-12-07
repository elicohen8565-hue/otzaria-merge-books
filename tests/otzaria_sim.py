"""בדיקת קובץ מיזוג מול הכללים של אוצריא (מועתקים מהקוד שלה, גרסה 101532a).

שימוש: python3 otzaria_sim.py input.json catalog.db [separate]
input.json: { tree, files } — העץ הרשמי (library.getTree) כמו שהתוסף מקבל.
מדפיס סיכום ומחזיר קוד יציאה 1 אם נמצאה בעיה.
"""
import json, re, sqlite3, sys

input_path, db_path = sys.argv[1], sys.argv[2]
placement = sys.argv[3] if len(sys.argv) > 3 else 'merge'
data = json.load(open(input_path, encoding='utf-8'))
problems = []

con = sqlite3.connect('file:%s?mode=ro' % db_path, uri=True)
assert con.execute('PRAGMA integrity_check').fetchone()[0] == 'ok', 'integrity'
assert con.execute('PRAGMA quick_check').fetchone()[0] == 'ok', 'quick'
tables = {r[0] for r in con.execute("select name from sqlite_master where type='table'")}
assert {'schema_meta', 'category', 'book', 'book_version_link'} <= tables, tables
meta = dict(con.execute('select key, value from schema_meta'))
slug = meta['library_id']
display = meta.get('library_name') or 'x'
assert re.fullmatch(r'[\w.-]{1,64}', slug), slug

def nvt(t):  # normalizeVersionTitle
    return re.sub(r'\s+', ' ', t.replace('״', '"').replace('׳', "'")).strip()

def nbt(t):  # normalizeBookTitle
    return re.sub(r'["\'״׳<>]', '', re.sub(r'\s+', ' ', t.strip()))

def merge_key(t):
    return re.sub('[\'"״׳’”“`]', '', t).strip()

def cat_segments(path):
    segs = [nvt(p) for p in re.split(r'[,/\\>]', path or '') if nvt(p)]
    if segs and segs[0] == 'ספריית אוצריא':
        segs = segs[1:]
    return segs

def ends_with(path, suffix):
    return len(suffix) <= len(path) and path[len(path) - len(suffix):] == suffix

class Cat:
    def __init__(self, title, parent):
        self.title, self.parent, self.subs, self.books = title, parent, [], []
    @property
    def path(self):
        out, c = [], self
        while c and c.parent is not None:
            out.append(c.title); c = c.parent
        return '/'.join(reversed(out))
    def has_books(self):
        return bool(self.books) or any(s.has_books() for s in self.subs)

class Book:
    def __init__(self, title, source, cat, typ, id=None, path=None):
        self.title, self.source, self.cat, self.type, self.id, self.file = title, source, cat, typ, id, path
    @property
    def category_path(self):
        return self.cat.path if self.cat else ''

root = Cat('', None)
def build_official(node, cat):
    for b in node.get('books', []):
        if b.get('source') == 'library':
            cat.books.append(Book(b['title'], 'official', cat, b.get('type', 'text')))
    for c in node.get('categories', []):
        sub = Cat(c['title'], cat); cat.subs.append(sub); build_official(c, sub)
build_official(data['tree'], root)

# ---- המסד המצורף, כמו _addAttachedLibraryToCatalog
cats = {r[0]: dict(id=r[0], parent=r[1], title=r[2], order=r[3]) for r in con.execute('select id, parentId, title, orderIndex from category')}
by_parent = {}
for c in cats.values():
    p = c['parent'] if c['parent'] in cats else None
    by_parent.setdefault(p, []).append(c)
books = [dict(id=r[0], cat=r[1], title=r[2], type=r[3], path=r[4], order=r[5]) for r in
         con.execute('select id, categoryId, title, fileType, filePath, orderIndex from book')]
by_cat = {}
loose = []
for b in books:
    if b['type'] in ('txt', 'text', 'md', 'markdown'):
        problems.append('text book in catalog: %s' % b['path'])
    if b['path'] is None or b['path'].startswith('/') or ':' in b['path'] or '..' in b['path'].split('/'):
        problems.append('bad filePath %r' % b['path'])
    if b['cat'] in cats: by_cat.setdefault(b['cat'], []).append(b)
    else: loose.append(b)

ours = {}
def find_child(cat, title):
    for s in cat.subs:
        if merge_key(s.title) == merge_key(title):
            return s
    return None
personal_root = None
def library_root():
    global personal_root
    pr = find_child(root, 'ספרים אישיים')
    if pr is None:
        pr = Cat('ספרים אישיים', root); root.subs.append(pr)
    lr = find_child(pr, display)
    if lr is None:
        lr = Cat(display, pr); pr.subs.append(lr)
    return lr
def add_books(cat, rows):
    for b in sorted(rows, key=lambda r: r['order']):
        bk = Book(b['title'], 'attached', cat, 'pdf' if b['type'] == 'pdf' else 'doc', b['id'], b['path'])
        cat.books.append(bk); ours[b['id']] = bk
def append(cat, dbcat):
    add_books(cat, by_cat.get(dbcat['id'], []))
    for child in sorted(by_parent.get(dbcat['id'], []), key=lambda c: c['order']):
        ex = find_child(cat, child['title'])
        if ex is None:
            ex = Cat(child['title'], cat); cat.subs.append(ex)
        append(ex, child)
merge_parent = root if placement == 'merge' else library_root()
for r in sorted(by_parent.get(None, []), key=lambda c: c['order']):
    ex = find_child(merge_parent, r['title'])
    if ex is None:
        ex = Cat(r['title'], merge_parent); merge_parent.subs.append(ex)
    append(ex, r)
if loose:
    add_books(library_root(), loose)

# ---- מפתחות זהות ייחודיים
keys = {}
for b in books:
    k = (b['title'], b['cat'], b['type'])
    if k in keys:
        problems.append('duplicate composite key %r: %s / %s' % (k, keys[k], b['path']))
    keys[k] = b['path']

# ---- גרסאות, כמו _resolveAttachedVersions + findCatalogBook
def all_books(cat):
    for b in cat.books: yield b
    for s in cat.subs: yield from all_books(s)
catalog_by_title = {}
for b in all_books(root):
    catalog_by_title.setdefault(nvt(b.title), []).append(b)

def parse_source(raw):
    v = (raw or '').strip()
    if v.lower() in ('', 'אישי', 'user'): return ('user',)
    if v.lower() in ('רשמי', 'official'): return ('official',)
    if ':' in v and v.split(':', 1)[0].strip().lower() in ('מסד', 'db'):
        return ('attached', v.split(':', 1)[1].strip())
    return None

def src_of(b):
    return ('official',) if b.source == 'official' else ('attached', slug)

def find_catalog_book(source, title, category_path):
    wanted = cat_segments(category_path)
    cands = [b for b in catalog_by_title.get(nvt(title), []) if src_of(b) == source and ends_with(cat_segments(b.category_path), wanted)]
    textual = [b for b in cands if b.type not in ('pdf',)]
    pool = textual or cands
    cats_ = {b.category_path for b in pool}
    return pool[0] if len(cats_) == 1 else None

links = list(con.execute('select versionBookId, primarySource, primaryTitle, primaryCategoryPath, versionTitle, priority from book_version_link'))
hidden = set()
resolved = 0
for vid, psrc, ptitle, ppath, vtitle, prio in links:
    v = ours.get(vid)
    if v is None:
        problems.append('link to missing book %s' % vid); continue
    source = parse_source(psrc)
    if source is None:
        problems.append('bad primarySource %r' % psrc); continue
    p = find_catalog_book(source, ptitle, ppath)
    if p is None:
        problems.append('primary not found for %s (%s / %s)' % (v.file, ptitle, ppath)); continue
    if p is v:
        problems.append('version resolves to itself: %s' % v.file); continue
    if not vtitle:
        problems.append('empty versionTitle: %s' % v.file)
    hidden.add(id(v)); resolved += 1
    v.primary = p

# ---- ספרים כפולים אוטומטית (ספר מסד ממוזג זהה לרשמי באותה קטגוריה)
auto_dup = 0
if placement == 'merge':
    def scan(cat):
        global auto_dup
        offi = {(nvt(b.title), b.type == 'pdf') for b in cat.books if b.source == 'official'}
        for b in cat.books:
            if b.source == 'attached' and id(b) not in hidden and (nvt(b.title), b.type == 'pdf') in offi:
                auto_dup += 1
                problems.append('auto-duplicate (would become version of official): %s' % b.file)
        for s in cat.subs: scan(s)
    scan(root)

# ---- הסתרת הגרסאות מהעץ
def hide(cat):
    cat.books = [b for b in cat.books if id(b) not in hidden]
    for s in cat.subs: hide(s)
hide(root)
visible_ours = [b for b in all_books(root) if b.source == 'attached']

# ---- מפרשים ל-PDF, כמו Library.getCompanionBook
text_books = [b for b in all_books(root) if b.type != 'pdf']
by_norm = {}
for b in text_books: by_norm.setdefault(nbt(b.title), []).append(b)
def cross(a, b):
    a, b = a.category_path, b.category_path
    return ('ירושלמי' in a and 'בבלי' in b) or ('בבלי' in a and 'ירושלמי' in b)
def companion(b):
    n = nbt(b.title)
    same = [c for c in (b.cat.books if b.cat else []) if c.type != 'pdf' and nbt(c.title) == n]
    same_src = [c for c in same if c.source == b.source]
    if len(same_src) == 1: return same_src[0]
    if len(same) > 1: return None
    if same: return same[0]
    cands = [c for c in by_norm.get(n, []) if not cross(b, c)]
    return next((c for c in cands if c.source == b.source), None) or (cands[0] if cands else None)

with_comm = 0; versions_with_comm = 0; version_pdfs = 0; wrong_comm = 0
for b in ours.values():
    if b.type != 'pdf': continue
    c = companion(b)
    if c: with_comm += 1
    if id(b) in hidden and getattr(b, 'primary', None) and b.primary.source == 'official' and b.primary.type != 'pdf':
        version_pdfs += 1
        if c is b.primary: versions_with_comm += 1
        else:
            wrong_comm += 1
            problems.append('version PDF without its book commentaries: %s -> %s' % (b.file, c.title if c else None))

summary = dict(slug=slug, display=display, books=len(books), categories=len(cats), links=len(links),
               resolved=resolved, hidden=len(hidden), visible_ours=len(visible_ours), pdf_with_commentaries=with_comm,
               official_version_pdfs=version_pdfs, official_version_pdfs_with_commentaries=versions_with_comm,
               auto_duplicates=auto_dup, problems=len(problems))
print(json.dumps(summary, ensure_ascii=False))
for p in problems[:25]: print('  -', p)
sys.exit(1 if problems else 0)
