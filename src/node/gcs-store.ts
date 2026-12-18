import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getKvCache, setKvCache } from "../storage.ts";
import { SqliteD1Database } from "./sqlite-d1.ts";

const DAILY_BACKUP_CACHE_KEY = "state:daily-backup-day:v1";

export class GcsGenerationConflictError extends Error {
  readonly expectedGeneration: string | null;
  constructor(objectName: string, expectedGeneration: string | null, detail = "") {
    super(
      `GCS generation conflict (${objectName}, ifGenerationMatch=${expectedGeneration ?? "none"})${detail ? `: ${detail}` : ""}`,
    );
    this.name = "GcsGenerationConflictError";
    this.expectedGeneration = expectedGeneration;
  }
}

export interface GcsSqliteStoreOptions {
  bucket?: string;
  objectName?: string;
  localPath?: string;
  migrationsDir: string;
  fetchFn?: typeof fetch;
  tokenProvider?: () => Promise<string>;
  debounceMs?: number;
  maxWaitMs?: number;
  onFenced?: (err: GcsGenerationConflictError) => void;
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
  private readonly onFenced?: (err: GcsGenerationConflictError) => void;

  private db: SqliteD1Database | null = null;
  private dirty = false;
  private firstDirtyAtMs = 0;
  private lastFlushedAtMs = 0;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private inflightFlush: Promise<boolean> | null = null;
  private coalescedFlushPromise: Promise<boolean> | null = null;
  private lastBackupDayUtc: string | null = null;
  private remoteGeneration: string | null = null;
  private fencedByRemoteWriter = false;
  private fenceNotified = false;
  private retryAttempts = 0;

  constructor(opts: GcsSqliteStoreOptions) {
    this.bucket = opts.bucket?.trim() ?? "";
    this.objectName = opts.objectName?.trim() || "state/opl-status.db";
    this.localPath = opts.localPath?.trim() || "/tmp/opl-status.db";
    this.migrationsDir = opts.migrationsDir;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.tokenProvider = opts.tokenProvider ?? (() => fetchMetadataAccessToken(this.fetchFn));
    this.debounceMs = opts.debounceMs ?? 2000;
    this.maxWaitMs = opts.maxWaitMs ?? 10_000;
    this.onFenced = opts.onFenced;
  }

  isDirty(): boolean {
    return this.dirty;
  }

  isFenced(): boolean {
    return this.fencedByRemoteWriter;
  }

  getRemoteGeneration(): string | null {
    return this.remoteGeneration;
  }

  getLastFlushedAtMs(): number {
    return this.lastFlushedAtMs;
  }

  shouldRefreshHeartbeat(nowMs = Date.now(), maxIdleMs = 10 * 60_000): boolean {
    if (!this.bucket || this.fencedByRemoteWriter) return false;
    if (this.dirty) return true;
    return this.lastFlushedAtMs <= 0 || nowMs - this.lastFlushedAtMs >= maxIdleMs;
  }

