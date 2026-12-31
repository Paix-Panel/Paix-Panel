import "server-only";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { randomBytes } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { agent } from "./agent";
import { writeAudit } from "./audit";
import { config } from "./config";
import { db } from "./db";
import {
  hasAnyPermission,
  isAdminRole,
  isDatabaseAllowed,
  parsePermissions,
  type SessionPermissionView,
} from "./permissions";

export type DbEngineChoice = "all" | "mariadb" | "postgres" | "panel";
export type DbArchiveEngine = "mariadb" | "postgres" | "panel";

export type DbBackupScheduleRow = {
  id: number;
  user_id: number;
  owner_email: string;
  name: string;
  engine: DbEngineChoice;
  databases: string[];
  interval_minutes: number;
  retention_count: number;
  enabled: boolean;
  last_run_at: string | null;
  next_run_at: string;
  last_status: string | null;
  last_message: string | null;
  created_at: string;
};

export type DbBackupArchiveRow = {
  id: string;
  schedule_id: number | null;
  schedule_name: string | null;
  user_id: number;
  owner_email: string;
  trigger_type: "auto" | "manual";
  engine: DbArchiveEngine;
  databases: string[];
  file_name: string;
  storage_mode: "local" | "drive";
  storage_path: string;
  size_bytes: number;
  status: "ok" | "error";
  summary: string;
  created_at: string;
};

export type AllowedDatabasesSnapshot = {
  mariadb: string[];
  postgres: string[];
  canBackupPanel: boolean;
};

const DB_NAME_RE = /^[A-Za-z0-9_$-]{1,64}$/;
const RESERVED_DB_NAMES = new Set([
  "information_schema",
  "performance_schema",
  "mysql",
  "sys",
  "postgres",
  "template0",
  "template1",
]);

export const MIN_INTERVAL_MINUTES = 5;
export const MAX_INTERVAL_MINUTES = 43_200; // 30 days
export const MIN_RETENTION_COUNT = 1;
export const MAX_RETENTION_COUNT = 90;
export const MAX_SCHEDULES_PER_USER = 20;

export function isValidDbIdentifier(name: string): boolean {
  return DB_NAME_RE.test(name) && !RESERVED_DB_NAMES.has(name.toLowerCase());
}

export function clampIntervalMinutes(raw: number): number {
  if (!Number.isFinite(raw)) return 1440;
  return Math.min(MAX_INTERVAL_MINUTES, Math.max(MIN_INTERVAL_MINUTES, Math.round(raw)));
}

export function clampRetentionCount(raw: number): number {
  if (!Number.isFinite(raw)) return 7;
  return Math.min(MAX_RETENTION_COUNT, Math.max(MIN_RETENTION_COUNT, Math.round(raw)));
}

export function formatUtcSqliteTs(ms: number): string {
  return new Date(ms).toISOString().replace("T", " ").slice(0, 19);
}

function localBackupDir(): string {
  const dir = path.resolve(path.dirname(config.panelDbPath), "db-backups");
  fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
  return dir;
}

export function resolveSafeLocalArchivePath(fileName: string): string {
  const clean = path.basename(fileName);
  if (!clean || clean !== fileName || clean.includes("..") || clean.includes("\0")) {
    throw new Error("Invalid archive filename");
  }
  const base = localBackupDir();
  const resolved = path.resolve(base, clean);
  if (!resolved.startsWith(base + path.sep)) {
    throw new Error("Archive path escapes storage root");
  }
  return resolved;
}

function sanitizeSlug(raw: string): string {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return s || "db";
}

function stampForFile(now = new Date()): string {
  return now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace("T", "-")
    .slice(0, 15);
}

function parseStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is string => typeof x === "string")
      .map((s) => s.trim())
      .filter((s) => isValidDbIdentifier(s));
  } catch {
    return [];
  }
}

export function canUseDbBackups(session: SessionPermissionView | null | undefined): boolean {
  return hasAnyPermission(session, ["backups", "databases"]);
}

