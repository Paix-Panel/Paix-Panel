import Link from "next/link";
import { Mail } from "lucide-react";
import AccessRestricted from "@/components/AccessRestricted/AccessRestricted";
import { requireSession } from "@/lib/auth";
import { hasPermission, isDomainAllowed } from "@/lib/permissions";
import { agent, type MailAliasRow, type MailDomainRow } from "@/lib/agent";
import { db } from "@/lib/db";
import { mailboxDomains } from "@/lib/mailboxDomains";
import ConfirmDeleteButton from "@/components/ConfirmDeleteButton/ConfirmDeleteButton";
import StatusBadge from "@/components/StatusBadge/StatusBadge";
import Table from "@/components/Table/Table";
import TypedConfirmButton from "@/components/TypedConfirmButton/TypedConfirmButton";
import styles from "@/components/page.module.css";
import {
  createAliasAction,
  createMailboxAction,
  deleteAliasAction,
  deleteMailboxAction,
  trackDeliveryAction,
  updateMailboxAction,
} from "@/server-actions/mail";
import ForwarderForm from "./ForwarderForm";
import TrackDelivery from "./TrackDelivery";
import MailboxForm from "./MailboxForm";
import MailServerInfo from "./MailServerInfo";
import CopyMailboxConfig from "./CopyMailboxConfig";
import EditMailboxRow from "./EditMailboxRow";
import MailboxActions from "./MailboxActions";
import MailboxTable, { type MailboxRow } from "./MailboxTable";
import local from "./mailboxes.module.css";

export const dynamic = "force-dynamic";

type MailboxListShape = { server: string; mailboxes: { id: number; email: string; quota_mb: number }[] };

function emailDomain(address: string): string {
  const at = address.lastIndexOf("@");
  return at >= 0 ? address.slice(at + 1).toLowerCase() : "";
}

