// Builds the plugin:
//   dist/manifest.js        manifest (node)
//   dist/worker.js          worker, SDK bundled in (node)
//   dist/ui/index.js        slot entry: tiny, react + SDK UI are provided by the host
//   dist/ui/app/app.js      the 3D app + code-split chunks; react is aliased to the host's bridge
//   dist/ui/models/         CC0 models used by the scene (meshopt-compressed GLB)
// `--demo` also builds demo-dist/ (standalone page with demo data, used for screenshots and smoke tests).
// `--watch` rebuilds on change (Paperclip reloads local plugins when dist/ changes).
import esbuild from "esbuild";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { prefixCss } from "./css-scope.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const args = new Set(process.argv.slice(2));
const watch = args.has("--watch");
const demo = args.has("--demo");
const require = createRequire(import.meta.url);

/** Models the scene asks for (see src/app/scene/assets.ts ALIASES and staff_*). Everything else is left out. */
export const MODEL_KEYS = [
  "staff_01", "staff_02", "staff_03", "staff_04", "staff_05", "staff_06", "staff_07", "staff_08", "staff_09", "staff_10",
  "snowman_hat", "snowman", "reindeer", "rock_snow_medium", "rock_snow_small", "log_stack", "stump_old", "stump_round",
  "workbench", "candy_cane_red", "snow_pile", "fence_wood",
];

/**
 * esbuild plugin: `react`, `react/jsx-runtime`, `react-dom` and `react-dom/client` resolve to modules that
 * re-export the host's React from `globalThis.__paperclipPluginBridge__`. One React instance is shared with
 * Paperclip (hooks work across the slot boundary) and the app chunk has no bare imports, so it can be loaded
 * from its real URL with ordinary code splitting.
 */
function hostReactPlugin() {
  const names = (mod) => Object.keys(require(mod)).filter((n) => n !== "default" && /^[A-Za-z_$][\w$]*$/.test(n)).sort();
  const source = (bridgeKey, mod, fallbackKey) => {
    const lines = names(mod).map((n) => `export const ${n} = M.${n};`).join("\n");
    return `const B = globalThis.__paperclipPluginBridge__;
const M = (B && (B.${bridgeKey}${fallbackKey ? ` || B.${fallbackKey}` : ""})) || {};
if (!B || !B.${bridgeKey}) console.warn("[agents-3d] host React bridge missing: ${bridgeKey}");
export default M;
${lines}`;
  };
  const virtual = {
    react: () => source("react", "react"),
    "react/jsx-runtime": () => `const B = globalThis.__paperclipPluginBridge__ || {};
const RT = B.reactJsxRuntime;
const R = B.react;
const withKey = (props, key) => (key === undefined ? props || {} : { ...(props || {}), key });
const fb = (type, props, key) => R.createElement(type, withKey(props, key));
export const jsx = (RT && RT.jsx) || fb;
export const jsxs = (RT && RT.jsxs) || fb;
export const Fragment = (RT && RT.Fragment) || (R && R.Fragment);`,
    "react-dom": () => source("reactDom", "react-dom"),
    "react-dom/client": () => source("reactDom", "react-dom"),
  };
  return {
    name: "host-react",
    setup(build) {
      build.onResolve({ filter: /^react(-dom)?(\/jsx-runtime|\/client)?$/ }, (a) => (virtual[a.path] ? { path: a.path, namespace: "host-react" } : undefined));
      build.onLoad({ filter: /.*/, namespace: "host-react" }, (a) => ({ contents: virtual[a.path](), loader: "js" }));
    },
  };
}

/** `import css from './styles.css'` → the stylesheet as a string, every selector scoped under `.a3d-root`. */
function scopedCssPlugin() {
  return {
    name: "scoped-css",
    setup(build) {
      build.onLoad({ filter: /\.css$/ }, async (a) => {
        const text = await fs.promises.readFile(a.path, "utf8");
        const out = prefixCss(text, ".a3d-root");
        return { contents: `export default ${JSON.stringify(build.initialOptions.minify ? minifyCss(out) : out)};`, loader: "js" };
      });
    },
  };
}

function minifyCss(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*([{}:;,>])\s*/g, "$1")
    .replace(/;}/g, "}")
    .trim();
}

