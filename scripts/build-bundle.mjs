import { createHash } from "node:crypto";
import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webDir = path.join(rootDir, "web");
const distDir = path.join(rootDir, "dist");
const publicAssetsDir = path.join(distDir, "public-assets");
const localBrandKitDir = path.join(webDir, "brand-kit");
const localBrandAssetsDir = path.join(localBrandKitDir, "assets");
const sha8 = (buf) => createHash("sha256").update(buf).digest("hex").slice(0, 8);

fs.mkdirSync(publicAssetsDir, { recursive: true });
const emitPublic = (rel, data) => {
  const out = path.join(publicAssetsDir, rel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, data);
  return sha8(data);
};

const deployConfigJson = JSON.parse(fs.readFileSync(path.join(rootDir, "config", "deploy.config.json"), "utf8"));
const appOrigin = String(deployConfigJson.appOrigin || "").trim().replace(/\/+$/, "");

const iconWebpBytes = fs.readFileSync(path.join(localBrandAssetsDir, "opl-app-icon.webp"));
const iconDarkWebpBytes = fs.readFileSync(path.join(localBrandAssetsDir, "opl-app-icon-dark.webp"));
const appleTouchIconBytes = fs.readFileSync(path.join(localBrandAssetsDir, "apple-touch-icon.png"));
const ogCardPngBytes = fs.readFileSync(path.join(localBrandAssetsDir, "opl-og-card.png"));
const privateProbePy = fs.readFileSync(path.join(rootDir, "agents", "private-probe.py"), "utf8");
const installPrivateProbeSh = fs.readFileSync(path.join(rootDir, "agents", "install-private-probe.sh"), "utf8");
const themeBootJs = (await esbuild.transform(fs.readFileSync(path.join(localBrandKitDir, "theme-boot.js"), "utf8"), { minify: true, target: "es2020" })).code.trim();

const iconHash = emitPublic("opl-app-icon.webp", iconWebpBytes);
const darkIconHash = emitPublic("opl-app-icon-dark.webp", iconDarkWebpBytes);
const appleTouchHash = emitPublic("apple-touch-icon.png", appleTouchIconBytes);
const ogCardHash = emitPublic("opl-og-card.png", ogCardPngBytes);
const themeBootHash = emitPublic("theme-boot.js", themeBootJs);
emitPublic("favicon.webp", iconWebpBytes);
emitPublic("agents/private-probe.py", privateProbePy);
emitPublic("agents/install-private-probe.sh", installPrivateProbeSh);

const manifestJson = JSON.stringify({
  id: "/", name: "One Person Lab / Status", short_name: "OPL Status",
  description: "实时监测 One Person Lab 全系公开服务的运行状态与历史可用率。",
  start_url: "/", scope: "/", display: "standalone", background_color: "#F6F7F9", theme_color: "#0369A1",
  icons: [
    { src: `/apple-touch-icon.png?v=${appleTouchHash}`, sizes: "180x180", type: "image/png" },
    { src: `/opl-app-icon.webp?v=${iconHash}`, sizes: "512x512", type: "image/webp", purpose: "any" },
  ],
});
emitPublic("manifest.webmanifest", manifestJson);

const webAssetsVirtualDir = path.join(distDir, "web-assets");
const appBuild = await esbuild.build({
  entryPoints: { app: path.join(webDir, "app.ts") },
  outdir: webAssetsVirtualDir, bundle: true, splitting: true, minify: true, format: "esm",
  target: "es2023", charset: "utf8", entryNames: "[name]", chunkNames: "chunks/[name]-[hash]", write: false,
});
// Prune stale hashed chunks before emitting fresh set
const chunksOutDir = path.join(publicAssetsDir, "chunks");
fs.rmSync(chunksOutDir, { recursive: true, force: true });
fs.mkdirSync(chunksOutDir, { recursive: true });

let appJs = "";
const chunkNames = [];
let chunksBytes = 0;
for (const outFile of appBuild.outputFiles) {
  const rel = path.relative(webAssetsVirtualDir, outFile.path).replaceAll(path.sep, "/");
  if (rel === "app.js") {
    appJs = outFile.text;
  } else if (rel.startsWith("chunks/") && rel.endsWith(".js")) {
    const name = rel.slice("chunks/".length);
    if (name && !name.includes("/")) {
      emitPublic(`chunks/${name}`, outFile.text);
      chunkNames.push(name);
      chunksBytes += Buffer.byteLength(outFile.text);
    }
  }
}
if (!appJs) throw new Error("esbuild splitting did not produce app.js entry output");
const appJsHash = emitPublic("app.js", appJs);

const cssVirtualDir = path.join(distDir, "css-assets");
const cssBuild = await esbuild.build({
  entryPoints: {
    styles: path.join(webDir, "styles.css"),
    topology: path.join(webDir, "styles", "blueprint-topology.css"),
    "home-infra": path.join(webDir, "styles", "home-infra.css"),
    autocast: path.join(webDir, "styles", "autocast.css"),
  },
  outdir: cssVirtualDir, bundle: true, minify: true, entryNames: "[name]", write: false,
});
let stylesCss = "";
const cssChunkHashes = {};
const cssChunkSizes = {};
let cssChunksBytes = 0;
for (const outFile of cssBuild.outputFiles) {
  const rel = path.relative(cssVirtualDir, outFile.path).replaceAll(path.sep, "/");
  if (rel === "styles.css") {
    stylesCss = outFile.text;
  } else if (rel.endsWith(".css") && !rel.includes("/")) {
    cssChunkHashes[rel] = emitPublic(`styles/${rel}`, outFile.text);
    cssChunkSizes[rel] = Buffer.byteLength(outFile.text);
    cssChunksBytes += cssChunkSizes[rel];
  }
}
if (!stylesCss) throw new Error("esbuild CSS build did not produce core styles.css output");
const stylesCssHash = emitPublic("styles.css", stylesCss);

