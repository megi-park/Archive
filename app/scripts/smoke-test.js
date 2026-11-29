// Automated check: run with `npm test` (uses a temporary data folder, never your real data).
const { app } = require("electron");
const fs = require("fs");
const os = require("os");
const path = require("path");

const base = fs.mkdtempSync(path.join(os.tmpdir(), "archive-test-"));
process.env.ARCHIVE_TEST = "1";
process.env.ARCHIVE_USER_DATA = path.join(base, "userdata");
process.env.ARCHIVE_DATA_DIR = path.join(base, "data");
const dataFile = path.join(process.env.ARCHIVE_DATA_DIR, "workspace.json");
const readData = () => JSON.parse(fs.readFileSync(dataFile, "utf8"));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const results = [];
function check(name, ok, detail = "") {
  results.push((ok ? "PASS " : "FAIL ") + name + (detail ? " — " + detail : ""));
}

require("../main.js");

let started = false;
app.on("browser-window-created", (_event, win) => {
  // Only the main window runs the checks (sticky memo windows open later).
  if (started) return;
  started = true;
  win.webContents.once("did-finish-load", () => run(win).catch(error => {
    results.push("FAIL exception — " + error.stack);
  }).finally(() => {
    console.log("\n" + results.join("\n"));
    const failed = results.some(line => line.startsWith("FAIL"));
    app.exit(failed ? 1 : 0);
  }));
});

async function loaded(win) {
  await new Promise(resolve => win.webContents.once("did-finish-load", resolve));
  await wait(1200);
}
const js = (win, code) => win.webContents.executeJavaScript(code, true);
const key = (win, keyCode) => {
  win.webContents.sendInputEvent({ type: "keyDown", keyCode, modifiers: ["control"] });
  win.webContents.sendInputEvent({ type: "keyUp", keyCode, modifiers: ["control"] });
};

