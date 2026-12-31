"use server";

import { revalidatePath } from "next/cache";
import { isAdminRole, requireSession } from "@/lib/auth";
import { writeAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { isDatabaseAllowed } from "@/lib/permissions";
import {
  canUseDbBackups,
  clampIntervalMinutes,
  clampRetentionCount,
  formatUtcSqliteTs,
  isValidDbIdentifier,
  listAllowedDatabasesForSession,
  MAX_SCHEDULES_PER_USER,
  removeDatabaseBackupArchive,
  restoreDatabaseBackupArchive,
  runDatabaseBackupForSchedule,
  type DbEngineChoice,
} from "@/lib/dbBackups";

export type DbBackupActionResult<T = undefined> =
  | { ok: true; message?: string; data?: T }
  | { ok: false; error: string };

async function requireDbBackupSession() {
  const s = await requireSession();
  if (!canUseDbBackups(s)) {
    throw new Error("forbidden: backups or databases permission required");
  }
  return s;
}

function getOwnedSchedule(scheduleId: number, userId: number, role: string) {
  const row = db()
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
  if (!row) return null;
  if (!isAdminRole(role) && row.user_id !== userId) return null;
  return row;
}

export async function createDbBackupScheduleAction(
  _prev: DbBackupActionResult<{ scheduleId: number }> | null,
  fd: FormData,
): Promise<DbBackupActionResult<{ scheduleId: number }>> {
  const s = await requireDbBackupSession();

  const existingCount = (
    db()
      .prepare(`SELECT COUNT(*) AS c FROM db_backup_schedules WHERE user_id = ?`)
      .get(s.userId) as { c: number }
  ).c;

  if (!isAdminRole(s.role) && existingCount >= MAX_SCHEDULES_PER_USER) {
    return {
      ok: false,
      error: `Schedule limit reached (${MAX_SCHEDULES_PER_USER}). Delete an unused schedule first.`,
    };
  }

  const rawName = String(fd.get("name") ?? "").trim();
  const name = rawName ? rawName.slice(0, 80) : "Auto Database Backup";

  const rawEngine = String(fd.get("engine") ?? "all").trim().toLowerCase();
  const engine: DbEngineChoice =
    rawEngine === "mariadb" ||
    rawEngine === "postgres" ||
    rawEngine === "panel" ||
    rawEngine === "all"
      ? rawEngine
      : "all";

  if (engine === "panel" && !isAdminRole(s.role)) {
    return {
      ok: false,
      error: "Forbidden: only Admins can schedule backups of the internal panel database.",
    };
  }

  const presetMinutes = String(fd.get("interval_preset") ?? "1440").trim();
  let intervalMinutes = 1440;
  if (presetMinutes === "custom") {
    const customVal = Number(fd.get("custom_value") ?? 1);
    const customUnit = String(fd.get("custom_unit") ?? "hours").trim().toLowerCase();
    const multiplier =
      customUnit === "days" ? 1440 : customUnit === "hours" ? 60 : 1;
    intervalMinutes = clampIntervalMinutes(customVal * multiplier);
  } else {
    intervalMinutes = clampIntervalMinutes(Number(presetMinutes));
  }

  const retentionCount = clampRetentionCount(Number(fd.get("retention_count") ?? 7));
  const enabled = fd.get("enabled") !== "0";
  const runImmediately = fd.get("run_immediately") === "1";

  const targetScope = String(fd.get("target_scope") ?? "all").trim();
  const pickedDbs = fd
    .getAll("databases")
    .map((v) => String(v).trim())
    .filter(Boolean);

  const allowed = await listAllowedDatabasesForSession(s);
  const allAccessible = new Set([...allowed.mariadb, ...allowed.postgres]);

  let selectedDbs: string[] = [];
  if (engine !== "panel" && targetScope === "selected") {
    if (pickedDbs.length === 0) {
      return {
        ok: false,
        error: "Select at least one database or choose 'All accessible databases'.",
      };
    }
    for (const dbName of pickedDbs) {
      if (!isValidDbIdentifier(dbName) || !isDatabaseAllowed(s, dbName)) {
        return {
          ok: false,
          error: `Database "${dbName}" is invalid or not assigned to your account.`,
        };
      }
      if (!allAccessible.has(dbName)) {
        return {
          ok: false,
          error: `Database "${dbName}" was not found on MariaDB or PostgreSQL.`,
        };
      }
    }
    selectedDbs = Array.from(new Set(pickedDbs));
  }

  // Verify at least one matching database exists before creating schedule
  if (engine === "mariadb" && allowed.mariadb.length === 0) {
    return { ok: false, error: "No accessible MariaDB databases found to schedule." };
  }
  if (engine === "postgres" && allowed.postgres.length === 0) {
    return { ok: false, error: "No accessible PostgreSQL databases found to schedule." };
  }
  if (
    engine === "all" &&
    allowed.mariadb.length === 0 &&
    allowed.postgres.length === 0
  ) {
    return {
      ok: false,
      error: "No accessible MariaDB or PostgreSQL databases found to schedule.",
    };
  }

  const nextRunAt = formatUtcSqliteTs(Date.now() + intervalMinutes * 60_000);
  const info = db()
    .prepare(
      `INSERT INTO db_backup_schedules
        (user_id, name, engine, databases_json, interval_minutes, retention_count, enabled, next_run_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      s.userId,
      name,
      engine,
      JSON.stringify(selectedDbs),
      intervalMinutes,
      retentionCount,
      enabled ? 1 : 0,
      nextRunAt,
    );

  const scheduleId = Number(info.lastInsertRowid);
  writeAudit({
    actorId: s.userId,
    action: "db.backup.schedule.create",
    target: name,
    result: "ok",
    message: `engine=${engine} every=${intervalMinutes}m keep=${retentionCount}`,
  });

  let runMessage = `Auto backup schedule "${name}" saved.`;
  if (runImmediately) {
    const res = await runDatabaseBackupForSchedule(scheduleId, "manual", s.userId);
    if (res.ok) {
      runMessage = `Schedule "${name}" saved and first database backup completed (${res.message}).`;
    } else {
      runMessage = `Schedule "${name}" saved, but initial backup failed: ${res.error}`;
    }
  }

  revalidatePath("/backups");
  revalidatePath("/databases");
  return { ok: true, message: runMessage, data: { scheduleId } };
}

export async function toggleDbBackupScheduleAction(
  scheduleId: number,
  enabled: boolean,
): Promise<DbBackupActionResult> {
  const s = await requireDbBackupSession();
  const row = getOwnedSchedule(scheduleId, s.userId, s.role);
  if (!row) {
    return { ok: false, error: "Schedule not found or access denied." };
  }

  const nextRunAt = formatUtcSqliteTs(Date.now() + row.interval_minutes * 60_000);
  db()
    .prepare(
      `UPDATE db_backup_schedules
          SET enabled = ?,
              next_run_at = CASE WHEN ? = 1 THEN ? ELSE next_run_at END
        WHERE id = ?`,
    )
    .run(enabled ? 1 : 0, enabled ? 1 : 0, nextRunAt, row.id);

  writeAudit({
    actorId: s.userId,
    action: "db.backup.schedule.toggle",
    target: row.name,
    result: "ok",
    message: enabled ? "enabled" : "paused",
  });

  revalidatePath("/backups");
  revalidatePath("/databases");
  return {
    ok: true,
    message: enabled ? `Resumed "${row.name}".` : `Paused "${row.name}".`,
  };
}

export async function runDbBackupNowAction(
  scheduleId: number,
): Promise<DbBackupActionResult> {
  const s = await requireDbBackupSession();
  const row = getOwnedSchedule(scheduleId, s.userId, s.role);
  if (!row) {
    return { ok: false, error: "Schedule not found or access denied." };
  }

  const res = await runDatabaseBackupForSchedule(row.id, "manual", s.userId);
  revalidatePath("/backups");
  revalidatePath("/databases");
  if (!res.ok) {
    return { ok: false, error: res.error };
  }
  return { ok: true, message: res.message };
}

export async function deleteDbBackupScheduleAction(
  scheduleId: number,
): Promise<DbBackupActionResult> {
  const s = await requireDbBackupSession();
  const row = getOwnedSchedule(scheduleId, s.userId, s.role);
  if (!row) {
    return { ok: false, error: "Schedule not found or access denied." };
  }

  db().prepare(`DELETE FROM db_backup_schedules WHERE id = ?`).run(row.id);
  writeAudit({
    actorId: s.userId,
    action: "db.backup.schedule.delete",
    target: row.name,
    result: "ok",
  });

  revalidatePath("/backups");
  revalidatePath("/databases");
  return { ok: true, message: `Deleted schedule "${row.name}".` };
}

export async function restoreDbBackupArchiveAction(
  archiveId: string,
): Promise<DbBackupActionResult> {
  const s = await requireDbBackupSession();
  const res = await restoreDatabaseBackupArchive(archiveId, s);
  revalidatePath("/backups");
  revalidatePath("/databases");
  if (!res.ok) {
    return { ok: false, error: res.error };
  }
  return { ok: true, message: res.message };
}

export async function deleteDbBackupArchiveAction(
  archiveId: string,
): Promise<DbBackupActionResult> {
  const s = await requireDbBackupSession();
  const deleted = await removeDatabaseBackupArchive(archiveId, s.userId, s.role);
  if (!deleted) {
    return { ok: false, error: "Backup archive not found or access denied." };
  }
  revalidatePath("/backups");
  revalidatePath("/databases");
  return { ok: true, message: "Database backup archive deleted." };
}
