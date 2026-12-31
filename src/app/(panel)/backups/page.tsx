import AccessRestricted from "@/components/AccessRestricted/AccessRestricted";
import { isAdminRole, requireSession } from "@/lib/auth";
import { hasAnyPermission, hasPermission } from "@/lib/permissions";
import { agent } from "@/lib/agent";
import Table from "@/components/Table/Table";
import LocalTime from "@/components/LocalTime/LocalTime";
import styles from "@/components/page.module.css";
import { runBackupAction } from "@/server-actions/backups";
import {
  listAllowedDatabasesForSession,
  listDbBackupArchivesForUser,
  listDbBackupSchedulesForUser,
} from "@/lib/dbBackups";
import {
  createDbBackupScheduleAction,
  deleteDbBackupArchiveAction,
  deleteDbBackupScheduleAction,
  restoreDbBackupArchiveAction,
  runDbBackupNowAction,
  toggleDbBackupScheduleAction,
} from "@/server-actions/dbBackups";
import BackupRunner from "./BackupRunner";
import DatabaseAutoBackups from "./DatabaseAutoBackups";

export const dynamic = "force-dynamic";

export default async function BackupsPage() {
  const session = await requireSession();
  if (!hasAnyPermission(session, ["backups", "databases"])) {
    return (
      <AccessRestricted
        title="Backups access restricted"
        message="You do not have permission to view or run backups."
      />
    );
  }

  const isAdmin = isAdminRole(session.role);
  const canFullBackups = hasPermission(session, "backups");

  const [snapshots, allowedDatabases] = await Promise.all([
    canFullBackups ? agent.backups.list().catch(() => []) : Promise.resolve([]),
    listAllowedDatabasesForSession(session),
  ]);

  const schedules = listDbBackupSchedulesForUser(session.userId, isAdmin);
  const archives = listDbBackupArchivesForUser(session.userId, isAdmin);

  return (
    <div>
      <div className={styles.head}>
        <div>
          <h1 className={styles.title}>Backups</h1>
          <div className={styles.subtitle}>
            Automated database-only backup schedules and encrypted server snapshots.
          </div>
        </div>
        {canFullBackups && (
          <div className={styles.actions}>
            <BackupRunner action={runBackupAction} />
          </div>
        )}
      </div>

      <DatabaseAutoBackups
        schedules={schedules}
        archives={archives}
        allowedDatabases={allowedDatabases}
        isAdmin={isAdmin}
        createAction={createDbBackupScheduleAction}
        toggleAction={toggleDbBackupScheduleAction}
        runNowAction={runDbBackupNowAction}
        deleteScheduleAction={deleteDbBackupScheduleAction}
        restoreArchiveAction={restoreDbBackupArchiveAction}
        deleteArchiveAction={deleteDbBackupArchiveAction}
      />

      {canFullBackups && (
        <>
          {/* Where the repository password lives (install.sh writes it; the
              agent reads RESTIC_PASSWORD from .env). Never the key itself. */}
          <div
            style={{
              marginBottom: 16,
              padding: "10px 12px",
              background: "rgba(255, 196, 0, 0.08)",
              border: "1px solid rgba(255, 196, 0, 0.28)",
              borderRadius: 6,
              fontSize: 13,
            }}
          >
            <strong>Keep a copy of the backup password off this server.</strong> Every full-server
            snapshot is encrypted with one password, stored only here: as{" "}
            <span className={styles.code}>RESTIC_PASSWORD</span> in{" "}
            <span className={styles.code}>/etc/vps-panel/.env</span>, in{" "}
            <span className={styles.code}>/etc/vps-panel/backup.key</span>, and inside the
            encrypted backups themselves. As root on the server:{" "}
            <span className={styles.code}>grep ^RESTIC_PASSWORD= /etc/vps-panel/.env</span>
          </div>

          <div className={styles.section}>
            <h2 className={styles.sectionTitle}>Full Server Snapshots (restic)</h2>
            <Table
              columns={[
                { key: "id", label: "Snapshot ID" },
                { key: "time", label: "When" },
                { key: "paths", label: "Paths" },
                { key: "host", label: "Host", width: "150px" },
              ]}
              rows={snapshots.map((s) => ({
                id: <span className={styles.code}>{s.id}</span>,
                time: <LocalTime value={s.time} className={styles.muted} />,
                paths: <span className={styles.code}>{s.paths.join(", ")}</span>,
                host: s.hostname,
              }))}
              empty="No full snapshots yet. Click 'Run backup now' above to create one."
            />
          </div>
        </>
      )}
    </div>
  );
}