  hasScheduledRetry(): boolean {
    return this.debounceTimer !== null;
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
      this.remoteGeneration = "0";
      this.fencedByRemoteWriter = false;
      this.fenceNotified = false;
      return "fresh";
    }
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      throw new Error(`GCS restore failed: HTTP ${resp.status} ${text.slice(0, 160)}`);
    }
    const headerGen = resp.headers.get("x-goog-generation")?.trim() || null;
    const bytes = new Uint8Array(await resp.arrayBuffer());
    fs.mkdirSync(path.dirname(this.localPath), { recursive: true });
    const tmpDownload = `${this.localPath}.download-${process.pid}-${Date.now()}`;
    const fd = fs.openSync(tmpDownload, "w", 0o600);
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.rmSync(`${this.localPath}-wal`, { force: true });
    fs.rmSync(`${this.localPath}-shm`, { force: true });
    fs.renameSync(tmpDownload, this.localPath);
    this.remoteGeneration = headerGen;
    this.fencedByRemoteWriter = false;
    this.fenceNotified = false;
    return "restored";
  }

  openDatabase(): SqliteD1Database {
    if (this.db) return this.db;
    this.db = new SqliteD1Database(this.localPath, this.migrationsDir, () => {
      this.markDirtyAndSchedule();
    });
    return this.db;
  }

  private scheduleTimer(delayMs: number): void {
    if (!this.bucket || this.fencedByRemoteWriter) return;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.flushNow("debounced").catch((err) => {
        console.error(
          JSON.stringify({
            message: "gcs_debounced_flush_failed",
            error: err instanceof Error ? err.message : String(err),
            retryScheduled: this.debounceTimer !== null,
            fenced: this.fencedByRemoteWriter,
          }),
        );
      });
    }, Math.max(0, delayMs));
  }

  private scheduleRetryBackoff(): void {
    if (!this.bucket || !this.dirty || this.fencedByRemoteWriter || this.debounceTimer !== null) {
      return;
    }
    const exp = Math.min(Math.max(0, this.retryAttempts - 1), 5);
    const delay = Math.min(this.maxWaitMs * 3, Math.max(20, this.debounceMs) * 2 ** exp);
    this.scheduleTimer(delay);
  }

  private markDirtyAndSchedule(): void {
    const nowMs = Date.now();
    if (!this.dirty) {
      this.dirty = true;
      this.firstDirtyAtMs = nowMs;
    }
    if (!this.bucket || this.fencedByRemoteWriter) return;

    const elapsed = nowMs - this.firstDirtyAtMs;
    const delay = elapsed >= this.maxWaitMs ? 0 : Math.min(this.debounceMs, Math.max(0, this.maxWaitMs - elapsed));
    this.scheduleTimer(delay);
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
    if (this.fencedByRemoteWriter) {
      throw new GcsGenerationConflictError(
        this.objectName,
        this.remoteGeneration,
        "instance fenced by newer remote writer",
      );
    }
    if (this.inflightFlush) {
      await this.inflightFlush;
      if (!this.dirty && reason !== "cron" && reason !== "force" && reason !== "pre_probe") return false;
    }
    if (!this.dirty && reason !== "cron" && reason !== "force" && reason !== "pre_probe") {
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

  async flushCoalesced(reason: string, windowMs = 60): Promise<boolean> {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (!this.bucket) {
      this.dirty = false;
      return false;
    }
    if (this.fencedByRemoteWriter) {
      throw new GcsGenerationConflictError(
        this.objectName,
        this.remoteGeneration,
        "instance fenced by newer remote writer",
      );
    }
    if (!this.dirty) return false;
    if (this.coalescedFlushPromise) {
      return this.coalescedFlushPromise;
    }
    const waitMs = Math.max(0, windowMs);
    const run = (async () => {
      if (waitMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
      }
      return this.flushNow(reason);
    })();
    this.coalescedFlushPromise = run;
    try {
      return await run;
    } finally {
      if (this.coalescedFlushPromise === run) {
        this.coalescedFlushPromise = null;
      }
    }
  }

  private markFenced(err: GcsGenerationConflictError): void {
    this.fencedByRemoteWriter = true;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.fenceNotified) return;
    this.fenceNotified = true;
    console.error(
      JSON.stringify({
        message: "gcs_state_flush_fenced_conflict",
        bucket: this.bucket,
        object: this.objectName,
        expectedGeneration: err.expectedGeneration,
      }),
    );
    if (this.onFenced) {
      try {
        this.onFenced(err);
      } catch {
        // Listener errors must never mask the fencing conflict
      }
    }
  }

  private async fetchRemoteObjectMeta(
    objectName: string,
  ): Promise<{ generation: string | null; md5Hash: string | null } | null> {
    try {
      const token = await this.tokenProvider();
      const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(this.bucket)}/o/${encodeURIComponent(objectName)}?fields=generation,md5Hash`;
      const resp = await this.fetchFn(url, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!resp.ok) {
        await resp.body?.cancel();
        return null;
      }
      const payload = (await resp.json().catch(() => null)) as {
        generation?: string | number;
        md5Hash?: string;
      } | null;
      if (!payload) return null;
      const generation =
        payload.generation !== undefined && payload.generation !== null
          ? String(payload.generation).trim() || null
          : null;
      const md5Hash = typeof payload.md5Hash === "string" && payload.md5Hash.trim() ? payload.md5Hash.trim() : null;
      return { generation, md5Hash };
    } catch {
      return null;
    }
  }

  private async performFlush(reason: string): Promise<boolean> {
    const db = this.getDb();
    const snapPath = `${this.localPath}.snap-${process.pid}-${Date.now()}`;
    this.dirty = false;
    this.firstDirtyAtMs = 0;
    let bytes: Uint8Array | null = null;

    try {
      db.createAtomicSnapshot(snapPath);
      bytes = await fs.promises.readFile(snapPath);
      const nextGeneration = await this.uploadSnapshotBytes(this.objectName, bytes, {
        ifGenerationMatch: this.remoteGeneration,
      });
      if (nextGeneration) {
        this.remoteGeneration = nextGeneration;
      }
      this.lastFlushedAtMs = Date.now();
      this.retryAttempts = 0;
      console.log(
        JSON.stringify({
          message: "gcs_state_flushed",
          reason,
          bucket: this.bucket,
          object: this.objectName,
          generation: this.remoteGeneration,
          bytes: bytes.byteLength,
        }),
      );
      if (this.dirty && this.debounceTimer === null) {
        this.markDirtyAndSchedule();
      }
      return true;
    } catch (err) {
      if (!(err instanceof GcsGenerationConflictError) && bytes !== null) {
        const localMd5 = crypto.createHash("md5").update(bytes).digest("base64");
        const meta = await this.fetchRemoteObjectMeta(this.objectName);
        if (meta?.md5Hash === localMd5 && meta.generation) {
          this.remoteGeneration = meta.generation;
          this.lastFlushedAtMs = Date.now();
          this.retryAttempts = 0;
          console.log(
            JSON.stringify({
              message: "gcs_state_flushed_recovered_after_error",
              reason,
              bucket: this.bucket,
              object: this.objectName,
              generation: this.remoteGeneration,
              bytes: bytes.byteLength,
              origError: err instanceof Error ? err.message : String(err),
            }),
          );
          if (this.dirty && this.debounceTimer === null) {
            this.markDirtyAndSchedule();
          }
          return true;
        }
      }
      this.dirty = true;
      if (!this.firstDirtyAtMs) this.firstDirtyAtMs = Date.now();
      if (err instanceof GcsGenerationConflictError) {
        this.markFenced(err);
      } else {
        this.retryAttempts += 1;
        this.scheduleRetryBackoff();
      }
      throw err;
    } finally {
      fs.rmSync(snapPath, { force: true });
    }
  }

  private async uploadSnapshotBytes(
    objectName: string,
    bytes: Uint8Array,
    opts?: { ifGenerationMatch?: string | null },
  ): Promise<string | null> {
    const token = await this.tokenProvider();
    let url = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(this.bucket)}/o?uploadType=media&name=${encodeURIComponent(objectName)}`;
    if (opts?.ifGenerationMatch !== undefined && opts.ifGenerationMatch !== null) {
      url += `&ifGenerationMatch=${encodeURIComponent(opts.ifGenerationMatch)}`;
    }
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
      signal: AbortSignal.timeout(25_000),
    });
    if (resp.status === 412) {
      const text = await resp.text().catch(() => "");
      throw new GcsGenerationConflictError(objectName, opts?.ifGenerationMatch ?? null, text.slice(0, 160));
    }
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      throw new Error(`GCS upload failed (${objectName}): HTTP ${resp.status} ${text.slice(0, 160)}`);
    }
    const payload = (await resp.json().catch(() => null)) as { generation?: string | number } | null;
    if (payload && payload.generation !== undefined && payload.generation !== null) {
      const gen = String(payload.generation).trim();
      if (gen) return gen;
    }
    const headerGen = resp.headers.get("x-goog-generation")?.trim() || null;
    return headerGen;
  }

  async writeDailyBackupIfDue(nowIso: string): Promise<boolean> {
    if (!this.bucket || this.fencedByRemoteWriter) return false;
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

    const snapPath = `${this.localPath}.daily-${process.pid}-${Date.now()}`;
    try {
      db.createAtomicSnapshot(snapPath);
      const bytes = await fs.promises.readFile(snapPath);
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
