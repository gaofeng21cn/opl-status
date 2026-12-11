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
fs.mkdirSync(localBrandAssetsDir, { recursive: true });

// Sync canonical ops/opl-brand-kit into web/brand-kit when building inside the monorepo
// so standalone Docker builds (gcloud builds submit ops/opl-status) stay 100% self-contained.
const upstreamBrandKitDir = path.resolve(rootDir, "..", "opl-brand-kit");
const siblingPortalAssetsDir = path.resolve(rootDir, "..", "opl-portal", "web", "assets");

if (fs.existsSync(upstreamBrandKitDir)) {
  for (const file of ["opl-brand-tokens.css", "opl-lang.ts", "opl-switcher.css", "opl-switcher.ts", "opl-theme.ts", "theme-boot.js"]) {
    const src = path.join(upstreamBrandKitDir, file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(localBrandKitDir, file));
    }
  }
  for (const icon of ["opl-app-icon.webp", "opl-app-icon-dark.webp", "apple-touch-icon.png", "opl-og-card.png"]) {
    const brandSrc = path.join(upstreamBrandKitDir, "assets", icon);
    const portalSrc = path.join(siblingPortalAssetsDir, icon);
    const dest = path.join(localBrandAssetsDir, icon);
    if (fs.existsSync(brandSrc)) {
      fs.copyFileSync(brandSrc, dest);
    } else if (fs.existsSync(portalSrc)) {
      fs.mkdirSync(path.join(upstreamBrandKitDir, "assets"), { recursive: true });
      fs.copyFileSync(portalSrc, brandSrc);
      fs.copyFileSync(portalSrc, dest);
    }
  }
}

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

const appBuild = await esbuild.build({
  entryPoints: [path.join(webDir, "app.ts")],
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2023",
  charset: "utf8",
  write: false,
});
const appJs = appBuild.outputFiles[0].text;

const cssBuild = await esbuild.build({
  entryPoints: [path.join(webDir, "styles.css")],
  bundle: true,
  minify: true,
  write: false,
});
const stylesCss = cssBuild.outputFiles[0].text;
const appJsHash = createHash("sha256").update(appJs).digest("hex").slice(0, 8);
const stylesCssHash = createHash("sha256").update(stylesCss).digest("hex").slice(0, 8);

const rawIndexHtml = fs.readFileSync(path.join(webDir, "index.html"), "utf8");
if (!rawIndexHtml.includes('href="/styles.css"') || !rawIndexHtml.includes('src="/app.js"')) {
  throw new Error('web/index.html must reference href="/styles.css" and src="/app.js" for content-hash injection');
}
const indexHtml = rawIndexHtml
  .replaceAll("{{APP_ORIGIN}}", appOrigin)
  .replace('href="/styles.css"', `href="/styles.css?v=${stylesCssHash}"`)
  .replace('src="/theme-boot.js"', `src="/theme-boot.js?v=${themeBootHash}"`)
  .replace('src="/app.js"', `src="/app.js?v=${appJsHash}"`)
  .replaceAll('href="/opl-app-icon.webp"', `href="/opl-app-icon.webp?v=${iconHash}"`)
  .replaceAll('href="/apple-touch-icon.png"', `href="/apple-touch-icon.png?v=${appleTouchHash}"`)
  .replaceAll('/opl-og-card.png"', `/opl-og-card.png?v=${ogCardHash}"`)
  .replaceAll('src="/opl-app-icon.webp"', `src="/opl-app-icon.webp?v=${iconHash}"`)
  .replaceAll('src="/opl-app-icon-dark.webp"', `src="/opl-app-icon-dark.webp?v=${darkIconHash}"`);

const generatedTs = `// Auto-generated by scripts/build-bundle.mjs — do not edit manually.\nexport const EMBEDDED_ASSETS = ${JSON.stringify({
  indexHtml,
  appJs,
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
    stylesCssBytes: Buffer.byteLength(stylesCss),
    iconWebpBytes: iconWebpBytes.byteLength,
    appJsHash,
    stylesCssHash,
    iconHash,
    darkIconHash,
    outputs: [...Object.keys(workerBuild.metafile.outputs), ...Object.keys(nodeBuild.metafile.outputs)],
  }),
);
