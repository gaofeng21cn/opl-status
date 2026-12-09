import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const deployConfigPath = path.join(rootDir, "config", "deploy.config.json");
const deployConfig = fs.existsSync(deployConfigPath)
  ? JSON.parse(fs.readFileSync(deployConfigPath, "utf8"))
  : {};
const primary = deployConfig?.primary ?? {};

const projectId = process.env.GCP_PROJECT_ID?.trim() || primary.projectId;
const region = process.env.GCP_CLOUDRUN_REGION?.trim() || primary.region || "asia-east1";
const serviceName = process.env.GCP_CLOUDRUN_SERVICE?.trim() || primary.serviceName || "opl-status";
const repoName = process.env.GCP_AR_REPO?.trim() || primary.artifactRepo || serviceName;

if (!projectId) {
  console.error("Missing GCP projectId: set GCP_PROJECT_ID or configure primary.projectId in config/deploy.config.json");
  process.exit(1);
}

const imageTag =
  process.env.IMAGE_TAG?.trim() ||
  `${region}-docker.pkg.dev/${projectId}/${repoName}/${serviceName}:latest`;

function runGcloud(args) {
  execFileSync("gcloud", ["--quiet", "--project", projectId, ...args], {
    cwd: rootDir,
    stdio: "inherit",
  });
}

runGcloud(["builds", "submit", "--region", region, "--tag", imageTag, "."]);
runGcloud(["run", "deploy", serviceName, "--region", region, "--image", imageTag]);
