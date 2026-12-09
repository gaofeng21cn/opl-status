import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const deployConfigPath = path.join(rootDir, "config", "deploy.config.json");
const deployConfig = fs.existsSync(deployConfigPath)
  ? JSON.parse(fs.readFileSync(deployConfigPath, "utf8"))
  : {};

const rawTokenFile = deployConfig?.edge?.tokenFile || "~/.config/cloudflare/opl-status.token";
const tokenFile = rawTokenFile.startsWith("~/")
  ? path.join(os.homedir(), rawTokenFile.slice(2))
  : path.resolve(rawTokenFile);
const accountId =
  process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || deployConfig?.edge?.accountId || "";

function resolveApiToken() {
  const envToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
  if (envToken) return envToken;
  if (fs.existsSync(tokenFile)) {
    const fileToken = fs.readFileSync(tokenFile, "utf8").trim();
    if (fileToken) return fileToken;
  }
  console.error(
    `Missing Cloudflare API token: set CLOUDFLARE_API_TOKEN or write token to ${tokenFile}`,
  );
  process.exit(1);
}

const apiToken = resolveApiToken();
const extraArgs = process.argv.slice(2);
const childEnv = {
  ...process.env,
  CLOUDFLARE_API_TOKEN: apiToken,
  ...(accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {}),
  WRANGLER_SEND_METRICS: "false",
};

execFileSync(process.execPath, [path.join(rootDir, "scripts", "build-bundle.mjs")], {
  cwd: rootDir,
  stdio: "inherit",
});

const wranglerBin = path.join(
  rootDir,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "wrangler.cmd" : "wrangler",
);

execFileSync(wranglerBin, ["deploy", ...extraArgs], {
  cwd: rootDir,
  env: childEnv,
  stdio: "inherit",
});
