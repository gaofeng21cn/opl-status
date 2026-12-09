import fs from "node:fs";
import path from "node:path";
import { getKvCache, setKvCache } from "../storage.ts";
import { SqliteD1Database } from "./sqlite-d1.ts";

const DAILY_BACKUP_CACHE_KEY = "state:daily-backup-day:v1";

export interface GcsSqliteStoreOptions {
  bucket?: string;
  objectName?: string;
  localPath?: string;
  migrationsDir: string;
  fetchFn?: typeof fetch;
  tokenProvider?: () => Promise<string>;
  debounceMs?: number;
  maxWaitMs?: number;
}

export async function fetchMetadataAccessToken(fetchFn: typeof fetch = fetch): Promise<string> {
  const resp = await fetchFn(
    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
    {
      headers: { "Metadata-Flavor": "Google" },
      signal: AbortSignal.timeout(5000),
    },
  );
  if (!resp.ok) {
    throw new Error(`Metadata server token error: HTTP ${resp.status}`);
  }
  const payload = (await resp.json()) as { access_token?: string };
  if (!payload.access_token) {
    throw new Error("Missing access_token in GCP metadata response");
  }
  return payload.access_token;
}

export class GcsSqliteStore {
  readonly bucket: string;
  readonly objectName: string;
  readonly localPath: string;
  readonly migrationsDir: string;

  private readonly fetchFn: typeof fetch;
  private readonly tokenProvider: () => Promise<string>;
  private readonly debounceMs: number;
  private readonly maxWaitMs: number;

  private db: SqliteD1Database | null = null;
  private dirty = false;
  private firstDirtyAtMs = 0;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private inflightFlush: Promise<boolean> | null = null;
  private lastBackupDayUtc: string | null = null;

  constructor(opts: GcsSqliteStoreOptions) {
    this.bucket = opts.bucket?.trim() ?? "";
    this.objectName = opts.objectName?.trim() || "state/opl-status.db";
    this.localPath = opts.localPath?.trim() || "/tmp/opl-status.db";
    this.migrationsDir = opts.migrationsDir;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.tokenProvider = opts.tokenProvider ?? (() => fetchMetadataAccessToken(this.fetchFn));
    this.debounceMs = opts.debounceMs ?? 2000;
    this.maxWaitMs = opts.maxWaitMs ?? 10_000;
  }

  isDirty(): boolean {
    return this.dirty;
  }

  getDb(): SqliteD1Database {
    if (!this.db) {
      throw new Error("GcsSqliteStore has not been opened yet");
    }
    return this.db;
  }

