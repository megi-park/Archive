const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require("electron");
const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const { Storage, DATA_VERSION, DATA_FILE, isWorkspace, timeStamp } = require("./storage");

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

  // The app never navigates away; web links open in the default browser.
  win.webContents.on("will-navigate", event => event.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });

  // Make sure the last change reaches the disk before the window closes.
  win.on("close", event => {
    if (allowClose) return;
    event.preventDefault();
    storage.flush().finally(() => { allowClose = true; win.close(); });
  });
}

async function reloadWithFlush() {
  await storage.flush();
  win.webContents.reload();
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
  await storage.flush();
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
    }
  } else {
    await fsp.mkdir(path.join(target, "backups"), { recursive: true });
    if (fs.existsSync(storage.file)) await fsp.copyFile(storage.file, targetFile);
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
  await storage.flush();
  await storage.backup("before-import-" + timeStamp());
  await storage.writeNow(JSON.stringify(incoming));
  await reloadWithFlush();
}

async function exportData() {
  await storage.flush();
  const picked = await dialog.showSaveDialog(win, {
    title: "데이터 내보내기",
    defaultPath: path.join(app.getPath("documents"), "Archive-백업-" + timeStamp() + ".json"),
    filters: [{ name: "Archive 데이터", extensions: ["json"] }]
  });
  if (picked.canceled || !picked.filePath) return;
  await fsp.copyFile(storage.file, picked.filePath);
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
        { label: "종료", role: "quit" }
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
    return { ...result, dataDir: storage.dir };
  } catch (error) {
    return { data: null, error: String(error.message || error), dataDir: storage.dir };
  }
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
  app.on("second-instance", () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.whenReady().then(() => {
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
    buildMenu();
    createWindow();
  });
  app.on("window-all-closed", () => app.quit());
}