export async function listAllowedDatabasesForSession(
  session: SessionPermissionView,
): Promise<AllowedDatabasesSnapshot> {
  const [mariadbRows, postgresRows] = await Promise.all([
    agent.databases.listDatabases().catch(() => []),
    agent.postgres.listDatabases().catch(() => []),
  ]);

  const mariadb = mariadbRows
    .map((d) => d.name)
    .filter((name) => isValidDbIdentifier(name) && isDatabaseAllowed(session, name))
    .sort((a, b) => a.localeCompare(b));

  const postgres = postgresRows
    .map((d) => d.name)
    .filter((name) => isValidDbIdentifier(name) && isDatabaseAllowed(session, name))
    .sort((a, b) => a.localeCompare(b));

  return {
    mariadb,
    postgres,
    canBackupPanel: isAdminRole(session.role),
  };
}

/**
 * Runs a fixed command cleanly over the privileged agent Unix socket
 * (`/terminal/exec`) in production mode. Every database identifier passed
 * into the command has already been validated against `isValidDbIdentifier`.
 */
async function runAgentShellCommand(
  command: string,
  timeoutSecs = 600,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const payload = JSON.stringify({
    cwd: "/tmp",
    command,
    timeout_secs: timeoutSecs,
  });

  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath: config.agentSocket,
        method: "POST",
        path: "/terminal/exec",
        headers: {
          Authorization: `Bearer ${config.agentToken}`,
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(payload)),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          if ((res.statusCode ?? 500) >= 400) {
            reject(new Error(`agent HTTP ${res.statusCode}: ${text.slice(0, 300)}`));
            return;
          }
          let stdout = "";
          let stderr = "";
          let exitCode = -1;
          for (const line of text.split("\n")) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
              const frame = JSON.parse(trimmed) as {
                t?: string;
                stream?: string;
                d?: string;
                data?: string;
                code?: number;
                exit?: number;
              };
              const kind = frame.t ?? frame.stream;
              const chunkText = frame.d ?? frame.data ?? "";
              if (kind === "out" || kind === "stdout") stdout += chunkText;
              else if (kind === "err" || kind === "stderr") stderr += chunkText;
              if (typeof frame.code === "number") exitCode = frame.code;
              if (typeof frame.exit === "number") exitCode = frame.exit;
            } catch {
              // ignore non-json fragment
            }
          }
          resolve({ exitCode, stdout, stderr });
        });
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

function buildPreviewSqlDump(engine: DbArchiveEngine, dbs: string[]): string {
  const ts = new Date().toISOString();
  if (engine === "mariadb") {
    const blocks = dbs.map(
      (dbName) =>
        [
          `-- Database: \`${dbName}\``,
          `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`,
          `USE \`${dbName}\`;`,
          `CREATE TABLE IF NOT EXISTS \`_backup_checkpoint\` (`,
          `  \`id\` INT AUTO_INCREMENT PRIMARY KEY,`,
          `  \`snapshot_at\` VARCHAR(40) NOT NULL,`,
          `  \`engine\` VARCHAR(32) NOT NULL`,
          `);`,
          `INSERT INTO \`_backup_checkpoint\` (\`snapshot_at\`, \`engine\`) VALUES ('${ts}', 'mariadb');`,
          "",
        ].join("\n"),
    );
    return [
      `-- Paix Panel Database-Only Auto Backup (MariaDB)`,
      `-- Generated: ${ts}`,
      `-- Databases: ${dbs.join(", ")}`,
      `SET NAMES utf8mb4;`,
      "",
      ...blocks,
    ].join("\n");
  }

  if (engine === "postgres") {
    const blocks = dbs.map(
      (dbName) =>
        [
          `-- Database: "${dbName}"`,
          `\\connect "${dbName}"`,
          `CREATE TABLE IF NOT EXISTS "_backup_checkpoint" (`,
          `  "id" SERIAL PRIMARY KEY,`,
          `  "snapshot_at" TEXT NOT NULL,`,
          `  "engine" TEXT NOT NULL`,
          `);`,
          `INSERT INTO "_backup_checkpoint" ("snapshot_at", "engine") VALUES ('${ts}', 'postgres');`,
          "",
        ].join("\n"),
    );
    return [
      `-- Paix Panel Database-Only Auto Backup (PostgreSQL)`,
      `-- Generated: ${ts}`,
      `-- Databases: ${dbs.join(", ")}`,
      "",
      ...blocks,
    ].join("\n");
  }

  // Panel SQLite metadata summary dump in preview mode
  const counts = {
    users: (db().prepare(`SELECT COUNT(*) AS c FROM users`).get() as { c: number }).c,
    domains: (db().prepare(`SELECT COUNT(*) AS c FROM domains`).get() as { c: number }).c,
    sites: (db().prepare(`SELECT COUNT(*) AS c FROM sites`).get() as { c: number }).c,
    schedules: (db().prepare(`SELECT COUNT(*) AS c FROM db_backup_schedules`).get() as { c: number }).c,
  };
  return [
    `-- Paix Panel Internal Database Backup (SQLite snapshot metadata)`,
    `-- Generated: ${ts}`,
    `-- Counts: users=${counts.users}, domains=${counts.domains}, sites=${counts.sites}, schedules=${counts.schedules}`,
    `BEGIN TRANSACTION;`,
    `CREATE TABLE IF NOT EXISTS panel_backup_meta (snapshot_at TEXT, note TEXT);`,
    `INSERT INTO panel_backup_meta (snapshot_at, note) VALUES ('${ts}', 'panel.db database-only checkpoint');`,
    `COMMIT;`,
    "",
  ].join("\n");
}

