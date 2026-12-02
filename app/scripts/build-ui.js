// Builds app/ui (index.html, style.css, app.js) from ../Archive-HTML.html.
// Archive-HTML.html stays the single source and keeps working in a browser;
// this script only adds the desktop storage adapter to the app copy.
const fs = require("fs");
const path = require("path");

const source = path.resolve(__dirname, "..", "..", "Archive-HTML.html");
const outDir = path.resolve(__dirname, "..", "ui");
const html = fs.readFileSync(source, "utf8").replace(/\r\n/g, "\n");

function fail(message) {
  console.error("[build-ui] " + message);
  process.exit(1);
}

// 1. Styles: every <style> block, in document order.
const styles = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(match => match[1].trim());
if (!styles.length) fail("<style> 블록을 찾지 못했습니다.");

// 2. Script: exactly one inline <script>.
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
if (scripts.length !== 1) fail("<script> 블록이 정확히 1개여야 합니다. (현재 " + scripts.length + "개)");
let script = scripts[0][1];

// 2b. Browser-only dummy data (see ../DEV-DUMMY-DATA.md) never goes into the exe.
const dummyBlock = /\/\/ >>> DEV-DUMMY-DATA[\s\S]*?\/\/ <<< DEV-DUMMY-DATA\n?/g;
const dummyCount = (script.match(dummyBlock) || []).length;
script = script.replace(dummyBlock, "");
if (/DEV-DUMMY-DATA|function devDummyData/.test(script)) fail("더미 데이터 블록을 완전히 지우지 못했습니다. 표시(>>> / <<< DEV-DUMMY-DATA)를 확인하세요.");
if (dummyCount) console.log("[build-ui] 개발용 더미 데이터 블록 " + dummyCount + "개를 exe에서 제외했습니다.");

// 3. Desktop adapter: replaces browser storage (IndexedDB) with workspace.json via the app.
//    Function declarations placed later in the same scope override the originals.
const adapter = `
/* ===== Archive desktop adapter (added by app/scripts/build-ui.js) ===== */
let desktopReady = false;
let desktopFolder = "";
let desktopBackupAt = null;
function showBackupInfo() {
  const info = element("backup-info");
  if (!info) return;
  info.textContent = desktopBackupAt ? "마지막 백업 " + shortStamp(desktopBackupAt) : "아직 백업 없음";
  info.title = "자동 백업: 앱을 처음 여는 날마다 1개 (데이터 폴더의 backups)";
}
function storageError(message) {
  const error = element("storage-error");
  error.hidden = false;
  error.textContent = message || "데이터 파일을 저장하지 못했습니다. 파일 > 데이터 폴더 열기에서 폴더를 확인하세요.";
}
let lastSavedJson = null;
function saveWorkspace() {
  // trackHistory() makes the JSON text once; reuse it, and skip the write when nothing changed.
  const text = trackHistory();
  if (!desktopReady || !window.archiveApp) return;
  const json = text ?? JSON.stringify(data);
  if (json === lastSavedJson) return;
  lastSavedJson = json;
  window.archiveApp.save(json).then(result => {
    if (result && result.ok) element("storage-error").hidden = true;
    else storageError("데이터 파일을 저장하지 못했습니다: " + ((result && result.error) || "알 수 없는 오류"));
  }, () => storageError());
}
async function restoreWorkspace() {
  if (!window.archiveApp) { storageError("데스크톱 앱 연결을 찾지 못했습니다."); return; }
  const result = await window.archiveApp.load();
  desktopFolder = result.dataDir || "";
  desktopBackupAt = result.lastBackup || null;
  if (result.error) {
    storageError("데이터 파일을 읽지 못했습니다: " + result.error);
    return; // desktopReady stays false so nothing overwrites the file
  }
  if (result.data && ["items","notes","projects","columns","links"].every(key => Array.isArray(result.data[key])))
    data = result.data;
  data.version = result.version;
  desktopReady = true;
  setTimeout(() => {
    const label = root.querySelector(".ar-sample");
    if (label) {
      label.lastChild.textContent = "파일 저장 · " + desktopFolder.split(/[\\\\/]/).pop();
      label.title = "데이터 폴더: " + desktopFolder;
    }
    if (result.firstRun) saveWorkspace();
    if (result.notice) storageError(result.notice);
  }, 0);
}
/* ===== end of desktop adapter ===== */
`;
const anchor = /\nstart\(\);\n\}\)\(\);\s*$/;
if (!anchor.test(script)) fail("스크립트 끝의 'start(); })();' 위치를 찾지 못했습니다.");
script = script.replace(anchor, "\n" + adapter + "\nstart();\n})();\n");
for (const name of ["function saveWorkspace()", "function restoreWorkspace()", "function storageError()", "function trackHistory()", "function showBackupInfo()"])
  if (!scripts[0][1].includes(name)) fail("원본에서 '" + name + "'을(를) 찾지 못했습니다. 저장 방식이 바뀌었는지 확인하세요.");

// A script with a syntax error would leave the app blank: stop the build instead.
try { new (require("vm").Script)(script, { filename: "app.js" }); }
catch (error) { fail("app.js 문법 오류: " + error.message + "\n" + String(error.stack || "").split("\n").slice(0, 3).join("\n")); }

// 4. Page: same markup, styles and script moved to files, plus a strict content policy.
const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob: archive-img:; font-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'";
let page = html
  .replace(/<style>[\s\S]*?<\/style>/g, "")
  .replace(/<script>[\s\S]*?<\/script>/, '<script src="app.js"></script>')
  .replace("<meta charset=\"utf-8\">",
    '<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="' + csp + '">')
  .replace("</head>", '<link rel="stylesheet" href="style.css">\n</head>')
  .replace(/<title>[^<]*<\/title>/, "<title>Archive</title>");
if (!page.includes('href="style.css"') || !page.includes('src="app.js"') || !page.includes("Content-Security-Policy"))
  fail("index.html 변환에 실패했습니다.");

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "index.html"), page, "utf8");
fs.writeFileSync(path.join(outDir, "style.css"), styles.join("\n\n") + "\n", "utf8");
fs.writeFileSync(path.join(outDir, "app.js"), script.trimStart(), "utf8");
console.log("[build-ui] ui/index.html, ui/style.css, ui/app.js 생성 완료 (" + path.relative(process.cwd(), source) + ")");
