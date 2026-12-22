import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKIP_DIRS = new Set([".git", "node_modules", "dist", ".wrangler", "__pycache__", ".pytest_cache", ".venv"]);
const SKIP_FILES = new Set(["embedded-assets.generated.ts", "package-lock.json", "public-release-check.mjs"]);

const pemTag = ["-----BEGIN", "PRIVATE", "KEY-----"].join(" ");

const FORBIDDEN_PATTERNS = [
  { label: "private_domain_medopl", re: new RegExp("\\b" + "med" + "opl\\b", "i") },
  { label: "private_org_lab", re: new RegExp("feng" + "gaolab", "i") },
  { label: "private_storage_yd", re: new RegExp("\\byd" + "cloud\\b", "i") },
  { label: "private_storage_as", re: new RegExp("\\bas" + "13000\\b", "i") },
  { label: "private_org_hosp", re: new RegExp("\\bsysu" + "6h\\b", "i") },
  { label: "private_mount_icfs_pool", re: new RegExp("\\bicfs[12]p\\b|ICFS#[12]", "i") },
  { label: "private_host_stor_arch", re: new RegExp("\\bstor-" + "arch\\b", "i") },
  { label: "private_hw_r740xd", re: new RegExp("\\br740" + "xd\\b", "i") },
  { label: "private_host_ops_mgt", re: new RegExp("\\bops-" + "mgt\\b", "i") },
  { label: "private_host_svc_edge", re: new RegExp("\\bsvc-edge-" + "01\\b", "i") },
  { label: "private_subnet_207", re: /\b207\.(?:0\/24|8[236])\b/ },
  { label: "private_name_cn", re: new RegExp("\u9ad8\u5cf0|\u77e5\u8bc6\u57ce") },
  { label: "private_instance_lhins", re: /\blhins-[a-z0-9]{6,}\b/i },
  { label: "private_cluster_cls", re: /\bcls-[a-z0-9]{6,}\b/i },
  { label: "private_gcp_billing", re: /\b01AAF3-[0-9A-Z-]+\b/i },
  { label: "private_cf_account", re: /\b0a08ec27[0-9a-f]+\b/i },
  { label: "private_d1_uuid", re: /\b9d4615c2-[0-9a-f-]+\b/i },
  { label: "private_origin_ip_43", re: /\b43\.16[12]\.\d+\.\d+\b/ },
  { label: "private_lan_ip_192_168", re: /\b192\.168\.\d{1,3}\.\d{1,3}\b/ },
  { label: "private_lan_ip_10", re: /\b10\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/ },
  { label: "private_lan_ip_172", re: /\b172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}\b/ },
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
    if (/\.(webp|png|jpg|ico|woff2?|glb)$/i.test(entry.name)) continue;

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