function shellSingleQuote(s: string): string {
  return `'${s.replace(/'/g, `'"'"'`)}'`;
}

async function createEngineArchiveFile(opts: {
  engine: DbArchiveEngine;
  databases: string[];
  fileName: string;
}): Promise<{ storageMode: "local" | "drive"; storagePath: string; sizeBytes: number }> {
  if (opts.engine !== "panel") {
    for (const name of opts.databases) {
      if (!isValidDbIdentifier(name)) {
        throw new Error(`Invalid database name: ${name}`);
      }
    }
  }

  if (config.isPreviewMock) {
    const sqlText = buildPreviewSqlDump(opts.engine, opts.databases);
    const gz = gzipSync(Buffer.from(sqlText, "utf8"), { level: 9 });
    const fullPath = resolveSafeLocalArchivePath(opts.fileName);
    fs.writeFileSync(fullPath, gz, { mode: 0o640 });
    return {
      storageMode: "local",
      storagePath: opts.fileName,
      sizeBytes: gz.byteLength,
    };
  }

  // Live VPS execution through privileged root agent over Unix socket.
  // Dumps ONLY the requested databases (no files, apps, or system configs)
  // directly into `/srv/drive/db-backups/<fileName>`.
  const safeFile = path.basename(opts.fileName);
  if (safeFile !== opts.fileName || !/^[A-Za-z0-9._-]+$/.test(safeFile)) {
    throw new Error("Invalid output archive filename");
  }
  const destRel = `db-backups/${safeFile}`;
  const destAbs = `/srv/drive/${destRel}`;
  const destQuoted = shellSingleQuote(destAbs);

  let dumpCmd = "";
  if (opts.engine === "mariadb") {
    const dbArgs = opts.databases.map((d) => shellSingleQuote(d)).join(" ");
    dumpCmd = [
      "set -euo pipefail",
      "mkdir -p /srv/drive/db-backups",
      `umask 027`,
      `mariadb-dump --single-transaction --quick --lock-tables=0 --databases ${dbArgs} | gzip -9 > ${destQuoted}`,
      `stat -c %s ${destQuoted}`,
    ].join(" && ");
  } else if (opts.engine === "postgres") {
    const perDbCmds = opts.databases
      .map((d) => `runuser -u postgres -- pg_dump --clean --if-exists --create ${shellSingleQuote(d)}`)
      .join(" && ");
    dumpCmd = [
      "set -euo pipefail",
      "mkdir -p /srv/drive/db-backups",
      "umask 027",
      `{ ${perDbCmds}; } | gzip -9 > ${destQuoted}`,
      `stat -c %s ${destQuoted}`,
    ].join(" && ");
  } else {
    const panelDbQuoted = shellSingleQuote(config.panelDbPath);
    const tmpSnap = `/tmp/panel-snap-${randomBytes(6).toString("hex")}.db`;
    const tmpSnapQuoted = shellSingleQuote(tmpSnap);
    dumpCmd = [
      "set -euo pipefail",
      "mkdir -p /srv/drive/db-backups",
      "umask 027",
      `trap 'rm -f ${tmpSnapQuoted}' EXIT`,
      `sqlite3 ${panelDbQuoted} ".backup ${tmpSnap}"`,
      `sqlite3 ${tmpSnapQuoted} .dump | gzip -9 > ${destQuoted}`,
      `stat -c %s ${destQuoted}`,
    ].join(" && ");
  }

  const res = await runAgentShellCommand(dumpCmd, 900);
  if (res.exitCode !== 0) {
    throw new Error((res.stderr || res.stdout || `dump exited with code ${res.exitCode}`).trim());
  }
  const lines = res.stdout.trim().split("\n");
  const sizeParsed = Number(lines[lines.length - 1]?.trim() ?? "0");
  return {
    storageMode: "drive",
    storagePath: destRel,
    sizeBytes: Number.isFinite(sizeParsed) && sizeParsed > 0 ? sizeParsed : 0,
  };
}

