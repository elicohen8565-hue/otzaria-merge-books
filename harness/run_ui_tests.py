"""בדיקת ממשק התוסף מול אוצריא מדומה, בדפדפן אמיתי, כשהדף נטען מ-file:// כמו ב-Windows."""
import json
import pathlib
import sys

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
MOCK = (ROOT / "harness" / "mock-host.js").read_text(encoding="utf-8")
SHOTS = ROOT / "harness" / "shots"
SHOTS.mkdir(exist_ok=True)
for old in SHOTS.glob("*.png"):
    old.unlink()

D = "תלמוד בבלי/סדר מועד/"
HEADER = '"ראשי","גרסה","שם","הערות","עדיפות","מקור_ראשי","קטגוריית_ראשי"'
failures = []


def check(cond, label):
    print(("PASS " if cond else "FAIL ") + label)
    if not cond:
        failures.append(label)


def open_page(browser, config, width=900, height=900, entry="index.html"):
    page = browser.new_page(viewport={"width": width, "height": height})
    errors = []
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script("window.__mockConfig = " + json.dumps(config, ensure_ascii=False) + ";")
    page.add_init_script(MOCK)
    page.goto((ROOT / "plugin" / entry).as_uri())
    if entry == "index.html":
        page.wait_for_function("document.body.classList.contains('is-ready')")
    return page, errors


IDLE = "document.getElementById('status').hidden && !document.getElementById('addFolderBtn').disabled"


def wait_done(page, timeout=300000):
    """מחכה שהתוסף יסיים את הפעולה (בלי חלון פתוח)."""
    page.wait_for_function("document.getElementById('modal').hidden && " + IDLE, timeout=timeout)


def next_modal(page, timeout=300000):
    """מחכה לחלון הבא ומחזיר את הטקסט שלו; None אם הפעולה הסתיימה בלי חלון."""
    page.wait_for_function("!document.getElementById('modal').hidden || (" + IDLE + ")", timeout=timeout)
    if page.locator("#modal").is_hidden():
        return None
    return page.inner_text("#modal")


def confirm_all(page, collect=None):
    """לוחץ אישור בכל חלון שנפתח, עד שהפעולה מסתיימת."""
    while True:
        text = next_modal(page)
        if text is None:
            return
        if collect is not None:
            collect.append(text)
        page.click("#modalOk")


def merge_now(page, collect=None):
    page.click("#mergeBtn")
    confirm_all(page, collect)
    wait_done(page)


def undo_now(page):
    page.click("#undoBtn")
    text = next_modal(page)
    page.click("#modalOk")
    confirm_all(page)
    wait_done(page)
    return text


def names(page):
    return set(page.evaluate("Object.keys(window.__mockFolders.f1.files)"))


def hidden(page):
    return set(page.evaluate("window.__mockState().hidden"))


def csv_of(page, name="גרסאות.csv"):
    return page.evaluate("(n) => window.__mockFolders.f1.files[n]", name)


def companion(page, path):
    return page.evaluate("(p) => window.__mockCompanion(p)", path)


def group(page, title):
    return page.locator(".group", has=page.locator(".group-title", has_text=title))


def marked(page, title):
    loc = group(page, title).locator(".chip-main")
    return loc.inner_text().strip() if loc.count() else None


def shot(page, name, full=False):
    """צילום מסך. full: כל התוכן שגולל (החלון מוגדל זמנית לגובה התוכן)."""
    page.wait_for_timeout(250)
    if not full:
        page.screenshot(path=str(SHOTS / name))
        return
    vp = page.viewport_size
    h = page.evaluate("document.querySelector('.app-content').scrollHeight + document.querySelector('.topbar').offsetHeight + 4")
    page.set_viewport_size({"width": vp["width"], "height": max(vp["height"], min(h, 7000))})
    page.wait_for_timeout(200)
    page.screenshot(path=str(SHOTS / name))
    page.set_viewport_size(vp)


def no_errors(errors, label):
    check(not errors, "no console errors (" + label + "): " + "; ".join(errors))


