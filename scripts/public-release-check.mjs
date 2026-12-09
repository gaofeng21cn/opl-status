import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKIP_DIRS = new Set([".git", "node_modules", "dist", ".wrangler"]);
const SKIP_FILES = new Set(["embedded-assets.generated.ts", "package-lock.json", "public-release-check.mjs"]);

const pemTag = ["-----BEGIN", "PRIVATE", "KEY-----"].join(" ");

const FORBIDDEN_PATTERNS = [
  { label: "private_domain_medopl", re: new RegExp("\\b" + "medopl" + "\\.com\\b", "i") },
  { label: "private_domain_lab", re: new RegExp("\\b" + "fenggaolab" + "\\.org\\b", "i") },
  { label: "private_instance_lhins", re: /\blhins-[a-z0-9]{6,}\b/i },
  { label: "private_cluster_cls", re: /\bcls-[a-z0-9]{6,}\b/i },
  { label: "private_gcp_billing", re: /\b01AAF3-[0-9A-Z-]+\b/i },
  { label: "private_cf_account", re: /\b0a08ec27[0-9a-f]+\b/i },
  { label: "private_d1_uuid", re: /\b9d4615c2-[0-9a-f-]+\b/i },
  { label: "private_origin_ip_43", re: /\b43\.16[12]\.\d+\.\d+\b/ },
  { label: "private_lan_ip_192_168", re: /\b192\.168\.\d+\.\d+\b/ },
  { label: "private_apns_team", re: /\bSVVC4TA784\b/ },
  { label: "pem_material", re: new RegExp(pemTag) },
];

const violations = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    if (SKIP_FILES.has(entry.name)) continue;
    if (/\.(webp|png|jpg|ico|woff2?)$/i.test(entry.name)) continue;

    const rel = path.relative(rootDir, full);
    const content = fs.readFileSync(full, "utf8");
    for (const pat of FORBIDDEN_PATTERNS) {
      const m = content.match(pat.re);
      if (m) {
        violations.push({ file: rel, rule: pat.label, match: m[0] });
      }
    }
  }
}

walk(rootDir);

if (violations.length > 0) {
  console.error("Public release privacy check FAILED:", JSON.stringify(violations, null, 2));
  process.exit(1);
}

console.log(JSON.stringify({ ok: true, checkedRoot: rootDir, violations: 0 }));