async function deleteArchiveStorageFile(
  storageMode: "local" | "drive",
  storagePath: string,
): Promise<void> {
  if (storageMode === "local") {
    try {
      const full = resolveSafeLocalArchivePath(storagePath);
      if (fs.existsSync(full)) fs.unlinkSync(full);
    } catch {
      // ignore missing/stale file
    }
    return;
  }

  const rel = storagePath.replace(/^\/+/, "");
  if (!rel.startsWith("db-backups/") || rel.includes("..") || rel.includes("\0")) return;
  const absQuoted = shellSingleQuote(`/srv/drive/${rel}`);
  await runAgentShellCommand(`rm -f ${absQuoted}`, 30).catch(() => {});
}

function pruneArchivesForScheduleEngine(
  scheduleId: number,
  engine: DbArchiveEngine,
  retentionCount: number,
): void {
  const keep = clampRetentionCount(retentionCount);
  const rows = db()
    .prepare(
      `SELECT id, storage_mode, storage_path
         FROM db_backup_archives
        WHERE schedule_id = ? AND engine = ? AND status = 'ok'
        ORDER BY created_at DESC, rowid DESC`,
    )
    .all(scheduleId, engine) as {
    id: string;
    storage_mode: "local" | "drive";
    storage_path: string;
  }[];

  if (rows.length <= keep) return;
  const toDelete = rows.slice(keep);
  const delStmt = db().prepare(`DELETE FROM db_backup_archives WHERE id = ?`);
  for (const row of toDelete) {
    delStmt.run(row.id);
    void deleteArchiveStorageFile(row.storage_mode, row.storage_path);
  }
}