export default async function MailboxesPage() {
  const session = await requireSession();
  if (!hasPermission(session, "mail")) {
    return (
      <AccessRestricted
        title="Mailboxes access restricted"
        message="You do not have permission to view or manage mailboxes."
      />
    );
  }

  const knownDomains = mailboxDomains().filter((d) => isDomainAllowed(session, d));

  const [mailboxResp, sysinfo, recipes, rawAliases, rawMailDomains, mailIp] = await Promise.all([
    agent.mail
      .listMailboxes()
      .then<MailboxListShape>((r: unknown) => {
        if (Array.isArray(r)) return { server: "", mailboxes: r as MailboxListShape["mailboxes"] };
        if (
          r !== null &&
          typeof r === "object" &&
          Array.isArray((r as { mailboxes?: unknown }).mailboxes)
        ) {
          return r as MailboxListShape;
        }
        return { server: "", mailboxes: [] };
      })
      .catch<MailboxListShape>(() => ({ server: "", mailboxes: [] })),
    agent.sysinfo().catch(() => null),
    agent.quickInstall.list().catch(() => null),
    agent.mail.listAliases().catch((): MailAliasRow[] => []),
    agent.mail.listDomains().catch((): MailDomainRow[] => []),
    agent.mail.ipSettings().catch(() => null),
  ]);

  const server = mailboxResp.server;
  const mailboxes = mailboxResp.mailboxes.filter((m) =>
    isDomainAllowed(session, emailDomain(m.email)),
  );
  const aliases = rawAliases.filter((a) => isDomainAllowed(session, emailDomain(a.source)));
  const mailDomains = rawMailDomains.filter((d) => isDomainAllowed(session, d.name));
  const mailboxEmails = new Set(mailboxes.map((m) => m.email.toLowerCase()));

  const usageEntries = await Promise.all(
    mailboxes.map(async (m) => {
      const u = await agent.mail
        .mailboxUsage(m.email)
        .catch(() => ({ usage_bytes: 0, usage_mb: 0 }));
      return [m.email, u.usage_bytes] as const;
    }),
  );
  const bytesByEmail = new Map(usageEntries);

  const roundcube = recipes?.find((r) => r.slug === "roundcube");
  const roundcubePort = roundcube?.default_port ?? 8082;
  const webmailSite = db()
    .prepare(
      `SELECT domain FROM sites WHERE mode = 'port' AND upstream_port = ? LIMIT 1`,
    )
    .get(roundcubePort) as { domain: string } | undefined;
  const webmailUrl = webmailSite ? `https://${webmailSite.domain}` : null;

  const rootDisk =
    sysinfo?.disk.find((d) => d.mount === "/var/mail") ??
    sysinfo?.disk.find((d) => d.mount === "/") ??
    sysinfo?.disk[0] ??
    null;

  return (
    <div>
      <div className={styles.head}>
        <div>
          <h1 className={styles.title}>Mailboxes &amp; Mail Panel</h1>
          <div className={styles.subtitle}>
            Postfix + Dovecot, virtual users in MariaDB, built-in Webmail, and DKIM via Rspamd.
          </div>
        </div>
        <div className={styles.actions}>
          <Link
            href="/cpanel?tab=mail"
            className={styles.btnGhost}
            style={{ textDecoration: "none" }}
          >
            Autoresponders &amp; Spam Filter
          </Link>
          <Link
            href={
              mailboxes[0]
                ? `/mailboxes/webmail?account=${encodeURIComponent(mailboxes[0].email)}`
                : "/mailboxes/webmail"
            }
            className={styles.btn}
            style={{ textDecoration: "none" }}
          >
            Open Webmail
          </Link>
          {webmailUrl && (
            <a
              href={webmailUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.btnGhost}
              style={{ textDecoration: "none" }}
            >
              Open Roundcube
            </a>
          )}
        </div>
      </div>

      <MailServerInfo server={server} mailIp={mailIp} />

      {mailDomains.length > 0 && (
        <div className={styles.section}>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
              flexWrap: "wrap",
              marginBottom: 10,
            }}
          >
            <h2 className={styles.sectionTitle} style={{ margin: 0 }}>
              Mail domains
            </h2>
            <Link href="/domains" className={styles.btnGhost} style={{ textDecoration: "none" }}>
              Manage DNS &amp; SSL
            </Link>
          </div>
          <Table
            columns={[
              { key: "name", label: "Domain" },
              { key: "mailboxes", label: "Mailboxes", width: "110px" },
              { key: "ip_preference", label: "Outbound IP", width: "130px" },
            ]}
            rowKey={(_, i) => mailDomains[i].id}
            rows={mailDomains.map((d) => ({
              name: <span className={styles.code}>{d.name}</span>,
              mailboxes: <span style={{ fontVariantNumeric: "tabular-nums" }}>{d.mailboxes}</span>,
              ip_preference: <StatusBadge text={d.ip_preference || "default"} tone="muted" />,
            }))}
          />
        </div>
      )}

      <div className={styles.section}>
        <h2 className={styles.sectionTitle}>Add mailbox</h2>
        <MailboxForm
          action={createMailboxAction}
          domains={knownDomains}
          diskFreeBytes={rootDisk?.free_bytes ?? null}
        />
      </div>

      <MailboxTable
        rows={mailboxes.map((m): MailboxRow => {
          const usedBytes = bytesByEmail.get(m.email) ?? 0;
          const usedMb = usedBytes / (1024 * 1024);
          // Ceiling-round for the edit form's min={current_usage + 1} so the
          // HTML number input gets a clean integer (e.g. 0.4 MB used → min=1).
          const usedMbCeil = Math.ceil(usedMb);
          return {
            id: m.id,
            domain: m.email.slice(m.email.indexOf("@") + 1).toLowerCase(),
            cells: {
              email: (
                <div>
                  <span className={styles.code}>{m.email}</span>
                  <div className={local.mobileQuota}>
                    {renderQuotaCell(usedMb, m.quota_mb)}
                  </div>
                </div>
              ),
              quota: renderQuotaCell(usedMb, m.quota_mb),
              copy: <CopyMailboxConfig email={m.email} server={server} />,
              actions: (
                <>
                  <div className={local.desktopActions}>
                    <Link
                      href={`/mailboxes/webmail?account=${encodeURIComponent(m.email)}`}
                      className={styles.btnGhost}
                      title={`Open Webmail for ${m.email}`}
                      aria-label={`Open Webmail for ${m.email}`}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        padding: "6px 8px",
                        textDecoration: "none",
                      }}
                    >
                      <Mail size={16} />
                    </Link>
                    <EditMailboxRow
                      email={m.email}
                      currentQuotaMb={m.quota_mb}
                      currentUsageMb={usedMbCeil}
                      action={updateMailboxAction.bind(null, m.email)}
                    />
                    <TypedConfirmButton
                      trigger="Delete"
                      triggerClassName={styles.btnDanger}
                      title="Delete mailbox?"
                      resourceName={m.email}
                      description={
                        <>
                          The address stops working immediately. Its stored mail moves
                          to <strong>Files &gt; Trash</strong>, where it can be restored
                          for 30 days before it is deleted for good. Forwarders on this
                          address, and forwarders that deliver to it, are removed too.
                        </>
                      }
                      action={deleteMailboxAction.bind(null, m.email)}
                    />
                  </div>
                  <MailboxActions
                    email={m.email}
                    server={server}
                    currentQuotaMb={m.quota_mb}
                    currentUsageMb={usedMbCeil}
                    updateAction={updateMailboxAction.bind(null, m.email)}
                    deleteAction={deleteMailboxAction.bind(null, m.email)}
                  />
                </>
              ),
            },
          };
        })}
      />

      <div className={styles.section}>
        <h2 className={styles.sectionTitle}>Forwarders</h2>
        <ForwarderForm action={createAliasAction} domains={mailDomains.map((d) => d.name)} />
        {aliases.length > 0 && (
          <div style={{ marginTop: 16 }}>
            <Table
              columns={[
                { key: "source", label: "Address" },
                { key: "destination", label: "Forwards to" },
                { key: "actions", label: "", width: "100px" },
              ]}
              rowKey={(_, i) => aliases[i].id}
              rows={aliases.map((a) => ({
                source: a.source.startsWith("@") ? (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <span className={styles.code}>*{a.source}</span>
                    <StatusBadge text="catch-all" tone="info" />
                  </span>
                ) : (
                  <div>
                    <span className={styles.code}>{a.source}</span>
                    {mailboxEmails.has(a.source) && (
                      <div className={local.hint}>mailbox, keeps a copy</div>
                    )}
                  </div>
                ),
                destination: <span className={styles.code}>{a.destination}</span>,
                actions: (
                  <ConfirmDeleteButton
                    action={deleteAliasAction.bind(null, a.id, `${a.source} -> ${a.destination}`)}
                    title="Remove forwarder?"
                    body={
                      <>
                        Mail to <strong>{a.source.startsWith("@") ? `any other address ${a.source}` : a.source}</strong>{" "}
                        stops going to <strong>{a.destination}</strong>.
                      </>
                    }
                    confirmLabel="Remove"
                    buttonLabel="Remove"
                    buttonClassName={styles.btnGhost}
                  />
                ),
              }))}
            />
          </div>
        )}
      </div>

      <div className={styles.section}>
        <h2 className={styles.sectionTitle}>Track delivery</h2>
        <p className={local.muted} style={{ marginTop: 0 }}>
          What the mail server did with mail to or from an address: delivered, sent on,
          retrying, bounced or rejected, with the receiving server&apos;s answer.
        </p>
        <TrackDelivery action={trackDeliveryAction} />
      </div>
    </div>
  );
}

