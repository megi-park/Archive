// Typing-speed check on the real exe with months of dummy data. Never touches your real data.
// Run:  node scripts/perf-typing.js        (needs dist\win-unpacked from: npx electron-builder --win dir --x64)
//
// Per day it adds: 3 notes (about 1,500 characters each, 5 pasted screenshots each = 15 images),
// 4 일정/할 일, and every week one plan with 8 steps. Then it opens today's note (5 full-size
// screenshots) and types into it with real key events, measuring how long each key takes to show.
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");

const EXE = path.join(__dirname, "..", "dist", "win-unpacked", "Archive.exe");
const SCENARIOS = [["1주", 7], ["1개월", 30], ["6개월", 182], ["1년", 365], ["3년(참고)", 1095]]
  .filter(([, days]) => !process.env.PERF_DAYS || process.env.PERF_DAYS.split(",").includes(String(days)));
const IMAGES_PER_DAY = 15, NOTES_PER_DAY = 3, ITEMS_PER_DAY = 4;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// ---------- PNG writer (no dependencies) ----------
function png(width, height, pixel) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) pixel(x, y, raw, row + 1 + x * 3);
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
// A screenshot-like picture: window bars, text-like lines, a chart area and some noise.
function screenshot(seed) {
  let s = seed;
  const rand = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const lines = Array.from({ length: 60 }, () => rand());
  return png(1600, 900, (x, y, out, i) => {
    let v = 245;
    if (y < 40) v = 60;
    else if (x < 260) v = 230;
    else if (y % 14 < 9 && (x - 300) % 700 < 640 * lines[Math.floor(y / 14) % 60]) v = 40 + ((x * 7 + y * 3 + seed) % 50);
    if (x > 1000 && y > 300 && y < 800) v = 200 - Math.floor(80 * Math.sin((x + seed) / 40)) + (rand() * 20 | 0);
    out[i] = v; out[i + 1] = (v + seed) & 255 ? v : v; out[i + 2] = Math.min(255, v + 10);
  });
}
// Distinct small picture per pasted image (names are content hashes, like the app does).
function tinyImage(n) {
  return png(8, 8, (x, y, out, i) => { out[i] = n & 255; out[i + 1] = (n >> 8) & 255; out[i + 2] = (x * 31 + y * 7 + (n >> 16)) & 255; });
}
function saveImage(dir, buffer) {
  const name = crypto.createHash("sha256").update(buffer).digest("hex") + ".png";
  fs.writeFileSync(path.join(dir, name), buffer);
  return "archive-img://attachments/" + name;
}

// ---------- Dummy workspace ----------
const words = ["설비", "점검", "LOT", "수율", "공정", "조건", "변경", "측정", "결과", "확인", "필요", "회의", "결정", "사항", "담당", "일정",
  "웨이퍼", "불량", "분석", "보고", "개선", "검토", "완료", "진행", "이슈", "온도", "압력", "두께", "균일도", "레시피"];
function sentence(n) {
  let text = "";
  for (let i = 0; i < n; i++) text += words[(n * 7 + i * 13) % words.length] + (i % 9 === 8 ? ". " : " ");
  return text;
}
function buildWorkspace(template, days, attachDir, bigImages) {
  const data = JSON.parse(JSON.stringify(template));
  const now = Date.now();
  let noteId = 1, itemId = 1, flowId = 1, imageNo = 1;
  for (let day = days - 1; day >= 0; day--) {
    const when = new Date(now - day * 86400000);
    const date = when.toISOString().slice(0, 10);
    for (let n = 0; n < NOTES_PER_DAY; n++) {
      const stamp = new Date(when.getTime() - (NOTES_PER_DAY - n) * 600000).toISOString();
      let html = "";
      for (let p = 0; p < 5; p++) {
        // Today's last note gets real full-size screenshots; the rest small stand-ins (only the file size differs).
        const src = day === 0 && n === NOTES_PER_DAY - 1 ? bigImages[p] : saveImage(attachDir, tinyImage(imageNo));
        imageNo++;
        html += "<p>" + sentence(40 + p) + "</p><p>" + sentence(30) + "</p><p><img src=\"" + src + "\" style=\"width:640px\"></p>";
      }
      data.notes.unshift({ id: noteId++, title: date + " 업무 노트 " + (n + 1), html, createdAt: stamp, updatedAt: stamp });
    }
    for (let k = 0; k < ITEMS_PER_DAY; k++) {
      const task = k % 2 === 0;
      data.items.push({ id: itemId++, title: (task ? "할 일 " : "일정 ") + date + " " + k, emoji: "", kind: task ? "task" : "event", date, time: "09:00",
        endDate: "", endTime: "", priority: String(k % 4), project: "프로젝트 " + (day % 6), owner: "담당" + (k % 3), memo: sentence(12),
        tags: ["태그" + (k % 5)], status: task ? ["todo", "doing", "issue", "done"][day % 4] : null, category: task ? "" : "회의", marker: "" });
    }
    if (day % 7 === 0) {
      const steps = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, title: "단계 " + (i + 1), memo: sentence(10), status: ["done", "doing", "issue", "todo"][i % 4], due: date, children: [] }));
      data.flows.push({ id: flowId++, title: date + " 평가 계획", project: "프로젝트 " + (day % 6), purpose: sentence(8), steps, createdAt: when.toISOString(), updatedAt: when.toISOString() });
    }
  }
  data.projects = Array.from({ length: 6 }, (_, i) => "프로젝트 " + i);
  return { data, images: imageNo - 1 };
}