with sync_playwright() as p:
    chrome = pathlib.Path("/usr/bin/google-chrome")
    browser = p.chromium.launch(executable_path=str(chrome), args=["--no-sandbox"]) if chrome.exists() else p.chromium.launch(args=["--no-sandbox"])

    # ---------------- תרחיש א: ערכה בהירה, מיזוג מלא, ביטול ומיזוג חוזר ----------------
    page, errors = open_page(browser, {})
    shot(page, "01-start.png")
    check(page.locator("#folderEmpty").is_visible(), "empty folder hint visible at start")
    original = names(page)

    page.click("#addFolderBtn")
    page.wait_for_selector(".folder-item")
    check("הספרים שלי" in page.inner_text("#folderList"), "folder added to list")

    page.click("#scanBtn")
    wait_done(page)
    preview = page.inner_text("#preview")
    check("5 ספרים" in preview, "preview counts 5 books")
    check("7 קבצים יהפכו לגרסאות" in preview, "preview counts 7 files to hide")
    check("3 שמות ישתנו" in preview, "preview counts 3 renames")
    check("ספר של אוצריא" in preview, "official merge is shown")
    check("נועם אלימלך" in preview and "מבוא" in preview, "personal-only groups shown")
    text = page.text_content("#preview")
    check("כמה ספרים בשם הזה" in text, "ambiguous note present")
    check("קובץ אחד עם סוגריים לא מוזג" in text and "גמרא/שבת [ישן].txt" in text, "lone bracketed file is explained")
    check("תיקיות נוספות בעמוד הבית של אוצריא" in text and "גמרא" in text, "home-page folders made by personal books are explained")
    check(page.locator("details.home-folders").get_attribute("open") is None, "the home-page note is collapsed")
    check("ה-PDF מקבל את שם הספר" in text, "the note says the PDF gets the book name")
    shot(page, "02-preview.png", True)
    check(hidden(page) == set(), "scan does not change anything")
    check(names(page) == original, "scan renames nothing")

    page.click("#mergeBtn")
    first = next_modal(page) or ""
    check("שינוי שמות של קבצים" in first, "merge first explains the renames")
    check("שבת [צילום].pdf" in first and "נועם אלימלך [לבוב].txt" in first and "מבוא [א].txt" in first, "rename dialog lists every file")
    check("קובץ PDF אחד יקבל את שם הספר" in first, "rename dialog: a PDF gets the book name for the commentaries")
    check("ב-2 ספרים אישיים, הקובץ הראשי יקבל" in first, "rename dialog: personal books get a clean main file")
    check("רווח אחד או יותר" not in first, "no twin explanation when there are no twins")
    shot(page, "03-rename-confirm.png")
    page.click("#modalOk")
    second = next_modal(page) or ""
    check("D:\\ספרים\\הספרים שלי" in second, "save dialog explanation shows folder path")
    check("גרסאות.csv" in second, "save dialog explanation names the file as Otzaria shows it")
    shot(page, "04-save-explain.png")
    page.click("#modalOk")
    confirm_all(page)
    wait_done(page)
    result = page.inner_text("#result")
    print(result)
    check("המיזוג הושלם" in result, "merge reports success")
    check("שמות של 3 קבצים שונו" in result, "merge reports the renames")
    check("כדאי לבדוק" not in result, "no problems reported")
    expected_hidden = {
        D + "שבת [וילנא].txt",
        D + "שבת [עוז והדר].txt",
        D + "שבת.pdf",
        D + "עירובין.txt",
        "חסידות/נועם אלימלך [ירושלים].pdf",
        "הלכה/שו״ע אורח חיים [מכון ירושלים].docx",
        "מבוא [ב].txt",
    }
    print("hidden:", sorted(hidden(page)))
    check(hidden(page) == expected_hidden, "Otzaria-simulated hiding matches the plan")
    n = names(page)
    check({D + "שבת.pdf", "חסידות/נועם אלימלך.txt", "מבוא.txt"} <= n, "the PDF and the main files get the book name")
    check(companion(page, D + "שבת.pdf") == "תלמוד בבלי/סדר מועד", "Otzaria pairs the PDF with the Talmud text (commentaries)")
    csv = csv_of(page) or ""
    check(csv.startswith("\ufeff# merge-books:auto"), "גרסאות.csv written at root with marker")
    check('# שם מקורי: "' + D + 'שבת.pdf","' + D + 'שבת [צילום].pdf"' in csv, "the original name is written in the list")
    check("# הגדרות התוסף: {" in csv, "the settings backup line is written")
    check("# גרסה:" not in csv, "no old-style memory lines")
    check(page.locator("#undoBtn").is_visible(), "undo button visible after merge")
    check(page.locator(".folder-badge").is_visible(), "merged folder is marked")
    check("יש מיזוג פעיל" in page.inner_text("#uninstallNote"), "the uninstall card knows there is a merge")
    shot(page, "05-merged.png", True)

    body = undo_now(page) or ""
    check("ביטול המיזוג" in body, "undo asks first")
    check("המיזוג בוטל" in page.inner_text("#result"), "undo reports success")
    check(hidden(page) == set(), "undo restores all files")
    check(names(page) == original, "undo returns every name and removes the plugin's file")
    check(not page.locator("#undoBtn").is_visible(), "undo button hidden after undo")

    merge_now(page)
    check(hidden(page) == expected_hidden, "merge after undo works again")
    log_before = len(page.evaluate("window.__mockLog"))
    page.click("#mergeBtn")
    check(next_modal(page) is None, "next merge asks nothing (no renames, file exists)")
    wait_done(page)
    new_log = page.evaluate("window.__mockLog")[log_before:]
    check(any("write" in e for e in new_log) and not any("saveAs" in e for e in new_log), "in-place write used")
    check(not any("move" in e for e in new_log), "a second merge renames nothing")
    check(hidden(page) == expected_hidden, "re-merge hides the same files")
    no_errors(errors, "A")
    page.close()

    # ---------------- תרחיש ב: ערכה כהה, שמירה במקום לא נכון ----------------
    page, errors = open_page(browser, {"dark": True, "preselectFolder": True})
    original = names(page)
    page.evaluate("window.__mockSaveMode = 'misplaced'")
    page.click("#mergeBtn")
    next_modal(page)
    shot(page, "06-dark-rename.png")
    page.click("#modalOk")
    next_modal(page)
    shot(page, "07-dark-save.png")
    page.click("#modalOk")
    confirm_all(page)
    wait_done(page)
    result = page.inner_text("#result")
    print(result)
    check("המיזוג לא נכנס לתוקף" in result and "נשמר בשם או במקום אחר" in result, "misplaced save is reported")
    misplaced = csv_of(page, "חסידות/גרסאות.csv")
    check(misplaced is not None and "שבת" not in misplaced, "misplaced file was emptied")
    check(hidden(page) == set(), "nothing hidden after misplaced save")
    check(names(page) - {"חסידות/גרסאות.csv"} == original, "nothing renamed when the list was saved in the wrong place")
    check(page.inner_text(".preview-title").strip() == "מה יתמזג", "after a failed save the list shows what is still waiting")
    shot(page, "08-dark-misplaced.png", True)
    page.evaluate("window.__mockSaveMode = 'correct'")
    page.click("#scanBtn")
    wait_done(page)
    check("נמצא בתת-תיקייה" in page.inner_text("#preview"), "next scan mentions the plugin file in the subfolder")
    merge_now(page)
    check(csv_of(page, "חסידות/גרסאות.csv") is None and csv_of(page) is not None, "a correct merge removes the stray plugin file")
    check(hidden(page) == expected_hidden, "after the correct save everything merges")
    no_errors(errors, "B")
    page.close()

    # ---------------- תרחיש ג: הרשאת כתיבה כבויה, חלון צר ----------------
    perms = ["plugin.storage.read", "plugin.storage.write", "app.info.read", "ui.feedback",
             "events.subscribe:theme.changed", "library.books.read", "fs.user_files.read"]
    page, errors = open_page(browser, {"permissions": perms, "preselectFolder": True}, width=480, height=820)
    notice = page.inner_text("#permNotice")
    check("שמירה לקבצים אישיים" in notice and "רענון הספרים האישיים" in notice, "missing permissions explained")
    check(page.locator("#mergeBtn").is_disabled(), "merge disabled without write permission")
    page.click("#scanBtn")
    wait_done(page)
    shot(page, "09-narrow-no-write.png", True)
    no_errors(errors, "C")
    page.close()

    # ---------------- תרחיש ד: תיקייה מוגנת ----------------
    page, errors = open_page(browser, {"pickForbidden": True})
    page.click("#addFolderBtn")
    page.wait_for_function("document.getElementById('result').textContent.length > 0")
    check("אוצריא לא מאפשרת לתוסף לגשת לתיקייה הזו" in page.inner_text("#result"), "protected folder explained")
    page.close()

    # ---------------- תרחיש ה: למשתמש יש גרסאות.csv משלו ----------------
    user_csv = "ראשי,גרסה,שם\r\nחסידות/נועם אלימלך [לבוב].txt,חסידות/נועם אלימלך [ירושלים].pdf,ירושלים\r\n"
    page, errors = open_page(browser, {"preselectFolder": True, "extraFiles": {"גרסאות.csv": user_csv}})
    page.click("#scanBtn")
    wait_done(page)
    preview = page.text_content("#preview")
    check("4 ספרים" in preview and "6 קבצים יהפכו לגרסאות" in preview, "user-declared files are left out of the plan")
    check("2 קבצים כבר מוגדרים בקובץ גרסאות שלך" in preview, "user-declared files are mentioned")
    seen = []
    merge_now(page, seen)
    check(any("versions" in t for t in seen), "plugin picks versions.csv when גרסאות.csv is the user's")
    files = page.evaluate("window.__mockFolders.f1.files")
    check(files["גרסאות.csv"] == user_csv, "user's own גרסאות.csv untouched")
    check("חסידות/נועם אלימלך [לבוב].txt" in files, "a file declared by the user is never renamed")
    check(files.get("versions.csv", "").startswith("\ufeff# merge-books:auto"), "plugin wrote versions.csv")
    check(hidden(page) == expected_hidden, "user CSV + plugin CSV together hide the expected files")
    check("המיזוג הושלם" in page.inner_text("#result"), "merge with user CSV reports success")
    no_errors(errors, "E")
    page.close()

    # ---------------- תרחיש ו: תיקייה גדולה עם הגבלת קצב ----------------
    big = {}
    for i in range(150):
        for j in range(5):
            big[f"סדרה/כרך {i}/ספר {j} [א].txt"] = "x"
            big[f"סדרה/כרך {i}/ספר {j} [ב].txt"] = "x"
    page, errors = open_page(browser, {"preselectFolder": True, "rateLimit": True, "extraFiles": big})
    seen = []
    merge_now(page, seen)
    check(any("ועוד 553." in t for t in seen), "the rename dialog lists 200 files and counts the rest")
    result = page.inner_text("#result")
    print(result)
    check("755 ספרים מוזגו. 757 קבצים" in result, "big folder merged completely")
    check("שמות של 753 קבצים שונו" in result, "big folder: every main file got the book name")
    check(len(hidden(page)) == 757, "big folder: Otzaria-simulated hiding count is 757 (got %d)" % len(hidden(page)))
    print("rate-limited calls retried:", page.evaluate("window.__mockRateLimited"))
    page.click("#scanBtn")
    wait_done(page)
    check("ועוד 455 ספרים" in page.text_content("#preview"), "long preview is capped")
    no_errors(errors, "F")
    page.close()

    # ---------------- תרחיש ח: התיקייה לא מוגדרת באוצריא ----------------
    page, errors = open_page(browser, {"preselectFolder": True, "notRegistered": True})
    merge_now(page)
    result = page.inner_text("#result")
    print(result)
    check("המיזוג לא נכנס לתוקף" in result and "מוגדרת באוצריא" in result, "unregistered folder is diagnosed")
    check("המיזוג הושלם" not in result, "no false success for an unregistered folder")
    check(page.locator("#undoBtn").is_visible(), "the renames can still be undone")
    no_errors(errors, "H")
    page.close()

    # ---------------- תרחיש ט: קובץ גרסאות של המשתמש עם שגיאה ----------------
    bad_csv = "ראשי,גרסה\r\nנועם אלימלך [לבוב].txt,חסר.txt\r\n"
    page, errors = open_page(browser, {"preselectFolder": True, "extraFiles": {"חסידות/גרסאות.csv": bad_csv}})
    merge_now(page)
    result = page.inner_text("#result")
    print(result)
    check("המיזוג הושלם" in result and "4 ספרים מוזגו" in result, "merge succeeds next to a broken user CSV")
    check("הודעות מאוצריא על קובצי גרסאות" in result and "חסר.txt" in result, "Otzaria's CSV messages are shown separately")
    check(csv_of(page, "חסידות/גרסאות.csv") == bad_csv, "broken user CSV left untouched")
    no_errors(errors, "I")
    page.close()

    # ---------------- תרחיש י: תיקייה בתוך תיקייה שכבר ברשימה ----------------
    picks = [{"token": "f2", "name": "חסידות", "path": "d:\\ספרים\\הספרים שלי\\חסידות"},
             {"token": "f3", "name": "ספרים", "path": "D:\\ספרים"}]
    page, errors = open_page(browser, {"preselectFolder": True, "picks": picks})
    page.click("#addFolderBtn")
    page.wait_for_function("document.getElementById('result').textContent.length > 0")
    result = page.inner_text("#result")
    check("נמצאת בתוך" in result and page.locator(".folder-item").count() == 1, "nested folder is refused")
    page.click("#addFolderBtn")
    page.wait_for_function("document.getElementById('result').textContent.indexOf('מכילה את') >= 0")
    check(page.locator(".folder-item").count() == 1, "parent folder is refused")
    check(page.evaluate("window.__mockRevoked") == ["f2", "f3"], "refused folders are released")
    no_errors(errors, "J")
    page.close()

    # ---------------- תרחיש יא: שמות, החלפת ברירת מחדל ומהדורה ראשונה, ביטול ----------------
    page, errors = open_page(browser, {"preselectFolder": True, "extraFiles": {"הלכה/שו״ע אורח חיים [קוק].pdf": "%PDF"}})
    original = names(page)
    page.evaluate("window.__mockSaveMode = 'cancel'")
    merge_now(page)
    check(names(page) == original, "cancelled first save renames nothing")
    page.evaluate("window.__mockSaveMode = 'correct'")
    merge_now(page)
    n = names(page)
    check("חסידות/נועם אלימלך.txt" in n and "חסידות/נועם אלימלך [לבוב].txt" not in n, "default file renamed without brackets")
    check("מבוא.txt" in n and "מבוא [ב].txt" in n, "root group default renamed")
    check(D + "שבת [וילנא].txt" in n, "text files joining an Otzaria book keep their names")
    check("הלכה/שו״ע אורח חיים.pdf" in n and "הלכה/שו״ע אורח חיים [קוק].pdf" not in n, "clean name with gershayim is a valid file name (״, not \")")
    check(companion(page, "הלכה/שו״ע אורח חיים.pdf") == "הלכה", "the gershayim file name still finds the Otzaria text")
    check("לא שונו" not in page.inner_text("#result"), "no failed renames")
    check(D + "שבת.pdf" in n and D + "שבת [צילום].pdf" not in n, "PDF joining an Otzaria book gets the book name")
    check(marked(page, "שבת") == "עוז והדר", "the first version by the publisher order is marked: %r" % marked(page, "שבת"))
    csv = csv_of(page)
    check('"חסידות/נועם אלימלך.txt","חסידות/נועם אלימלך.txt","לבוב"' in csv, "clean default keeps its version label in the list")
    check('"שבת","' + D + 'שבת.pdf","צילום"' in csv, "the renamed PDF keeps its edition label in the versions list")
    check("חסידות/נועם אלימלך [ירושלים].pdf" in hidden(page), "other version hidden")
    tip = group(page, "שבת").locator(".chip", has_text="צילום").get_attribute("title") or ""
    check("שבת.pdf" in tip, "the tooltip shows the file name: %r" % tip)
    shot(page, "10-clean-names.png", True)

    group(page, "נועם אלימלך").locator("button.chip-btn", has_text="ירושלים").click()
    body = next_modal(page) or ""
    check("החלפת ברירת המחדל" in body and "נועם אלימלך.pdf" in body and "יחזור לשם המקורי שלו" in body, "switch dialog names both renames")
    shot(page, "11-switch-default.png")
    page.click("#modalOk")
    confirm_all(page)
    wait_done(page)
    n = names(page)
    check("חסידות/נועם אלימלך.pdf" in n and "חסידות/נועם אלימלך [לבוב].txt" in n and "חסידות/נועם אלימלך.txt" not in n, "default switched by renaming both files")
    check("חסידות/נועם אלימלך [לבוב].txt" in hidden(page), "old default is now a hidden version")
    check("המיזוג הושלם" in page.inner_text("#result"), "switch reports success")

    group(page, "שבת").locator("button.chip-btn", has_text="צילום").click()
    body = next_modal(page) or ""
    check("החלפת הגרסה הראשונה" in body and "שמות הקבצים לא ישתנו" in body, "choosing the first edition of an Otzaria book renames nothing")
    page.click("#modalOk")
    confirm_all(page)
    wait_done(page)
    check(names(page) == n, "no file was renamed")
    csv = csv_of(page)
    rows = [l for l in csv.split("\r\n") if l.startswith('"שבת"')]
    check(rows and '"צילום","","3"' in rows[0], "the chosen edition is first in the versions list: " + (rows[0] if rows else ""))
    check(marked(page, "שבת") == "צילום", "the list marks the new first edition")

    undo_now(page)
    check(names(page) == original, "undo restores every original file name and removes the plugin's file")
    check(hidden(page) == set(), "undo unhides everything")
    no_errors(errors, "K")
    page.close()

    # ---------------- תרחיש יא-2: שם הגרסה של קובץ נקי נקרא מהרשימה גם בלי זיכרון התוסף ----------------
    saved = ('\ufeff# merge-books:auto\r\n' + HEADER + '\r\n'
             '"ספר.txt","ספר.txt","זכרון","","","",""\r\n"ספר.txt","ספר [אחר].txt","אחר","","","",""\r\n')
    page, errors = open_page(browser, {"preselectFolder": True, "extraFiles": {"גרסאות.csv": saved, "ספר.txt": "x", "ספר [אחר].txt": "x"}})
    page.click("#scanBtn")
    wait_done(page)
    check(marked(page, "ספר") == "זכרון", "label of a clean default is recovered from the saved list: %r" % marked(page, "ספר"))
    undo_now(page)
    n = names(page)
    check("ספר [זכרון].txt" in n and "ספר.txt" not in n and "גרסאות.csv" not in n, "undo gives the old clean file its version name back")
    no_errors(errors, "K2")
    page.close()

    # ---------------- תרחיש יד: סדר קדימות ההוצאות ----------------
    page, errors = open_page(browser, {"preselectFolder": True})
    check("קוק" in page.input_value("#orderInput") and "עוז והדר" in page.input_value("#orderInput"), "default publisher order is shown")
    page.fill("#orderInput", "ירושלים\nעוז והדר, עוז")
    page.click("#orderSaveBtn")
    page.wait_for_function("document.getElementById('orderNote').textContent.indexOf('הסדר נשמר') === 0")
    merge_now(page)
    n = names(page)
    check("חסידות/נועם אלימלך.pdf" in n and "חסידות/נועם אלימלך [לבוב].txt" in n, "the first publisher in the order becomes the default")
    rows = [l for l in csv_of(page).split("\r\n") if l.startswith('"שבת"')]
    check(len(rows) == 3 and '"עוז והדר","","3"' in rows[0], "versions of an Otzaria book are prioritized by the order: " + (rows[0] if rows else ""))
    page.click("#orderResetBtn")
    page.wait_for_function("document.getElementById('orderInput').value.indexOf('פרנקל') === 0")
    check("קוק" in page.input_value("#orderInput"), "reset brings back the default order")
    no_errors(errors, "N")
    page.close()

    # ---------------- תרחיש יב: קובץ נעול ----------------
    page, errors = open_page(browser, {"preselectFolder": True, "lockedFile": "מבוא [א].txt"})
    merge_now(page)
    result = page.inner_text("#result")
    check("שמות קבצים שלא שונו" in result and "סגור אותו ונסה שוב" in result, "locked file is explained")
    check("5 ספרים מוזגו" in result, "merge still completes when one rename fails")
    check("מבוא [א].txt" in names(page) and '"מבוא [א].txt","מבוא [א].txt"' in csv_of(page), "the locked file stays the main book under its old name")
    no_errors(errors, "L")
    page.close()

    # ---------------- תרחיש יג: פתיחה ראשונה אחרי ההתקנה ----------------
    page, errors = open_page(browser, {"firstRun": True})
    body = next_modal(page) or ""
    check("ברוכים הבאים" in body and "בחר תיקייה" in page.inner_text("#modalOk"), "first run offers to pick a folder")
    shot(page, "12-first-run.png")
    page.click("#modalOk")
    page.wait_for_function("document.getElementById('preview').textContent.indexOf('ספרים') >= 0")
    wait_done(page)
    check("5 ספרים" in page.text_content("#preview"), "first run shows what will merge")
    check(hidden(page) == set() and csv_of(page) is None, "first run changes nothing before the user merges")
    check(page.evaluate("window.__mockState().storage.welcomed") is True, "first-run question is asked only once")
    page.click("#mergeBtn")
    next_modal(page)
    page.click("#modalOk")
    next_modal(page)
    page.click("#modalOk")
    try:
        page.wait_for_selector("#status:not([hidden])", timeout=5000)
        shot(page, "13-progress.png")
    except Exception:
        print("(progress was too quick for a screenshot)")
    confirm_all(page)
    wait_done(page)
    check("המיזוג הושלם" in page.inner_text("#result"), "merge after the first run")
    no_errors(errors, "M")
    page.close()

    # ---------------- תרחיש ז: הגבלת קצב קשוחה — הקריאות חוזרות אחרי המתנה ----------------
    page, errors = open_page(browser, {"preselectFolder": True, "rateLimit": True, "bucketSize": 2, "refillMs": 60})
    page.click("#scanBtn")
    wait_done(page)
    limited = page.evaluate("window.__mockRateLimited")
    print("rate-limited calls retried:", limited)
    check(limited > 0, "rate limiting was actually hit")
    check("5 ספרים" in page.text_content("#preview") and not page.text_content("#result"), "scan succeeds despite rate limiting")
    no_errors(errors, "G")
    page.close()

    # ---------------- תרחיש טו: התקנה מחדש אחרי גרסה ישנה (שורת "# גרסה:" בלי יומן) ----------------
    saved = ('\ufeff# merge-books:auto\r\n# גרסה: "חסידות/נועם אלימלך.pdf","ירושלים"\r\n' + HEADER + '\r\n'
             '"חסידות/נועם אלימלך.pdf","חסידות/נועם אלימלך.pdf","גרסה אישית","","2","",""\r\n')
    page, errors = open_page(browser, {"preselectFolder": True, "extraFiles": {"גרסאות.csv": saved, "חסידות/נועם אלימלך.pdf": "%PDF"}})
    page.evaluate("delete window.__mockFolders.f1.files['חסידות/נועם אלימלך [ירושלים].pdf']")
    page.click("#scanBtn")
    wait_done(page)
    check("שוחזר מקובץ הגרסאות" in page.text_content("#preview"), "the previous merge is recovered from the versions file")
    check(marked(page, "נועם אלימלך") == "ירושלים", "the previous default stays the default: %r" % marked(page, "נועם אלימלך"))
    check(page.locator("#undoBtn").is_visible(), "undo is offered for the recovered merge")
    merge_now(page)
    csv = csv_of(page)
    n = names(page)
    check("חסידות/נועם אלימלך.pdf" in n and "חסידות/נועם אלימלך [לבוב].txt" in n, "the old default keeps the book name: " + ", ".join(sorted(x for x in n if "נועם" in x)))
    check('# שם מקורי: "חסידות/נועם אלימלך.pdf","חסידות/נועם אלימלך [ירושלים].pdf"' in csv, "the original name is rebuilt from the old memory line")
    check('"חסידות/נועם אלימלך.pdf","חסידות/נועם אלימלך.pdf","ירושלים"' in csv, "the version keeps its label in the list")
    check("# גרסה:" not in csv, "old-style memory lines are replaced")
    undo_now(page)
    n = names(page)
    check("חסידות/נועם אלימלך [ירושלים].pdf" in n and "חסידות/נועם אלימלך.pdf" not in n and "גרסאות.csv" not in n, "undo returns the old file to its version name")
    no_errors(errors, "O")
    page.close()

    # ---------------- תרחיש טז: שמות הקבצים לא משתנים ----------------
    page, errors = open_page(browser, {"preselectFolder": True})
    merge_now(page)
    n = names(page)
    check("חסידות/נועם אלימלך.txt" in n, "book names are the default: " + ", ".join(sorted(x for x in n if "נועם" in x)))
    page.click("label.choice:has(#namingBrackets)")
    body = next_modal(page) or ""
    check("שמות הקבצים לא משתנים" in body, "keeping the names asks first")
    page.click("#modalOk")
    confirm_all(page)
    wait_done(page)
    n = names(page)
    check("חסידות/נועם אלימלך [לבוב].txt" in n and "חסידות/נועם אלימלך.txt" not in n and D + "שבת [צילום].pdf" in n, "brackets mode restores every file name: " + ", ".join(sorted(x for x in n if "נועם" in x or "שבת" in x)))
    check(page.evaluate("window.__mockStorage.settings.keepBrackets") is True, "brackets mode is saved")
    check('"keepBrackets":true' in csv_of(page), "brackets mode is in the backup line")
    check("ל-PDF לא יוצגו המפרשים" in group(page, "שבת").inner_text(), "the list warns that the PDF loses the commentaries")
    merge_now(page)
    check(names(page) == n, "merging again in brackets mode renames nothing")
    shot(page, "14-brackets-mode.png", True)
    group(page, "נועם אלימלך").locator("button.chip-btn", has_text="ירושלים").click()
    body = next_modal(page) or ""
    check("שמות הקבצים לא ישתנו" in body, "in brackets mode the switch dialog says no file is renamed")
    page.click("#modalOk")
    confirm_all(page)
    wait_done(page)
    csv = csv_of(page)
    check(names(page) == n, "switching the default in brackets mode renames nothing")
    check('"חסידות/נועם אלימלך [ירושלים].pdf","חסידות/נועם אלימלך [ירושלים].pdf","ירושלים"' in csv, "in brackets mode the chosen version is the main book in the list")
    check(marked(page, "נועם אלימלך") == "ירושלים", "the list marks the new default")
    no_errors(errors, "P")
    page.close()

    # ---------------- תרחיש יז: ביטול מחזיר שמות מורכבים בדיוק ----------------
    extra = {
        "ספרים/חובות הלבבות [קוק] חלק א.pdf": "%PDF", "ספרים/חובות הלבבות [פלדהיים] חלק א.pdf": "%PDF",
        "ספרים/תניא.txt": "x", "ספרים/תניא.pdf": "%PDF",
        "ספרים/כוזרי - [וילנא].pdf": "%PDF", "ספרים/כוזרי - [אבן שמואל].pdf": "%PDF",
    }
    page, errors = open_page(browser, {"preselectFolder": True, "extraFiles": extra})
    original = names(page)
    merge_now(page)
    n = names(page)
    check("ספרים/חובות הלבבות חלק א.pdf" in n, "default with text after the brackets gets a clean name")
    check("ספרים/תניא.txt" in n and "ספרים/תניא.pdf" in n and not any("גרסה אישית" in x for x in n), "two plain files of one book are not renamed")
    check(page.locator(".folder-badge").is_visible(), "merged folder is marked")
    check("ספרים/כוזרי.pdf" in n and "ספרים/כוזרי - [וילנא].pdf" in n, "alphabetical default when no publisher is in the order")
    group(page, "כוזרי").locator("button.chip-btn", has_text="וילנא").click()
    next_modal(page)
    page.click("#modalOk")
    confirm_all(page)
    wait_done(page)
    n = names(page)
    check("ספרים/כוזרי.pdf" in n and "ספרים/כוזרי - [אבן שמואל].pdf" in n, "switching restores the old default to its exact original name: " + ", ".join(sorted(x for x in n if "כוזרי" in x)))
    merge_now(page)
    check("ספרים/כוזרי.pdf" in names(page) and "ספרים/כוזרי - [אבן שמואל].pdf" in names(page), "the user's choice survives another merge")
    check('"ספרים/כוזרי.pdf","ספרים/כוזרי.pdf","וילנא"' in csv_of(page), "the chosen default is the main book in the list")
    undo_now(page)
    check(names(page) == original, "undo returns every name exactly: " + ", ".join(sorted(names(page) ^ original)))
    check("המיזוג בוטל" in page.inner_text("#result"), "undo reports success")
    check(not page.locator(".folder-badge").is_visible(), "merged mark removed after undo")
    no_errors(errors, "Q")
    page.close()

    # ---------------- תרחיש יח: תיקון מצב שהשאיר ביטול של גרסה קודמת ----------------
    leftover = ('\ufeff# merge-books:auto\r\n# גרסה: "ספרים/כוזרי.pdf","וילנא"\r\n' + HEADER + '\r\n')
    extra = {"גרסאות.csv": leftover, "ספרים/כוזרי.pdf": "%PDF", "ספרים/כוזרי [אבן שמואל].pdf": "%PDF",
             "ספרים/תניא.txt": "x", "ספרים/תניא [גרסה אישית].pdf": "%PDF"}
    page, errors = open_page(browser, {"preselectFolder": True, "extraFiles": extra})
    check(page.locator("#undoBtn").is_visible(), "undo is offered when an old version left renamed files")
    page.click("#scanBtn")
    wait_done(page)
    check("שהתוסף נתן במיזוג קודם" in page.inner_text("#preview"), "the check explains that old renamed files can be restored")
    undo_now(page)
    n = names(page)
    check("ספרים/כוזרי [וילנא].pdf" in n and "ספרים/כוזרי.pdf" not in n, "a file left without its version name gets it back")
    check("ספרים/תניא.pdf" in n and "ספרים/תניא [גרסה אישית].pdf" not in n, "a file renamed to [גרסה אישית] gets its plain name back")
    check("גרסאות.csv" not in n, "the old plugin file is removed")
    no_errors(errors, "R")
    page.close()

    # ---------------- תרחיש יח-2: קובץ ריק של גרסה ישנה, בלי זיכרון — "בדוק" מגלה את הקבצים ----------------
    emptied = ('\ufeff# merge-books:auto\r\n' + HEADER + '\r\n')
    extra = {"גרסאות.csv": emptied, "ספרים/תניא.txt": "x", "ספרים/תניא [גרסה אישית].pdf": "%PDF"}
    page, errors = open_page(browser, {"preselectFolder": True, "extraFiles": extra})
    page.click("#scanBtn")
    wait_done(page)
    check(page.locator("#undoBtn").is_visible(), "after a check, undo is offered for files an old version renamed")
    undo_now(page)
    n = names(page)
    check("ספרים/תניא.pdf" in n and "ספרים/תניא [גרסה אישית].pdf" not in n and "גרסאות.csv" not in n, "old [גרסה אישית] name repaired and the old file removed")
    no_errors(errors, "R2")
    page.close()

    # ---------------- תרחיש יט: ביטול חלקי כשקובץ פתוח, והשלמה אחר כך ----------------
    page, errors = open_page(browser, {"preselectFolder": True})
    original = names(page)
    merge_now(page)
    page.evaluate("window.__mockConfig.lockedFile = 'חסידות/נועם אלימלך.txt'")
    undo_now(page)
    result = page.inner_text("#result")
    check("ביטול המיזוג לא הושלם" in result and "סגור אותו ונסה שוב" in result, "partial undo is explained")
    csv = csv_of(page)
    check(csv is not None and '# שם מקורי: "חסידות/נועם אלימלך.txt"' in csv and '"שבת"' not in csv, "after a partial undo the list is empty but the journal is kept")
    check(page.locator("#undoBtn").is_visible(), "undo stays available to finish")
    page.evaluate("window.__mockConfig.lockedFile = null")
    undo_now(page)
    check(names(page) == original, "second undo finishes the job")
    no_errors(errors, "S")
    page.close()

    # ---------------- תרחיש כ: אוצריא בלי מחיקת קבצים ----------------
    page, errors = open_page(browser, {"preselectFolder": True, "noDelete": True})
    original = names(page)
    merge_now(page)
    undo_now(page)
    csv = csv_of(page)
    rows = [l for l in (csv or "").replace("\ufeff", "").split("\r\n") if l and not l.startswith("#")]
    check(names(page) - {"גרסאות.csv"} == original and csv is not None and len(rows) == 1, "without delete the plugin file is emptied instead")
    check(hidden(page) == set(), "everything is visible again")
    check(not page.locator("#undoBtn").is_visible(), "an emptied file does not count as a merge")
    no_errors(errors, "T")
    page.close()

    # ---------------- תרחיש כא: בחירה לפני מיזוג רק משנה את התצוגה; דיאלוג ההחלפה מדויק ----------------
    extra = {"ספרים/כוזרי - [וילנא].pdf": "%PDF", "ספרים/כוזרי - [אבן שמואל].pdf": "%PDF",
             "ספרים/תניא.txt": "x", "ספרים/תניא.pdf": "%PDF"}
    page, errors = open_page(browser, {"preselectFolder": True, "extraFiles": extra})
    original = names(page)
    page.click("#scanBtn")
    wait_done(page)
    check(marked(page, "כוזרי") == "אבן שמואל", "alphabetical default in the preview: %r" % marked(page, "כוזרי"))
    group(page, "כוזרי").locator("button.chip-btn", has_text="וילנא").click()
    wait_done(page)
    check(page.locator("#modal").is_hidden(), "no dialog when choosing before a merge")
    check(marked(page, "כוזרי") == "וילנא", "the preview shows the new default at once: %r" % marked(page, "כוזרי"))
    check(names(page) == original, "choosing before a merge renames nothing")
    page.click("label.choice:has(#namingBrackets)")
    wait_done(page)
    check(page.locator("#modal").is_hidden() and names(page) == original, "changing the naming before a merge asks nothing and renames nothing")
    check(page.evaluate("window.__mockStorage.settings.keepBrackets") is True, "the naming choice is saved")
    check("וילנא" in group(page, "כוזרי").locator(".group-title").inner_text(), "with brackets the title is the default file's name")
    page.click("label.choice:has(#namingClean)")
    wait_done(page)
    merge_now(page)
    n = names(page)
    check("ספרים/כוזרי.pdf" in n and "ספרים/כוזרי - [אבן שמואל].pdf" in n, "the merge applies the choice made in the preview: " + ", ".join(sorted(x for x in n if "כוזרי" in x)))
    group(page, "כוזרי").locator("button.chip-btn", has_text="אבן שמואל").click()
    body = next_modal(page) or ""
    check("כוזרי.pdf" in body and "יחזור לשם המקורי שלו" in body and "כוזרי - [וילנא].pdf" in body, "the switch dialog names both renames exactly: " + body.replace("\n", " | "))
    page.click("#modalCancel")
    wait_done(page)
    check(names(page) == n, "cancel changes nothing")
    other = group(page, "תניא").locator("button.chip-btn").first
    label = other.inner_text().strip()
    other.click()
    body = next_modal(page) or ""
    check("שמות הקבצים לא ישתנו" in body, "switching between two plain files says no name changes")
    page.click("#modalOk")
    confirm_all(page)
    wait_done(page)
    check(names(page) == n, "switching between two plain files renames nothing")
    want = "ספרים/תניא.pdf" if "PDF" in label else "ספרים/תניא.txt"
    check(('"%s","%s",' % (want, want)) in csv_of(page), "the chosen plain file is the main book in the list (%s)" % want)
    undo_now(page)
    check(names(page) == original, "undo after preview choices returns every name: " + ", ".join(sorted(names(page) ^ original)))
    no_errors(errors, "U")
    page.close()

    # ---------------- תרחיש כב: אוצריא נסגרה באמצע המיזוג — הביטול מחזיר גם את מה שכבר שונה ----------------
    extra = {"ספרים/א [1].pdf": "%PDF", "ספרים/א [2].pdf": "%PDF", "ספרים/ב [1].pdf": "%PDF", "ספרים/ב [2].pdf": "%PDF",
             "ספרים/ג [1].pdf": "%PDF", "ספרים/ג [2].pdf": "%PDF"}
    page, errors = open_page(browser, {"preselectFolder": True, "extraFiles": extra, "hangAfterMoves": 3})
    original = names(page)
    page.click("#mergeBtn")
    next_modal(page)
    page.click("#modalOk")
    next_modal(page)
    page.click("#modalOk")
    page.wait_for_function("window.__mockHung === true")
    page.wait_for_timeout(200)
    files = page.evaluate("Object.assign({}, window.__mockFolders.f1.files)")
    storage = page.evaluate("JSON.parse(JSON.stringify(window.__mockStorage))")
    check(len(set(files) ^ original) >= 4, "three files were renamed before the crash")
    page.close()
    page, errors = open_page(browser, {"files": files, "storage": storage})
    page.wait_for_selector("#undoBtn:not([hidden])")
    check(page.locator("#undoBtn").is_visible(), "after a crash the merge can be undone")
    undo_now(page)
    now = names(page)
    check(now == original, "undo after a crash returns every renamed file: " + ", ".join(sorted(now ^ original)))
    check(not page.evaluate("Object.keys((window.__mockStorage.pending || {}).f1 || {}).length"), "the early record is cleared after undo")
    no_errors(errors, "V")
    page.close()

    # ---------------- תרחיש כג: כמה מהדורות PDF של ספר של אוצריא — שמות תאומים ----------------
    page, errors = open_page(browser, {"preselectFolder": True, "extraFiles": {D + "שבת [קוק].pdf": "%PDF"}})
    original = names(page)
    seen = []
    merge_now(page, seen)
    check(any("רווח אחד או יותר לפני הסיומת" in t for t in seen), "the rename dialog explains the twin names")
    check(any("2 קבצי PDF יקבלו את שם הספר" in t for t in seen), "the rename dialog counts both PDFs")
    n = names(page)
    check(D + "שבת.pdf" in n and D + "שבת .pdf" in n and D + "שבת [וילנא].txt" in n, "both PDFs get the book name; the texts keep theirs")
    h = hidden(page)
    check(D + "שבת.pdf" in h and D + "שבת .pdf" in h, "both PDFs are versions of the Otzaria book")
    check(companion(page, D + "שבת.pdf") == companion(page, D + "שבת .pdf") == "תלמוד בבלי/סדר מועד", "both PDFs get the commentaries")
    csv = csv_of(page)
    check('"שבת","' + D + 'שבת.pdf","קוק"' in csv and '"שבת","' + D + 'שבת .pdf","צילום"' in csv, "each file keeps its edition label in the list")
    check(marked(page, "שבת") == "קוק", "the first edition by the publisher order is marked")
    tip = group(page, "שבת").locator(".chip", has_text="צילום").get_attribute("title") or ""
    check("רווח אחד לפני הסיומת" in tip, "the tooltip tells which file is which: %r" % tip)
    shot(page, "15-twins.png", True)
    group(page, "שבת").locator("button.chip-btn", has_text="צילום").click()
    body = next_modal(page) or ""
    check("שמות הקבצים לא ישתנו" in body, "choosing another first edition renames nothing")
    page.click("#modalOk")
    confirm_all(page)
    wait_done(page)
    check(names(page) == n, "no file was renamed")
    rows = [l for l in csv_of(page).split("\r\n") if l.startswith('"שבת"')]
    check(rows and rows[0].startswith('"שבת","' + D + 'שבת .pdf","צילום","","4"'), "the chosen edition is first: " + (rows[0] if rows else ""))
    # שם הספר רק לגרסה הראשונה: הקובץ עם הרווח חוזר לשמו, והראשון (צילום) מקבל את השם המדויק.
    page.click("label.choice:has(#namingFirst)")
    body = next_modal(page) or ""
    check("שם הספר רק לגרסה הראשונה" in body, "the first-only naming asks first")
    page.click("#modalOk")
    confirm_all(page)
    wait_done(page)
    n = names(page)
    check(D + "שבת.pdf" in n and D + "שבת [קוק].pdf" in n and D + "שבת .pdf" not in n, "only the first PDF keeps the book name: " + ", ".join(sorted(x for x in n if "שבת" in x)))
    check('"שבת","' + D + 'שבת.pdf","צילום"' in csv_of(page), "the first edition holds the exact name")
    check("ה-PDF הראשון מקבל את שם הספר" in group(page, "שבת").inner_text(), "the list explains the first-only naming")
    check(page.evaluate("window.__mockStorage.settings.naming") == "first", "the naming choice is saved")
    shot(page, "15b-first-only.png", True)
    group(page, "שבת").locator("button.chip-btn", has_text="קוק").click()
    body = next_modal(page) or ""
    check("יחזור לשם המקורי שלו" in body and "שבת.pdf" in body, "in first-only mode, choosing another edition swaps the names: " + body.replace("\n", " | "))
    page.click("#modalOk")
    confirm_all(page)
    wait_done(page)
    n = names(page)
    check(D + "שבת.pdf" in n and D + "שבת [צילום].pdf" in n, "the new first edition gets the name, the old one its own")
    undo_now(page)
    check(names(page) == original, "undo returns both PDFs to their names: " + ", ".join(sorted(names(page) ^ original)))
    no_errors(errors, "W")
    page.close()

    # ---------------- תרחיש כד: מהדורה שמחולקת לכמה קובצי PDF ----------------
    extra = {"תנך/תורה/שמות חלק א [דעת מקרא].pdf": "%PDF", "תנך/תורה/שמות ח״ב [דעת מקרא].pdf": "%PDF",
             "תנך/תורה/שמות [קוק].pdf": "%PDF"}
    page, errors = open_page(browser, {"preselectFolder": True, "extraFiles": extra,
                                       "extraOfficial": [{"title": "שמות", "type": "text", "cat": "תנך/תורה"}]})
    original = names(page)
    page.click("#scanBtn")
    wait_done(page)
    chips = [c.strip() for c in group(page, "שמות").locator(".chip").all_inner_texts()]
    check(chips == ["קוק", "דעת מקרא, חלק א", "דעת מקרא, חלק ב"], "each part is a version, after the complete edition: %r" % chips)
    check("כל חלק של מהדורה מחולקת נכנס כגרסה נפרדת" in group(page, "שמות").inner_text(), "the list explains the parts")
    shot(page, "16-parts.png", True)
    merge_now(page)
    n = names(page)
    check({"תנך/תורה/שמות.pdf", "תנך/תורה/שמות .pdf", "תנך/תורה/שמות  .pdf"} <= n, "all three files get the book name")
    check({"תנך/תורה/שמות.pdf", "תנך/תורה/שמות .pdf", "תנך/תורה/שמות  .pdf"} <= hidden(page), "all three are versions of the Otzaria book")
    check(all(companion(page, x) == "תנך/תורה" for x in ["תנך/תורה/שמות.pdf", "תנך/תורה/שמות .pdf", "תנך/תורה/שמות  .pdf"]), "every part gets the commentaries")
    csv = csv_of(page)
    check('"דעת מקרא, חלק א"' in csv and '"דעת מקרא, חלק ב"' in csv, "the parts are named in the versions list")
    undo_now(page)
    check(names(page) == original, "undo returns every part to its name: " + ", ".join(sorted(names(page) ^ original)))
    no_errors(errors, "X")
    page.close()

    # ---------------- תרחיש כה: התקנה מחדש — הזיכרון וההגדרות חוזרים מקובץ הגרסאות ----------------
    page, errors = open_page(browser, {"preselectFolder": True})
    original = names(page)
    page.fill("#orderInput", "עוז והדר\nוילנא")
    page.click("#orderSaveBtn")
    page.wait_for_function("document.getElementById('orderNote').textContent.indexOf('הסדר נשמר') === 0")
    merge_now(page)
    group(page, "נועם אלימלך").locator("button.chip-btn", has_text="ירושלים").click()
    next_modal(page)
    page.click("#modalOk")
    confirm_all(page)
    wait_done(page)
    merged = names(page)
    files = page.evaluate("Object.assign({}, window.__mockFolders.f1.files)")
    page.close()
    # התוסף נמחק בלי "החזר הכול" והותקן מחדש: האחסון ריק, הקבצים נשארו כמו שהם.
    page, errors = open_page(browser, {"files": files, "firstRun": True, "rootFilesAsk": True})
    body = next_modal(page) or ""
    check("ברוכים הבאים" in body and "המיזוג הקודם" in body, "the welcome says a previous merge will be recovered")
    page.click("#modalOk")
    page.wait_for_function("document.getElementById('preview').textContent.indexOf('ספרים') >= 0")
    wait_done(page)
    text = page.text_content("#preview")
    check("שוחזר מקובץ הגרסאות" in text and "3 קבצים" in text, "the preview says the memory was recovered")
    check(marked(page, "נועם אלימלך") == "ירושלים", "the chosen default is recovered: %r" % marked(page, "נועם אלימלך"))
    check(page.input_value("#orderInput").startswith("עוז והדר"), "the publisher order is recovered")
    check(page.locator("#undoBtn").is_visible(), "undo is available right after the reinstall")
    shot(page, "17-recovered.png", True)
    merge_now(page)
    check(names(page) == merged, "merging again after the reinstall renames nothing")
    undo_now(page)
    check(names(page) == original, "after a reinstall undo still returns every name: " + ", ".join(sorted(names(page) ^ original)))
    no_errors(errors, "Y")
    page.close()

    # ---------------- תרחיש כו: הכנה להסרת התוסף ----------------
    page, errors = open_page(browser, {"preselectFolder": True})
    original = names(page)
    check("אין כרגע מיזוג פעיל" in page.inner_text("#uninstallNote"), "the uninstall card says there is nothing to do")
    page.click("#uninstallBtn")
    wait_done(page)
    result = page.inner_text("#result")
    check("אפשר למחוק את התוסף" in result and "מחק תוסף" in result, "without a merge the plugin can be deleted at once")
    merge_now(page)
    page.click("#uninstallBtn")
    body = next_modal(page) or ""
    check("הכנה להסרת התוסף" in body, "uninstall preparation asks first")
    shot(page, "18-uninstall.png")
    page.click("#modalOk")
    confirm_all(page)
    wait_done(page)
    result = page.inner_text("#result")
    check("הכול חזר למקומו" in result and "עכשיו אפשר למחוק את התוסף" in result, "uninstall preparation reports success")
    check(names(page) == original and hidden(page) == set(), "every name is back and nothing is hidden")
    check("אין כרגע מיזוג פעיל" in page.inner_text("#uninstallNote"), "the card says the plugin can be deleted")
    shot(page, "19-uninstall-done.png", True)
    no_errors(errors, "Z")
    page.close()

    # ---------------- תרחיש כז: תת-תיקייה שמוזגה בעבר בנפרד — השמות המקוריים שלה לא הולכים לאיבוד ----------------
    nested = ('\ufeff# merge-books:auto\r\n# שם מקורי: "נועם אלימלך.txt","נועם אלימלך [לבוב].txt"\r\n' + HEADER + '\r\n'
              '"נועם אלימלך.txt","נועם אלימלך.txt","לבוב","","2","",""\r\n'
              '"נועם אלימלך.txt","נועם אלימלך [ירושלים].pdf","ירושלים","","1","",""\r\n')
    page, errors = open_page(browser, {"preselectFolder": True, "extraFiles": {"חסידות/גרסאות.csv": nested, "חסידות/נועם אלימלך.txt": "x"}})
    page.evaluate("delete window.__mockFolders.f1.files['חסידות/נועם אלימלך [לבוב].txt']")
    original = names(page) - {"חסידות/נועם אלימלך.txt", "חסידות/גרסאות.csv"} | {"חסידות/נועם אלימלך [לבוב].txt"}
    page.click("#scanBtn")
    wait_done(page)
    text = page.text_content("#preview")
    check("השמות המקוריים של קובץ אחד שרשומים בו לא הולכים לאיבוד" in text, "the subfolder's plugin list is explained")
    check(marked(page, "נועם אלימלך") == "לבוב", "the renamed file is known by its version name: %r" % marked(page, "נועם אלימלך"))
    merge_now(page)
    csv = csv_of(page) or ""
    check('# שם מקורי: "חסידות/נועם אלימלך.txt","חסידות/נועם אלימלך [לבוב].txt"' in csv, "the subfolder's original names move to the root list")
    check(csv_of(page, "חסידות/גרסאות.csv") is None, "the subfolder's old list is removed after its names moved")
    check("חסידות/נועם אלימלך [ירושלים].pdf" in hidden(page), "the books still merge")
    undo_now(page)
    check(names(page) == original, "undo returns the subfolder's renamed file too: " + ", ".join(sorted(names(page) ^ original)))
    no_errors(errors, "AA")
    page.close()

    # ---------------- תרחיש כח: תיקייה הוסרה מהרשימה כשהיה בה מיזוג — תזכורת לפני הסרת התוסף ----------------
    page, errors = open_page(browser, {"preselectFolder": True})
    original = names(page)
    merge_now(page)
    page.click(".folder-item .icon-btn")
    body = next_modal(page) or ""
    check("המיזוג שכבר נעשה בתיקייה הזו יישאר בתוקף" in body, "removing a merged folder warns first")
    page.click("#modalOk")
    wait_done(page)
    note = page.inner_text("#uninstallNote")
    check("שהוסרה מהרשימה" in note and "הספרים שלי" in note, "the uninstall card remembers the removed folder: " + note)
    page.click("#uninstallBtn")
    wait_done(page)
    result = page.inner_text("#result")
    check("יש עוד מיזוג בתיקייה שהוסרה מהרשימה" in result and "הוסף תיקייה" in result, "uninstall preparation explains how to finish: " + result.replace("\n", " | "))
    page.click("#addFolderBtn")
    page.wait_for_selector(".folder-item")
    wait_done(page)
    check("יש מיזוג פעיל" in page.inner_text("#uninstallNote"), "after adding it back the merge is found")
    page.click("#uninstallBtn")
    next_modal(page)
    page.click("#modalOk")
    confirm_all(page)
    wait_done(page)
    result = page.inner_text("#result")
    check("הכול חזר למקומו" in result and "עכשיו אפשר למחוק את התוסף" in result, "then everything returns: " + result.replace("\n", " | "))
    check(names(page) == original, "every name is back")
    check(page.evaluate("Object.keys(window.__mockStorage.detached || {}).length") == 0, "the reminder is cleared")
    no_errors(errors, "AB")
    page.close()

    # ---------------- תרחיש כט: קובץ שיושב ישר בתיקייה הראשית — נשאל פעם אחת, ואז אוטומטי ----------------
    page, errors = open_page(browser, {"preselectFolder": True, "rootFilesAsk": True,
                                       "extraFiles": {"otzaria-file-list.txt": "תלמוד בבלי/שבת.pdf\t123\n"}})
    original = names(page)
    check("ספרים אישיים" in page.evaluate("window.__mockHome()"), "before: the root files make a separate home-page folder")
    page.click("#scanBtn")
    wait_done(page)
    text = page.text_content("#preview")
    check("להסתיר מאוצריא" in text and "otzaria-file-list" in text, "the check explains the separate folder and the automatic option")
    page.click("#mergeBtn")
    body = next_modal(page) or ""
    check("קבצים בתיקייה הראשית" in body and "otzaria-file-list.txt" in body and "מבוא [א].txt" in body, "merge asks once about the files at the root: " + body.replace("\n", " | ")[:300])
    check(".otzaria-file-list.txt" in body or ".מבוא [א].txt" in body, "the question shows the hidden name")
    shot(page, "20-root-files-ask.png")
    page.click("#modalOk")
    seen = []
    confirm_all(page, seen)
    wait_done(page)
    check(any("יוסתרו מאוצריא" in t for t in seen), "the rename dialog counts the hidden files")
    n = names(page)
    check({".otzaria-file-list.txt", ".מבוא [א].txt", ".מבוא [ב].txt"} <= n and "otzaria-file-list.txt" not in n, "the root files got a dot in front: " + ", ".join(sorted(x for x in n if "/" not in x)))
    check("ספרים אישיים" not in page.evaluate("window.__mockHome()"), "the separate home-page folder is gone")
    check(page.evaluate("window.__mockStorage.settings.rootFiles") == "hide", "the answer is remembered")
    check(page.locator("#rootFilesHide").is_checked(), "the settings card shows the choice")
    csv = csv_of(page) or ""
    check('# שם מקורי: ".otzaria-file-list.txt","otzaria-file-list.txt"' in csv, "the original name is in the list")
    check('"rootFiles":"hide"' in csv, "the choice is in the backup line")
    check("המיזוג הושלם" in page.inner_text("#result"), "the merge succeeds")
    shot(page, "21-root-files-hidden.png", True)
    # קובץ חדש בתיקייה הראשית: במיזוג הבא הוא מוסתר לבד, בלי שאלות.
    page.evaluate("window.__mockFolders.f1.files['רשימה חדשה.txt'] = 'x'")
    page.click("#mergeBtn")
    check(next_modal(page) is None, "a new root file is hidden without any question")
    wait_done(page)
    n = names(page)
    check(".רשימה חדשה.txt" in n and "רשימה חדשה.txt" not in n, "the new root file is hidden automatically")
    check("ספרים אישיים" not in page.evaluate("window.__mockHome()"), "the home page stays clean")
    # ביטול הסימון: הקבצים חוזרים.
    page.click("label.choice:has(#rootFilesHide)")
    body = next_modal(page) or ""
    check("החזרת הקבצים מהתיקייה הראשית" in body, "unchecking asks first")
    page.click("#modalOk")
    confirm_all(page)
    wait_done(page)
    n = names(page)
    check("otzaria-file-list.txt" in n and "רשימה חדשה.txt" in n and not any(x.startswith(".") for x in n), "unchecking returns every hidden file")
    check("ספרים אישיים" in page.evaluate("window.__mockHome()"), "and the folder is back")
    page.click("label.choice:has(#rootFilesHide)")
    next_modal(page)
    page.click("#modalOk")
    confirm_all(page)
    wait_done(page)
    check(".otzaria-file-list.txt" in names(page), "checking again hides them again")
    # מחיקה של קובץ מוסתר בידי המשתמש לא מפריעה לביטול.
    page.evaluate("delete window.__mockFolders.f1.files['.רשימה חדשה.txt']")
    undo_now(page)
    n = names(page)
    expected = (original | {"רשימה חדשה.txt"}) - {"רשימה חדשה.txt"}
    check(n == expected, "undo returns every hidden file and every renamed file: " + ", ".join(sorted(n ^ expected)))
    check("ביטול המיזוג לא הושלם" not in page.inner_text("#result"), "a hidden file the user deleted is not reported as a failure")
    no_errors(errors, "AC")
    page.close()

    # ---------------- תרחיש ל: המשתמש בוחר להשאיר את הקבצים ----------------
    page, errors = open_page(browser, {"preselectFolder": True, "rootFilesAsk": True,
                                       "extraFiles": {"otzaria-file-list.txt": "x"}})
    page.click("#mergeBtn")
    body = next_modal(page) or ""
    check("קבצים בתיקייה הראשית" in body, "the question appears")
    page.click("#modalCancel")
    confirm_all(page)
    wait_done(page)
    n = names(page)
    check("otzaria-file-list.txt" in n and "מבוא.txt" in n, "keeping the files: the merge goes on, the root files stay")
    check(page.evaluate("window.__mockStorage.settings.rootFiles") == "show", "the answer is remembered")
    page.click("#mergeBtn")
    check(next_modal(page) is None, "the question is not asked again")
    wait_done(page)
    no_errors(errors, "AD")
    page.close()

    browser.close()

print()
print("FAILURES:" if failures else "ALL UI CHECKS PASSED", *failures, sep="\n  ")
sys.exit(1 if failures else 0)
