// Data storage for Archive. The app never deletes workspace data:
// it only writes workspace.json (atomically) and adds backups next to it.
const fs = require("fs");
const fsp = fs.promises;
const path = require("path");

// Bump this when the data format changes, and add a step to `migrations`.
const DATA_VERSION = 1;
const KEEP_DAILY_BACKUPS = 30;
const DATA_FILE = "workspace.json";

// migrations[n] upgrades data from version n to n + 1. Steps only add missing
// fields; they never remove or rewrite what the user entered.
const migrations = {
  0: data => {
    for (const key of ["items", "notes", "lotNotes", "projects", "columns", "links"])
      if (!Array.isArray(data[key])) data[key] = [];
    for (const item of data.items) {
      if (!Array.isArray(item.tags)) item.tags = [];
      if (typeof item.owner !== "string") item.owner = "";
    }
    return data;
  }
};

function stamp(date = new Date()) {
  const pad = n => String(n).padStart(2, "0");
  return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
}
function timeStamp(date = new Date()) {
  const pad = n => String(n).padStart(2, "0");
  return stamp(date) + "_" + pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds());
}
function isWorkspace(data) {
  return data && typeof data === "object" &&
    ["items", "notes", "projects", "columns", "links"].every(key => Array.isArray(data[key]));
}

class Storage {
  constructor(dataDir) {
    this.setDir(dataDir);
    this.pending = null;      // latest JSON text waiting to be written
    this.writing = null;      // promise of the write in progress
  }
  setDir(dataDir) {
    this.dir = dataDir;
    this.file = path.join(dataDir, DATA_FILE);
    this.backupDir = path.join(dataDir, "backups");
  }
  async ensureDirs() {
    await fsp.mkdir(this.backupDir, { recursive: true });
  }
  async backup(label) {
    if (!fs.existsSync(this.file)) return null;
    await this.ensureDirs();
    const target = path.join(this.backupDir, "workspace-" + label + ".json");
    await fsp.copyFile(this.file, target);
    return target;
  }
  // One backup per day on launch (the first launch of the day keeps that morning's state).
  async dailyBackup() {
    if (!fs.existsSync(this.file)) return;
    await this.ensureDirs();
    const target = path.join(this.backupDir, "workspace-" + stamp() + ".json");
    if (!fs.existsSync(target)) await fsp.copyFile(this.file, target);
    const daily = (await fsp.readdir(this.backupDir))
      .filter(name => /^workspace-\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort();
    for (const name of daily.slice(0, Math.max(0, daily.length - KEEP_DAILY_BACKUPS)))
      await fsp.unlink(path.join(this.backupDir, name)).catch(() => {});
  }
  // Returns {data, version, notice}. data is null on first run.
  async load() {
    await this.ensureDirs();
    if (!fs.existsSync(this.file)) return { data: null, version: DATA_VERSION, firstRun: true };
    let data;
    try {
      data = JSON.parse(await fsp.readFile(this.file, "utf8"));
      if (!isWorkspace(data)) throw new Error("형식이 올바르지 않습니다.");
    } catch (error) {
      // Keep the unreadable file untouched under a new name and fall back to the newest backup.
      const kept = path.join(this.dir, "workspace.unreadable-" + timeStamp() + ".json");
      await fsp.rename(this.file, kept);
      const restored = await this.newestBackup();
      if (restored) await fsp.copyFile(restored, this.file);
      const result = restored ? await this.load() : { data: null, version: DATA_VERSION, firstRun: true };
      result.notice = "workspace.json을 읽을 수 없어 " + path.basename(kept) + "(으)로 보관했습니다. " +
        (restored ? path.basename(restored) + " 백업에서 복원했습니다." : "새 작업공간으로 시작합니다.");
      return result;
    }
    const fileVersion = Number.isInteger(data.version) ? data.version : 0;
    let notice = "";
    if (fileVersion < DATA_VERSION) {
      await this.backup("before-v" + DATA_VERSION + "-" + timeStamp());
      let version = fileVersion;
      while (version < DATA_VERSION) {
        data = (migrations[version] || (d => d))(data);
        version++;
      }
      data.version = DATA_VERSION;
      await this.writeNow(JSON.stringify(data));
      notice = "데이터를 새 형식(v" + DATA_VERSION + ")으로 변환했습니다. 변환 전 파일은 backups 폴더에 있습니다.";
    } else if (fileVersion > DATA_VERSION) {
      notice = "이 데이터는 더 새로운 버전의 Archive에서 저장되었습니다. 앱을 최신 버전으로 업데이트하세요.";
    }
    return { data, version: Math.max(fileVersion, DATA_VERSION), notice };
  }
  // When the newest backup file was made (creation time; a copied file keeps the original's modified time).
  async lastBackupTime() {
    if (!fs.existsSync(this.backupDir)) return null;
    let newest = 0;
    for (const name of await fsp.readdir(this.backupDir)) {
      if (!name.endsWith(".json")) continue;
      const info = await fsp.stat(path.join(this.backupDir, name)).catch(() => null);
      if (!info) continue;
      newest = Math.max(newest, info.birthtimeMs || info.mtimeMs);
    }
    return newest ? new Date(newest).toISOString() : null;
  }
  async newestBackup() {
    if (!fs.existsSync(this.backupDir)) return null;
    const names = (await fsp.readdir(this.backupDir)).filter(name => name.endsWith(".json"));
    let newest = null;
    for (const name of names) {
      const full = path.join(this.backupDir, name);
      try {
        if (!isWorkspace(JSON.parse(await fsp.readFile(full, "utf8")))) continue;
        const time = (await fsp.stat(full)).mtimeMs;
        if (!newest || time > newest.time) newest = { full, time };
      } catch { /* skip unreadable backups */ }
    }
    return newest?.full ?? null;
  }
  // Write to a temp file first, then swap it in, so a crash never leaves half a file.
  async writeNow(text) {
    await this.ensureDirs();
    const temp = this.file + ".tmp";
    await fsp.writeFile(temp, text, "utf8");
    for (let attempt = 0; ; attempt++) {
      try { await fsp.rename(temp, this.file); return; }
      catch (error) {
        // OneDrive or antivirus can lock the file briefly.
        if (attempt >= 5) throw error;
        await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)));
      }
    }
  }
  // Saves are queued: only the latest pending text is written.
  save(text) {
    this.pending = text;
    if (!this.writing) this.writing = this.drain();
    return this.writing;
  }
  async drain() {
    try {
      while (this.pending !== null) {
        const text = this.pending;
        this.pending = null;
        await this.writeNow(text);
      }
    } finally {
      this.writing = null;
    }
  }
  async flush() {
    while (this.writing) await this.writing.catch(() => {});
  }
}

module.exports = { Storage, DATA_VERSION, DATA_FILE, isWorkspace, stamp, timeStamp };