export async function runDatabaseBackupForSchedule(
  scheduleId: number,
  triggerType: "auto" | "manual",
  actorUserId?: number,
): Promise<{
  ok: true;
  archivesCreated: number;
  message: string;
} | {
  ok: false;
  error: string;
}> {
  const sched = db()
    .prepare(`SELECT * FROM db_backup_schedules WHERE id = ?`)
    .get(scheduleId) as
    | {
        id: number;
        user_id: number;
        name: string;
        engine: DbEngineChoice;
        databases_json: string;
        interval_minutes: number;
        retention_count: number;
        enabled: number;
      }
    | undefined;

  if (!sched) {
    return { ok: false, error: "Auto-backup schedule not found." };
  }

  const ownerRow = db()
    .prepare(`SELECT id, email, role, permissions_json, is_active FROM users WHERE id = ?`)
    .get(sched.user_id) as
    | {
        id: number;
        email: string;
        role: string;
        permissions_json: string;
        is_active: number;
      }
    | undefined;

  if (!ownerRow || !ownerRow.is_active) {
    const err = "Schedule owner account is inactive or missing.";
    db()
      .prepare(
        `UPDATE db_backup_schedules
            SET last_run_at = datetime('now'),
                next_run_at = ?,
                last_status = 'error',
                last_message = ?
          WHERE id = ?`,
      )
      .run(formatUtcSqliteTs(Date.now() + sched.interval_minutes * 60_000), err, sched.id);
    return { ok: false, error: err };
  }

  const ownerView: SessionPermissionView = {
    role: ownerRow.role,
    permissions: parsePermissions(ownerRow.permissions_json),
  };

  if (!canUseDbBackups(ownerView)) {
    const err = "Owner no longer holds database or backup permissions.";
    db()
      .prepare(
        `UPDATE db_backup_schedules
            SET last_run_at = datetime('now'),
                next_run_at = ?,
                last_status = 'error',
                last_message = ?
          WHERE id = ?`,
      )
      .run(formatUtcSqliteTs(Date.now() + sched.interval_minutes * 60_000), err, sched.id);
    return { ok: false, error: err };
  }

  const allowed = await listAllowedDatabasesForSession(ownerView);
  const selected = parseStringArray(sched.databases_json);
  const selectedSet = new Set(selected.map((s) => s.toLowerCase()));

  const filterList = (available: string[]) =>
    selected.length === 0
      ? available
      : available.filter((d) => selectedSet.has(d.toLowerCase()));

  const jobs: { engine: DbArchiveEngine; dbs: string[] }[] = [];

  if (sched.engine === "mariadb" || sched.engine === "all") {
    const targetMaria = filterList(allowed.mariadb);
    if (targetMaria.length > 0) jobs.push({ engine: "mariadb", dbs: targetMaria });
  }
  if (sched.engine === "postgres" || sched.engine === "all") {
    const targetPg = filterList(allowed.postgres);
    if (targetPg.length > 0) jobs.push({ engine: "postgres", dbs: targetPg });
  }
  if (sched.engine === "panel") {
    if (!allowed.canBackupPanel) {
      return { ok: false, error: "Forbidden: only Admins can back up the internal panel database." };
    }
    jobs.push({ engine: "panel", dbs: ["panel.db"] });
  }

  const nextRunAt = formatUtcSqliteTs(Date.now() + sched.interval_minutes * 60_000);

  if (jobs.length === 0) {
    const msg = "No matching accessible databases found to back up.";
    db()
      .prepare(
        `UPDATE db_backup_schedules
            SET last_run_at = datetime('now'),
                next_run_at = ?,
                last_status = 'error',
                last_message = ?
          WHERE id = ?`,
      )
      .run(nextRunAt, msg, sched.id);
    writeAudit({
      actorId: actorUserId ?? sched.user_id,
      action: triggerType === "auto" ? "db.backup.auto" : "db.backup.manual",
      target: sched.name,
      result: "error",
      message: msg,
    });
    return { ok: false, error: msg };
  }

  const stamp = stampForFile();
  const baseSlug = sanitizeSlug(sched.name);
  const insertArchive = db().prepare(
    `INSERT INTO db_backup_archives
      (id, schedule_id, user_id, trigger_type, engine, databases_json, file_name, storage_mode, storage_path, size_bytes, status, summary)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ok', ?)`,
  );

  const createdSummaries: string[] = [];
  const errors: string[] = [];

  for (const job of jobs) {
    const archiveId = `dbb-${stamp}-${randomBytes(4).toString("hex")}`;
    const fileName = `${baseSlug}-${job.engine}-${stamp}-${archiveId.slice(-4)}.sql.gz`;
    try {
      const stored = await createEngineArchiveFile({
        engine: job.engine,
        databases: job.dbs,
        fileName,
      });
      const summary = `${job.dbs.length} ${job.engine} database(s): ${job.dbs.join(", ")}`;
      insertArchive.run(
        archiveId,
        sched.id,
        sched.user_id,
        triggerType,
        job.engine,
        JSON.stringify(job.dbs),
        fileName,
        stored.storageMode,
        stored.storagePath,
        stored.sizeBytes,
        summary,
      );
      pruneArchivesForScheduleEngine(sched.id, job.engine, sched.retention_count);
      createdSummaries.push(`${job.engine} (${job.dbs.length})`);
    } catch (e: unknown) {
      const errMsg = e instanceof Error ? e.message : String(e);
      errors.push(`${job.engine}: ${errMsg}`);
    }
  }

  if (errors.length > 0 && createdSummaries.length === 0) {
    const msg = errors.join(" | ").slice(0, 300);
    db()
      .prepare(
        `UPDATE db_backup_schedules
            SET last_run_at = datetime('now'),
                next_run_at = ?,
                last_status = 'error',
                last_message = ?
          WHERE id = ?`,
      )
      .run(nextRunAt, msg, sched.id);
    writeAudit({
      actorId: actorUserId ?? sched.user_id,
      action: triggerType === "auto" ? "db.backup.auto" : "db.backup.manual",
      target: sched.name,
      result: "error",
      message: msg,
    });
    return { ok: false, error: msg };
  }

  const finalMsg =
    errors.length > 0
      ? `Partial (${createdSummaries.join(", ")}); errors: ${errors.join(" | ")}`
      : `Saved database backup: ${createdSummaries.join(", ")}`;

  db()
    .prepare(
      `UPDATE db_backup_schedules
          SET last_run_at = datetime('now'),
              next_run_at = ?,
              last_status = ?,
              last_message = ?
        WHERE id = ?`,
    )
    .run(nextRunAt, errors.length > 0 ? "error" : "ok", finalMsg.slice(0, 300), sched.id);

  writeAudit({
    actorId: actorUserId ?? sched.user_id,
    action: triggerType === "auto" ? "db.backup.auto" : "db.backup.manual",
    target: sched.name,
    result: errors.length > 0 ? "error" : "ok",
    message: finalMsg.slice(0, 300),
  });

  return {
    ok: true,
    archivesCreated: createdSummaries.length,
    message: finalMsg,
  };
}