// ---------- Talking to the exe (Chrome DevTools protocol) ----------
async function connect(port) {
  for (let attempt = 0; attempt < 200; attempt++) {
    try {
      const pages = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
      const page = pages.find(entry => entry.type === "page" && entry.url.includes("index.html"));
      if (page) {
        const socket = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
        let id = 0;
        const waiting = new Map();
        socket.onmessage = message => {
          const reply = JSON.parse(message.data);
          if (reply.id && waiting.has(reply.id)) { waiting.get(reply.id)(reply); waiting.delete(reply.id); }
        };
        const send = (method, params = {}) => new Promise(resolve => { waiting.set(++id, resolve); socket.send(JSON.stringify({ id, method, params })); });
        const run = async code => {
          const reply = await send("Runtime.evaluate", { expression: code, awaitPromise: true, returnByValue: true });
          if (reply.result?.exceptionDetails) throw new Error(JSON.stringify(reply.result.exceptionDetails).slice(0, 400));
          return reply.result?.result?.value;
        };
        return { send, run, close: () => socket.close() };
      }
    } catch { /* not up yet */ }
    await wait(100);
  }
  throw new Error("exe did not open a page");
}
function launch(base, port) {
  return spawn(EXE, ["--remote-debugging-port=" + port], {
    env: { ...process.env, ARCHIVE_TEST: "1", ARCHIVE_DATA_DIR: path.join(base, "data"), ARCHIVE_USER_DATA: path.join(base, "userdata") },
    stdio: "ignore"
  });
}
const stats = list => {
  const sorted = [...list].sort((a, b) => a - b);
  const at = q => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : 0;
  return { p50: at(0.5), p95: at(0.95), max: sorted.at(-1) || 0 };
};
const mb = bytes => (bytes / 1048576).toFixed(1) + " MB";

