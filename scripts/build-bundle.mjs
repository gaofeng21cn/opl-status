import { createHash } from "node:crypto";
import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webDir = path.join(rootDir, "web");
const distDir = path.join(rootDir, "dist");
const localBrandKitDir = path.join(webDir, "brand-kit");
const localBrandAssetsDir = path.join(localBrandKitDir, "assets");
fs.mkdirSync(distDir, { recursive: true });
// Instance overlays stage their own kit. Standalone builds only read this checkout.

const deployConfigJson = JSON.parse(
  fs.readFileSync(path.join(rootDir, "config", "deploy.config.json"), "utf8"),
);
const appOrigin = String(deployConfigJson.appOrigin || "").trim().replace(/\/+$/, "");

const iconWebpBytes = fs.readFileSync(path.join(localBrandAssetsDir, "opl-app-icon.webp"));
const iconDarkWebpBytes = fs.readFileSync(path.join(localBrandAssetsDir, "opl-app-icon-dark.webp"));
const appleTouchIconBytes = fs.readFileSync(path.join(localBrandAssetsDir, "apple-touch-icon.png"));
const ogCardPngBytes = fs.readFileSync(path.join(localBrandAssetsDir, "opl-og-card.png"));
const privateProbePy = fs.readFileSync(path.join(rootDir, "agents", "private-probe.py"), "utf8");
const installPrivateProbeSh = fs.readFileSync(path.join(rootDir, "agents", "install-private-probe.sh"), "utf8");
const themeBootRaw = fs.readFileSync(path.join(localBrandKitDir, "theme-boot.js"), "utf8");
const themeBootBuild = await esbuild.transform(themeBootRaw, { minify: true, target: "es2020" });
const themeBootJs = themeBootBuild.code.trim();
const iconHash = createHash("sha256").update(iconWebpBytes).digest("hex").slice(0, 8);
const darkIconHash = createHash("sha256").update(iconDarkWebpBytes).digest("hex").slice(0, 8);
const appleTouchHash = createHash("sha256").update(appleTouchIconBytes).digest("hex").slice(0, 8);
const ogCardHash = createHash("sha256").update(ogCardPngBytes).digest("hex").slice(0, 8);
const themeBootHash = createHash("sha256").update(themeBootJs).digest("hex").slice(0, 8);

const manifestJson = JSON.stringify({
  id: "/",
  name: "One Person Lab / Status",
  short_name: "OPL Status",
  description: "实时监测 One Person Lab 全系公开服务的运行状态与历史可用率。",
  start_url: "/",
  scope: "/",
  display: "standalone",
  background_color: "#F6F7F9",
  theme_color: "#0369A1",
  icons: [
    { src: `/apple-touch-icon.png?v=${appleTouchHash}`, sizes: "180x180", type: "image/png" },
    { src: `/opl-app-icon.webp?v=${iconHash}`, sizes: "512x512", type: "image/webp", purpose: "any" },
  ],
});

const webAssetsVirtualDir = path.join(distDir, "web-assets");
const appBuild = await esbuild.build({
  entryPoints: { app: path.join(webDir, "app.ts") },
  outdir: webAssetsVirtualDir,
  bundle: true,
  splitting: true,
  minify: true,
  format: "esm",
  target: "es2023",
  charset: "utf8",
  entryNames: "[name]",
  chunkNames: "chunks/[name]-[hash]",
  write: false,
});
let appJs = "";
const chunks = {};
for (const outFile of appBuild.outputFiles) {
  const rel = path.relative(webAssetsVirtualDir, outFile.path).replaceAll(path.sep, "/");
  if (rel === "app.js") {
    appJs = outFile.text;
  } else if (rel.startsWith("chunks/") && rel.endsWith(".js")) {
    const chunkName = rel.slice("chunks/".length);
    if (chunkName && !chunkName.includes("/")) {
      chunks[chunkName] = outFile.text;
    }
  }
}
if (!appJs) {
  throw new Error("esbuild splitting did not produce app.js entry output");
}
const chunksBytes = Object.values(chunks).reduce((sum, code) => sum + Buffer.byteLength(code), 0);

const cssVirtualDir = path.join(distDir, "css-assets");
const cssBuild = await esbuild.build({
  entryPoints: {
    styles: path.join(webDir, "styles.css"),
    topology: path.join(webDir, "styles", "blueprint-topology.css"),
    "home-infra": path.join(webDir, "styles", "home-infra.css"),
    autocast: path.join(webDir, "styles", "autocast.css"),
  },
  outdir: cssVirtualDir,
  bundle: true,
  minify: true,
  entryNames: "[name]",
  write: false,
});

let stylesCss = "";
const cssChunks = {};
const cssChunkHashes = {};
for (const outFile of cssBuild.outputFiles) {
  const rel = path.relative(cssVirtualDir, outFile.path).replaceAll(path.sep, "/");
  if (rel === "styles.css") {
    stylesCss = outFile.text;
  } else if (rel.endsWith(".css") && !rel.includes("/")) {
    cssChunks[rel] = outFile.text;
    cssChunkHashes[rel] = createHash("sha256").update(outFile.text).digest("hex").slice(0, 8);
  }
}
if (!stylesCss) {
  throw new Error("esbuild CSS build did not produce core styles.css output");
}
const cssChunksBytes = Object.values(cssChunks).reduce((sum, code) => sum + Buffer.byteLength(code), 0);

const appJsHash = createHash("sha256").update(appJs).digest("hex").slice(0, 8);
const stylesCssHash = createHash("sha256").update(stylesCss).digest("hex").slice(0, 8);