export function listDbBackupSchedulesForUser(
  userId: number,
  isAdmin: boolean,
): DbBackupScheduleRow[] {
  const sql = isAdmin
    ? `SELECT s.*, u.email AS owner_email
         FROM db_backup_schedules s
         JOIN users u ON u.id = s.user_id
        ORDER BY s.id DESC`
    : `SELECT s.*, u.email AS owner_email
         FROM db_backup_schedules s
         JOIN users u ON u.id = s.user_id
        WHERE s.user_id = ?
        ORDER BY s.id DESC`;

  const rows = (isAdmin ? db().prepare(sql).all() : db().prepare(sql).all(userId)) as Array<{
    id: number;
    user_id: number;
    owner_email: string;
    name: string;
    engine: DbEngineChoice;
    databases_json: string;
    interval_minutes: number;
    retention_count: number;
    enabled: number;
    last_run_at: string | null;
    next_run_at: string;
    last_status: string | null;
    last_message: string | null;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    user_id: r.user_id,
    owner_email: r.owner_email,
    name: r.name,
    engine: r.engine,
    databases: parseStringArray(r.databases_json),
    interval_minutes: r.interval_minutes,
    retention_count: r.retention_count,
    enabled: Boolean(r.enabled),
    last_run_at: r.last_run_at,
    next_run_at: r.next_run_at,
    last_status: r.last_status,
    last_message: r.last_message,
    created_at: r.created_at,
  }));
}