async function scenario(label, days, template, bigImages) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "archive-perf-"));
  const dataDir = path.join(base, "data"), attachDir = path.join(dataDir, "attachments");
  fs.mkdirSync(attachDir, { recursive: true });
  const bigRefs = bigImages.map(buffer => saveImage(attachDir, buffer));
  const { data, images } = buildWorkspace(template, days, attachDir, bigRefs);
  const json = JSON.stringify(data);
  fs.writeFileSync(path.join(dataDir, "workspace.json"), json, "utf8");
  const expectedNotes = data.notes.length;

  const port = 9400 + (days % 500);
  const started = Date.now();
  const child = launch(base, port);
  let cdp;
  try {
    cdp = await connect(port);
    // Start-up: until the note list shows every note.
    let ready = false;
    for (let attempt = 0; attempt < 600 && !ready; attempt++) {
      ready = await cdp.run(`(() => { const r = document.querySelector("#archive-review"); if (!r) return false;
        if (r.dataset.page !== "notes") r.querySelector('[data-page="notes"]')?.click();
        return (r.querySelector('[data-bind="note-count"]')?.textContent || "").includes("${expectedNotes}개"); })()`).catch(() => false);
      if (!ready) await wait(50);
    }
    const startup = Date.now() - started;
    if (!ready) throw new Error("notes never appeared");
    // Open today's note (newest first) and wait for its 5 screenshots.
    const open = await cdp.run(`(async () => {
      const r = document.querySelector("#archive-review");
      const t0 = performance.now();
      r.querySelector(".ar-note-row-open").click();
      const imgs = [...r.querySelectorAll('[data-bind="note-body"] img')];
      await Promise.all(imgs.map(img => img.decode().catch(() => null)));
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      return { ms: performance.now() - t0, images: imgs.length, sizes: imgs.map(img => img.naturalWidth + "x" + img.naturalHeight)[0] };
    })()`);
    // Measuring hooks: key → next frame (what you see), frame gaps, long tasks (> 50 ms).
    await cdp.run(`(() => {
      const ed = document.querySelector('[data-bind="note-body"]');
      ed.focus();
      const range = document.createRange(); range.selectNodeContents(ed.querySelector("p")); range.collapse(false);
      getSelection().removeAllRanges(); getSelection().addRange(range);
      const perf = window.__perf = { lat: [], typingGap: 0, saveGap: 0, phase: "typing", long: [] };
      let down = 0;
      ed.addEventListener("keydown", event => { down = event.timeStamp; }, true);
      ed.addEventListener("input", () => { const start = down; requestAnimationFrame(time => perf.lat.push(time - start)); });
      let last = performance.now();
      const loop = time => { const gap = time - last; last = time;
        if (perf.phase === "typing") perf.typingGap = Math.max(perf.typingGap, gap); else perf.saveGap = Math.max(perf.saveGap, gap);
        requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
      new PerformanceObserver(list => { for (const entry of list.getEntries()) perf.long.push(Math.round(entry.duration)); }).observe({ type: "longtask" });
    })()`);
    await wait(500);
    await cdp.run(`window.__perf.lat.length = 0; window.__perf.typingGap = 0; window.__perf.saveGap = 0; window.__perf.long.length = 0;`);
    // 5 rounds: type 40 characters (about 8 per second), then stop for 1.5 s so the auto-save runs.
    const text = "측정 결과 확인 완료 다음 공정 조건 변경 검토 필요 ";
    // Count the actual file writes (each pause should save once).
    const file = path.join(dataDir, "workspace.json");
    let writes = 0, lastTime = fs.statSync(file).mtimeMs;
    const watcher = setInterval(() => { try { const time = fs.statSync(file).mtimeMs; if (time !== lastTime) { writes++; lastTime = time; } } catch { /* mid-swap */ } }, 50);
    for (let round = 0; round < 5; round++) {
      await cdp.run(`window.__perf.phase = "typing"`);
      for (let i = 0; i < 40; i++) {
        const ch = text[(round * 40 + i) % text.length];
        await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: ch, text: ch, unmodifiedText: ch });
        await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: ch });
        await wait(120);
      }
      await cdp.run(`window.__perf.phase = "save"`);
      await wait(1500);
    }
    clearInterval(watcher);
    // How long turning the whole workspace into text takes in the page (done once per auto-save).
    const stringifyMs = await cdp.run(`(() => { const copy = JSON.parse(${JSON.stringify(json)}); const t0 = performance.now();
      for (let i = 0; i < 5; i++) JSON.stringify(copy); return (performance.now() - t0) / 5; })()`);
    const perf = await cdp.run(`(() => ({ ...window.__perf, heap: performance.memory?.usedJSHeapSize || 0 }))()`);
    const saved = fs.readFileSync(path.join(dataDir, "workspace.json"), "utf8").includes("측정 결과 확인 완료");
    const attachBytes = fs.readdirSync(attachDir).reduce((sum, name) => sum + fs.statSync(path.join(attachDir, name)).size, 0);
    return { label, days, notes: expectedNotes, items: data.items.length, flows: data.flows.length, images, jsonBytes: Buffer.byteLength(json), attachBytes,
      startup, open, keys: stats(perf.lat), typingGap: perf.typingGap, saveGap: perf.saveGap, long: perf.long, heap: perf.heap, saved, typed: perf.lat.length, writes, stringifyMs };
  } finally {
    cdp?.close();
    child.kill();
    await wait(800);
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
}

(async () => {
  if (!fs.existsSync(EXE)) throw new Error("먼저 빌드하세요: npx electron-builder --win dir --x64");
  // A fresh workspace from the exe itself is the template, so the shape is exactly what the app writes.
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "archive-perf-"));
  const child = launch(base, 9399);
  let template = null;
  for (let attempt = 0; attempt < 200 && !template; attempt++) {
    await wait(100);
    try { template = JSON.parse(fs.readFileSync(path.join(base, "data", "workspace.json"), "utf8")); } catch { /* not yet */ }
  }
  child.kill();
  await wait(800);
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  if (!template) throw new Error("exe did not create a workspace");
  const bigImages = [1, 2, 3, 4, 5].map(seed => screenshot(seed * 97));
  console.log("screenshot size used for today's note: " + bigImages.map(buffer => Math.round(buffer.length / 1024) + "KB").join(", "));
  const results = [];
  for (const [label, days] of SCENARIOS) {
    const result = await scenario(label, days, template, bigImages);
    results.push(result);
    console.log(JSON.stringify(result));
  }
  console.log("\n기간 | 노트 | 이미지 | workspace.json | 시작 | 노트 열기 | 키 입력→화면 (중앙/95%/최대) | 입력 중 최대 멈춤 | 자동저장 때 최대 멈춤 | 저장 1회 변환 | 실제 저장 횟수 | 메모리 | 저장 확인");
  for (const r of results)
    console.log([r.label, r.notes, r.images, mb(r.jsonBytes), r.startup + "ms", Math.round(r.open.ms) + "ms",
      r.keys.p50.toFixed(1) + "/" + r.keys.p95.toFixed(1) + "/" + r.keys.max.toFixed(1) + "ms",
      Math.round(r.typingGap) + "ms", Math.round(r.saveGap) + "ms", r.stringifyMs.toFixed(1) + "ms", r.writes + "회", Math.round(r.heap / 1048576) + "MB", r.saved ? "OK" : "FAIL"].join(" | "));
})().catch(error => { console.error(error); process.exit(1); });
