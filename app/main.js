const { app, BrowserWindow, ipcMain, dialog, shell, Menu, Tray, globalShortcut, nativeImage, screen, Notification, nativeTheme, protocol, net, clipboard, ClipboardItem, WebContentsView } = require("electron");
const { pathToFileURL } = require("url");
// Images in notes are files in <data folder>/attachments, shown through "archive-img://attachments/<name>".
protocol.registerSchemesAsPrivileged([{ scheme: "archive-img", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const { Storage, DATA_VERSION, DATA_FILE, IMAGE_URL, isWorkspace, timeStamp } = require("./storage");

// ARCHIVE_TEST: automated tests run without the tray, global shortcuts or the Windows login item.
const TEST = Boolean(process.env.ARCHIVE_TEST);
// Started by Windows at login: stay in the tray without showing the window.
const START_HIDDEN = process.argv.includes("--hidden");

// App settings (only the data folder location) live in %APPDATA%\Archive\config.json,
// outside both the program folder and the data folder, so updates never touch them.
// ARCHIVE_USER_DATA / ARCHIVE_DATA_DIR let tests run against a separate folder.
if (process.env.ARCHIVE_USER_DATA) app.setPath("userData", process.env.ARCHIVE_USER_DATA);
const configFile = () => path.join(app.getPath("userData"), "config.json");
const defaultDataDir = () => process.env.ARCHIVE_DATA_DIR || path.join(app.getPath("documents"), "Archive 데이터");

function readConfig() {
  try { return JSON.parse(fs.readFileSync(configFile(), "utf8")); } catch { return {}; }
}
function writeConfig(config) {
  fs.mkdirSync(path.dirname(configFile()), { recursive: true });
  fs.writeFileSync(configFile(), JSON.stringify(config, null, 2), "utf8");
}

let storage;
let win;
let allowClose = false;
let quitting = false;
let tray = null;
let trayHintShown = false;

// ---------- Desktop settings (this PC only; kept in %APPDATA%\Archive\config.json) ----------
const DESKTOP_DEFAULTS = {
  autoStart: true,
  closeToTray: true,
  shortcuts: { newMemo: "Control+Alt+A", showMemos: "Control+Alt+S", calendar: "Control+Alt+H" }
};
const SHORTCUT_NAMES = { newMemo: "빠른 메모 스티커", showMemos: "빠른 메모 목록 열기", calendar: "달력(월) 열기" };
function desktopSettings() {
  const config = readConfig();
  return {
    autoStart: typeof config.autoStart === "boolean" ? config.autoStart : DESKTOP_DEFAULTS.autoStart,
    closeToTray: typeof config.closeToTray === "boolean" ? config.closeToTray : DESKTOP_DEFAULTS.closeToTray,
    shortcuts: { ...DESKTOP_DEFAULTS.shortcuts, ...(config.shortcuts || {}) }
  };
}
function applyAutoStart(on) {
  // Only the installed app registers itself; a dev run would register electron.exe.
  if (!app.isPackaged || TEST) return;
  app.setLoginItemSettings({ openAtLogin: on, args: ["--hidden"] });
}

// ---------- Global shortcuts ----------
const shortcutActions = {
  newMemo: () => openSticky(),
  showMemos: () => { showMain(); sendToPage({ type: "open-quick" }); },
  calendar: () => { showMain(); sendToPage({ type: "open-calendar" }); }
};
let shortcutStatus = {};
// Registers all shortcuts; returns {name: true/false}. false = another program already uses that combination.
function registerShortcuts(shortcuts) {
  if (TEST) return {};
  globalShortcut.unregisterAll();
  const status = {};
  for (const [name, accelerator] of Object.entries(shortcuts)) {
    try { status[name] = globalShortcut.register(accelerator, shortcutActions[name]); }
    catch { status[name] = false; }
  }
  return status;
}
function warnShortcutClash(status, shortcuts) {
  const failed = Object.keys(status).filter(name => status[name] === false);
  if (!failed.length || !Notification.isSupported()) return;
  const list = failed.map(name => SHORTCUT_NAMES[name] + " (" + shortcuts[name].replace(/Control/g, "Ctrl") + ")").join(", ");
  const note = new Notification({ title: "Archive 단축키 확인", body: list + " — 다른 프로그램이 이미 쓰고 있습니다. 설정에서 다른 조합으로 바꿔 주세요." });
  note.on("click", () => { showMain(); sendToPage({ type: "open-settings" }); });
  note.show();
}

// ---------- Messages to the page (queued until the page says it is ready) ----------
let pageReady = false;
const pendingCommands = [];
function sendToPage(command) {
  if (pageReady && win && !win.isDestroyed()) win.webContents.send("app:command", command);
  else pendingCommands.push(command);
}
ipcMain.on("app:ready", event => {
  if (!win || event.sender !== win.webContents) return;
  pageReady = true;
  while (pendingCommands.length) win.webContents.send("app:command", pendingCommands.shift());
});

// ---------- Window, tray and icon ----------
// A small "A" on a blue rounded square, drawn in code so no image file is needed.
function appIcon(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const glyph = ["..XXX..", ".X...X.", "X.....X", "X.....X", "XXXXXXX", "X.....X", "X.....X"];
  const scale = Math.max(1, Math.floor(size / 10));
  const left = Math.floor((size - 7 * scale) / 2), top = Math.floor((size - 7 * scale) / 2);
  const radius = size * 0.22;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = Math.max(radius - x - .5, 0, x + .5 - (size - radius)), dy = Math.max(radius - y - .5, 0, y + .5 - (size - radius));
    if (dx * dx + dy * dy > radius * radius) continue;
    const gx = Math.floor((x - left) / scale), gy = Math.floor((y - top) / scale);
    const letter = x >= left && y >= top && gy < 7 && gx < 7 && glyph[gy][gx] === "X";
    const offset = (y * size + x) * 4; // BGRA
    if (letter) { pixels[offset] = 255; pixels[offset + 1] = 255; pixels[offset + 2] = 255; }
    else { pixels[offset] = 0xe2; pixels[offset + 1] = 0x83; pixels[offset + 2] = 0x23; }
    pixels[offset + 3] = 255;
  }
  return nativeImage.createFromBitmap(pixels, { width: size, height: size });
}
// Bring the main window to the front on the monitor where the mouse is.
function showMain() {
  if (!win || win.isDestroyed()) return;
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const bounds = win.getBounds();
  const cx = bounds.x + bounds.width / 2, cy = bounds.y + bounds.height / 2;
  if (cx < area.x || cx > area.x + area.width || cy < area.y || cy > area.y + area.height) {
    const maximized = win.isMaximized();
    if (maximized) win.unmaximize();
    const width = Math.min(bounds.width, area.width), height = Math.min(bounds.height, area.height);
    win.setBounds({ x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2), width, height });
    if (maximized) win.maximize();
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.setAlwaysOnTop(true);
  win.focus();
  win.moveTop();
  setTimeout(() => { if (win && !win.isDestroyed()) win.setAlwaysOnTop(false); }, 400);
}
function quitApp() {
  quitting = true;
  app.quit();
}
function createTray() {
  if (TEST) return;
  tray = new Tray(appIcon(32));
  tray.setToolTip("Archive");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Archive 열기", click: showMain },
    { label: "빠른 메모 새로 쓰기", click: () => openSticky() },
    { label: "빠른 메모 목록", click: shortcutActions.showMemos },
    { label: "달력", click: shortcutActions.calendar },
    { type: "separator" },
    { label: "설정", click: () => { showMain(); sendToPage({ type: "open-settings" }); } },
    { type: "separator" },
    { label: "종료", click: quitApp }
  ]));
  tray.on("click", showMain);
}

