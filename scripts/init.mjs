import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEPLOY_PATH = path.join(ROOT, "config", "deploy.config.json");
const ENDPOINTS_PATH = path.join(ROOT, "config", "endpoints.json");

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (!item.startsWith("--")) continue;
    const key = item.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = "true";
    }
  }
  return out;
}

function slugify(input) {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "service"
  );
}

const args = parseArgs(process.argv.slice(2));
if (args.help === "true") {
  console.log(
    'Usage: npm run init -- [--name "Org Name"] [--origin "<status-origin-url>"] [--mode single-runtime|dual-cloud] [--endpoints "Core API=<endpoint-url>,Web=<web-url>"] [--dry-run]',
  );
  process.exit(0);
}

const deployCfg = JSON.parse(fs.readFileSync(DEPLOY_PATH, "utf8"));
const endpointsCfg = JSON.parse(fs.readFileSync(ENDPOINTS_PATH, "utf8"));

const orgName = (args.name || endpointsCfg.brand?.parentName || "Acme Lab").trim();
const origin = (args.origin || deployCfg.appOrigin).trim().replace(/\/$/, "");
const mode =
  args.mode === "dual-cloud"
    ? "dual-cloud"
    : args.mode === "single-runtime"
      ? "single-runtime"
      : deployCfg.architecture || "single-runtime";
const originHost = new URL(origin).hostname;
const rootDomain = originHost.split(".").slice(-2).join(".") || "example.com";

deployCfg.architecture = mode;
deployCfg.appOrigin = origin;

endpointsCfg.brand = {
  parentName: orgName,
  productName: "Status",
  defaultAlertFromAddress: `alerts@${rootDomain}`,
  defaultAlertFromName: `${orgName} Status Alerts`,
};

if (args.endpoints) {
  const parsed = [];
  for (const rawEntry of args.endpoints.split(",")) {
    const trimmed = rawEntry.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf("=");
    const label = eqIdx > 0 ? trimmed.slice(0, eqIdx).trim() : new URL(trimmed).hostname;
    const targetUrl = eqIdx > 0 ? trimmed.slice(eqIdx + 1).trim() : trimmed;
    const u = new URL(targetUrl);
    parsed.push({
      id: slugify(label),
      name: label,
      publicName: label,
      region: parsed.length < 2 ? "core" : "edge",
      tier: parsed.length < 2 ? "p0" : "p1",
      group: parsed.length < 2 ? "core-apps" : "edge-sites",
      visibility: "public",
      kind: "http",
      endpoint: u.hostname,
      url: u.toString(),
      expectedStatuses: [200],
      description: `${label} (${u.pathname})`,
      publicDescription: label,
    });
  }
  if (parsed.length > 0) {
    endpointsCfg.services = parsed;
  }
}

if (args["dry-run"] !== "true") {
  fs.writeFileSync(DEPLOY_PATH, `${JSON.stringify(deployCfg, null, 2)}\n`, "utf8");
  fs.writeFileSync(ENDPOINTS_PATH, `${JSON.stringify(endpointsCfg, null, 2)}\n`, "utf8");
}

console.log(
  JSON.stringify(
    {
      ok: true,
      dryRun: args["dry-run"] === "true",
      architecture: deployCfg.architecture,
      appOrigin: deployCfg.appOrigin,
      brand: endpointsCfg.brand.parentName,
      servicesConfigured: endpointsCfg.services.map((s) => ({ id: s.id, url: s.url })),
    },
    null,
    2,
  ),
);
