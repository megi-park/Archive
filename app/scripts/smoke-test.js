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
  check("data version is 2", first.version === 2, "version=" + first.version);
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

  // Typing in a note: written about 1 s after typing stops, and at once when the app asks (hide/close).
  await js(win, `(() => {
    const r = document.querySelector("#archive-review");
    r.querySelector('[data-page="notes"]').click();
    r.querySelector('[data-action="new-item"]').click();
    const ed = r.querySelector('[data-bind="note-body"]');
    ed.innerHTML = "<p>첫 입력</p>";
    ed.dispatchEvent(new Event("input", {bubbles:true}));
  })()`);
  await wait(1600);
  check("note text written after a pause", JSON.stringify(readData().notes).includes("첫 입력"));
  await js(win, `(() => {
    const ed = document.querySelector('[data-bind="note-body"]');
    ed.innerHTML = "<p>숨기기 직전 입력</p>";
    ed.dispatchEvent(new Event("input", {bubbles:true}));
  })()`);
  global.__archiveTest.sendToPage({ type: "flush" });
  await wait(400);
  check("pending text written at once on flush", JSON.stringify(readData().notes).includes("숨기기 직전 입력"));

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

  // ---------- 1.1.x data with images inside (v1) → v2: images go to attachments, nothing lost ----------
  const imgA = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const imgB = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mP8z8DwnwEJMDKgAQBGzQIBF0qbwQAAAABJRU5ErkJggg==";
  const v1 = readData();
  v1.version = 1;
  v1.notes.push({ id: 900, title: "이미지 노트", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    html: '<p>측정</p><p><img src="' + imgA + '" style="width:200px"></p><p><img src="' + imgB + '"></p><p><img src="' + imgA + '"></p>' });
  v1.flows[0].steps[0].html = '<p>단계 이미지</p><p><img src="' + imgB + '"></p>';
  fs.writeFileSync(dataFile, JSON.stringify(v1), "utf8");
  win.webContents.reload();
  await loaded(win);
  const v2 = readData();
  const v2Text = JSON.stringify(v2);
  const attachDir = path.join(process.env.ARCHIVE_DATA_DIR, "attachments");
  const attachFiles = fs.existsSync(attachDir) ? fs.readdirSync(attachDir).filter(name => !name.endsWith(".tmp")) : [];
  check("v1 data with images upgraded to v2", v2.version === 2);
  check("no inline images left in workspace.json", !v2Text.includes("data:image/"));
  check("2 distinct images saved once each", attachFiles.length === 2, attachFiles.join(", "));
  const bytesOf = dataUrl => Buffer.from(dataUrl.split(",")[1], "base64");
  check("image files identical to originals", [imgA, imgB].every(url => attachFiles.some(name => fs.readFileSync(path.join(attachDir, name)).equals(bytesOf(url)))));
  const note900 = v2.notes.find(note => note.id === 900);
  check("note keeps its 3 images (as references) and text", note900.html.split("archive-img://attachments/").length - 1 === 3 && note900.html.includes("측정") && note900.html.includes("width:200px"));
  check("step memo image kept", v2.flows[0].steps[0].html.includes("archive-img://attachments/"));
  const before = fs.readdirSync(path.join(process.env.ARCHIVE_DATA_DIR, "backups")).find(name => name.startsWith("workspace-before-v2-"));
  check("full backup with images made before moving", Boolean(before) && fs.readFileSync(path.join(process.env.ARCHIVE_DATA_DIR, "backups", before), "utf8").includes(imgA.slice(0, 60)), before);
  // The note shows its images from the attachments folder.
  const shown = await js(win, `(async () => {
    const r = document.querySelector("#archive-review");
    r.querySelector('[data-page="notes"]').click();
    r.querySelector('[data-note-row="900"] .ar-note-row-open').click();
    const imgs = [...r.querySelectorAll('[data-bind="note-body"] img')];
    await Promise.all(imgs.map(img => img.complete ? null : new Promise(done => { img.onload = img.onerror = done; })));
    return imgs.map(img => img.naturalWidth + "x" + img.naturalHeight).join(",");
  })()`);
  check("images display in the note", shown === "1x1,2x2,1x1", shown);
  // A newly pasted image goes straight to attachments.
  await js(win, `(() => {
    const ed = document.querySelector('[data-bind="note-body"]');
    ed.focus();
    const range = document.createRange(); range.selectNodeContents(ed); range.collapse(false);
    getSelection().removeAllRanges(); getSelection().addRange(range);
    const dt = new DataTransfer();
    dt.setData("text/html", '<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAYAAABWKLW/AAAAEklEQVR42mNkYPhfz4AEGBkYAAvQAQJxSGOxAAAAAElFTkSuQmCC">');
    ed.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  })()`);
  await wait(800);
  global.__archiveTest.sendToPage({ type: "flush" });
  await wait(500);
  const afterPaste = JSON.stringify(readData());
  check("pasted image stored as a file", !afterPaste.includes("data:image/") && fs.readdirSync(attachDir).filter(name => !name.endsWith(".tmp")).length === 3);
  // Export puts the images back inside, so the file works elsewhere.
  const exported = await js(win, `window.archiveApp.inlineImages(JSON.stringify({html:document.querySelector('[data-bind="note-body"]').innerHTML})).then(result => result.text)`);
  check("export carries images inside", exported.includes("data:image/png;base64,") && !exported.includes("archive-img://"));
  // Plans saved before step links existed: same left → right order, and opening them is not an edit.
  const oldPlan = readData();
  const stamp = "2026-11-01T00:00:00.000Z";
  oldPlan.flows.push({ id: 77, title: "예전 계획", project: "테스트 프로젝트", purpose: "", createdAt: stamp, updatedAt: stamp,
    steps: ["가", "나", "다"].map((title, index) => ({ id: index + 1, title, memo: "", status: "todo", due: "2026-11-01", children: [] })) });
  fs.writeFileSync(dataFile, JSON.stringify(oldPlan), "utf8");
  win.webContents.reload();
  await loaded(win);
  const shownPlan = await js(win, `(async () => {
    const r = document.querySelector("#archive-review");
    r.querySelector('[data-page="projects"]').click();
    r.querySelector('[data-plan-row="77"] .ar-plan-open, [data-project-open="테스트 프로젝트"]')?.click();
    const picker = r.querySelector('[data-bind="flow-picker"]');
    picker.value = "77"; picker.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise(done => setTimeout(done, 200));
    return [...r.querySelectorAll(".ar-flow-col")].map(col => col.textContent.replace(/[^가-힣]/g, "").slice(0, 1)).join(">") + " arrows=" + r.querySelectorAll("g[data-link-to]").length;
  })()`);
  check("old plan shows in the same order with arrows", shownPlan === "가>나>다 arrows=2", shownPlan);
  global.__archiveTest.sendToPage({ type: "flush" });
  await wait(600);
  const keptPlan = readData().flows.find(flow => flow.id === 77);
  check("old plan keeps its last-modified time", keptPlan.updatedAt === stamp, keptPlan.updatedAt);
  await js(win, `(async () => {
    const r = document.querySelector("#archive-review");
    r.querySelector('[data-page="notes"]').click();
    r.querySelector('[data-note-row="900"] .ar-note-row-open').click();
    const imgs = [...r.querySelectorAll('[data-bind="note-body"] img')];
    await Promise.all(imgs.map(img => img.decode().catch(() => null)));
  })()`);
  // Right-click > 이미지 복사 puts the picture itself on the Windows clipboard (for PPT / Excel).
  const { clipboard, nativeImage } = require("electron");
  const keptText = await clipboard.readText();
  clipboard.clear();
  await js(win, `(() => {
    const img = document.querySelectorAll('[data-bind="note-body"] img')[1];
    img.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
    [...document.querySelectorAll("#archive-review button")].find(control => control.textContent.startsWith("이미지 복사") && control.offsetParent).click();
  })()`);
  await wait(500);
  const pngItem = (await clipboard.read()).find(item => item.types.includes("image/png"));
  const copied = pngItem ? nativeImage.createFromBuffer(Buffer.from(await (await pngItem.getType("image/png")).arrayBuffer())).getSize() : { width: 0, height: 0 };
  const copyStatus = await js(win, `document.querySelector('[data-bind="note-status"]')?.textContent || ""`);
  check("note image copied to the clipboard as a picture", copied.width === 2 && copied.height === 2, copied.width + "x" + copied.height + " " + copyStatus);
  await clipboard.writeText(keptText);

  // Migration: an old file without version/owner gets upgraded, with a backup first.
  const old = readData();
  delete old.version;
  for (const item of old.items) delete item.owner;
  fs.writeFileSync(dataFile, JSON.stringify(old), "utf8");
  win.webContents.reload();
  await loaded(win);
  const upgraded = readData();
  const backups = fs.readdirSync(path.join(process.env.ARCHIVE_DATA_DIR, "backups"));
  check("old data upgraded to v2", upgraded.version === 2);
  check("upgrade keeps user items", upgraded.items.some(item => item.title === "스모크 테스트 일정"));
  check("backup made before upgrade", backups.some(name => name.startsWith("workspace-before-v2-")), backups.join(", "));
  check("daily backup exists", backups.some(name => /^workspace-\d{4}-\d{2}-\d{2}\.json$/.test(name)));

  // A broken file is kept aside (never deleted) and the newest backup is used.
  fs.writeFileSync(dataFile, "{ broken", "utf8");
  win.webContents.reload();
  await loaded(win);
  const files = fs.readdirSync(process.env.ARCHIVE_DATA_DIR);
  check("broken file kept aside", files.some(name => name.startsWith("workspace.unreadable-")), files.join(", "));
  check("restored from backup", (() => { try { return Array.isArray(readData().items); } catch { return false; } })());
}