// The page writes about 1 s after typing stops; ask it to hand over what is pending now,
// then wait for the file write. (Used before hiding, closing, reloading or swapping data.)
function flushPage() {
  return new Promise(resolve => {
    if (!win || win.isDestroyed() || !pageReady) { resolve(); return; }
    let timer = null;
    const onFlushed = event => { if (event.sender === win.webContents) done(); };
    const done = () => { clearTimeout(timer); ipcMain.removeListener("app:flushed", onFlushed); resolve(); };
    timer = setTimeout(done, 800);
    ipcMain.on("app:flushed", onFlushed);
    win.webContents.send("app:command", { type: "flush" });
  }).then(() => storage.flush());
}

function uiFile() {
  return app.isPackaged
    ? path.join(process.resourcesPath, "ui", "index.html")
    : path.join(__dirname, "ui", "index.html");
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 380,
    minHeight: 500,
    title: "Archive",
    icon: appIcon(64),
    show: !START_HIDDEN,
    backgroundColor: "#ffffff",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });
  win.loadFile(uiFile());
  win.webContents.on("did-start-loading", () => { pageReady = false; });

  // The app never navigates away; web links open in the default browser.
  win.webContents.on("will-navigate", event => event.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });

  win.on("close", event => {
    // X button with "닫아도 트레이에 남겨두기": hide instead of quitting, so shortcuts keep working.
    if (!quitting && tray && desktopSettings().closeToTray) {
      event.preventDefault();
      win.hide();
      flushPage();
      if (!trayHintShown && Notification.isSupported()) {
        trayHintShown = true;
        new Notification({ title: "Archive는 트레이에서 계속 실행 중입니다", body: "시계 옆 아이콘을 누르면 다시 열립니다. 완전히 끄려면 아이콘 메뉴의 ‘종료’를 누르세요." }).show();
      }
      return;
    }
    // Make sure the last change reaches the disk before the window closes.
    if (allowClose) return;
    event.preventDefault();
    flushPage().finally(() => { allowClose = true; quitting = true; win.close(); });
  });
  win.on("closed", () => { win = null; app.quit(); });
}

