import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";

type SqliteParam = string | number | Uint8Array | null;
const MAX_CACHED_STMTS = 128;

function toSqliteParams(values: unknown[]): SqliteParam[] {
  return values.map((v) => {
    if (v === undefined || v === null) return null;
    if (typeof v === "boolean") return v ? 1 : 0;
    return v as string | number | Uint8Array;
  });
}

function isMutatingSql(sql: string): boolean {
  return !/^\s*(SELECT|PRAGMA|EXPLAIN)\b/i.test(sql);
}

class SqliteD1PreparedStatement {
  private readonly getStmt: (sql: string) => StatementSync;
  private readonly sql: string;
  private readonly params: unknown[];
  private readonly onMutate?: () => void;

  constructor(
    getStmt: (sql: string) => StatementSync,
    sql: string,
    params: unknown[] = [],
    onMutate?: () => void,
  ) {
    this.getStmt = getStmt;
    this.sql = sql;
    this.params = params;
    this.onMutate = onMutate;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new SqliteD1PreparedStatement(this.getStmt, this.sql, values, this.onMutate) as unknown as D1PreparedStatement;
  }

  async first<T = unknown>(colName?: string): Promise<T | null> {
    const stmt = this.getStmt(this.sql);
    const row = stmt.get(...toSqliteParams(this.params)) as Record<string, unknown> | undefined;
    if (isMutatingSql(this.sql)) {
      this.onMutate?.();
    }
    if (!row) return null;
    if (colName) return (row[colName] ?? null) as T;
    return row as T;
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const started = Date.now();
    const stmt = this.getStmt(this.sql);
    const info = stmt.run(...toSqliteParams(this.params));
    const changes = Number(info.changes ?? 0);
    if (changes > 0 || isMutatingSql(this.sql)) {
      this.onMutate?.();
    }
    return {
      success: true,
      results: [] as T[],
      meta: {
        duration: Date.now() - started,
        size_after: 0,
        rows_read: 0,
        rows_written: changes,
        last_row_id: Number(info.lastInsertRowid ?? 0),
        changed_db: changes > 0,
        changes,
      },
    };
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const started = Date.now();
    const stmt = this.getStmt(this.sql);
    const rows = stmt.all(...toSqliteParams(this.params)) as T[];
    if (isMutatingSql(this.sql)) {
      this.onMutate?.();
    }
    return {
      success: true,
      results: rows,
      meta: {
        duration: Date.now() - started,
        size_after: 0,
        rows_read: rows.length,
        rows_written: 0,
        last_row_id: 0,
        changed_db: false,
        changes: 0,
      },
    };
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    const stmt = this.getStmt(this.sql);
    const rows = stmt.all(...toSqliteParams(this.params)) as Record<string, unknown>[];
    if (isMutatingSql(this.sql)) {
      this.onMutate?.();
    }
    return rows.map((r) => Object.values(r) as T);
  }

  executeSync<T = Record<string, unknown>>(): D1Result<T> {
    const started = Date.now();
    const stmt = this.getStmt(this.sql);
    const info = stmt.run(...toSqliteParams(this.params));
    const changes = Number(info.changes ?? 0);
    return {
      success: true,
      results: [] as T[],
      meta: {
        duration: Date.now() - started,
        size_after: 0,
        rows_read: 0,
        rows_written: changes,
        last_row_id: Number(info.lastInsertRowid ?? 0),
        changed_db: changes > 0,
        changes,
      },
    };
  }
}

export class SqliteD1Database implements D1Database {
  private readonly sqlite: DatabaseSync;
  private readonly dbPath: string;
  private readonly onMutate?: () => void;
  private readonly stmtCache = new Map<string, StatementSync>();
  private closed = false;

  constructor(dbPath: string, migrationsDir: string, onMutate?: () => void) {
    this.dbPath = dbPath;
    this.onMutate = onMutate;
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.sqlite = new DatabaseSync(dbPath);
    if (dbPath !== ":memory:") {
      this.sqlite.exec(
        "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA cache_size = -16000; PRAGMA temp_store = MEMORY;",
      );
    }
    this.applyMigrations(migrationsDir);
  }

