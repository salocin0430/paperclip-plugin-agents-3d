// Prints what a viewer downloads: the slot entry (every Paperclip page), the 3D app (plugin page only),
// lazy chunks and models. Sizes raw and gzip.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ui = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/ui");
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const files = walk(ui).filter((f) => !f.endsWith(".map") && !f.endsWith(".LEGAL.txt"));
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
const rows = files.map((f) => {
  const buf = fs.readFileSync(f);
  return { file: path.relative(ui, f), raw: buf.length, gz: f.endsWith(".glb") ? buf.length : zlib.gzipSync(buf, { level: 9 }).length };
});
const group = (pred) => rows.filter(pred).reduce((a, r) => ({ raw: a.raw + r.raw, gz: a.gz + r.gz }), { raw: 0, gz: 0 });
const entry = group((r) => r.file === "index.js");
const js = group((r) => r.file.startsWith("app/") && r.file.endsWith(".js"));
const models = group((r) => r.file.startsWith("models/"));
for (const r of rows.sort((a, b) => b.raw - a.raw).slice(0, 14)) console.log(`${r.file.padEnd(56)} ${kb(r.raw).padStart(10)} ${kb(r.gz).padStart(10)} gz`);
console.log("");
console.log(`slot entry (loaded on every Paperclip page):  ${kb(entry.raw)} (${kb(entry.gz)} gz)`);
console.log(`3D app JS, all chunks (plugin page only):     ${kb(js.raw)} (${kb(js.gz)} gz)`);
console.log(`models (meshopt GLB, streamed after first frame): ${kb(models.raw)}`);
