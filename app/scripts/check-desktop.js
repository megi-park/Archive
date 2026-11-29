// Real check of the tray and global shortcuts on this PC (a few seconds, temporary folders):
//   npx electron scripts/check-desktop.js
// Prints whether each shortcut could be registered (false = another program already uses it).
const { app } = require("electron");
const fs = require("fs");
const os = require("os");
const path = require("path");

const base = fs.mkdtempSync(path.join(os.tmpdir(), "archive-check-"));
process.env.ARCHIVE_EXPOSE = "1";
process.env.ARCHIVE_USER_DATA = path.join(base, "userdata");
process.env.ARCHIVE_DATA_DIR = path.join(base, "data");
require("../main.js");

app.whenReady().then(() => setTimeout(() => {
  const test = global.__archiveTest;
  const settings = test.desktopSettings();
  console.log("tray created: " + test.hasTray());
  for (const [name, ok] of Object.entries(test.shortcutStatus()))
    console.log("shortcut " + name + " (" + settings.shortcuts[name].replace(/Control/g, "Ctrl") + "): " + (ok ? "registered" : "TAKEN by another program"));
  app.exit(0);
}, 2500));
