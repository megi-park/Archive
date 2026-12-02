// Development only: serves Archive-HTML.html at http://localhost:5178 so the browser can keep its data
// (opened as a plain file inside some previews, storage is blocked and every refresh starts over).
// Run: node app/scripts/serve-html.js   — not part of the exe.
const http = require("http");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..", "..");
const port = Number(process.env.PORT) || 5178;
const types = {".html":"text/html; charset=utf-8", ".js":"text/javascript", ".css":"text/css", ".png":"image/png", ".svg":"image/svg+xml", ".json":"application/json"};

http.createServer((request, response) => {
  const url = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
  const file = path.join(root, url === "/" ? "Archive-HTML.html" : url);
  // Only files inside this folder, and never the app's node_modules.
  if (!file.startsWith(root) || file.includes("node_modules")) { response.writeHead(403).end(); return; }
  fs.readFile(file, (error, body) => {
    if (error) { response.writeHead(404).end("not found"); return; }
    response.writeHead(200, {"content-type":types[path.extname(file)] || "application/octet-stream", "cache-control":"no-store"});
    response.end(body);
  });
}).listen(port, "127.0.0.1", () => console.log("Archive HTML: http://localhost:" + port));
