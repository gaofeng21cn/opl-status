import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const deployConfigPath = path.join(rootDir, "config", "deploy.config.json");
const deployConfig = fs.existsSync(deployConfigPath)
  ? JSON.parse(fs.readFileSync(deployConfigPath, "utf8"))
  : {};
const primaryCfg = deployConfig?.primary ?? {};

const projectId = process.env.GCP_PROJECT_ID?.trim() || primaryCfg.projectId || "opl-ci-runners-gf";
const region = process.env.GCP_CLOUDRUN_REGION?.trim() || primaryCfg.region || "asia-east1";
const serviceName = process.env.GCP_CLOUDRUN_SERVICE?.trim() || primaryCfg.serviceName || "opl-status";
const runtimeSa =
  process.env.GCP_RUNTIME_SA?.trim() ||
  primaryCfg.runtimeServiceAccount ||
  `${serviceName}-cloudrun@${projectId}.iam.gserviceaccount.com`;

const ENV_TO_SECRET = [
  { envName: "SESSION_SECRET", secretId: "opl-status-session-secret", runEnv: "SESSION_SECRET" },
  { envName: "CRON_SECRET", secretId: "opl-status-cron-secret", runEnv: "CRON_SECRET" },
  { envName: "PRIMARY_PROXY_SECRET", secretId: "opl-status-proxy-secret", runEnv: "PRIMARY_PROXY_SECRET" },
  { envName: "INGEST_TOKEN", secretId: "opl-status-ingest-token", runEnv: "INGEST_TOKEN" },
  { envName: "HOME_INFRA_INGEST_TOKEN", secretId: "opl-status-home-infra-ingest-token", runEnv: "HOME_INFRA_INGEST_TOKEN" },
  { envName: "OIDC_CLIENT_SECRET", secretId: "opl-status-oidc-client-secret", runEnv: "OIDC_CLIENT_SECRET" },
  { envName: "ALERT_EMAIL_API_KEY", secretId: "opl-status-alert-email-api-key", runEnv: "ALERT_EMAIL_API_KEY" },
  { envName: "TENCENTCLOUD_BILLING_SECRET_ID", secretId: "opl-status-tencent-secret-id", runEnv: "TENCENTCLOUD_BILLING_SECRET_ID" },
  { envName: "TENCENTCLOUD_BILLING_SECRET_KEY", secretId: "opl-status-tencent-secret-key", runEnv: "TENCENTCLOUD_BILLING_SECRET_KEY" },
  { envName: "GITHUB_RUNNERS_TOKEN", secretId: "opl-status-github-runners-token", runEnv: "GITHUB_RUNNERS_TOKEN" },
  { envName: "APNS_KEY_ID", secretId: "opl-status-apns-key-id", runEnv: "APNS_KEY_ID" },
  { envName: "APNS_TEAM_ID", secretId: "opl-status-apns-team-id", runEnv: "APNS_TEAM_ID" },
  { envName: "APNS_BUNDLE_ID", secretId: "opl-status-apns-bundle-id", runEnv: "APNS_BUNDLE_ID" },
  { envName: "APNS_PRIVATE_KEY", secretId: "opl-status-apns-private-key", runEnv: "APNS_PRIVATE_KEY" },
];

function parseEnvFile(filePath) {
  const out = {};
  const lines = fs.readFileSync(path.resolve(filePath), "utf8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val.replace(/\\n/g, "\n");
  }
  return out;
}

function gcloud(args, input) {
  return execFileSync("gcloud", ["--quiet", "--project", projectId, ...args], {
    input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function secretExists(secretId) {
  try {
    gcloud(["secrets", "describe", secretId]);
    return true;
  } catch {
    return false;
  }
}

const args = process.argv.slice(2);
let fileValues = {};
const fileFlagIdx = args.indexOf("--from-env-file");
if (fileFlagIdx >= 0 && args[fileFlagIdx + 1]) {
  fileValues = parseEnvFile(args[fileFlagIdx + 1]);
}
const applyCloudRun = !args.includes("--no-bind");

const updatedBindings = [];
for (const entry of ENV_TO_SECRET) {
  const val = (fileValues[entry.envName] ?? process.env[entry.envName] ?? "").trim();
  if (!val) continue;
  if (!secretExists(entry.secretId)) {
    gcloud(["secrets", "create", entry.secretId, "--replication-policy=automatic"]);
  }
  gcloud(["secrets", "versions", "add", entry.secretId, "--data-file=-"], val);
  gcloud([
    "secrets",
    "add-iam-policy-binding",
    entry.secretId,
    `--member=serviceAccount:${runtimeSa}`,
    "--role=roles/secretmanager.secretAccessor",
  ]);
  updatedBindings.push(`${entry.runEnv}=${entry.secretId}:latest`);
  console.log(`Synced secret ${entry.secretId}`);
}

if (updatedBindings.length === 0) {
  console.log("No matching environment variables found to sync.");
  process.exit(0);
}

if (applyCloudRun) {
  const extraFlags = [];
  if (
    (fileValues.OIDC_CLIENT_SECRET ?? process.env.OIDC_CLIENT_SECRET ?? "").trim() &&
    args.includes("--enable-primary-auth")
  ) {
    extraFlags.push("--update-env-vars=PRIMARY_HANDLE_AUTH=true");
  }
  execFileSync(
    "gcloud",
    [
      "--quiet",
      "--project",
      projectId,
      "run",
      "services",
      "update",
      serviceName,
      "--region",
      region,
      `--update-secrets=${updatedBindings.join(",")}`,
      ...extraFlags,
    ],
    { stdio: "inherit" },
  );
  console.log(`Updated Cloud Run service ${serviceName} secret bindings (${updatedBindings.length} entries).`);
}
