"""עדכון מ-1.2.0 ל-1.3.0: מיזוג בגרסה הישנה, ואז הגרסה החדשה על אותם קבצים ואותו אחסון."""
import json
import os
import pathlib
import sys

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
# התיקייה של גרסה 1.2.0 (פרוסה), למשל: OLD_PLUGIN_DIR=/path/to/plugin-1.2.0 python3 harness/run_upgrade_test.py
OLD = pathlib.Path(os.environ.get("OLD_PLUGIN_DIR", "/home/claude/work/plugin-1.2.0-backup"))
MOCK = (ROOT / "harness" / "mock-host.js").read_text(encoding="utf-8")
D = "תלמוד בבלי/סדר מועד/"
failures = []


def check(cond, label):
    print(("PASS " if cond else "FAIL ") + label)
    if not cond:
        failures.append(label)


def open_page(browser, plugin_dir, config):
    page = browser.new_page(viewport={"width": 900, "height": 900})
    errors = []
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script("window.__mockConfig = " + json.dumps(config, ensure_ascii=False) + ";")
    page.add_init_script(MOCK)
    page.goto((plugin_dir / "index.html").as_uri())
    page.wait_for_function("document.body.classList.contains('is-ready')")
    return page, errors


IDLE = "document.getElementById('status').hidden && !document.getElementById('addFolderBtn').disabled"


def confirm_all(page):
    while True:
        page.wait_for_function("!document.getElementById('modal').hidden || (" + IDLE + ")", timeout=120000)
        if page.locator("#modal").is_hidden():
            return
        page.click("#modalOk")


def act(page, selector):
    page.click(selector)
    confirm_all(page)
    page.wait_for_function("document.getElementById('modal').hidden && " + IDLE, timeout=120000)


def names(page):
    return set(page.evaluate("Object.keys(window.__mockFolders.f1.files)"))


def group(page, title):
    return page.locator(".group", has=page.locator(".group-title", has_text=title))


extra = {
    D + "שבת [קוק].pdf": "%PDF",
    "ספרים/כוזרי [וילנא].pdf": "%PDF", "ספרים/כוזרי [אבן שמואל].pdf": "%PDF",
    "ספרים/תניא.txt": "x", "ספרים/תניא.pdf": "%PDF",
}

with sync_playwright() as p:
    chrome = pathlib.Path("/usr/bin/google-chrome")
    browser = p.chromium.launch(executable_path=str(chrome), args=["--no-sandbox"]) if chrome.exists() else p.chromium.launch(args=["--no-sandbox"])

    # 1.2.0: מיזוג, ובחירה של ברירת מחדל אחרת בשני ספרים.
    page, errors = open_page(browser, OLD, {"preselectFolder": True, "extraFiles": extra})
    original = names(page)
    act(page, "#mergeBtn")
    group(page, "כוזרי").locator("button.chip-btn", has_text="וילנא").click()
    confirm_all(page)
    page.wait_for_function("document.getElementById('modal').hidden && " + IDLE, timeout=120000)
    group(page, "נועם אלימלך").locator("button.chip-btn", has_text="ירושלים").click()
    confirm_all(page)
    page.wait_for_function("document.getElementById('modal').hidden && " + IDLE, timeout=120000)
    old_names = names(page)
    files = page.evaluate("Object.assign({}, window.__mockFolders.f1.files)")
    storage = page.evaluate("JSON.parse(JSON.stringify(window.__mockStorage))")
    print("1.2.0 names:", sorted(old_names - original))
    print("1.2.0 storage keys:", sorted(storage))
    check(not errors, "1.2.0 ran without errors: " + "; ".join(errors))
    page.close()

    # 1.3.0 על אותם קבצים ואותו אחסון (עדכון של התוסף).
    page, errors = open_page(browser, ROOT / "plugin", {"files": files, "storage": storage})
    check(page.locator("#undoBtn").is_visible(), "1.3.0 sees the 1.2.0 merge")
    act(page, "#scanBtn")
    marked = lambda t: group(page, t).locator(".chip-main").inner_text().strip()
    check(marked("כוזרי") == "וילנא", "the 1.2.0 choice for כוזרי is kept: %r" % marked("כוזרי"))
    check(marked("נועם אלימלך") == "ירושלים", "the 1.2.0 choice for נועם אלימלך is kept: %r" % marked("נועם אלימלך"))
    act(page, "#mergeBtn")
    n = names(page)
    print("1.3.0 names:", sorted(n - original))
    check("ספרים/כוזרי.pdf" in n and "ספרים/כוזרי [אבן שמואל].pdf" in n, "the chosen default keeps the book name")
    check("חסידות/נועם אלימלך.pdf" in n and "חסידות/נועם אלימלך [לבוב].txt" in n, "the other chosen default keeps the book name")
    check(D + "שבת.pdf" in n and D + "שבת .pdf" in n, "now every PDF of שבת gets the book name")
    check("ספרים/תניא.txt" in n and "ספרים/תניא.pdf" in n, "plain files stay as they were")
    check("המיזוג הושלם" in page.inner_text("#result"), "the merge succeeds")
    csv = page.evaluate("window.__mockFolders.f1.files['גרסאות.csv']")
    check("# גרסה:" not in csv and "# הגדרות התוסף:" in csv, "the list is in the new format")
    act(page, "#undoBtn")
    now = names(page)
    check(now == original, "undo after the update returns the names from before 1.2.0: " + ", ".join(sorted(now ^ original)))
    check(not errors, "1.3.0 ran without errors: " + "; ".join(errors))
    page.close()
    browser.close()

print()
print("FAILURES:" if failures else "ALL UPGRADE CHECKS PASSED", *failures, sep="\n  ")
sys.exit(1 if failures else 0)
