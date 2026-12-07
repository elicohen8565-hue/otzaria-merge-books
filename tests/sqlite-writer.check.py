"""בודק את קובצי הניסיון עם sqlite3 האמיתי: integrity_check והשוואת שורות."""
import json, sqlite3, sys, os
d = sys.argv[1]
bad = 0
for name in ['empty', 'one', 'small', 'mid', 'large']:
    db = sqlite3.connect(f'file:{d}/{name}.db?mode=ro', uri=True)
    ic = db.execute('PRAGMA integrity_check').fetchall()
    qc = db.execute('PRAGMA quick_check').fetchone()[0]
    rows = json.load(open(f'{d}/{name}.json', encoding='utf-8'))
    got = db.execute('SELECT id,title,cat,ord,big,note FROM book ORDER BY id').fetchall()
    exp = [(r['id'], r['title'], r['cat'], (r['ord']['real'] if isinstance(r['ord'], dict) else r['ord']), r['big'], r['note']) for r in sorted(rows, key=lambda r: r['id'])]
    same = got == [tuple(float(v) if i == 3 and isinstance(v, int) and isinstance(g[3], float) else v for i, v in enumerate(e)) for e, g in zip(exp, got)] and len(got) == len(exp)
    meta = dict(db.execute('SELECT key,value FROM meta').fetchall())
    links = db.execute('SELECT count(*) FROM link').fetchone()[0]
    # שאילתה כמו של אוצריא, עם WHERE ו-ORDER BY
    q = db.execute("SELECT id, title FROM book WHERE id > 100 ORDER BY ord, title LIMIT 3").fetchall()
    pages = db.execute('PRAGMA page_count').fetchone()[0]
    ok = ic == [('ok',)] and qc == 'ok' and same and meta.get('n') == str(len(rows))
    bad += not ok
    print(name, 'rows', len(got), 'pages', pages, 'links', links, 'integrity', ic[0][0], 'same', same, 'OK' if ok else 'FAIL')
    if not same:
        for e, g in zip(exp, got):
            if tuple(e) != tuple(g): print('  diff', e, g); break
print('ALL OK' if not bad else f'{bad} FAILED')
sys.exit(1 if bad else 0)
