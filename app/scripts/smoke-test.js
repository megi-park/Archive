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
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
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
  check("data version is 3", first.version === 3, "version=" + first.version);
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
  check("new item has a unique text id and times", UUID.test(saved?.id || "") && Boolean(saved?.createdAt) && Boolean(saved?.updatedAt), saved?.id);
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
  const madePlan = readData().flows[0];
  check("plan, steps and project get unique ids", [madePlan.id, ...madePlan.steps.map(step => step.id), readData().projectInfo?.["테스트 프로젝트"]?.id].every(id => UUID.test(id || "")) &&
    madePlan.steps[1].after[0] === madePlan.steps[0].id);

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
  check("v1 data with images upgraded to v3", v2.version === 3);
  check("no inline images left in workspace.json", !v2Text.includes("data:image/"));
  check("2 distinct images saved once each", attachFiles.length === 2, attachFiles.join(", "));
  const bytesOf = dataUrl => Buffer.from(dataUrl.split(",")[1], "base64");
  check("image files identical to originals", [imgA, imgB].every(url => attachFiles.some(name => fs.readFileSync(path.join(attachDir, name)).equals(bytesOf(url)))));
  const note900 = v2.notes.find(note => note.title === "이미지 노트");
  check("numbered note got a unique id", UUID.test(note900?.id || ""), note900?.id);
  check("note keeps its 3 images (as references) and text", note900.html.split("archive-img://attachments/").length - 1 === 3 && note900.html.includes("측정") && note900.html.includes("width:200px"));
  check("step memo image kept", v2.flows[0].steps[0].html.includes("archive-img://attachments/"));
  const before = fs.readdirSync(path.join(process.env.ARCHIVE_DATA_DIR, "backups")).find(name => name.startsWith("workspace-before-v3-"));
  check("full backup with images made before moving", Boolean(before) && fs.readFileSync(path.join(process.env.ARCHIVE_DATA_DIR, "backups", before), "utf8").includes(imgA.slice(0, 60)), before);
  // The note shows its images from the attachments folder.
  const shown = await js(win, `(async () => {
    const r = document.querySelector("#archive-review");
    r.querySelector('[data-page="notes"]').click();
    r.querySelector('[data-note-row="' + ${JSON.stringify(note900.id)} + '"] .ar-note-row-open').click();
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
  const plan77 = readData().flows.find(flow => flow.title === "예전 계획");
  check("old numbered plan got unique ids (and kept its arrows' order)", UUID.test(plan77?.id || "") && plan77.steps.every(step => UUID.test(step.id)), plan77?.id);
  const shownPlan = await js(win, `(async () => {
    const r = document.querySelector("#archive-review");
    r.querySelector('[data-page="projects"]').click();
    r.querySelector('[data-plan-row="${plan77.id}"] .ar-plan-open, [data-project-open="테스트 프로젝트"]')?.click();
    const picker = r.querySelector('[data-bind="flow-picker"]');
    picker.value = "${plan77.id}"; picker.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise(done => setTimeout(done, 200));
    const lanes = [...r.querySelectorAll(".ar-flow-lane")].sort((a, b) => parseFloat(a.style.left) - parseFloat(b.style.left));
    const top = lanes[0]?.style.top;
    return lanes.map(lane => lane.querySelector(".ar-flow-label").textContent.replace(/[^가-힣]/g, "").slice(0, 1) + (lane.style.top === top ? "" : "?")).join(">") + " arrows=" + r.querySelectorAll("g[data-link-to]").length;
  })()`);
  check("old plan shows in the same order with arrows", shownPlan === "가>나>다 arrows=2", shownPlan);
  global.__archiveTest.sendToPage({ type: "flush" });
  await wait(600);
  const keptPlan = readData().flows.find(flow => flow.id === plan77.id);
  check("old plan keeps its last-modified time", keptPlan.updatedAt === stamp, keptPlan.updatedAt);
  await js(win, `(async () => {
    const r = document.querySelector("#archive-review");
    r.querySelector('[data-page="notes"]').click();
    r.querySelector('[data-note-row="${note900.id}"] .ar-note-row-open').click();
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
  check("old data upgraded to v3", upgraded.version === 3);
  check("upgrade keeps user items", upgraded.items.some(item => item.title === "스모크 테스트 일정"));
  check("backup made before upgrade", backups.some(name => name.startsWith("workspace-before-v3-")), backups.join(", "));
  check("daily backup exists", backups.some(name => /^workspace-\d{4}-\d{2}-\d{2}\.json$/.test(name)));

  // ---------- 1.3.x numbered ids → unique ids (v3): everything that points at a record follows ----------
  const t = "2026-10-01T00:00:00.000Z";
  const longAgo = Date.now() - 40 * 86400000;
  const chip = (kind, id, text) => '<span class="ar-doc-link" data-doc-link="' + kind + ":" + id + '" contenteditable="false">' + text + "</span>";
  const step = (id, title, after, children = []) => ({ id, title, memo: "", status: "todo", start: "2026-10-01", due: "2026-10-02", after, children });
  fs.writeFileSync(dataFile, JSON.stringify({
    version: 2, columns: readData().columns, nextLinkId: 2,
    projects: ["번호 프로젝트"], projectInfo: { "번호 프로젝트": { purpose: "목적 유지", createdAt: t, updatedAt: t } },
    items: [{ id: 1, title: "번호 할 일", kind: "task", status: "todo", date: "2026-10-01", time: "", project: "번호 프로젝트", tags: [] }],
    notes: [
      { id: 1, title: "링크 노트", pinned: true, important: true, createdAt: t, updatedAt: t, html: "<p>" + chip("lots", 1, "#LOT 7") + " " + chip("notes", 2, "##대상") + "</p>" },
      { id: 2, title: "대상", createdAt: t, updatedAt: t, html: "<p>대상 내용</p>" },
      { id: 3, title: "오래된 휴지통 노트", createdAt: t, updatedAt: t, html: "", deletedAt: longAgo }
    ],
    lotNotes: [{ id: 1, title: "LOT 7", pinned: true, favorite: true, important: true, createdAt: t, updatedAt: t, html: "<p>lot</p>" }],
    links: [{ id: 1, cells: { name: "링크", url: "https://example.com", memo: "" } }],
    quickMemos: [{ id: 1, title: "메모", body: "내용", createdAt: t, updatedAt: t }],
    flows: [{ id: 1, title: "번호 계획", project: "번호 프로젝트", purpose: "", createdAt: t, updatedAt: t,
      steps: [step(1, "가", [], [step(3, "가-1", [])]), step(2, "나", [1])] }],
    planOrder: { "번호 프로젝트": [1] },
    issues: [{ id: 1, title: "번호 이슈", status: "issue", date: "2026-10-01", lot: 1, equipment: "", owner: "", html: "", createdAt: t, updatedAt: t,
      columns: ["이슈", "개선 Item", "평가 Item"], items: [{ id: 1, parent: null, title: "뿌리", status: "issue", createdAt: t, updatedAt: t }, { id: 2, parent: 1, title: "가지", status: "todo", createdAt: t, updatedAt: t }] }],
    issueOrder: [1]
  }), "utf8");
  win.webContents.reload();
  await loaded(win);
  const v3 = readData();
  const idsOf = list => (list || []).map(record => record.id);
  const allIds = [...idsOf(v3.items), ...idsOf(v3.notes), ...idsOf(v3.lotNotes), ...idsOf(v3.links), ...idsOf(v3.quickMemos), ...idsOf(v3.flows), ...idsOf(v3.issues),
    ...v3.flows.flatMap(flow => [...flow.steps, ...flow.steps.flatMap(entry => entry.children)].map(entry => entry.id)), ...v3.issues.flatMap(issue => idsOf(issue.items))];
  check("v2 data upgraded to v3", v3.version === 3);
  check("every record has a unique text id", allIds.length === 13 && allIds.every(id => UUID.test(id)) && new Set(allIds).size === allIds.length, allIds.length + " ids");
  const [linkNote, targetNote] = v3.notes;
  const lot = v3.lotNotes[0], plan = v3.flows[0], issue = v3.issues[0];
  check("# links in notes follow the new ids", linkNote.html.includes('data-doc-link="lots:' + lot.id + '"') && linkNote.html.includes('data-doc-link="notes:' + targetNote.id + '"'), linkNote.html);
  check("issue LOT, issue tree and orders follow", issue.lot === lot.id && issue.items[1].parent === issue.items[0].id && v3.issueOrder[0] === issue.id && v3.planOrder["번호 프로젝트"][0] === plan.id);
  check("pin, favorite and important survive the upgrade", linkNote.pinned === true && linkNote.important === true && lot.pinned === true && lot.favorite === true && lot.important === true);
  check("step arrows follow", plan.steps[1].after.length === 1 && plan.steps[1].after[0] === plan.steps[0].id);
  check("project has an id and keeps its purpose", UUID.test(v3.projectInfo["번호 프로젝트"]?.id || "") && v3.projectInfo["번호 프로젝트"].purpose === "목적 유지");
  check("plan keeps its times; steps take the plan's", plan.updatedAt === t && plan.createdAt === t && plan.steps[0].children[0].updatedAt === t);
  check("records without times get them", Boolean(v3.items[0].createdAt && v3.items[0].updatedAt && v3.links[0].createdAt && v3.links[0].updatedAt));
  check("old link counter removed", !("nextLinkId" in v3));
  check("note removed from 휴지통 after 30 days leaves a deletion record", v3.notes.length === 2 && v3.deleted.length === 1 && v3.deleted[0].kind === "notes" && UUID.test(v3.deleted[0].id) && !("title" in v3.deleted[0]), JSON.stringify(v3.deleted));
  check("v3 backup made before converting", fs.readdirSync(path.join(process.env.ARCHIVE_DATA_DIR, "backups")).filter(name => name.startsWith("workspace-before-v3-")).length >= 2);
  const chipState = await js(win, `(() => {
    const r = document.querySelector("#archive-review");
    r.querySelector('[data-page="notes"]').click();
    r.querySelector('[data-note-row="${linkNote.id}"] .ar-note-row-open').click();
    const chips = [...r.querySelectorAll('[data-bind="note-body"] .ar-doc-link')];
    const text = chips.map(chip => chip.textContent + (chip.classList.contains("ar-doc-link-missing") ? "(없음)" : "")).join(",");
    chips[1]?.click();
    return text + " → " + r.querySelector('[data-bind="note-title"]').value;
  })()`);
  check("# links still open their note", chipState === "#LOT 7,##대상 → 대상", chipState);
  const info = v3.projectInfo["번호 프로젝트"];
  check("notes, LOT, issues and projects get a writing time (editedAt) from their old time", [targetNote, lot, issue, info].every(record => record.editedAt === t && record.createdAt === t));
  // Starring a note is a change (updatedAt, for sharing) but not writing (editedAt, for "최근 편집").
  await js(win, `document.querySelector('#archive-review [data-doc-action="favorite"]').click()`);
  global.__archiveTest.sendToPage({ type: "flush" });
  await wait(500);
  const starred = readData().notes.find(note => note.id === targetNote.id);
  check("starring a note changes updatedAt, keeps editedAt", starred.favorite === true && starred.updatedAt > t && starred.editedAt === t, starred.updatedAt + " / " + starred.editedAt);
  // LOT 이력: header fields, ROOT_LOT_ID from the first 5 letters, WF 배정 tab, list columns and 담당자 filter.
  const lotView = await js(win, `(() => {
    const r = document.querySelector("#archive-review");
    r.querySelector('[data-page="lots"]').click();
    r.querySelector('[data-note-row="${lot.id}"] .ar-note-row-open').click();
    const set = (input, value) => { input.value = value; input.dispatchEvent(new Event("input", { bubbles: true })); };
    set(r.querySelector('[data-bind="note-title"]'), "KP4A1207.1");
    const autoAtFirst = r.querySelector('[data-lot-field="owner"]').readOnly;
    r.querySelector('[data-bind="lot-owner-manual"]').click();
    set(r.querySelector('[data-lot-field="owner"]'), "김책임");
    r.querySelector('[data-bind="lot-wafers-manual"]').click();
    set(r.querySelector('[data-lot-field="wafers"]'), "1, 3-4");
    r.querySelector('[data-lot-tab="wf"]').click();
    set(r.querySelector('[data-lot-wf="3"][data-lot-wf-key="purpose"]'), "식각 평가");
    const marked = [...r.querySelectorAll('[data-bind="lot-wf"] tr.ar-lot-assigned')].map(row => row.cells[0].textContent).join("");
    const editorHidden = r.querySelector('[data-bind="note-editor-home"]').hidden;
    return [autoAtFirst, r.querySelector('[data-bind="lot-root"]').value, marked, editorHidden, r.querySelector('[data-bind="lot-wf-count"]').textContent].join(" ");
  })()`);
  check("LOT fields: ROOT_LOT_ID, 할당 WF marks, WF 배정 tab", lotView === "true KP4A1 #1#3#4 true 1/25", lotView);
  global.__archiveTest.sendToPage({ type: "flush" });
  await wait(500);
  // Excel cells pasted into #10 목적 fill down and right; the 목적 filter shows only rows with a 목적.
  const pasted = await js(win, `(() => {
    const r = document.querySelector("#archive-review");
    const data = new DataTransfer();
    data.setData("text/plain", "식각 A\\t김\\r\\n식각 B\\t이\\r\\n");
    r.querySelector('[data-lot-wf="10"][data-lot-wf-key="purpose"]').dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    r.querySelector('[data-lot-wf-action="purpose-only"]').click();
    const shown = [...r.querySelectorAll('[data-bind="lot-wf"] tbody tr')].map(row => row.dataset.wafer).join(",");
    r.querySelector('[data-lot-wf-action="purpose-only"]').click();
    return shown;
  })()`);
  check("Excel paste fills WF rows; 목적 filter", pasted === "3,10,11", pasted);
  const savedLot = readData().lotNotes.find(note => note.id === lot.id);
  check("LOT fields are saved", savedLot.owner === "김책임" && savedLot.wafers === "1, 3-4" && savedLot.wf?.["3"]?.purpose === "식각 평가" && savedLot.editedAt > t, JSON.stringify(savedLot.wf));
  const lotList = await js(win, `(() => {
    const r = document.querySelector("#archive-review");
    r.querySelector('[data-note-list-tab]')?.click();
    const heads = [...r.querySelectorAll('[data-bind="note-table"] thead th:not(.ar-note-mark-cell)')].map(cell => cell.textContent.replace(/[↑↓]/g, "").trim()).filter(Boolean).join("/");
    const filter = r.querySelector('[data-bind="lot-owner-filter"]');
    const count = word => { filter.value = word; filter.dispatchEvent(new Event("input", { bubbles: true })); return r.querySelectorAll('[data-bind="note-table"] tbody tr').length; };
    const rows = count("책임") + "/" + count("없는 사람");
    count("");
    return heads + " " + rows;
  })()`);
  check("LOT list columns and 담당자 filter", lotList === "ROOT_LOT_ID/LOT_ID/목적/담당자/할당 WF/최초 작성/마지막 수정 1/0", lotList);
  // Pin / favorite / important are still there after the app restarts (page reload reads workspace.json again).
  win.webContents.reload();
  await loaded(win);
  const marksAfter = await js(win, `(() => {
    const r = document.querySelector("#archive-review");
    r.querySelector('[data-page="lots"]').click();
    return [...r.querySelectorAll('[data-note-row="${lot.id}"] [data-note-mark]')].map(mark => mark.dataset.noteMark + "=" + mark.getAttribute("aria-pressed")).join(",");
  })()`);
  check("pin, favorite and important shown after restart", marksAfter === "pinned=true,favorite=true,important=true", marksAfter);
  // 담당자 back to automatic: the unique 배정 values (#10 김, #11 이 from the paste above).
  const autoOwner = await js(win, `(() => {
    const r = document.querySelector("#archive-review");
    r.querySelector('[data-note-row="${lot.id}"] .ar-note-row-open').click();
    r.querySelector('[data-bind="lot-owner-manual"]').click();
    const input = r.querySelector('[data-lot-field="owner"]');
    const set = (box, value) => { box.value = value; box.dispatchEvent(new Event("input", { bubbles: true })); };
    set(r.querySelector('[data-lot-wf="12"][data-lot-wf-key="assign"]'), "이, CM");
    const owner = input.value + " " + input.readOnly;
    r.querySelector('[data-bind="lot-wafers-manual"]').click();
    return owner + " | " + r.querySelector('[data-lot-field="wafers"]').value;
  })()`);
  check("automatic 담당자 = unique 배정 values; 할당 WF = WFs with 목적", autoOwner === "김, 이, CM true | 3, 10-11", autoOwner);
  // Same ROOT_LOT_ID: a new LOT KP4A1555.1 opens on its own; its WF 배정 holds only its rows and its fields stay editable.
  // The ROOT row opens 모아보기: both LOTs in one read-only table (a WF in both = 2 red rows); a LOT_ID there opens that LOT.
  const groupView = await js(win, `(() => {
    const r = document.querySelector("#archive-review");
    const set = (box, value) => { box.value = value; box.dispatchEvent(new Event("input", { bubbles: true })); };
    r.querySelector('[data-action="new-item"]').click();
    set(r.querySelector('[data-bind="note-title"]'), "KP4A1555.1");
    r.querySelector('[data-lot-tab="wf"]').click();
    set(r.querySelector('[data-lot-wf="10"][data-lot-wf-key="purpose"]'), "중복");
    const ownDup = r.querySelectorAll('[data-bind="lot-wf"] tr.ar-lot-dup').length;
    const lotColumn = Boolean(r.querySelector('[data-bind="lot-wf"] tbody textarea[data-lot-wf-key="lot"]'));
    const lastTab = [...r.querySelectorAll('[data-note-tab]')].map(tab => tab.textContent).pop();
    r.querySelector('[data-bind="note-title"]').blur();
    const editable = !r.querySelector('[data-bind="note-title"]').readOnly && !r.querySelector('[data-lot-field="purpose"]').readOnly;
    const memberTabs = r.querySelectorAll('[data-lot-member]').length;
    // Alt+Enter adds a line to 목적; → at the end of the text goes to the next cell.
    const purpose6 = r.querySelector('tr[data-wafer="6"] [data-lot-wf-key="purpose"]');
    set(purpose6, "줄1");
    purpose6.focus();
    purpose6.setSelectionRange(2, 2);
    purpose6.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", altKey: true, bubbles: true, cancelable: true }));
    const altEnter = purpose6.value.includes(String.fromCharCode(10));
    purpose6.setSelectionRange(purpose6.value.length, purpose6.value.length);
    purpose6.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    const arrow = document.activeElement.dataset.lotWfKey;
    r.querySelector('[data-note-list-tab]').click();
    const group = r.querySelector('[data-root-row="KP4A1"]');
    if (!r.querySelector('[data-bind="note-table"] tr.ar-lot-child')) r.querySelector('[data-root-toggle="KP4A1"]')?.click();
    const children = r.querySelectorAll('[data-bind="note-table"] tr.ar-lot-child').length;
    r.querySelector('[data-root-open="KP4A1"]').click();
    const rootTab = r.querySelector('[data-note-tab][aria-selected="true"]').textContent;
    const rootDup = r.querySelectorAll('[data-bind="lot-root-wf"] tr.ar-lot-dup[data-wafer="10"]').length + "x" + r.querySelectorAll('[data-bind="lot-root-wf"] tr[data-wafer="10"] td:nth-child(3) .ar-lot-part').length + "x" + lotRootCopyRowsOk();
    function lotRootCopyRowsOk() { const row = [...r.querySelectorAll('[data-bind="lot-root-wf"] tbody tr')].find(tr => tr.dataset.wafer === "10"); return row.querySelectorAll(".ar-lot-part").length === 6 && Boolean(r.querySelector('[data-lot-root-action="copy"]')); }
    const readOnly = !r.querySelector('[data-bind="lot-root-view"] textarea, [data-bind="lot-root-wf"] input');
    r.querySelector('[data-bind="lot-root-wf"] tr[data-wafer="6"] [data-lot-open]').click();
    const opened = r.querySelector('[data-bind="note-title"]').value + ":" + !r.querySelector('[data-bind="lot-wf"]').hidden;
    // From the LOT, the ROOT_LOT_ID 모아보기 is one click away (button next to 노트).
    r.querySelector('[data-bind="lot-root-go"]').click();
    const back = r.querySelector('[data-note-tab][aria-selected="true"]').textContent + ":" + !r.querySelector('[data-bind="lot-root-view"]').hidden;
    r.querySelector('[data-bind="lot-root-chips"] [data-lot-open]:last-child').click();
    return [ownDup, lotColumn, lastTab, editable, memberTabs, altEnter, arrow, Boolean(group), children, rootTab, rootDup, readOnly, opened, back].join(" ");
  })()`);
  check("LOT opens alone; ROOT_LOT_ID opens a read-only 모아보기", groupView === "0 false KP4A1555.1 true 1 true assign true 2 KP4A1 모아보기 1x2xtrue true KP4A1555.1:true KP4A1 모아보기:true", groupView);
  global.__archiveTest.sendToPage({ type: "flush" });
  await wait(500);
  const ownSaved = readData().lotNotes.find(note => note.title === "KP4A1555.1")?.wf?.["6"]?.purpose || "";
  check("WF typed in a LOT is saved in that LOT with its line break", ownSaved === "줄1" + String.fromCharCode(10), JSON.stringify(ownSaved));
  // One copied row pasted over a dragged range (#14–#20) fills every row of it; Delete empties them again.
  const rangePaste = await js(win, `(() => {
    const r = document.querySelector("#archive-review");
    const wf = r.querySelector('[data-bind="lot-wf"]');
    const cell = (wafer, col) => wf.querySelector('tr[data-wafer="' + wafer + '"]').cells[col];
    cell(14, 0).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    cell(20, 2).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, shiftKey: true }));
    const data = new DataTransfer();
    data.setData("text/plain", "범위 붙여넣기" + String.fromCharCode(9) + "CM" + String.fromCharCode(13, 10));
    wf.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    const values = [14, 17, 20, 21].map(wafer => cell(wafer, 1).querySelector("textarea").value + "/" + cell(wafer, 2).querySelector("textarea").value).join(",");
    wf.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }));
    const cleared = [14, 20].every(wafer => !cell(wafer, 1).querySelector("textarea").value);
    return values + " " + cleared;
  })()`);
  check("copied cells paste into every row of a dragged range", rangePaste === "범위 붙여넣기/CM,범위 붙여넣기/CM,범위 붙여넣기/CM,/ true", rangePaste);
  // Excel export lists the ROOT_LOT_IDs to choose from.
  const exportList = await js(win, `(() => {
    const r = document.querySelector("#archive-review");
    r.querySelector('[data-note-list-tab]')?.click();
    r.querySelector('[data-bind="lot-export-open"]').click();
    const roots = [...r.querySelectorAll('[data-bind="lot-export-list"] input')].map(box => box.value);
    const open = r.querySelector('[data-bind="lot-export-dialog"]').open;
    r.querySelector('[data-bind="lot-export-dialog"] [data-action="cancel"]').click();
    return roots.includes("KP4A1") + " " + open + " " + r.querySelector('[data-bind="lot-export-dialog"]').open;
  })()`);
  check("LOT Excel export lists ROOT_LOT_IDs", exportList === "true true false", exportList);
  // URL 저장소: rows move with the ⠿ handle (↓ key here; dragging uses the same move).
  const linkOrder = await js(win, `(() => {
    const r = document.querySelector("#archive-review");
    r.querySelector('[data-page="links"]').click();
    r.querySelector('[data-action="new-item"]').click();
    const form = r.querySelector('[data-bind="link-form"]');
    form.elements.name.value = "두번째";
    form.elements.url.value = "https://example.org";
    form.requestSubmit();
    const names = () => [...r.querySelectorAll('[data-link-row] [data-link-cell="name"]')].map(input => input.value).join(",");
    const before = names();
    const handle = r.querySelector('[data-link-row] [data-drag-link]');
    handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    const result = before + " → " + names() + " " + !r.querySelector(".ar-link-move");
    // Remove the added row again, so the tests below see the one row they expect.
    [...r.querySelectorAll("[data-link-row]")].find(row => row.querySelector('[data-link-cell="name"]').value === "두번째").querySelector("[data-delete-link]").click();
    return result;
  })()`);
  check("URL rows reorder with the handle", linkOrder === "두번째,링크 → 링크,두번째 true", linkOrder);
  // 보관함: right-click → 보관함으로 옮기기 hides a 할 일, 되돌리기 brings it back.
  const archiveFlow = await js(win, `(async () => {
    const r = document.querySelector("#archive-review");
    const wait = ms => new Promise(done => setTimeout(done, ms));
    r.querySelector('[data-page="items"]').click(); await wait(100);
    r.querySelector('[data-item-view="board"]').click(); await wait(100);
    const card = r.querySelector("[data-board-item]");
    const id = card.dataset.boardItem;
    card.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
    [...document.querySelectorAll(".ar-action-menu button")].find(b => b.textContent === "보관함으로 옮기기").click();
    const hidden = !r.querySelector('[data-board-item="' + id + '"]');
    r.querySelector('[data-page="archive"]').click(); await wait(100);
    const listed = r.querySelectorAll(".ar-archive-row").length;
    r.querySelector(".ar-archive-row button").click();
    r.querySelector('[data-page="items"]').click(); await wait(100);
    return hidden + " " + listed + " " + Boolean(r.querySelector('[data-board-item="' + id + '"]'));
  })()`);
  check("archive: move by right-click and put back", archiveFlow === "true 1 true", archiveFlow);
  // A 할 일 set to 완료 moves to 보관함 by itself once the set days have passed (time is moved ahead here).
  await js(win, `(async () => {
    const r = document.querySelector("#archive-review");
    const wait = ms => new Promise(done => setTimeout(done, ms));
    r.querySelector('[data-item-view]:not([data-item-view="board"])').click(); await wait(100);
    const select = r.querySelector("[data-status-item]");
    select.value = "done"; select.dispatchEvent(new Event("change", { bubbles: true }));
    await wait(100);
    const realNow = Date.now;
    Date.now = () => realNow() + 8 * 86400000;
    r.querySelector('[data-page="settings"]').click(); await wait(100);
    const days = r.querySelector('[data-setting="archiveDays"]');
    days.value = "6"; days.dispatchEvent(new Event("change", { bubbles: true }));
    Date.now = realNow;
  })()`);
  global.__archiveTest.sendToPage({ type: "flush" });
  await wait(500);
  const autoItem = readData().items.find(item => item.status === "done");
  check("archive: 완료 moves by itself after the set days", Boolean(autoItem?.doneAt && autoItem.archivedAt && autoItem.archivedBy === "auto" && readData().settings.archiveDays === "6"), JSON.stringify(autoItem));
  await js(win, `(async () => {
    const r = document.querySelector("#archive-review");
    const wait = ms => new Promise(done => setTimeout(done, ms));
    r.querySelector('[data-page="archive"]').click(); await wait(100);
    r.querySelector(".ar-archive-row button").click();
    r.querySelector('[data-page="items"]').click(); await wait(100);
    const select = r.querySelector("[data-status-item]");
    select.value = "todo"; select.dispatchEvent(new Event("change", { bubbles: true }));
    r.querySelector('[data-item-view="board"]').click();
  })()`);
  // Editing a record moves its updatedAt (createdAt stays); removing one leaves a deletion record; undo takes it back.
  await js(win, `(() => {
    const r = document.querySelector("#archive-review");
    r.querySelector('[data-page="links"]').click();
    const input = r.querySelector('[data-link-row="${v3.links[0].id}"] [data-link-cell="memo"]');
    input.value = "고침"; input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  global.__archiveTest.sendToPage({ type: "flush" });
  await wait(500);
  const editedLink = readData().links[0];
  check("edit updates updatedAt, keeps createdAt", editedLink.cells.memo === "고침" && editedLink.updatedAt > v3.links[0].updatedAt && editedLink.createdAt === v3.links[0].createdAt);
  await js(win, `document.querySelector('#archive-review [data-delete-link="${v3.links[0].id}"]').click()`);
  global.__archiveTest.sendToPage({ type: "flush" });
  await wait(500);
  const afterDelete = readData();
  check("deleted record leaves a deletion record", afterDelete.links.length === 0 && afterDelete.deleted.some(entry => entry.kind === "links" && entry.id === v3.links[0].id), JSON.stringify(afterDelete.deleted));
  await js(win, `document.body.focus()`);
  key(win, "Z");
  await wait(300);
  global.__archiveTest.sendToPage({ type: "flush" });
  await wait(500);
  // The next save after undo notices the record is back.
  await js(win, `(() => {
    const r = document.querySelector("#archive-review");
    r.querySelector('[data-page="quick"]').click();
  })()`);
  const afterUndo = readData();
  check("undo brings the record back", afterUndo.links.length === 1 && afterUndo.links[0].id === v3.links[0].id, afterUndo.links.length + "");

  // A broken file is kept aside (never deleted) and the newest backup is used.
  fs.writeFileSync(dataFile, "{ broken", "utf8");
  win.webContents.reload();
  await loaded(win);
  const files = fs.readdirSync(process.env.ARCHIVE_DATA_DIR);
  check("broken file kept aside", files.some(name => name.startsWith("workspace.unreadable-")), files.join(", "));
  check("restored from backup", (() => { try { return Array.isArray(readData().items); } catch { return false; } })());
}