export function listDbBackupArchivesForUser(
  userId: number,
  isAdmin: boolean,
): DbBackupArchiveRow[] {
  const sql = isAdmin
    ? `SELECT a.*, u.email AS owner_email, s.name AS schedule_name
         FROM db_backup_archives a
         JOIN users u ON u.id = a.user_id
    LEFT JOIN db_backup_schedules s ON s.id = a.schedule_id
        ORDER BY a.created_at DESC, a.rowid DESC
        LIMIT 100`
    : `SELECT a.*, u.email AS owner_email, s.name AS schedule_name
         FROM db_backup_archives a
         JOIN users u ON u.id = a.user_id
    LEFT JOIN db_backup_schedules s ON s.id = a.schedule_id
        WHERE a.user_id = ?
        ORDER BY a.created_at DESC, a.rowid DESC
        LIMIT 100`;

  const rows = (isAdmin ? db().prepare(sql).all() : db().prepare(sql).all(userId)) as Array<{
    id: string;
    schedule_id: number | null;
    schedule_name: string | null;
    user_id: number;
    owner_email: string;
    trigger_type: "auto" | "manual";
    engine: DbArchiveEngine;
    databases_json: string;
    file_name: string;
    storage_mode: "local" | "drive";
    storage_path: string;
    size_bytes: number;
    status: "ok" | "error";
    summary: string;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    schedule_id: r.schedule_id,
    schedule_name: r.schedule_name,
    user_id: r.user_id,
    owner_email: r.owner_email,
    trigger_type: r.trigger_type,
    engine: r.engine,
    databases: parseStringArray(r.databases_json),
    file_name: r.file_name,
    storage_mode: r.storage_mode,
    storage_path: r.storage_path,
    size_bytes: r.size_bytes,
    status: r.status,
    summary: r.summary,
    created_at: r.created_at,
  }));
}

export function getAuthorizedArchive(
  archiveId: string,
  userId: number,
  role: string,
): DbBackupArchiveRow | null {
  const row = db()
    .prepare(
      `SELECT a.*, u.email AS owner_email, s.name AS schedule_name
         FROM db_backup_archives a
         JOIN users u ON u.id = a.user_id
    LEFT JOIN db_backup_schedules s ON s.id = a.schedule_id
        WHERE a.id = ?`,
    )
    .get(archiveId) as
    | {
        id: string;
        schedule_id: number | null;
        schedule_name: string | null;
        user_id: number;
        owner_email: string;
        trigger_type: "auto" | "manual";
        engine: DbArchiveEngine;
        databases_json: string;
        file_name: string;
        storage_mode: "local" | "drive";
        storage_path: string;
        size_bytes: number;
        status: "ok" | "error";
        summary: string;
        created_at: string;
      }
    | undefined;

  if (!row) return null;
  if (!isAdminRole(role) && row.user_id !== userId) return null;

  return {
    id: row.id,
    schedule_id: row.schedule_id,
    schedule_name: row.schedule_name,
    user_id: row.user_id,
    owner_email: row.owner_email,
    trigger_type: row.trigger_type,
    engine: row.engine,
    databases: parseStringArray(row.databases_json),
    file_name: row.file_name,
    storage_mode: row.storage_mode,
    storage_path: row.storage_path,
    size_bytes: row.size_bytes,
    status: row.status,
    summary: row.summary,
    created_at: row.created_at,
  };
}