const instanceCfgRaw = fs.readFileSync(path.join(rootDir, "config", "instance.config.ts"), "utf8");
const parentNameMatch = /parentName:\s*"([^"]+)"/.exec(instanceCfgRaw);
const productNameMatch = /productName:\s*"([^"]+)"/.exec(instanceCfgRaw);
const escHtml = (s) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const rawIndexHtml = fs.readFileSync(path.join(webDir, "index.html"), "utf8");
if (!rawIndexHtml.includes('href="/styles.css"') || !rawIndexHtml.includes('src="/app.js"')) {
  throw new Error('web/index.html must reference href="/styles.css" and src="/app.js"');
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
if (parentNameMatch?.[1]) indexHtml = indexHtml.replace('<span class="opl-brand-parent">Status</span>', `<span class="opl-brand-parent">${escHtml(parentNameMatch[1])}</span>`);
if (productNameMatch?.[1]) indexHtml = indexHtml.replace('<span class="opl-brand-product">Console</span>', `<span class="opl-brand-product">${escHtml(productNameMatch[1])}</span>`);
emitPublic("index.html", indexHtml);

const spaCsp = "default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' blob: https://cloudflareinsights.com; frame-ancestors 'none'; base-uri 'self'";
const factory3dCsp = "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' blob: https://cloudflareinsights.com; frame-ancestors 'self'; base-uri 'self'";
emitPublic("_headers", `/*
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Content-Security-Policy: ${spaCsp}

/
  Cache-Control: no-cache, must-revalidate
/index.html
  Cache-Control: no-cache, must-revalidate
/chunks/*
  Cache-Control: public, max-age=31536000, immutable
/styles/*
  Cache-Control: public, max-age=31536000, immutable
/styles.css
  Cache-Control: public, max-age=31536000, immutable
/app.js
  Cache-Control: public, max-age=31536000, immutable
/theme-boot.js
  Cache-Control: public, max-age=31536000, immutable
/opl-app-icon.webp
  Cache-Control: public, max-age=31536000, immutable
/opl-app-icon-dark.webp
  Cache-Control: public, max-age=31536000, immutable
/apple-touch-icon.png
  Cache-Control: public, max-age=31536000, immutable
/opl-og-card.png
  Cache-Control: public, max-age=31536000, immutable
/manifest.webmanifest
  Cache-Control: public, max-age=3600
/agents/*
  Cache-Control: public, max-age=300
/autocast/3d/*
  ! Content-Security-Policy
  ! X-Frame-Options
  X-Frame-Options: SAMEORIGIN
  Content-Security-Policy: ${factory3dCsp}
/autocast/3d/assets/*
  Cache-Control: public, max-age=31536000, immutable
/autocast/3d/models/*
  Cache-Control: public, max-age=31536000, immutable
/autocast/pixel/*
  ! Content-Security-Policy
  ! X-Frame-Options
  X-Frame-Options: SAMEORIGIN
  Content-Security-Policy: ${factory3dCsp}
/autocast/pixel/assets/*
  Cache-Control: public, max-age=31536000, immutable
/autocast/views/*
  ! Content-Security-Policy
  ! X-Frame-Options
  X-Frame-Options: SAMEORIGIN
  Content-Security-Policy: ${factory3dCsp}
`);

// Ultra-slim metadata only — ZERO JS/CSS chunks or Base64 binaries baked into Worker / Node bundles!
const generatedTs = `// Auto-generated by scripts/build-bundle.mjs — do not edit manually.\nexport const EMBEDDED_ASSETS = ${JSON.stringify({
  indexHtml,
  chunkNames,
  cssChunkHashes,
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
  bundle: true, minify: true, format: "esm", platform: "browser", target: "es2023",
  charset: "utf8", external: ["cloudflare:workers"], outfile: path.join(distDir, "worker.mjs"), metafile: true,
});
const nodeBuild = await esbuild.build({
  entryPoints: [path.join(rootDir, "src", "node", "server.ts")],
  bundle: true, minify: true, format: "esm", platform: "node", target: "node22",
  charset: "utf8", external: ["node:*"], outfile: path.join(distDir, "node-server.mjs"), metafile: true,
});

console.log(JSON.stringify({
  ok: true,
  workerBytes: fs.statSync(path.join(distDir, "worker.mjs")).size,
  nodeServerBytes: fs.statSync(path.join(distDir, "node-server.mjs")).size,
  appJsBytes: Buffer.byteLength(appJs),
  chunkCount: chunkNames.length,
  chunksBytes,
  stylesCssBytes: Buffer.byteLength(stylesCss),
  cssChunksBytes,
  cssChunkSizes,
  iconWebpBytes: iconWebpBytes.byteLength,
  appJsHash,
  stylesCssHash,
  cssChunkHashes,
  iconHash,
  darkIconHash,
  outputs: [...Object.keys(workerBuild.metafile.outputs), ...Object.keys(nodeBuild.metafile.outputs)],
}));