function copyModels(outDir) {
  const src = path.join(root, "assets", "models");
  const manifest = JSON.parse(fs.readFileSync(path.join(src, "manifest.json"), "utf8"));
  const dest = path.join(outDir, "models");
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  const assets = {};
  for (const key of MODEL_KEYS) {
    const entry = manifest.assets[key];
    if (!entry) continue;
    assets[key] = entry;
    fs.copyFileSync(path.join(src, entry.file), path.join(dest, entry.file));
  }
  fs.writeFileSync(path.join(dest, "manifest.json"), JSON.stringify({ compression: manifest.compression, conventions: manifest.conventions, assets }, null, 1));
  fs.copyFileSync(path.join(root, "CREDITS.md"), path.join(dest, "CREDITS.md"));
}

// Source maps only while developing: they would triple the published package.
/** Fails the build if the slot entry has an import form the host loader cannot rewrite. */
function checkEntry(file) {
  const src = fs.readFileSync(file, "utf8");
  const bad = src.match(/(?:from|import)\s*["'](?:react|react-dom|@paperclipai\/plugin-sdk)[^"']*["']/g)?.filter((m) => !/^(from|import) ["']/.test(m));
  const unknown = [...src.matchAll(/ from ["']([^"'./][^"']*)["']/g)].map((m) => m[1]).filter((x) => !["react", "react/jsx-runtime", "react-dom", "@paperclipai/plugin-sdk/ui"].includes(x));
  if (bad?.length || unknown.length) throw new Error(`dist/ui/index.js has imports the Paperclip loader cannot resolve: ${[...(bad ?? []), ...unknown].join(", ")}`);
}

const common = { bundle: true, format: "esm", sourcemap: watch, logLevel: "info", legalComments: "linked" };

const configs = [
  {
    ...common,
    entryPoints: [path.join(root, "src/manifest.ts")],
    outfile: path.join(dist, "manifest.js"),
    platform: "node",
    target: "node20",
    external: ["@paperclipai/plugin-sdk"],
  },
  {
    ...common,
    entryPoints: [path.join(root, "src/worker.ts")],
    outfile: path.join(dist, "worker.js"),
    platform: "node",
    target: "node20",
    minify: !watch,
    external: ["react", "react-dom"],
    banner: { js: "import { createRequire as __a3dRequire } from 'node:module'; const require = __a3dRequire(import.meta.url);" },
  },
  {
    ...common,
    entryPoints: [path.join(root, "src/ui/index.tsx")],
    outfile: path.join(dist, "ui/index.js"),
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    // Never minified: Paperclip's loader rewrites bare imports by matching ` from "react"` (with the space),
    // which minified output (`from"react"`) would defeat. The entry is a few kilobytes anyway.
    minify: false,
    external: ["react", "react-dom", "react/jsx-runtime", "@paperclipai/plugin-sdk/ui", "@paperclipai/plugin-sdk/ui/hooks"],
  },
  {
    ...common,
    entryPoints: { app: path.join(root, "src/app/main.tsx") },
    outdir: path.join(dist, "ui/app"),
    splitting: true,
    chunkNames: "chunks/[name]-[hash]",
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    minify: !watch,
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [hostReactPlugin(), scopedCssPlugin()],
  },
];

if (demo) {
  configs.push({
    ...common,
    entryPoints: { demo: path.join(root, "demo/main.tsx"), "host-sim": path.join(root, "demo/host-sim.tsx") },
    outdir: path.join(root, "demo-dist"),
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
  });
}

fs.rmSync(path.join(dist, "ui/app"), { recursive: true, force: true });
copyModels(path.join(dist, "ui"));

if (watch) {
  const ctxs = await Promise.all(configs.map((c) => esbuild.context(c)));
  await Promise.all(ctxs.map((c) => c.watch()));
  console.log("watching src/ (dist/ is rebuilt on change)");
} else {
  await Promise.all(configs.map((c) => esbuild.build(c)));
  checkEntry(path.join(dist, "ui/index.js"));
  if (demo) {
    const out = path.join(root, "demo-dist");
    fs.copyFileSync(path.join(root, "demo/index.html"), path.join(out, "index.html"));
    fs.copyFileSync(path.join(root, "demo/host-sim.html"), path.join(out, "host-sim.html"));
    fs.cpSync(path.join(dist, "ui"), path.join(out, "ui"), { recursive: true });
  }
}