  private getCompiledStatement = (sql: string): StatementSync => {
    const hit = this.stmtCache.get(sql);
    if (hit) {
      this.stmtCache.delete(sql);
      this.stmtCache.set(sql, hit);
      return hit;
    }
    const compiled = this.sqlite.prepare(sql);
    if (this.stmtCache.size >= MAX_CACHED_STMTS) {
      const oldest = this.stmtCache.keys().next().value;
      if (oldest) this.stmtCache.delete(oldest);
    }
    this.stmtCache.set(sql, compiled);
    return compiled;
  };

  private applyMigrations(migrationsDir: string): void {
    this.sqlite.exec(fs.readFileSync(path.join(migrationsDir, "0001_init.sql"), "utf8"));
    this.sqlite.exec(fs.readFileSync(path.join(migrationsDir, "0002_alerts.sql"), "utf8"));

    // 0003 uses ALTER TABLE ADD COLUMN which fails on existing columns; inspect schema first for idempotency.
    const cols = this.sqlite.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>;
    const colNames = new Set(cols.map((c) => c.name));
    if (!colNames.has("notification_email")) {
      this.sqlite.exec("ALTER TABLE sessions ADD COLUMN notification_email TEXT;");
    }
    if (!colNames.has("notification_email_verified")) {
      this.sqlite.exec("ALTER TABLE sessions ADD COLUMN notification_email_verified INTEGER NOT NULL DEFAULT 0;");
    }
    if (!colNames.has("oidc_access_token")) {
      this.sqlite.exec("ALTER TABLE sessions ADD COLUMN oidc_access_token TEXT;");
    }

    for (const file of fs
      .readdirSync(migrationsDir)
      .filter((f) => f >= "0004_" && f.endsWith(".sql"))
      .sort()) {
      this.sqlite.exec(fs.readFileSync(path.join(migrationsDir, file), "utf8"));
    }
  }

  prepare(query: string): D1PreparedStatement {
    return new SqliteD1PreparedStatement(this.getCompiledStatement, query, [], this.onMutate) as unknown as D1PreparedStatement;
  }

  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    if (statements.length === 0) return [];
    const results: D1Result<T>[] = [];
    let anyMutated = false;
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      for (const stmt of statements) {
        const res = (stmt as unknown as SqliteD1PreparedStatement).executeSync<T>();
        if (res.meta.changed_db) anyMutated = true;
        results.push(res);
      }
      this.sqlite.exec("COMMIT");
    } catch (err) {
      try {
        this.sqlite.exec("ROLLBACK");
      } catch {
        // ignore rollback error
      }
      throw err;
    }
    if (anyMutated) {
      this.onMutate?.();
    }
    return results;
  }

  async exec(query: string): Promise<D1ExecResult> {
    this.stmtCache.clear();
    this.sqlite.exec(query);
    if (isMutatingSql(query)) {
      this.onMutate?.();
    }
    return { count: 1, duration: 0 };
  }

  withSession(_constraintOrBookmark?: D1SessionBookmark): D1DatabaseSession {
    return this as unknown as D1DatabaseSession;
  }

  async dump(): Promise<ArrayBuffer> {
    const tmpSnap = `${this.dbPath === ":memory:" ? "/tmp/opl-status-mem" : this.dbPath}.dump-${Date.now()}.db`;
    try {
      this.createAtomicSnapshot(tmpSnap);
      const buf = fs.readFileSync(tmpSnap);
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    } finally {
      fs.rmSync(tmpSnap, { force: true });
    }
  }

  createAtomicSnapshot(targetPath: string): void {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.rmSync(targetPath, { force: true });
    const escaped = targetPath.replace(/'/g, "''");
    this.sqlite.exec(`VACUUM INTO '${escaped}'`);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stmtCache.clear();
    this.sqlite.close();
  }
}
