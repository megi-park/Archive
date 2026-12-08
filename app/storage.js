// Data storage for Archive. The app never deletes workspace data:
// it only writes workspace.json (atomically) and adds backups next to it.
const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const crypto = require("crypto");

// Bump this when the data format changes, and add a step to `migrations`.
// v2 (1.2.0): images live as files in <data folder>/attachments instead of inside workspace.json.
// v3 (1.4.0): every record has a unique text id (not 1, 2, 3…), createdAt / updatedAt, projects have
//             ids, and removed records leave a deletion record. The page (Archive-HTML.html,
//             upgradeWorkspace) does the conversion when it opens the data; here the step only makes
//             the full backup first (backups/workspace-before-v3-….json).
const DATA_VERSION = 3;
const ATTACHMENTS = "attachments";
// How notes point at an image file. The app serves these through its own "archive-img" protocol.
const IMAGE_URL = "archive-img://attachments/";
const IMAGE_NAME = /^[a-f0-9]{64}\.(png|jpg|gif|webp|bmp)$/;
const DATA_IMAGE = /data:image\/(png|jpeg|gif|webp|bmp);base64,([A-Za-z0-9+/=]+)/g;
const IMAGE_REF = /archive-img:\/\/attachments\/([a-f0-9]{64}\.(?:png|jpg|gif|webp|bmp))/g;
const EXTENSION = { png: "png", jpeg: "jpg", gif: "gif", webp: "webp", bmp: "bmp" };
const MIME = { png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp" };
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
  },
  // 2 → 3: converted by the page (see DATA_VERSION above); nothing is removed or rewritten here.
  2: data => data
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
    this.attachDir = path.join(dataDir, ATTACHMENTS);
  }
  // ---------- Images as files ----------
  // Writes one image (named by its content, so the same image is stored once), then reads it back
  // and compares byte for byte. Throws if anything does not match.
  async saveImage(buffer, type) {
    const extension = EXTENSION[type];
    if (!extension || !buffer.length) throw new Error("지원하지 않는 이미지 형식입니다.");
    const name = crypto.createHash("sha256").update(buffer).digest("hex") + "." + extension;
    const file = path.join(this.attachDir, name);
    await fsp.mkdir(this.attachDir, { recursive: true });
    const existing = await fsp.readFile(file).catch(() => null);
    if (!existing || !existing.equals(buffer)) {
      await fsp.writeFile(file + ".tmp", buffer);
      await fsp.rename(file + ".tmp", file);
      const check = await fsp.readFile(file);
      if (!check.equals(buffer)) throw new Error("이미지 저장 확인에 실패했습니다: " + name);
    }
    return IMAGE_URL + name;
  }
  // Moves every inline image (data:image/…;base64) in a JSON/HTML text into attachments.
  // Returns the text with references instead; the text is unchanged unless every image succeeded.
  async externalizeImages(text) {
    const found = new Map();
    for (const match of text.matchAll(DATA_IMAGE)) {
      if (found.has(match[0])) continue;
      found.set(match[0], await this.saveImage(Buffer.from(match[2], "base64"), match[1]));
    }
    let result = text;
    for (const [inline, reference] of found) result = result.split(inline).join(reference);
    return { text: result, count: found.size };
  }
  // The reverse, for exports that must carry their images (sharing a JSON with someone else).
  async inlineImages(text) {
    const names = new Set([...text.matchAll(IMAGE_REF)].map(match => match[1]));
    let result = text;
    for (const name of names) {
      const buffer = await fsp.readFile(path.join(this.attachDir, name)).catch(() => null);
      if (!buffer) continue;
      result = result.split(IMAGE_URL + name).join("data:" + MIME[name.split(".").pop()] + ";base64," + buffer.toString("base64"));
    }
    return { text: result, count: names.size };
  }
  imagePath(name) {
    return IMAGE_NAME.test(name) ? path.join(this.attachDir, name) : null;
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
      // Full copy first (images included), so nothing can be lost whatever happens next.
      await this.backup("before-v" + DATA_VERSION + "-" + timeStamp());
      const original = data;
      try {
        let version = fileVersion;
        let moved = 0;
        while (version < DATA_VERSION) {
          if (version === 1) {
            // v1 → v2: images out of the JSON into attachments (each one written and checked).
            const result = await this.externalizeImages(JSON.stringify(data));
            data = JSON.parse(result.text);
            moved = result.count;
          } else data = (migrations[version] || (d => d))(data);
          version++;
        }
        data.version = DATA_VERSION;
        await this.writeNow(JSON.stringify(data));
        notice = "데이터를 새 형식(v" + DATA_VERSION + ")으로 바꿨습니다." +
          (moved ? " 이미지 " + moved + "개를 attachments 폴더로 옮겼습니다." : "") + " 바꾸기 전 파일은 backups 폴더에 있습니다.";
      } catch (error) {
        // Keep using the data exactly as it was; the next start tries again.
        return { data: original, version: fileVersion, notice: "이미지를 attachments 폴더로 옮기지 못했습니다 (" + error.message + "). 데이터는 그대로이며 다음 실행 때 다시 시도합니다." };
      }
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
        let text = this.pending;
        this.pending = null;
        // Safety net: an inline image that slipped through is moved to attachments before writing.
        // If the folder cannot be written, save with the images still inside rather than not saving.
        if (text.includes("data:image/")) text = await this.externalizeImages(text).then(result => result.text, () => text);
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

module.exports = { Storage, DATA_VERSION, DATA_FILE, IMAGE_URL, isWorkspace, stamp, timeStamp };