  async restoreOnBoot(): Promise<"restored" | "fresh" | "local_only"> {
    if (!this.bucket) return "local_only";
    const token = await this.tokenProvider();
    const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(this.bucket)}/o/${encodeURIComponent(this.objectName)}?alt=media`;
    const resp = await this.fetchFn(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (resp.status === 404) {
      return "fresh";
    }
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      throw new Error(`GCS restore failed: HTTP ${resp.status} ${text.slice(0, 160)}`);
    }
    const bytes = new Uint8Array(await resp.arrayBuffer());
    fs.mkdirSync(path.dirname(this.localPath), { recursive: true });
    const tmpDownload = `${this.localPath}.download-${Date.now()}`;
    fs.writeFileSync(tmpDownload, bytes);
    fs.rmSync(`${this.localPath}-wal`, { force: true });
    fs.rmSync(`${this.localPath}-shm`, { force: true });
    fs.renameSync(tmpDownload, this.localPath);
    return "restored";
  }

  openDatabase(): SqliteD1Database {
    if (this.db) return this.db;
    this.db = new SqliteD1Database(this.localPath, this.migrationsDir, () => {
      this.markDirtyAndSchedule();
    });
    return this.db;
  }

  private markDirtyAndSchedule(): void {
    const nowMs = Date.now();
    if (!this.dirty) {
      this.dirty = true;
      this.firstDirtyAtMs = nowMs;
    }
    if (!this.bucket) return;

    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    const elapsed = nowMs - this.firstDirtyAtMs;
    const delay = elapsed >= this.maxWaitMs ? 0 : Math.min(this.debounceMs, Math.max(0, this.maxWaitMs - elapsed));
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.flushNow("debounced").catch((err) => {
        console.error(
          JSON.stringify({
            message: "gcs_debounced_flush_failed",
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      });
    }, delay);
  }

  async flushNow(reason: string): Promise<boolean> {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (!this.bucket) {
      this.dirty = false;
      return false;
    }
    if (this.inflightFlush) {
      await this.inflightFlush;
      if (!this.dirty) return false;
    }
    if (!this.dirty && reason !== "cron" && reason !== "force") {
      return false;
    }

    const run = this.performFlush(reason);
    this.inflightFlush = run;
    try {
      return await run;
    } finally {
      if (this.inflightFlush === run) {
        this.inflightFlush = null;
      }
    }
  }

  private async performFlush(reason: string): Promise<boolean> {
    const db = this.getDb();
    const snapPath = `${this.localPath}.snap-${Date.now()}`;
    this.dirty = false;
    this.firstDirtyAtMs = 0;

    try {
      db.createAtomicSnapshot(snapPath);
      const bytes = fs.readFileSync(snapPath);
      await this.uploadSnapshotBytes(this.objectName, bytes);
      console.log(
        JSON.stringify({
          message: "gcs_state_flushed",
          reason,
          bucket: this.bucket,
          object: this.objectName,
          bytes: bytes.byteLength,
        }),
      );
      return true;
    } catch (err) {
      this.dirty = true;
      if (!this.firstDirtyAtMs) this.firstDirtyAtMs = Date.now();
      throw err;
    } finally {
      fs.rmSync(snapPath, { force: true });
    }
  }

  private async uploadSnapshotBytes(objectName: string, bytes: Uint8Array): Promise<void> {
    const token = await this.tokenProvider();
    const url = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(this.bucket)}/o?uploadType=media&name=${encodeURIComponent(objectName)}`;
    const body = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
      type: "application/vnd.sqlite3",
    });
    const resp = await this.fetchFn(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/vnd.sqlite3",
      },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      throw new Error(`GCS upload failed (${objectName}): HTTP ${resp.status} ${text.slice(0, 160)}`);
    }
  }

  async writeDailyBackupIfDue(nowIso: string): Promise<boolean> {
    if (!this.bucket) return false;
    const dayUtc = nowIso.slice(0, 10);
    if (this.lastBackupDayUtc === dayUtc) return false;

    const db = this.getDb();
    try {
      const cached = await getKvCache<{ dayUtc: string }>(db, DAILY_BACKUP_CACHE_KEY, nowIso);
      if (cached?.dayUtc === dayUtc) {
        this.lastBackupDayUtc = dayUtc;
        return false;
      }
    } catch {
      // ignore cache read issue
    }

    const snapPath = `${this.localPath}.daily-${Date.now()}`;
    try {
      db.createAtomicSnapshot(snapPath);
      const bytes = fs.readFileSync(snapPath);
      const backupObject = `daily-backups/opl-status-${dayUtc}.db`;
      await this.uploadSnapshotBytes(backupObject, bytes);
      this.lastBackupDayUtc = dayUtc;
      await setKvCache(db, DAILY_BACKUP_CACHE_KEY, { dayUtc }, 30 * 24 * 3600, Date.parse(nowIso));
      console.log(
        JSON.stringify({
          message: "gcs_daily_backup_written",
          bucket: this.bucket,
          object: backupObject,
          bytes: bytes.byteLength,
        }),
      );
      return true;
    } finally {
      fs.rmSync(snapPath, { force: true });
    }
  }

  close(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.db?.close();
    this.db = null;
  }
}