function formatQuota(usedMb: number, totalMb: number): string {
  if (totalMb >= 1024) {
    const usedGb = usedMb / 1024;
    const totalGb = totalMb / 1024;
    return `${usedGb.toFixed(2)} / ${totalGb.toFixed(totalGb % 1 === 0 ? 0 : 1)} GB`;
  }
  return `${usedMb.toFixed(2)} / ${totalMb} MB`;
}

function renderQuotaCell(usedMb: number, totalMb: number): React.ReactNode {
  const pct =
    totalMb > 0 ? Math.min(100, Math.round((usedMb / totalMb) * 100)) : 0;
  let barColor = "var(--accent)";
  let textColor: string | undefined;
  if (pct >= 90) {
    barColor = "var(--danger)";
    textColor = "var(--danger)";
  } else if (pct >= 75) {
    barColor = "var(--warn)";
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
      <span style={{ fontSize: 12, color: textColor }}>
        {formatQuota(usedMb, totalMb)}{" "}
        <span style={{ color: "var(--text-dim)" }}>({pct}%)</span>
      </span>
      <div
        style={{
          width: "100%",
          height: 4,
          background: "var(--bg-elev-2)",
          borderRadius: 2,
          overflow: "hidden",
        }}
      >
        <div
          style={{
            width: `${pct}%`,
            height: "100%",
            background: barColor,
            transition: "width 0.2s",
          }}
        />
      </div>
    </div>
  );
}