const instanceCfgRaw = fs.readFileSync(path.join(rootDir, "config", "instance.config.ts"), "utf8");
const parentNameMatch = /parentName:\s*"([^"]+)"/.exec(instanceCfgRaw);
const productNameMatch = /productName:\s*"([^"]+)"/.exec(instanceCfgRaw);
const escHtml = (s) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const rawIndexHtml = fs.readFileSync(path.join(webDir, "index.html"), "utf8");
if (!rawIndexHtml.includes('href="/styles.css"') || !rawIndexHtml.includes('src="/app.js"')) {
  throw new Error('web/index.html must reference href="/styles.css" and src="/app.js" for content-hash injection');
}
const inlineThemeBootScript = `<script>${themeBootJs.replaceAll("</script", "<\\/script")}</script>`;
const cssDatasetAttrs = [
  `href="/styles.css?v=${stylesCssHash}"`,
  `data-css-topology="/styles/topology.css?v=${cssChunkHashes["topology.css"]}"`,
  `data-css-home-infra="/styles/home-infra.css?v=${cssChunkHashes["home-infra.css"]}"`,
  `data-css-autocast="/styles/autocast.css?v=${cssChunkHashes["autocast.css"]}"`,
].join(" ");
let indexHtml = rawIndexHtml
  .replaceAll("{{APP_ORIGIN}}", appOrigin)
  .replace('href="/styles.css"', cssDatasetAttrs)
  .replace('<script src="/theme-boot.js"></script>', inlineThemeBootScript)
  .replace('src="/theme-boot.js"', `src="/theme-boot.js?v=${themeBootHash}"`)
  .replace('src="/app.js"', `src="/app.js?v=${appJsHash}"`)
  .replaceAll('href="/opl-app-icon.webp"', `href="/opl-app-icon.webp?v=${iconHash}"`)
  .replaceAll('href="/apple-touch-icon.png"', `href="/apple-touch-icon.png?v=${appleTouchHash}"`)
  .replaceAll('/opl-og-card.png"', `/opl-og-card.png?v=${ogCardHash}"`)
  .replaceAll('src="/opl-app-icon.webp"', `src="/opl-app-icon.webp?v=${iconHash}"`)
  .replaceAll('src="/opl-app-icon-dark.webp"', `src="/opl-app-icon-dark.webp?v=${darkIconHash}"`);
if (parentNameMatch?.[1]) {
  indexHtml = indexHtml.replace(
    '<span class="opl-brand-parent">Status</span>',
    `<span class="opl-brand-parent">${escHtml(parentNameMatch[1])}</span>`,
  );
}
if (productNameMatch?.[1]) {
  indexHtml = indexHtml.replace(
    '<span class="opl-brand-product">Console</span>',
    `<span class="opl-brand-product">${escHtml(productNameMatch[1])}</span>`,
  );
}

const generatedTs = `// Auto-generated by scripts/build-bundle.mjs — do not edit manually.\nexport const EMBEDDED_ASSETS = ${JSON.stringify({
  indexHtml,
  appJs,
  chunks,
  cssChunks,
  cssChunkHashes,
  themeBootJs,
  stylesCss,
  manifestJson,
  privateProbePy,
  installPrivateProbeSh,
  iconWebpBase64: iconWebpBytes.toString("base64"),
  iconDarkWebpBase64: iconDarkWebpBytes.toString("base64"),
  appleTouchIconBase64: appleTouchIconBytes.toString("base64"),
  ogCardPngBase64: ogCardPngBytes.toString("base64"),
  appJsHash,
  themeBootHash,
  stylesCssHash,
  iconHash,
  darkIconHash,
  appleTouchHash,
  ogCardHash,
})};\n`;

fs.mkdirSync(path.join(rootDir, "src", "ui"), { recursive: true });
fs.writeFileSync(path.join(rootDir, "src", "ui", "embedded-assets.generated.ts"), generatedTs, "utf8");

const workerBuild = await esbuild.build({
  entryPoints: [path.join(rootDir, "src", "worker.ts")],
  bundle: true,
  minify: true,
  format: "esm",
  platform: "browser",
  target: "es2023",
  charset: "utf8",
  external: ["cloudflare:workers"],
  outfile: path.join(distDir, "worker.mjs"),
  metafile: true,
});

const nodeBuild = await esbuild.build({
  entryPoints: [path.join(rootDir, "src", "node", "server.ts")],
  bundle: true,
  minify: true,
  format: "esm",
  platform: "node",
  target: "node22",
  charset: "utf8",
  external: ["node:*"],
  outfile: path.join(distDir, "node-server.mjs"),
  metafile: true,
});

const outBytes = fs.statSync(path.join(distDir, "worker.mjs")).size;
const nodeOutBytes = fs.statSync(path.join(distDir, "node-server.mjs")).size;
console.log(
  JSON.stringify({
    ok: true,
    workerBytes: outBytes,
    nodeServerBytes: nodeOutBytes,
    appJsBytes: Buffer.byteLength(appJs),
    chunkCount: Object.keys(chunks).length,
    chunksBytes,
    stylesCssBytes: Buffer.byteLength(stylesCss),
    cssChunksBytes,
    cssChunkSizes: Object.fromEntries(
      Object.entries(cssChunks).map(([name, css]) => [name, Buffer.byteLength(css)]),
    ),
    iconWebpBytes: iconWebpBytes.byteLength,
    appJsHash,
    stylesCssHash,
    cssChunkHashes,
    iconHash,
    darkIconHash,
    outputs: [...Object.keys(workerBuild.metafile.outputs), ...Object.keys(nodeBuild.metafile.outputs)],
  }),
);
