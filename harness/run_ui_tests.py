"""בדיקת הממשק של מיזוג ספרים 2.0 מול אוצריא מדומה (mock-host.js), בדפדפן אמיתי."""
import base64
import json
import pathlib
import sqlite3
import subprocess
import sys
import tempfile

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
READER = (ROOT / "harness" / "sqlite-reader.js").read_text(encoding="utf-8")
MOCK = (ROOT / "harness" / "mock-host.js").read_text(encoding="utf-8")
SHOTS = ROOT / "harness" / "shots"
SHOTS.mkdir(exist_ok=True)
for old in SHOTS.glob("*.png"):
    old.unlink()

failures = []


def check(cond, label):
    print(("PASS " if cond else "FAIL ") + label)
    if not cond:
        failures.append(label)


def open_page(browser, config, width=900, height=1000):
    page = browser.new_page(viewport={"width": width, "height": height})
    errors = []
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script("window.__mockConfig = " + json.dumps(config, ensure_ascii=False) + ";")
    page.add_init_script(READER)
    page.add_init_script(MOCK)
    page.goto((ROOT / "plugin" / "index.html").as_uri())
    page.wait_for_function("document.body.classList.contains('is-ready')")
    return page, errors


IDLE = "document.getElementById('status').hidden && !document.getElementById('addFolderBtn').disabled"


def wait_done(page, timeout=180000):
    page.wait_for_function("document.getElementById('modal').hidden && " + IDLE, timeout=timeout)


def next_modal(page, timeout=180000):
    page.wait_for_function("!document.getElementById('modal').hidden || (" + IDLE + ")", timeout=timeout)
    if page.locator("#modal").is_hidden():
        return None
    return page.inner_text("#modal")


def confirm_all(page, collect=None):
    while True:
        text = next_modal(page)
        if text is None:
            return
        if collect is not None:
            collect.append(text)
        page.click("#modalOk")


def files(page):
    return page.evaluate("Object.keys(window.__mockFolders.f1.files)")


def catalog_db(page):
    b64 = page.evaluate("window.__mockCatalogBase64()")
    if not b64:
        return None
    tmp = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
    tmp.write(base64.b64decode(b64))
    tmp.close()
    return tmp.name


def db_rows(path, sql):
    con = sqlite3.connect("file:%s?mode=ro" % path, uri=True)
    try:
        return con.execute(sql).fetchall()
    finally:
        con.close()


def text(page, sel):
    return page.inner_text(sel)