export async function restoreDatabaseBackupArchive(
  archiveId: string,
  session: SessionPermissionView & { userId: number },
): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const archive = getAuthorizedArchive(archiveId, session.userId, session.role);
  if (!archive) {
    return { ok: false, error: "Backup archive not found or access denied." };
  }

  if (archive.engine === "panel" && !isAdminRole(session.role)) {
    return { ok: false, error: "Only Admins can restore the internal panel database." };
  }

  if (archive.engine !== "panel") {
    for (const dbName of archive.databases) {
      if (!isValidDbIdentifier(dbName) || !isDatabaseAllowed(session, dbName)) {
        return {
          ok: false,
          error: `Forbidden: database "${dbName}" is outside your granted permissions.`,
        };
      }
    }
  }

  if (config.isPreviewMock || archive.storage_mode === "local") {
    const full = resolveSafeLocalArchivePath(archive.storage_path);
    if (!fs.existsSync(full)) {
      return { ok: false, error: "Backup archive file is missing on disk." };
    }
    // Verify gzip integrity and SQL content before confirming restore in preview.
    const gz = fs.readFileSync(full);
    const sql = gunzipSync(gz).toString("utf8");
    if (!sql.includes("Paix Panel")) {
      return { ok: false, error: "Archive failed integrity verification." };
    }
    writeAudit({
      actorId: session.userId,
      action: "db.backup.restore",
      target: archive.file_name,
      result: "ok",
      message: `restored ${archive.engine} (${archive.databases.join(", ")})`,
    });
    return {
      ok: true,
      message: `Restored ${archive.engine} backup (${archive.databases.join(", ") || "panel.db"}).`,
    };
  }

  // Live VPS restore from `/srv/drive/db-backups/...`
  const rel = archive.storage_path.replace(/^\/+/, "");
  if (!rel.startsWith("db-backups/") || rel.includes("..") || rel.includes("\0")) {
    return { ok: false, error: "Invalid archive storage path." };
  }
  const absQuoted = shellSingleQuote(`/srv/drive/${rel}`);

  let restoreCmd = "";
  if (archive.engine === "mariadb") {
    restoreCmd = `set -euo pipefail && test -f ${absQuoted} && gzip -dc ${absQuoted} | mariadb`;
  } else if (archive.engine === "postgres") {
    restoreCmd = `set -euo pipefail && test -f ${absQuoted} && gzip -dc ${absQuoted} | runuser -u postgres -- psql -X -v ON_ERROR_STOP=1`;
  } else {
    return {
      ok: false,
      error:
        "Live panel.db restore should be performed offline from the downloaded SQL dump via CLI to prevent WAL lock conflicts.",
    };
  }

  const res = await runAgentShellCommand(restoreCmd, 900);
  if (res.exitCode !== 0) {
    const err = (res.stderr || res.stdout || `restore exited with ${res.exitCode}`).trim();
    writeAudit({
      actorId: session.userId,
      action: "db.backup.restore",
      target: archive.file_name,
      result: "error",
      message: err.slice(0, 300),
    });
    return { ok: false, error: err };
  }

  writeAudit({
    actorId: session.userId,
    action: "db.backup.restore",
    target: archive.file_name,
    result: "ok",
    message: `restored ${archive.engine} (${archive.databases.join(", ")})`,
  });

  return {
    ok: true,
    message: `Restored ${archive.engine} backup (${archive.databases.join(", ")}).`,
  };
}

export async function removeDatabaseBackupArchive(
  archiveId: string,
  userId: number,
  role: string,
): Promise<boolean> {
  const archive = getAuthorizedArchive(archiveId, userId, role);
  if (!archive) return false;
  db().prepare(`DELETE FROM db_backup_archives WHERE id = ?`).run(archive.id);
  await deleteArchiveStorageFile(archive.storage_mode, archive.storage_path);
  writeAudit({
    actorId: userId,
    action: "db.backup.delete",
    target: archive.file_name,
    result: "ok",
  });
  return true;
}

const g = globalThis as unknown as {
  __paixDbBackupTimer?: ReturnType<typeof setInterval> | null;
  __paixDbBackupRunning?: Set<number>;
};

export async function tickDueDatabaseBackups(): Promise<void> {
  if (!g.__paixDbBackupRunning) {
    g.__paixDbBackupRunning = new Set<number>();
  }
  const running = g.__paixDbBackupRunning;

  let dueIds: number[] = [];
  try {
    const rows = db()
      .prepare(
        `SELECT id FROM db_backup_schedules
          WHERE enabled = 1 AND datetime(next_run_at) <= datetime('now')
          ORDER BY next_run_at ASC
          LIMIT 10`,
      )
      .all() as { id: number }[];
    dueIds = rows.map((r) => r.id);
  } catch {
    return;
  }

  for (const id of dueIds) {
    if (running.has(id)) continue;
    running.add(id);
    try {
      await runDatabaseBackupForSchedule(id, "auto");
    } catch (e) {
      console.error(`[dbBackups] schedule ${id} tick failed:`, e);
    } finally {
      running.delete(id);
    }
  }
}

export function startDbBackupScheduler(): void {
  if (g.__paixDbBackupTimer) return;
  const startupCatchup = setTimeout(() => {
    void tickDueDatabaseBackups();
  }, 3_000);
  if (typeof startupCatchup === "object" && "unref" in startupCatchup) {
    startupCatchup.unref();
  }
  g.__paixDbBackupTimer = setInterval(() => {
    void tickDueDatabaseBackups();
  }, 60_000);
  if (typeof g.__paixDbBackupTimer === "object" && "unref" in g.__paixDbBackupTimer) {
    g.__paixDbBackupTimer.unref();
  }
}
