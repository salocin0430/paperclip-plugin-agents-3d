// Tiny static server for demo-dist/ (no dependencies). Usage: node scripts/serve-demo.mjs [port]
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../demo-dist");
const port = Number(process.argv[2] ?? process.env.PORT ?? 4178);
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json", ".glb": "model/gltf-binary", ".map": "application/json", ".md": "text/plain; charset=utf-8", ".css": "text/css" };

http
  .createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    // Same path Paperclip serves plugin UI from (used by host-sim.html).
    url.pathname = url.pathname.replace(/^\/_plugins\/agents-3d\/ui\//, "/ui/");
    const file = path.resolve(root, "." + decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname));
    if (!file.startsWith(root + path.sep) && file !== root) {
      res.writeHead(403).end();
      return;
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404).end("not found");
        return;
      }
      res.writeHead(200, { "Content-Type": types[path.extname(file)] ?? "application/octet-stream" });
      res.end(data);
    });
  })
  .listen(port, "0.0.0.0", () => console.log(`demo on http://localhost:${port}/`));