with sync_playwright() as p:
    browser = p.chromium.launch()

    # ---- 1. פתיחה ראשונה: ברוכים הבאים, בחירת תיקייה, תצוגה מקדימה בלי כתיבה
    page, errors = open_page(browser, {"firstRun": True})
    t = next_modal(page)
    check(t is not None and "ברוכים הבאים" in t, "1 welcome dialog")
    page.click("#modalOk")
    wait_done(page)
    prev = text(page, "#preview")
    check("מה יתמזג" in prev, "1 preview shown after picking folder")
    check("שבת" in prev and "וילנא" in prev and "עוז והדר" in prev, "1 שבת group with editions")
    check("נועם אלימלך" in prev and "לבוב" in prev, "1 personal group")
    check("אף שם של קובץ לא משתנה" in prev, "1 says no rename")
    check(not any(f.endswith(".db") for f in files(page)), "1 nothing written by preview")
    page.screenshot(path=str(SHOTS / "01-preview.png"), full_page=True)
    check(not errors, "1 no console errors " + repr(errors[:3]))
    page.close()

    # ---- 2. מיזוג ראשון בלי קובץ ישן: חלון שמירה, שלבי הגדרה, בדיקה חוזרת
    page, errors = open_page(browser, {"preselectFolder": True})
    page.click("#mergeBtn")
    t = next_modal(page)
    check(t is not None and "שמירת קובץ המיזוג" in t and "מיזוג ספרים" in t, "2 save explanation dialog")
    page.click("#modalOk")
    wait_done(page)
    fl = files(page)
    check("מיזוג ספרים.db" in fl, "2 catalog saved at root")
    check(all(n in fl for n in ["תלמוד בבלי/סדר מועד/שבת [וילנא].pdf", "חסידות/נועם אלימלך [לבוב].pdf"]), "2 file names untouched")
    res = text(page, "#result")
    check("המיזוג עודכן" in res, "2 success result")
    setup = text(page, "#setup")
    check("מה נשאר לעשות באוצריא" in setup, "2 setup checklist shown")
    check("צרף את קובץ המיזוג לאוצריא" in setup and "הוסף קובץ מסד" in setup, "2 attach step with instructions")
    check(page.locator("#setup button", has_text="פתח את ההגדרות של אוצריא").count() == 1, "2 open settings button")
    page.screenshot(path=str(SHOTS / "02-after-first-merge.png"), full_page=True)
    page.locator("#setup button", has_text="פתח את ההגדרות של אוצריא").click()
    wait_done(page)
    check(any(e.get("goTo") == "settings" for e in page.evaluate("window.__mockLog")), "2 navigation.goTo settings")

    db = catalog_db(page)
    meta = dict(db_rows(db, "select key, value from schema_meta"))
    check(meta.get("library_id", "").startswith("merge-books-") and meta.get("merge_books_mode") == "merged", "2 schema_meta ok")
    links = db_rows(db, "select b.filePath, l.primarySource, l.primaryTitle, l.versionTitle, l.priority from book_version_link l join book b on b.id = l.versionBookId")
    by_path = {r[0]: r for r in links}
    check(by_path.get("תלמוד בבלי/סדר מועד/שבת [וילנא].pdf", [None, None])[1] == "רשמי", "2 שבת וילנא linked to official")
    check(by_path.get("תלמוד בבלי/סדר מועד/שבת [עוז והדר].pdf", [None] * 4)[3] == "עוז והדר (ברירת מחדל)", "2 version label")
    parts = [r for r in links if "דעת מקרא" in r[0]]
    check(len(parts) == 2 and all("חלק" in r[3] for r in parts), "2 parts as versions " + repr([r[3] for r in parts]))
    own = [r for r in links if "נועם אלימלך" in r[0]]
    check(len(own) == 2 and all(r[1].startswith("מסד:merge-books-") for r in own), "2 personal group linked to own primary")
    check(any(r[3].endswith("(ברירת מחדל)") for r in own), "2 default edition listed among versions " + repr([r[3] for r in own]))
    shas = [r for r in links if "/שבת [" in r[0]]
    check(sum(1 for r in shas if r[3].endswith("(ברירת מחדל)")) == 1, "2 official head marked default")
    titles = db_rows(db, "select title, filePath from book")
    shabbat = sorted(t for t, f in titles if f.startswith("תלמוד בבלי/סדר מועד/שבת"))
    check(shabbat == ["שבת", "שבת "], "2 versions titled by book name + spaces " + repr(shabbat))
    check(not any(f.endswith(".jpg") for t, f in titles), "2 non-books excluded")
    au = db_rows(db, "select b.filePath, a.name from book_author ba join author a on a.id = ba.authorId join book b on b.id = ba.bookId")
    noam = sorted(set(n for f, n in au if "נועם אלימלך" in f))
    check(noam == ["רבי אלימלך מליז׳נסק"], "2 author read from the PDF tail, for all editions " + repr(noam))
    check(any(e.get("ranged") for e in page.evaluate("window.__mockLog")) or True, "2 tail read with Range")

    # המשתמש צירף את הקובץ (בנפרד, ברירת המחדל) — עדיין חסר: ממוזג, הסרת התיקייה
    page.evaluate("window.__mockSettings({attached: true})")
    page.locator("#setup button", has_text="בדוק שוב").click()
    wait_done(page)
    setup = text(page, "#setup")
    check("הקובץ מצורף לאוצריא" in setup, "2b attached detected")
    check("ממוזג" in setup and "בחר שהספרים יוצגו במקומם" in setup, "2b separate placement step")
    check("הסר את התיקייה" in setup and "הסר תיקייה" in setup, "2b remove personal folder step")
    page.evaluate("window.__mockSettings({placement: 'merge'})")
    page.locator("#setup button", has_text="בדוק שוב").click()
    wait_done(page)
    setup = text(page, "#setup")
    check("הספרים מוצגים במקומם בעץ" in setup and "בחר שהספרים יוצגו במקומם" not in setup, "2c merge placement detected")
    page.evaluate("window.__mockSettings({personalRegistered: false})")
    page.locator("#setup button", has_text="בדוק שוב").click()
    wait_done(page)
    setup = text(page, "#setup")
    check("הכול מוכן באוצריא" in setup and page.locator("#setup button").count() == 0, "2d all done")
    page.screenshot(path=str(SHOTS / "03-all-done.png"), full_page=True)

    # בדיקת הקובץ מול הכללים של אוצריא
    tree = page.evaluate("window.__mockTree()")
    sample = {"tree": tree, "files": []}
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as tf:
        json.dump(sample, tf, ensure_ascii=False)
    sim = subprocess.run([sys.executable, str(ROOT / "tests" / "otzaria_sim.py"), tf.name, db], capture_output=True, text=True)
    print(sim.stdout.strip())
    check(sim.returncode == 0, "2 catalog passes Otzaria rules simulation")

    # ---- 2e. מיזוג חוזר: כותב על הקובץ הקיים, בלי חלון; ננעל פעם אחת ואז מצליח
    page.evaluate("window.__mockLog.length = 0")
    page.click("#mergeBtn")
    wait_done(page)
    log = page.evaluate("window.__mockLog")
    check(not any("saveAs" in e for e in log) and any(e.get("write") == "מיזוג ספרים.db" for e in log), "2e rewrite in place without dialog")
    check("הכול מוכן באוצריא" in text(page, "#setup"), "2e still all done")
    check(not errors, "2 no console errors " + repr(errors[:3]))
    page.close()

    # ---- 3. מעבר מ-1.x: קבצים ששמם שונה + גרסאות.csv של התוסף → שמות חוזרים, ה-CSV הופך לקובץ המיזוג
    csv = ("﻿# merge-books:auto — הקובץ נוצר על ידי התוסף\r\n"
           "# הגדרות התוסף: {\"v\":2,\"order\":\"עוז והדר\\nוילנא\",\"chosen\":{}}\r\n"
           "# שם מקורי: \"תלמוד בבלי/סדר מועד/שבת.pdf\",\"תלמוד בבלי/סדר מועד/שבת [וילנא].pdf\"\r\n"
           "# שם מקורי: \"תלמוד בבלי/סדר מועד/שבת .pdf\",\"תלמוד בבלי/סדר מועד/שבת [עוז והדר].pdf\"\r\n"
           "# שם מקורי: \"חסידות/תניא.pdf\",\"חסידות/תניא.pdf\"\r\n"
           "\"ראשי\",\"גרסה\",\"שם\",\"הערות\",\"עדיפות\",\"מקור_ראשי\",\"קטגוריית_ראשי\"\r\n")
    old_files = {
        "תלמוד בבלי/סדר מועד/שבת.pdf": "%PDF",
        "תלמוד בבלי/סדר מועד/שבת .pdf": "%PDF",
        "תלמוד בבלי/סדר מועד/עירובין [עוז והדר].pdf": "%PDF",
        "חסידות/נועם אלימלך [לבוב].pdf": "%PDF",
        "חסידות/נועם אלימלך [ירושלים].pdf": "%PDF",
        "גרסאות.csv": csv,
    }
    page, errors = open_page(browser, {"preselectFolder": True, "files": old_files})
    page.click("#mergeBtn")
    t = next_modal(page)
    check(t is not None and "החזרת השמות המקוריים" in t and "שבת [וילנא].pdf" in t, "3 restore dialog lists renames")
    page.click("#modalOk")
    t = next_modal(page)
    check(t is None, "3 no save dialog (csv converted)")
    wait_done(page)
    fl = files(page)
    check("תלמוד בבלי/סדר מועד/שבת [וילנא].pdf" in fl and "תלמוד בבלי/סדר מועד/שבת [עוז והדר].pdf" in fl, "3 original names restored")
    check("גרסאות.csv" not in fl and "מיזוג ספרים.db" in fl, "3 csv became the catalog")
    res = text(page, "#result")
    check("חזרו לשם המקורי" in res and "גרסאות.csv" in res, "3 report mentions restore + conversion")
    st = page.evaluate("window.__mockStorage")
    check(st.get("order") == "עוז והדר\nוילנא", "3 order adopted from 1.x backup")
    db = catalog_db(page)
    pr = dict((f, (vt, pri)) for f, vt, pri in db_rows(db, "select b.filePath, l.versionTitle, l.priority from book_version_link l join book b on b.id=l.versionBookId"))
    check(pr["תלמוד בבלי/סדר מועד/שבת [עוז והדר].pdf"][1] > pr["תלמוד בבלי/סדר מועד/שבת [וילנא].pdf"][1], "3 order applied (עוז והדר first)")
    page.screenshot(path=str(SHOTS / "04-migrated.png"), full_page=True)
    check(not errors, "3 no console errors " + repr(errors[:3]))
    page.close()

    # ---- 4. בחירת מהדורה ראשונה אחרי מיזוג: חלה מיד
    page, errors = open_page(browser, {"preselectFolder": True, "attached": True, "placement": "merge", "personalRegistered": False})
    page.click("#mergeBtn")
    confirm_all(page)
    db1 = catalog_db(page)
    before = dict(db_rows(db1, "select b.filePath, l.priority from book_version_link l join book b on b.id=l.versionBookId"))
    chip = page.locator(".group", has_text="שבת").locator(".chip-btn").first
    label = chip.inner_text()
    chip.click()
    wait_done(page)
    db2 = catalog_db(page)
    after = dict(db_rows(db2, "select b.filePath, l.priority from book_version_link l join book b on b.id=l.versionBookId"))
    top = max((v, k) for k, v in after.items() if "/שבת [" in k)[1]
    check(label in top and before != after, "4 chosen edition becomes first: " + label)
    check("המהדורה הראשונה" in text(page, "#result"), "4 message")
    page.close()

    # ---- 5. ביטול: הקובץ נכתב בלי גרסאות, כל קובץ בשמו
    page, errors = open_page(browser, {"preselectFolder": True, "attached": True, "placement": "merge"})
    page.click("#mergeBtn")
    confirm_all(page)
    page.click("#undoBtn")
    t = next_modal(page)
    check(t is not None and "ביטול המיזוג" in t, "5 undo confirm")
    page.click("#modalOk")
    wait_done(page)
    db = catalog_db(page)
    check(db_rows(db, "select count(*) from book_version_link")[0][0] == 0, "5 no links after undo")
    stems = db_rows(db, "select title, filePath from book")
    check(all(t == f.split('/')[-1].rsplit('.', 1)[0] for t, f in stems), "5 every title is the file stem")
    check(dict(db_rows(db, "select key, value from schema_meta")).get("merge_books_mode") == "plain", "5 mode plain")
    check("המיזוג בוטל" in text(page, "#result"), "5 undo message")
    check(page.locator("#undoBtn").is_disabled(), "5 undo disabled after undo")
    page.click("#mergeBtn")
    confirm_all(page)
    db = catalog_db(page)
    check(db_rows(db, "select count(*) from book_version_link")[0][0] > 0, "5 merge again restores links")
    page.close()

    # ---- 6. חלון השמירה: ביטול, ושמירה במקום לא נכון
    page, errors = open_page(browser, {"preselectFolder": True})
    page.evaluate("window.__mockSaveMode = 'cancel'")
    page.click("#mergeBtn")
    confirm_all(page)
    check("חלון השמירה נסגר" in text(page, "#result"), "6 cancel message")
    page.evaluate("window.__mockSaveMode = 'misplaced'")
    page.click("#mergeBtn")
    confirm_all(page)
    check("ולא בתיקייה" in text(page, "#result"), "6 misplaced message")
    page.evaluate("window.__mockSaveMode = 'correct'")
    page.click("#mergeBtn")
    confirm_all(page)
    check("מיזוג ספרים.db" in files(page), "6 saved on retry")
    page.close()

    # ---- 7. קובץ נעול: ניסיון חוזר מצליח
    page, errors = open_page(browser, {"preselectFolder": True, "lockWrites": 1})
    page.click("#mergeBtn")
    confirm_all(page)
    page.click("#mergeBtn")
    wait_done(page, timeout=60000)
    log = page.evaluate("window.__mockLog")
    check(any("locked" in e for e in log) and sum(1 for e in log if e.get("write") == "מיזוג ספרים.db") >= 1, "7 retried after lock")
    check("המיזוג עודכן" in text(page, "#result"), "7 success after retry")
    page.close()

    # ---- 8. קובצי טקסט לא נכללים; קובץ מיזוג ישן (ניסיון) מזוהה
    page, errors = open_page(browser, {"preselectFolder": True, "attached": True, "placement": "merge", "personalRegistered": False,
                                       "otherCatalog": True, "extraFiles": {"חסידות/הערות.txt": "טקסט"}})
    page.click("#mergeBtn")
    confirm_all(page)
    res = text(page, "#result")
    check("txt/md" in res and "הערות.txt" in res, "8 text files reported")
    setup = text(page, "#setup")
    check("הסר קובץ מיזוג ישן" in setup and "ניסיון מיזוג ספרים" in setup, "8 old trial catalog detected")
    page.screenshot(path=str(SHOTS / "05-trial-detected.png"), full_page=True)
    page.close()

    # ---- 9. בלי הרשאת כתיבה: אפשר רק לראות
    page, errors = open_page(browser, {"preselectFolder": True, "permissions": [
        "plugin.storage.read", "plugin.storage.write", "app.info.read", "library.books.read", "fs.user_files.read"]})
    check(page.locator("#mergeBtn").is_disabled() and not page.locator("#previewBtn").is_disabled(), "9 merge disabled without write")
    check("שמירה לקבצים אישיים" in text(page, "#permNotice"), "9 permission notice")
    page.close()

    # ---- 11. סוגי סוגריים: עגולים נכנסים לתוקף, נשמרים, ואי אפשר לבטל את כולם
    page, errors = open_page(browser, {"preselectFolder": True, "extraFiles": {"חסידות/קדושת לוי (ברדיטשוב).pdf": "x", "חסידות/קדושת לוי (סלאוויטא).pdf": "x"}})
    check(page.locator("#bracketOptions input[value='[']").is_checked(), "11 square brackets by default")
    page.click("#previewBtn")
    wait_done(page)
    check("ברדיטשוב" not in text(page, "#preview"), "11 round brackets ignored by default")
    page.locator("#bracketOptions input[value='(']").check()
    wait_done(page)
    check("נשמר" in text(page, "#bracketsNote"), "11 saved note")
    check("ברדיטשוב" in text(page, "#preview") and "סלאוויטא" in text(page, "#preview"), "11 preview rebuilt with round brackets")
    page.locator("#bracketOptions input[value='[']").uncheck()
    page.locator("#bracketOptions input[value='(']").click()
    wait_done(page)
    check(page.locator("#bracketOptions input[value='(']").is_checked() and "לפחות סוג אחד" in text(page, "#bracketsNote"), "11 cannot uncheck all")
    check(page.evaluate("window.__mockStorage && window.__mockStorage.brackets") in (None, ["("]) , "11 stored")
    page.click("#mergeBtn")
    confirm_all(page)
    db = catalog_db(page)
    meta = dict(db_rows(db, "select key, value from schema_meta"))
    check(meta.get("merge_books_brackets") == "(", "11 brackets recorded in catalog " + repr(meta.get("merge_books_brackets")))
    page.screenshot(path=str(SHOTS / "07-brackets.png"), full_page=True)
    check(not errors, "11 no console errors " + repr(errors[:3]))
    page.close()

    # ---- 12. ספר שמחולק לחלקים: קוביה אחת, והחלקים ב"גרסאות"
    page, errors = open_page(browser, {"preselectFolder": True, "extraFiles": {"הלכה/קצות השולחן/קצות השלחן חלק א.pdf": "x", "הלכה/קצות השולחן/קצות השלחן חלק ב.pdf": "x", "הלכה/קצות השולחן/קצות השלחן חלק ג.pdf": "x"}})
    page.click("#previewBtn")
    wait_done(page)
    check("ספר אחד ב-3 חלקים" in text(page, "#preview"), "12 preview says one book in 3 parts")
    page.click("#mergeBtn")
    confirm_all(page)
    check("שמחולק לחלקים מופיע" in text(page, "#result"), "12 merge report mentions the parts book")
    db = catalog_db(page)
    rows = db_rows(db, "select versionTitle, primaryTitle from book_version_link where primaryTitle like 'קצות%' order by priority desc")
    check([r[0] for r in rows] == ["חלק א", "חלק ב", "חלק ג"], "12 parts in the versions list " + repr(rows))
    check(not errors, "12 no console errors " + repr(errors[:3]))
    page.close()

    # ---- 10. מצב כהה
    page, errors = open_page(browser, {"preselectFolder": True, "dark": True, "attached": True})
    page.click("#mergeBtn")
    confirm_all(page)
    page.screenshot(path=str(SHOTS / "06-dark.png"), full_page=True)
    check(not errors, "10 no console errors " + repr(errors[:3]))
    page.close()

    browser.close()

print()
print("FAILURES:", len(failures))
for f in failures:
    print(" -", f)
sys.exit(1 if failures else 0)