async function run(win) {
  await wait(1500);
  check("first run creates workspace.json", fs.existsSync(dataFile));
  const first = readData();
  check("data version is 1", first.version === 1, "version=" + first.version);
  const counts = ["items", "notes", "lotNotes", "projects", "links", "flows"].map(k => k + "=" + (first[k] || []).length).join(", ");
  check("new workspace has no sample data",
    ["items", "notes", "lotNotes", "projects", "links", "flows"].every(k => (first[k] || []).length === 0), counts);
  const label = await js(win, `document.querySelector(".ar-sample").textContent`);
  check("sidebar shows file storage", label.includes("파일 저장"), label);

  // Add an item through the real form.
  await js(win, `(() => {
    const r = document.querySelector("#archive-review");
    r.querySelector('[data-action="new-item"]').click();
    const f = r.querySelector('[data-bind="item-form"]');
    f.elements.title.value = "스모크 테스트 일정";
    f.elements.owner.value = "테스터";
    f.requestSubmit();
  })()`);
  await wait(800);
  const saved = readData().items.find(item => item.title === "스모크 테스트 일정");
  check("new item saved to file", Boolean(saved));
  check("owner saved", saved?.owner === "테스터");

  // A first flow with two steps can be created from an empty workspace.
  await js(win, `(() => {
    const r = document.querySelector("#archive-review");
    r.querySelector('[data-page="projects"]').click();
    r.querySelector('[data-action="new-item"]').click();
    const pf = r.querySelector('[data-bind="project-form"]'); pf.elements.name.value = "테스트 프로젝트"; pf.requestSubmit();
    r.querySelector('[data-action="new-item"]').click();
    const ff = r.querySelector('[data-bind="flow-form"]'); ff.elements.title.value = "첫 계획"; ff.requestSubmit();
    r.querySelector('[data-action="new-root-step"]').click();
    const sf = r.querySelector('[data-bind="step-form"]'); sf.elements.title.value = "1단계"; sf.requestSubmit();
    r.querySelector('[data-action="new-after-step"]').click(); sf.elements.title.value = "2단계"; sf.requestSubmit();
  })()`);
  await wait(800);
  const steps = readData().flows?.[0]?.steps.map(step => step.title).join(",");
  check("flow and steps saved", steps === "1단계,2단계", steps);
  check("project saved with plan", readData().flows?.[0]?.project === "테스트 프로젝트" && readData().projects.includes("테스트 프로젝트"));

  // Undo removes the last step from the file; redo brings it back.
  win.webContents.focus();
  await js(win, `document.activeElement && document.activeElement.blur && document.activeElement.blur()`);
  key(win, "Z");
  await wait(800);
  check("Ctrl+Z undo is saved", readData().flows[0].steps.length === 1);
  key(win, "Y");
  await wait(800);
  check("Ctrl+Y redo is saved", readData().flows[0].steps.length === 2);

  // Reload: data must come back from the file.
  win.webContents.reload();
  await loaded(win);
  check("data persists after reload", readData().items.some(item => item.title === "스모크 테스트 일정"));
  const backupLine = await js(win, `document.querySelector('[data-bind="backup-info"]').textContent`);
  check("sidebar shows last backup", backupLine.startsWith("마지막 백업 20"), backupLine);

  // Sticky quick memo window → saved into 빠른 메모 in the data file.
  const sticky = global.__archiveTest.openSticky();
  await new Promise(resolve => sticky.webContents.once("did-finish-load", resolve));
  await sticky.webContents.executeJavaScript(`(() => {
    document.getElementById("title").value = "스티커 제목";
    document.getElementById("body").value = "스티커 내용";
    document.getElementById("save").click();
  })()`);
  await wait(900);
  const memos = readData().quickMemos || [];
  check("sticky memo saved to 빠른 메모", memos.some(memo => memo.title === "스티커 제목" && memo.body === "스티커 내용"), memos.length + "개");
  check("sticky window closes after save", sticky.isDestroyed());

  // Shortcut commands reach the page.
  global.__archiveTest.sendToPage({ type: "open-quick" });
  await wait(300);
  check("open-quick command shows 빠른 메모", (await js(win, `document.querySelector('[data-bind="heading"]').textContent`)) === "빠른 메모");
  global.__archiveTest.sendToPage({ type: "open-calendar" });
  await wait(300);
  check("open-calendar command shows month view", await js(win, `document.querySelector('[data-bind="heading"]').textContent === "달력" && !document.querySelector('[data-bind="days"]').hidden`));

  // Desktop settings are readable from the settings page.
  const desktop = await js(win, `window.archiveApp.getDesktopSettings()`);
  check("desktop settings defaults", desktop.settings.autoStart === true && desktop.settings.closeToTray === true && desktop.settings.shortcuts.newMemo === "Control+Alt+A", JSON.stringify(desktop.settings.shortcuts));
  const changed = await js(win, `window.archiveApp.setDesktopSettings({closeToTray:false, shortcuts:{newMemo:"Control+Alt+Shift+A", calendar:"bad value"}})`);
  check("desktop settings change saved", changed.settings.closeToTray === false && changed.settings.shortcuts.newMemo === "Control+Alt+Shift+A" && changed.settings.shortcuts.calendar === "Control+Alt+H");

  // Migration: an old file without version/owner gets upgraded, with a backup first.
  const old = readData();
  delete old.version;
  for (const item of old.items) delete item.owner;
  fs.writeFileSync(dataFile, JSON.stringify(old), "utf8");
  win.webContents.reload();
  await loaded(win);
  const upgraded = readData();
  const backups = fs.readdirSync(path.join(process.env.ARCHIVE_DATA_DIR, "backups"));
  check("old data upgraded to v1", upgraded.version === 1);
  check("upgrade keeps user items", upgraded.items.some(item => item.title === "스모크 테스트 일정"));
  check("backup made before upgrade", backups.some(name => name.startsWith("workspace-before-v1-")), backups.join(", "));
  check("daily backup exists", backups.some(name => /^workspace-\d{4}-\d{2}-\d{2}\.json$/.test(name)));

  // A broken file is kept aside (never deleted) and the newest backup is used.
  fs.writeFileSync(dataFile, "{ broken", "utf8");
  win.webContents.reload();
  await loaded(win);
  const files = fs.readdirSync(process.env.ARCHIVE_DATA_DIR);
  check("broken file kept aside", files.some(name => name.startsWith("workspace.unreadable-")), files.join(", "));
  check("restored from backup", (() => { try { return Array.isArray(readData().items); } catch { return false; } })());
}