// ---------- 사내 웹 (test): company web pages shown inside the main window ----------
// A separate view, not the Archive page itself: no preload (so a web page can never reach Archive's data
// or files), sandboxed, its own cookie / login storage ("persist:intranet"), http(s) only,
// camera / microphone / location / notifications refused, new windows open in the same view.
let webView = null;
function sendWebState(extra = {}) {
  if (!webView || !win || win.isDestroyed()) return;
  const contents = webView.webContents;
  win.webContents.send("web:state", { url: contents.getURL(), title: contents.getTitle(), loading: contents.isLoading(),
    canGoBack: contents.navigationHistory.canGoBack(), canGoForward: contents.navigationHistory.canGoForward(), ...extra });
}
function ensureWebView() {
  if (webView || !win) return webView;
  webView = new WebContentsView({ webPreferences: { partition: "persist:intranet", contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false, webSecurity: true } });
  const contents = webView.webContents;
  contents.session.setPermissionRequestHandler((_contents, permission, callback) => callback(["clipboard-sanitized-write", "fullscreen"].includes(permission)));
  contents.on("will-navigate", (event, url) => { if (!/^https?:\/\//i.test(url)) event.preventDefault(); });
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) contents.loadURL(url);
    return { action: "deny" };
  });
  for (const name of ["did-navigate", "did-navigate-in-page", "page-title-updated", "did-start-loading", "did-stop-loading"]) contents.on(name, () => sendWebState());
  contents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
    if (isMainFrame && code !== -3) sendWebState({ error: description + " (" + code + ")", url });
  });
  webView.setVisible(false);
  win.contentView.addChildView(webView);
  return webView;
}
ipcMain.handle("web:open", (_event, url) => {
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return false;
  ensureWebView()?.webContents.loadURL(url).catch(() => {});
  return true;
});
ipcMain.on("web:bounds", (_event, rect) => {
  if (!webView) return;
  if (!rect) { webView.setVisible(false); return; }
  webView.setBounds({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.max(0, Math.round(rect.width)), height: Math.max(0, Math.round(rect.height)) });
  webView.setVisible(true);
});
ipcMain.on("web:nav", (_event, action) => {
  const contents = webView?.webContents;
  if (!contents) return;
  if (action === "back" && contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
  else if (action === "forward" && contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward();
  else if (action === "reload") contents.reload();
  else if (action === "stop") contents.stop();
  else if (action === "external" && /^https?:\/\//i.test(contents.getURL())) shell.openExternal(contents.getURL());
});

// ---------- Sticky quick-memo window ----------
function openSticky() {
  const point = screen.getCursorScreenPoint();
  const area = screen.getDisplayNearestPoint(point).workArea;
  const width = 340, height = 300;
  const x = Math.min(Math.max(point.x - 30, area.x + 8), area.x + area.width - width - 8);
  const y = Math.min(Math.max(point.y - 20, area.y + 8), area.y + area.height - height - 8);
  const sticky = new BrowserWindow({
    x, y, width, height, minWidth: 260, minHeight: 200,
    frame: false, alwaysOnTop: true, skipTaskbar: true, show: false, title: "빠른 메모", icon: appIcon(64),
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#23211a" : "#fffdf3",
    webPreferences: { preload: path.join(__dirname, "preload-sticky.js"), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false }
  });
  sticky.loadFile(path.join(__dirname, "sticky.html"));
  sticky.webContents.on("will-navigate", event => event.preventDefault());
  sticky.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  sticky.once("ready-to-show", () => { sticky.show(); sticky.focus(); });
  return sticky;
}
ipcMain.handle("sticky:save", (_event, memo) => {
  if (!memo || typeof memo !== "object") return false;
  const title = String(memo.title || "").slice(0, 120), body = String(memo.body || "").slice(0, 5000);
  if (!title.trim() && !body.trim()) return false;
  sendToPage({ type: "quick-memo", memo: { title, body } });
  return true;
});
ipcMain.on("sticky:close", event => BrowserWindow.fromWebContents(event.sender)?.close());
ipcMain.on("sticky:open-list", () => shortcutActions.showMemos());

// ---------- Settings page ↔ app ----------
ipcMain.handle("desktop:get", () => ({ settings: desktopSettings(), status: shortcutStatus, packaged: app.isPackaged }));
ipcMain.handle("desktop:set", (_event, partial) => {
  const config = readConfig();
  const rejected = [];
  if (partial && typeof partial.autoStart === "boolean") {
    config.autoStart = partial.autoStart;
    applyAutoStart(partial.autoStart);
  }
  if (partial && typeof partial.closeToTray === "boolean") config.closeToTray = partial.closeToTray;
  if (partial && partial.shortcuts && typeof partial.shortcuts === "object") {
    const next = { ...desktopSettings().shortcuts };
    for (const [name, accelerator] of Object.entries(partial.shortcuts)) {
      if (!(name in next) || typeof accelerator !== "string" || !/^(Control|Alt|Shift)(\+(Control|Alt|Shift))*\+([A-Z0-9]|F[1-9]|F1[0-2])$/.test(accelerator)) continue;
      const previous = next[name];
      next[name] = accelerator;
      const status = registerShortcuts(next);
      if (status[name] === false) { rejected.push(name); next[name] = previous; }
    }
    config.shortcuts = next;
  }
  writeConfig(config);
  shortcutStatus = registerShortcuts(desktopSettings().shortcuts);
  return { settings: desktopSettings(), status: shortcutStatus, rejected, packaged: app.isPackaged };
});

async function reloadWithFlush() {
  await flushPage();
  win.webContents.reload();
}

// Image files travel with the data when the data folder changes (existing files are kept, never overwritten).
async function copyAttachments(target) {
  if (!fs.existsSync(storage.attachDir)) return;
  await fsp.cp(storage.attachDir, path.join(target, "attachments"), { recursive: true, force: false, errorOnExist: false });
}
async function chooseDataFolder() {
  const picked = await dialog.showOpenDialog(win, {
    title: "데이터 폴더 선택",
    defaultPath: storage.dir,
    properties: ["openDirectory", "createDirectory"]
  });
  if (picked.canceled || !picked.filePaths[0]) return;
  const target = picked.filePaths[0];
  if (path.resolve(target) === path.resolve(storage.dir)) return;
  await flushPage();
  const targetFile = path.join(target, DATA_FILE);
  if (fs.existsSync(targetFile)) {
    const answer = await dialog.showMessageBox(win, {
      type: "question",
      title: "데이터 폴더 변경",
      message: "선택한 폴더에 이미 Archive 데이터가 있습니다.",
      detail: target,
      buttons: ["그 폴더의 데이터 사용", "현재 데이터로 바꾸기", "취소"],
      defaultId: 0,
      cancelId: 2,
      noLink: true
    });
    if (answer.response === 2) return;
    if (answer.response === 1) {
      const other = new Storage(target);
      await other.backup("replaced-" + timeStamp());
      if (fs.existsSync(storage.file)) await fsp.copyFile(storage.file, targetFile);
      await copyAttachments(target);
    }
  } else {
    await fsp.mkdir(path.join(target, "backups"), { recursive: true });
    if (fs.existsSync(storage.file)) await fsp.copyFile(storage.file, targetFile);
    await copyAttachments(target);
  }
  writeConfig({ ...readConfig(), dataDir: target });
  storage.setDir(target);
  await dialog.showMessageBox(win, {
    type: "info",
    title: "데이터 폴더 변경",
    message: "데이터 폴더를 바꿨습니다.",
    detail: target + "\n\n이전 폴더의 파일은 지우지 않고 그대로 두었습니다."
  });
  await reloadWithFlush();
}

async function importData() {
  const picked = await dialog.showOpenDialog(win, {
    title: "가져올 데이터 파일 선택 (JSON)",
    filters: [{ name: "Archive 데이터", extensions: ["json"] }],
    properties: ["openFile"]
  });
  if (picked.canceled || !picked.filePaths[0]) return;
  let incoming;
  try {
    incoming = JSON.parse(await fsp.readFile(picked.filePaths[0], "utf8"));
    if (!isWorkspace(incoming)) throw new Error("Archive 데이터 형식이 아닙니다.");
  } catch (error) {
    dialog.showMessageBox(win, { type: "error", title: "가져오기 실패", message: "이 파일을 가져올 수 없습니다.", detail: String(error.message || error) });
    return;
  }
  const answer = await dialog.showMessageBox(win, {
    type: "warning",
    title: "데이터 가져오기",
    message: "현재 작업공간을 선택한 파일의 내용으로 바꿉니다.",
    detail: "현재 데이터는 backups 폴더에 먼저 보관합니다.",
    buttons: ["가져오기", "취소"],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  });
  if (answer.response !== 0) return;
  await flushPage();
  await storage.backup("before-import-" + timeStamp());
  incoming.version = Math.max(Number(incoming.version) || 0, 1);
  await storage.writeNow((await storage.externalizeImages(JSON.stringify(incoming))).text);
  await reloadWithFlush();
}

async function exportData() {
  await flushPage();
  const picked = await dialog.showSaveDialog(win, {
    title: "데이터 내보내기",
    defaultPath: path.join(app.getPath("documents"), "Archive-백업-" + timeStamp() + ".json"),
    filters: [{ name: "Archive 데이터", extensions: ["json"] }]
  });
  if (picked.canceled || !picked.filePath) return;
  const exported = await storage.inlineImages(await fsp.readFile(storage.file, "utf8"));
  await fsp.writeFile(picked.filePath, exported.text, "utf8");
  shell.showItemInFolder(picked.filePath);
}

function showAbout() {
  dialog.showMessageBox(win, {
    type: "info",
    title: "Archive 정보",
    message: "Archive " + app.getVersion(),
    detail: "데이터 형식 버전: " + DATA_VERSION + "\n데이터 폴더: " + storage.dir +
      "\n\n앱을 업데이트해도 데이터 폴더의 파일은 바뀌지 않습니다."
  });
}

function buildMenu() {
  const template = [
    {
      label: "파일",
      submenu: [
        { label: "데이터 폴더 열기", click: () => shell.openPath(storage.dir) },
        { label: "백업 폴더 열기", click: () => shell.openPath(storage.backupDir) },
        { type: "separator" },
        { label: "데이터 가져오기 (JSON)…", click: importData },
        { label: "데이터 내보내기 (JSON)…", click: exportData },
        { type: "separator" },
        { label: "종료", click: quitApp }
      ]
    },
    {
      label: "설정",
      submenu: [
        { label: "데이터 폴더 변경…", click: chooseDataFolder }
      ]
    },
    {
      label: "보기",
      submenu: [
        { label: "새로고침", accelerator: "F5", click: reloadWithFlush },
        { type: "separator" },
        { label: "확대", role: "zoomIn" },
        { label: "축소", role: "zoomOut" },
        { label: "원래 크기", role: "resetZoom" },
        { type: "separator" },
        { label: "전체 화면", role: "togglefullscreen" }
      ]
    },
    {
      label: "도움말",
      submenu: [
        { label: "Archive 정보", click: showAbout },
        { label: "개발자 도구", role: "toggleDevTools" }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// --- renderer bridge ---
ipcMain.handle("workspace:load", async () => {
  try {
    await storage.dailyBackup();
    const result = await storage.load();
    return { ...result, dataDir: storage.dir, lastBackup: await storage.lastBackupTime() };
  } catch (error) {
    return { data: null, error: String(error.message || error), dataDir: storage.dir };
  }
});
// Images: page ↔ attachments folder.
ipcMain.handle("images:externalize", async (_event, text) => {
  if (typeof text !== "string") return { text: "", count: 0 };
  try { return await storage.externalizeImages(text); }
  catch (error) { return { text, count: 0, error: String(error.message || error) }; }
});
ipcMain.handle("images:inline", async (_event, text) => {
  if (typeof text !== "string") return { text: "", count: 0 };
  return storage.inlineImages(text);
});
// Puts a note image on the Windows clipboard as a picture (for PowerPoint, Excel, …).
// PNG and JPEG are read here; other formats return false and the page converts them itself.
ipcMain.handle("images:copy", async (_event, src) => {
  if (typeof src !== "string") return false;
  let image = null;
  if (src.startsWith(IMAGE_URL)) {
    const file = storage.imagePath(src.slice(IMAGE_URL.length));
    if (file && fs.existsSync(file)) image = nativeImage.createFromPath(file);
  } else if (/^data:image\/(png|jpeg);base64,/.test(src)) image = nativeImage.createFromDataURL(src);
  if (!image || image.isEmpty()) return false;
  // Electron 45+: written as image/png, which Windows also offers as Bitmap/DIB to Office.
  await clipboard.write([new ClipboardItem({ "image/png": new Blob([image.toPNG()], { type: "image/png" }) })]);
  return true;
});
ipcMain.handle("workspace:save", async (_event, text) => {
  if (typeof text !== "string") return { ok: false, error: "잘못된 데이터" };
  try {
    await storage.save(text);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
});

// Only one window may write the data file at a time.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => showMain());
  app.on("before-quit", () => { quitting = true; });
  app.on("will-quit", () => globalShortcut.unregisterAll());
  app.whenReady().then(() => {
    // Serve attachment images to the page (only names made by the app: sha256 + image extension).
    protocol.handle("archive-img", request => {
      const url = new URL(request.url);
      const file = url.host === "attachments" ? storage?.imagePath(decodeURIComponent(url.pathname.slice(1))) : null;
      if (!file || !fs.existsSync(file)) return new Response("not found", { status: 404 });
      return net.fetch(pathToFileURL(file).toString());
    });
    const config = readConfig();
    let dataDir = config.dataDir || defaultDataDir();
    if (config.dataDir && !fs.existsSync(config.dataDir)) {
      // e.g. a network drive that is not connected: never silently switch to other data.
      const choice = dialog.showMessageBoxSync({
        type: "warning",
        title: "데이터 폴더를 찾을 수 없음",
        message: "설정한 데이터 폴더에 연결할 수 없습니다.",
        detail: config.dataDir + "\n\n네트워크 드라이브라면 연결한 뒤 다시 실행하세요.",
        buttons: ["종료", "기본 폴더(문서\\Archive 데이터)로 열기"],
        defaultId: 0,
        cancelId: 0,
        noLink: true
      });
      if (choice === 0) { app.quit(); return; }
      dataDir = defaultDataDir();
    }
    storage = new Storage(dataDir);
    app.setAppUserModelId("local.archive.workspace");
    buildMenu();
    createWindow();
    createTray();
    const desktop = desktopSettings();
    applyAutoStart(desktop.autoStart);
    shortcutStatus = registerShortcuts(desktop.shortcuts);
    warnShortcutClash(shortcutStatus, desktop.shortcuts);
    if (TEST || process.env.ARCHIVE_EXPOSE) global.__archiveTest = { openSticky, sendToPage, desktopSettings, shortcutStatus: () => shortcutStatus, hasTray: () => Boolean(tray) };
  });
  // With the tray the app keeps running when windows close; without it, closing the main window quits.
  app.on("window-all-closed", () => { if (!tray || quitting) app.quit(); });
}
