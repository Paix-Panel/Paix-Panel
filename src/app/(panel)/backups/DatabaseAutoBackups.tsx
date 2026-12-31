"use client";

import { useActionState, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import ConfirmDialog from "@/components/ConfirmDialog/ConfirmDialog";
import LocalTime from "@/components/LocalTime/LocalTime";
import StatusBadge from "@/components/StatusBadge/StatusBadge";
import Table from "@/components/Table/Table";
import styles from "@/components/page.module.css";
import type {
  AllowedDatabasesSnapshot,
  DbBackupArchiveRow,
  DbBackupScheduleRow,
  DbEngineChoice,
} from "@/lib/dbBackups";
import type { DbBackupActionResult } from "@/server-actions/dbBackups";

type Props = {
  schedules: DbBackupScheduleRow[];
  archives: DbBackupArchiveRow[];
  allowedDatabases: AllowedDatabasesSnapshot;
  isAdmin: boolean;
  createAction: (
    prev: DbBackupActionResult<{ scheduleId: number }> | null,
    fd: FormData,
  ) => Promise<DbBackupActionResult<{ scheduleId: number }>>;
  toggleAction: (scheduleId: number, enabled: boolean) => Promise<DbBackupActionResult>;
  runNowAction: (scheduleId: number) => Promise<DbBackupActionResult>;
  deleteScheduleAction: (scheduleId: number) => Promise<DbBackupActionResult>;
  restoreArchiveAction: (archiveId: string) => Promise<DbBackupActionResult>;
  deleteArchiveAction: (archiveId: string) => Promise<DbBackupActionResult>;
};

function formatIntervalLabel(mins: number): string {
  if (mins % 1440 === 0) {
    const d = mins / 1440;
    return d === 1 ? "Every 24 hours (Daily)" : `Every ${d} days`;
  }
  if (mins % 60 === 0) {
    const h = mins / 60;
    return h === 1 ? "Every 1 hour" : `Every ${h} hours`;
  }
  return `Every ${mins} min`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export default function DatabaseAutoBackups({
  schedules,
  archives,
  allowedDatabases,
  isAdmin,
  createAction,
  toggleAction,
  runNowAction,
  deleteScheduleAction,
  restoreArchiveAction,
  deleteArchiveAction,
}: Props) {
  const router = useRouter();
  const [engine, setEngine] = useState<DbEngineChoice>("all");
  const [targetScope, setTargetScope] = useState<"all" | "selected">("all");
  const [intervalPreset, setIntervalPreset] = useState("1440");
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | number | null>(null);
  const [pending, start] = useTransition();

  const [confirmDeleteSched, setConfirmDeleteSched] = useState<DbBackupScheduleRow | null>(null);
  const [confirmRestoreArch, setConfirmRestoreArch] = useState<DbBackupArchiveRow | null>(null);
  const [confirmDeleteArch, setConfirmDeleteArch] = useState<DbBackupArchiveRow | null>(null);

  const [createState, createFormAction, createPending] = useActionState<
    DbBackupActionResult<{ scheduleId: number }> | null,
    FormData
  >(async (prev, fd) => {
    const res = await createAction(prev, fd);
    if (res.ok) {
      router.refresh();
    }
    return res;
  }, null);

  const visibleDbChoices = (() => {
    if (engine === "mariadb") return allowedDatabases.mariadb.map((n) => ({ name: n, eng: "MariaDB" }));
    if (engine === "postgres") return allowedDatabases.postgres.map((n) => ({ name: n, eng: "PostgreSQL" }));
    if (engine === "panel") return [];
    return [
      ...allowedDatabases.mariadb.map((n) => ({ name: n, eng: "MariaDB" })),
      ...allowedDatabases.postgres.map((n) => ({ name: n, eng: "PostgreSQL" })),
    ];
  })();

  const handleAction = (
    key: string | number,
    fn: () => Promise<DbBackupActionResult>,
    after?: () => void,
  ) => {
    setBusyId(key);
    setNotice(null);
    start(async () => {
      try {
        const res = await fn();
        if (res.ok) {
          setNotice({ ok: true, text: res.message ?? "Done." });
          after?.();
          router.refresh();
        } else {
          setNotice({ ok: false, text: res.error });
        }
      } finally {
        setBusyId(null);
      }
    });
  };

  return (
    <section id="db-auto-backups" style={{ marginBottom: 28 }}>
      <div className={styles.section}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
            marginBottom: 10,
          }}
        >
          <div>
            <h2 className={styles.sectionTitle} style={{ marginBottom: 4 }}>
              Auto Database Backups
            </h2>
            <p className={styles.muted} style={{ margin: 0 }}>
              Set an interval and the server will automatically dump, compress (
              <span className={styles.code}>.sql.gz</span>), and retain{" "}
              <strong>databases only</strong> — never app files, mail, or system configs.
            </p>
          </div>
          <StatusBadge text="Databases Only" tone="info" />
        </div>

        <form
          action={createFormAction}
          style={{
            marginTop: 14,
            display: "flex",
            flexDirection: "column",
            gap: 14,
            padding: 14,
            borderRadius: "var(--radius)",
            border: "1px solid var(--border)",
            background: "var(--bg-elev-2)",
          }}
        >
          <div className={styles.formRow}>
            <label className={styles.field}>
              Schedule name
              <input
                name="name"
                type="text"
                className={styles.input}
                placeholder="e.g. Hourly Production DBs"
                defaultValue="Auto Database Backup"
                required
                maxLength={80}
              />
            </label>

            <label className={styles.field}>
              Database engine
              <select
                name="engine"
                className={styles.select}
                value={engine}
                onChange={(e) => {
                  const next = e.target.value as DbEngineChoice;
                  setEngine(next);
                  if (next === "panel") setTargetScope("all");
                }}
              >
                <option value="all">All Databases (MariaDB + PostgreSQL)</option>
                <option value="mariadb">MariaDB Only</option>
                <option value="postgres">PostgreSQL Only</option>
                {allowedDatabases.canBackupPanel && (
                  <option value="panel">Panel Internal DB (panel.db)</option>
                )}
              </select>
            </label>

            <label className={styles.field}>
              Backup frequency
              <select
                name="interval_preset"
                className={styles.select}
                value={intervalPreset}
                onChange={(e) => setIntervalPreset(e.target.value)}
              >
                <option value="15">Every 15 minutes</option>
                <option value="30">Every 30 minutes</option>
                <option value="60">Hourly (Every 1 hour)</option>
                <option value="360">Every 6 hours</option>
                <option value="720">Every 12 hours</option>
                <option value="1440">Daily (Every 24 hours)</option>
                <option value="10080">Weekly (Every 7 days)</option>
                <option value="custom">Custom interval...</option>
              </select>
            </label>

            <label className={styles.field}>
              Retention (keep last)
              <select name="retention_count" className={styles.select} defaultValue="7">
                <option value="3">3 backups</option>
                <option value="7">7 backups</option>
                <option value="14">14 backups</option>
                <option value="30">30 backups</option>
                <option value="60">60 backups</option>
              </select>
            </label>
          </div>

          {intervalPreset === "custom" && (
            <div className={styles.formRow}>
              <label className={styles.field} style={{ maxWidth: 180 }}>
                Every
                <input
                  name="custom_value"
                  type="number"
                  min={1}
                  max={720}
                  defaultValue={4}
                  className={styles.input}
                  required
                />
              </label>
              <label className={styles.field} style={{ maxWidth: 180 }}>
                Unit
                <select name="custom_unit" className={styles.select} defaultValue="hours">
                  <option value="minutes">Minutes (min 5)</option>
                  <option value="hours">Hours</option>
                  <option value="days">Days (max 30)</option>
                </select>
              </label>
            </div>
          )}

          {engine !== "panel" && (
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                Which databases to back up
              </div>
              <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginBottom: 8 }}>
                <label className={styles.checkbox}>
                  <input
                    type="radio"
                    name="target_scope"
                    value="all"
                    checked={targetScope === "all"}
                    onChange={() => setTargetScope("all")}
                  />
                  All accessible databases ({visibleDbChoices.length})
                </label>
                <label className={styles.checkbox}>
                  <input
                    type="radio"
                    name="target_scope"
                    value="selected"
                    checked={targetScope === "selected"}
                    onChange={() => setTargetScope("selected")}
                  />
                  Pick specific databases
                </label>
              </div>

              {targetScope === "selected" && (
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 10,
                    padding: 10,
                    borderRadius: 6,
                    border: "1px solid var(--border)",
                    background: "var(--bg)",
                  }}
                >
                  {visibleDbChoices.length === 0 ? (
                    <span className={styles.muted} style={{ fontSize: 12 }}>
                      No accessible databases found for this engine yet.
                    </span>
                  ) : (
                    visibleDbChoices.map((dbItem) => (
                      <label key={`${dbItem.eng}-${dbItem.name}`} className={styles.checkbox}>
                        <input type="checkbox" name="databases" value={dbItem.name} />
                        <span className={styles.code}>{dbItem.name}</span>
                        <span className={styles.muted} style={{ fontSize: 11 }}>
                          ({dbItem.eng})
                        </span>
                      </label>
                    ))
                  )}
                </div>
              )}
            </div>
          )}

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 14,
              flexWrap: "wrap",
            }}
          >
            <div style={{ display: "flex", gap: 18, flexWrap: "wrap" }}>
              <label className={styles.checkbox}>
                <input type="checkbox" name="run_immediately" value="1" defaultChecked />
                Run first database backup immediately
              </label>
              <input type="hidden" name="enabled" value="1" />
            </div>

            <button type="submit" className={styles.btn} disabled={createPending}>
              {createPending ? "Saving..." : "Save auto-backup schedule"}
            </button>
          </div>

          {createState?.ok === false && <div className={styles.error}>{createState.error}</div>}
          {createState?.ok === true && createState.message && (
            <div className={styles.notice}>{createState.message}</div>
          )}
        </form>

        {notice && (
          <div
            className={notice.ok ? styles.notice : styles.error}
            style={{ marginTop: 12, marginBottom: 0 }}
          >
            {notice.text}
          </div>
        )}
      </div>

      <div className={styles.section}>
        <h3 className={styles.sectionTitle}>Active Auto-Backup Schedules</h3>
        <Table
          scrollX
          columns={[
            { key: "name", label: "Schedule" },
            { key: "scope", label: "Databases Included" },
            { key: "interval", label: "Frequency", width: "160px" },
            { key: "next", label: "Next Auto Run", width: "170px" },
            { key: "last", label: "Last Result" },
            { key: "actions", label: "", width: "220px" },
          ]}
          rowKey={(_r, i) => String(schedules[i].id)}
          rows={schedules.map((s) => ({
            name: (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <strong>{s.name}</strong>
                  <StatusBadge
                    text={s.enabled ? "Active" : "Paused"}
                    tone={s.enabled ? "ok" : "muted"}
                  />
                </div>
                {isAdmin && (
                  <span className={styles.muted} style={{ fontSize: 11 }}>
                    Owner: {s.owner_email}
                  </span>
                )}
              </div>
            ),
            scope: (
              <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                <span style={{ fontWeight: 600, fontSize: 12 }}>
                  {s.engine === "all"
                    ? "MariaDB + PostgreSQL"
                    : s.engine === "mariadb"
                      ? "MariaDB Only"
                      : s.engine === "postgres"
                        ? "PostgreSQL Only"
                        : "Panel SQLite"}
                </span>
                <span className={styles.muted} style={{ fontSize: 12 }}>
                  {s.engine === "panel"
                    ? "panel.db"
                    : s.databases.length === 0
                      ? "All accessible databases"
                      : s.databases.join(", ")}
                </span>
                <span className={styles.muted} style={{ fontSize: 11 }}>
                  Retention: keep last {s.retention_count}
                </span>
              </div>
            ),
            interval: <span className={styles.code}>{formatIntervalLabel(s.interval_minutes)}</span>,
            next: s.enabled ? (
              <LocalTime value={s.next_run_at} className={styles.muted} />
            ) : (
              <span className={styles.muted}>Paused</span>
            ),
            last: (
              <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  {s.last_status ? (
                    <StatusBadge
                      text={s.last_status}
                      tone={s.last_status === "ok" ? "ok" : "danger"}
                    />
                  ) : (
                    <StatusBadge text="pending" tone="muted" />
                  )}
                  {s.last_run_at && <LocalTime value={s.last_run_at} className={styles.muted} />}
                </div>
                {s.last_message && (
                  <span className={styles.muted} style={{ fontSize: 11 }}>
                    {s.last_message}
                  </span>
                )}
              </div>
            ),
            actions: (
              <div style={{ display: "flex", gap: 6, justifyContent: "flex-end", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className={styles.btnGhost}
                  disabled={pending && busyId === `run-${s.id}`}
                  onClick={() => handleAction(`run-${s.id}`, () => runNowAction(s.id))}
                >
                  {pending && busyId === `run-${s.id}` ? "..." : "Run now"}
                </button>
                <button
                  type="button"
                  className={styles.btnGhost}
                  disabled={pending && busyId === `tog-${s.id}`}
                  onClick={() =>
                    handleAction(`tog-${s.id}`, () => toggleAction(s.id, !s.enabled))
                  }
                >
                  {s.enabled ? "Pause" : "Resume"}
                </button>
                <button
                  type="button"
                  className={styles.btnGhost}
                  style={{ color: "var(--danger)" }}
                  onClick={() => setConfirmDeleteSched(s)}
                >
                  Delete
                </button>
              </div>
            ),
          }))}
          empty="No database auto-backup schedules yet. Create one above to start automatic database snapshots."
        />
      </div>

      <div className={styles.section}>
        <h3 className={styles.sectionTitle}>Saved Database Backup Archives</h3>
        <p className={styles.muted} style={{ marginBottom: 10 }}>
          Compressed SQL backups generated for databases only. Download any archive or restore it
          back into its database engine.
        </p>
        <Table
          scrollX
          columns={[
            { key: "file", label: "Archive File" },
            { key: "engine", label: "Engine & Databases" },
            { key: "trigger", label: "Trigger", width: "90px" },
            { key: "size", label: "Size", width: "95px" },
            { key: "created", label: "Saved At", width: "170px" },
            { key: "actions", label: "", width: "220px" },
          ]}
          rowKey={(_r, i) => archives[i].id}
          rows={archives.map((a) => ({
            file: (
              <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <span className={styles.code}>{a.file_name}</span>
                {a.schedule_name && (
                  <span className={styles.muted} style={{ fontSize: 11 }}>
                    Schedule: {a.schedule_name}
                  </span>
                )}
              </div>
            ),
            engine: (
              <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <StatusBadge
                    text={
                      a.engine === "mariadb"
                        ? "MariaDB"
                        : a.engine === "postgres"
                          ? "PostgreSQL"
                          : "Panel SQLite"
                    }
                    tone="info"
                  />
                </div>
                <span className={styles.muted} style={{ fontSize: 12 }}>
                  {a.databases.join(", ")}
                </span>
              </div>
            ),
            trigger: (
              <StatusBadge
                text={a.trigger_type === "auto" ? "Auto" : "Manual"}
                tone={a.trigger_type === "auto" ? "ok" : "muted"}
              />
            ),
            size: <span className={styles.code}>{formatBytes(a.size_bytes)}</span>,
            created: <LocalTime value={a.created_at} className={styles.muted} />,
            actions: (
              <div style={{ display: "flex", gap: 6, justifyContent: "flex-end", flexWrap: "wrap" }}>
                <a
                  href={`/api/databases/backups/${encodeURIComponent(a.id)}/download`}
                  className={styles.btnGhost}
                >
                  Download
                </a>
                <button
                  type="button"
                  className={styles.btnGhost}
                  onClick={() => setConfirmRestoreArch(a)}
                >
                  Restore
                </button>
                <button
                  type="button"
                  className={styles.btnGhost}
                  style={{ color: "var(--danger)" }}
                  onClick={() => setConfirmDeleteArch(a)}
                >
                  Delete
                </button>
              </div>
            ),
          }))}
          empty="No saved database backups yet."
        />
      </div>

      <ConfirmDialog
        open={confirmDeleteSched !== null}
        title={confirmDeleteSched ? `Delete schedule "${confirmDeleteSched.name}"?` : "Delete schedule?"}
        confirmLabel="Delete schedule"
        tone="danger"
        pending={pending}
        onCancel={() => setConfirmDeleteSched(null)}
        onConfirm={() => {
          if (!confirmDeleteSched) return;
          const targetId = confirmDeleteSched.id;
          handleAction(
            `del-s-${targetId}`,
            () => deleteScheduleAction(targetId),
            () => setConfirmDeleteSched(null),
          );
        }}
      >
        <p>
          Stops future automated backups for{" "}
          <span className={styles.code}>{confirmDeleteSched?.name}</span>. Existing downloaded or
          saved archives remain intact until deleted.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmRestoreArch !== null}
        title={
          confirmRestoreArch
            ? `Restore ${confirmRestoreArch.engine} database backup?`
            : "Restore database backup?"
        }
        confirmLabel="Restore now"
        pending={pending}
        onCancel={() => setConfirmRestoreArch(null)}
        onConfirm={() => {
          if (!confirmRestoreArch) return;
          const targetId = confirmRestoreArch.id;
          handleAction(
            `res-${targetId}`,
            () => restoreArchiveAction(targetId),
            () => setConfirmRestoreArch(null),
          );
        }}
      >
        <p>
          Restores <span className={styles.code}>{confirmRestoreArch?.file_name}</span> into{" "}
          <strong>{confirmRestoreArch?.engine}</strong> for databases:{" "}
          <span className={styles.code}>{confirmRestoreArch?.databases.join(", ")}</span>.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmDeleteArch !== null}
        title="Delete saved database backup?"
        confirmLabel="Delete file"
        tone="danger"
        pending={pending}
        onCancel={() => setConfirmDeleteArch(null)}
        onConfirm={() => {
          if (!confirmDeleteArch) return;
          const targetId = confirmDeleteArch.id;
          handleAction(
            `del-a-${targetId}`,
            () => deleteArchiveAction(targetId),
            () => setConfirmDeleteArch(null),
          );
        }}
      >
        <p>
          Permanently deletes <span className={styles.code}>{confirmDeleteArch?.file_name}</span>{" "}
          from backup storage.
        </p>
      </ConfirmDialog>
    </section>
  );
}
