"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Activity,
  AppWindow,
  Code2,
  Copy,
  FileWarning,
  FolderLock,
  HardDrive,
  Lock,
  MailCheck,
  Pause,
  Play,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type { CertRow, SysInfo } from "@/lib/agent";
import { ONE_CLICK_CATALOG, PHP_EXTENSIONS } from "@/lib/whmCpanelCatalog";
import {
  addBlockedIpAction,
  addProtectedDirAction,
  createFtpAccountAction,
  deleteAutoresponderAction,
  deleteFtpAccountAction,
  generateDomainCsrAction,
  installOneClickAppAction,
  removeBlockedIpAction,
  removeProtectedDirAction,
  saveAutoresponderAction,
  saveCustomErrorPageAction,
  saveCustomSslCertAction,
  saveDomainWebPolicyAction,
  savePhpDomainConfigAction,
  saveSpamPolicyAction,
  toggleAutoresponderAction,
  toggleFtpStatusAction,
  toggleWebAppAutoUpgradeAction,
  uninstallWebAppAction,
  type ActionResult,
} from "@/server-actions/cpanel";
import { useFormActionState } from "@/lib/useFormActionState";
import StatusBadge from "@/components/StatusBadge/StatusBadge";
import pageStyles from "@/components/page.module.css";
import styles from "./cpanel.module.css";

export type CpanelTab = "apps" | "ftp" | "php" | "security" | "mail" | "ssl" | "metrics";

export type CpanelData = {
  domains: string[];
  serverIp: string;
  features: Record<string, boolean>;
  installedApps: {
    id: number;
    domain: string;
    slug: string;
    label: string;
    install_path: string;
    admin_url: string;
    db_name: string;
    version: string;
    auto_upgrade: number;
    status: string;
    created_at: string;
  }[];
  ftpAccounts: {
    id: number;
    domain: string;
    username: string;
    home_dir: string;
    quota_mb: number;
    status: string;
    created_at: string;
  }[];
  phpConfigs: {
    domain: string;
    php_version: string;
    memory_limit: string;
    upload_max_filesize: string;
    post_max_size: string;
    max_execution_time: number;
    max_input_vars: number;
    display_errors: number;
    opcache_enabled: number;
    extensions_json: string;
  }[];
  webRules: {
    domain: string;
    directory_indexing: "inherit" | "on" | "off";
    force_https: number;
    hotlink_protection: number;
    hotlink_extensions: string;
    hotlink_allowed_domains: string;
    blocked_ips_json: string;
    custom_errors_json: string;
    protected_dirs_json: string;
  }[];
  customCerts: {
    domain: string;
    csr_pem: string;
    cert_pem: string;
    chain_pem: string;
    has_private_key: number;
    issuer_note: string;
  }[];
  autoresponders: {
    id: number;
    email: string;
    domain: string;
    subject: string;
    body: string;
    interval_hours: number;
    start_at: string;
    end_at: string;
    is_active: number;
  }[];
  spamPolicies: {
    domain: string;
    enabled: number;
    threshold_score: number;
    auto_delete_score: number;
    whitelist_json: string;
    blacklist_json: string;
  }[];
  certs: CertRow[];
  sysInfo: SysInfo | null;
  packageSummary: {
    name: string;
    storageGb: number;
    bandwidthGb: number;
    maxDomains: number;
    maxDatabases: number;
    maxMailboxes: number;
    maxApps: number;
    maxFtp: number;
    usedApps: number;
    usedFtp: number;
    usedDatabases: number;
    usedMailboxes: number;
  } | null;
};

export default function CpanelClient({
  initialTab,
  data,
}: {
  initialTab: CpanelTab;
  data: CpanelData;
}) {
  const router = useRouter();
  const [tab, setTab] = useState<CpanelTab>(initialTab);
  const [selectedDomain, setSelectedDomain] = useState<string>(data.domains[0] ?? "");
  const [selectedAppSlug, setSelectedAppSlug] = useState<string>("wordpress");
  const [errorCode, setErrorCode] = useState<string>("404");
  const [mutating, startMutate] = useTransition();
  const [banner, setBanner] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const [installState, installAction, installPending] = useFormActionState<ActionResult | null>(
    installOneClickAppAction,
    null,
  );
  const [ftpState, ftpAction, ftpPending] = useFormActionState<ActionResult | null>(
    createFtpAccountAction,
    null,
  );
  const [phpState, phpAction, phpPending] = useFormActionState<ActionResult | null>(
    savePhpDomainConfigAction,
    null,
  );
  const [policyState, policyAction, policyPending] = useFormActionState<ActionResult | null>(
    saveDomainWebPolicyAction,
    null,
  );
  const [ipState, ipAction, ipPending] = useFormActionState<ActionResult | null>(
    addBlockedIpAction,
    null,
  );
  const [dirState, dirAction, dirPending] = useFormActionState<ActionResult | null>(
    addProtectedDirAction,
    null,
  );
  const [errPageState, errPageAction, errPagePending] = useFormActionState<ActionResult | null>(
    saveCustomErrorPageAction,
    null,
  );
  const [arState, arAction, arPending] = useFormActionState<ActionResult | null>(
    saveAutoresponderAction,
    null,
  );
  const [spamState, spamAction, spamPending] = useFormActionState<ActionResult | null>(
    saveSpamPolicyAction,
    null,
  );
  const [csrState, csrAction, csrPending] = useFormActionState<ActionResult | null>(
    generateDomainCsrAction,
    null,
  );
  const [certState, certAction, certPending] = useFormActionState<ActionResult | null>(
    saveCustomSslCertAction,
    null,
  );

  const currentPhp = useMemo(
    () =>
      data.phpConfigs.find((p) => p.domain === selectedDomain) ?? {
        domain: selectedDomain,
        php_version: "8.3",
        memory_limit: "256M",
        upload_max_filesize: "64M",
        post_max_size: "64M",
        max_execution_time: 120,
        max_input_vars: 3000,
        display_errors: 0,
        opcache_enabled: 1,
        extensions_json: '["curl","mbstring","gd","intl","zip","pdo_mysql","opcache"]',
      },
    [data.phpConfigs, selectedDomain],
  );
  const activePhpExts = useMemo(() => {
    try {
      return new Set<string>(JSON.parse(currentPhp.extensions_json || "[]"));
    } catch {
      return new Set<string>(["curl", "mbstring", "gd"]);
    }
  }, [currentPhp.extensions_json]);

  const currentRule = useMemo(
    () =>
      data.webRules.find((r) => r.domain === selectedDomain) ?? {
        domain: selectedDomain,
        directory_indexing: "off" as const,
        force_https: 1,
        hotlink_protection: 0,
        hotlink_extensions: "jpg,jpeg,png,gif,webp,mp4,svg",
        hotlink_allowed_domains: selectedDomain,
        blocked_ips_json: "[]",
        custom_errors_json: "{}",
        protected_dirs_json: "[]",
      },
    [data.webRules, selectedDomain],
  );
  const blockedIps = useMemo(() => {
    try {
      return JSON.parse(currentRule.blocked_ips_json || "[]") as string[];
    } catch {
      return [];
    }
  }, [currentRule.blocked_ips_json]);
  const protectedDirs = useMemo(() => {
    try {
      return JSON.parse(currentRule.protected_dirs_json || "[]") as {
        path: string;
        label: string;
        username: string;
      }[];
    } catch {
      return [];
    }
  }, [currentRule.protected_dirs_json]);
  const errorMap = useMemo(() => {
    try {
      return JSON.parse(currentRule.custom_errors_json || "{}") as Record<string, string>;
    } catch {
      return {};
    }
  }, [currentRule.custom_errors_json]);

  const currentSpam = useMemo(
    () =>
      data.spamPolicies.find((p) => p.domain === selectedDomain) ?? {
        domain: selectedDomain,
        enabled: 1,
        threshold_score: 5.0,
        auto_delete_score: 0,
        whitelist_json: "[]",
        blacklist_json: "[]",
      },
    [data.spamPolicies, selectedDomain],
  );

  const currentCustomCert = useMemo(
    () => data.customCerts.find((c) => c.domain === selectedDomain) ?? null,
    [data.customCerts, selectedDomain],
  );
  const currentAutoCert = useMemo(
    () => data.certs.find((c) => c.domain === selectedDomain) ?? null,
    [data.certs, selectedDomain],
  );

  function copyVal(key: string, text: string) {
    navigator.clipboard.writeText(text).catch(() => null);
    setCopied(key);
    setTimeout(() => setCopied(null), 1500);
  }

  if (data.domains.length === 0) {
    return (
      <div className={pageStyles.empty}>
        No active domains assigned to your account yet. Add a domain on{" "}
        <Link href="/domains">/domains</Link> or ask Super Admin to register a Web Hosting account.
      </div>
    );
  }

  const tabs: { id: CpanelTab; label: string; icon: React.ReactNode; enabled: boolean }[] = [
    { id: "apps", label: "1-Click Apps", icon: <AppWindow size={14} />, enabled: data.features.softaculous !== false },
    { id: "ftp", label: "FTP / SFTP", icon: <HardDrive size={14} />, enabled: data.features.ftp_manager !== false },
    { id: "php", label: "MultiPHP & INI", icon: <Code2 size={14} />, enabled: data.features.multiphp !== false },
    {
      id: "security",
      label: "Security & Error Pages",
      icon: <FolderLock size={14} />,
      enabled: data.features.directory_privacy !== false || data.features.custom_error_pages !== false,
    },
    {
      id: "mail",
      label: "Autoresponders & Spam",
      icon: <MailCheck size={14} />,
      enabled: data.features.autoresponders !== false || data.features.spam_filter !== false,
    },
    { id: "ssl", label: "SSL / TLS Manager", icon: <Lock size={14} />, enabled: data.features.csr_ssl !== false },
    { id: "metrics", label: "Disk & Metrics", icon: <Activity size={14} />, enabled: data.features.visitor_metrics !== false },
  ];

  return (
    <div>
      {/* Domain Context Bar */}
      <div className={styles.topBar}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <label className={pageStyles.field} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            Active Domain:
            <select
              className={`${pageStyles.select} ${styles.mono}`}
              value={selectedDomain}
              onChange={(e) => setSelectedDomain(e.target.value)}
            >
              {data.domains.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
          <span className={`${pageStyles.muted} ${styles.mono}`} style={{ fontSize: 12 }}>
            Root: /var/www/{selectedDomain} · IP: {data.serverIp}
          </span>
        </div>
        {data.packageSummary && (
          <div className={`${pageStyles.muted} ${styles.mono}`} style={{ fontSize: 12 }}>
            Plan: <strong>{data.packageSummary.name}</strong> · Apps{" "}
            {data.packageSummary.usedApps}/
            {data.packageSummary.maxApps === 0 ? "∞" : data.packageSummary.maxApps} · FTP{" "}
            {data.packageSummary.usedFtp}/
            {data.packageSummary.maxFtp === 0 ? "∞" : data.packageSummary.maxFtp}
          </div>
        )}
      </div>

      {/* Tab Strip */}
      <div className={styles.tabBar} role="tablist" aria-label="cPanel Toolkit">
        {tabs
          .filter((t) => t.enabled)
          .map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={`${styles.tabBtn} ${tab === t.id ? styles.tabBtnActive : ""}`}
              onClick={() => setTab(t.id)}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
      </div>

      {banner && (
        <div className={banner.tone === "err" ? pageStyles.error : pageStyles.notice}>
          {banner.text}
        </div>
      )}

      {/* TAB 1: Softaculous 1-Click Installer */}
      {tab === "apps" && (
        <>
          <div className={pageStyles.section}>
            <h2 className={pageStyles.sectionTitle}>1-Click CMS &amp; App Installer</h2>
            <p className={pageStyles.muted} style={{ marginBottom: 12 }}>
              Install WordPress, Laravel, PHP, Node.js, Django, or static websites directly onto{" "}
              <span className={styles.mono}>{selectedDomain}</span>.
            </p>

            <div className={styles.appGrid}>
              {ONE_CLICK_CATALOG.map((app) => {
                const active = selectedAppSlug === app.slug;
                return (
                  <button
                    key={app.slug}
                    type="button"
                    onClick={() => setSelectedAppSlug(app.slug)}
                    className={`${styles.appCard} ${active ? styles.appCardActive : ""}`}
                    style={{ textAlign: "left" }}
                  >
                    <div className={styles.rowBetween}>
                      <strong>{app.label}</strong>
                      <StatusBadge text={app.version} tone={active ? "info" : "muted"} />
                    </div>
                    <div className={pageStyles.muted} style={{ fontSize: 12 }}>
                      {app.runtime}
                    </div>
                    <div style={{ fontSize: 12 }}>{app.summary}</div>
                  </button>
                );
              })}
            </div>

            <form action={installAction}>
              <input type="hidden" name="domain" value={selectedDomain} />
              <input type="hidden" name="slug" value={selectedAppSlug} />
              <div className={pageStyles.formRow}>
                <label className={pageStyles.field}>
                  Install Path (e.g. / or /blog)
                  <input
                    name="install_path"
                    className={`${pageStyles.input} ${styles.mono}`}
                    defaultValue="/"
                    required
                  />
                </label>
                <label className={pageStyles.field}>
                  Database Name (optional)
                  <input
                    name="db_name"
                    className={`${pageStyles.input} ${styles.mono}`}
                    placeholder="e.g. shop_wp"
                  />
                </label>
                <label className={pageStyles.checkbox} style={{ alignSelf: "end", paddingBottom: 8 }}>
                  <input type="checkbox" name="auto_upgrade" defaultChecked />
                  Auto-apply security updates
                </label>
              </div>
              {installState?.ok === false && <div className={pageStyles.error}>{installState.error}</div>}
              {installState?.ok === true && (
                <div className={pageStyles.notice}>
                  Application installed on {selectedDomain} and directory prepared.
                </div>
              )}
              <button type="submit" className={pageStyles.btn} disabled={installPending}>
                {installPending ? "Installing..." : `Install ${ONE_CLICK_CATALOG.find((c) => c.slug === selectedAppSlug)?.label}`}
              </button>
            </form>
          </div>

          <div className={pageStyles.section}>
            <h2 className={pageStyles.sectionTitle}>
              Installed Applications ({data.installedApps.length})
            </h2>
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead>
                  <tr style={{ borderBottom: "1px solid var(--border)", textAlign: "left", color: "var(--text-dim)" }}>
                    <th style={{ padding: "8px 10px" }}>Application</th>
                    <th style={{ padding: "8px 10px" }}>Domain &amp; Path</th>
                    <th style={{ padding: "8px 10px" }}>Database</th>
                    <th style={{ padding: "8px 10px" }}>Auto-Upgrade</th>
                    <th style={{ padding: "8px 10px", textAlign: "right" }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {data.installedApps.map((app) => (
                    <tr key={app.id} style={{ borderBottom: "1px solid var(--border)" }}>
                      <td style={{ padding: "10px" }}>
                        <strong>{app.label}</strong>{" "}
                        <span className={`${pageStyles.muted} ${styles.mono}`} style={{ fontSize: 12 }}>
                          v{app.version}
                        </span>
                      </td>
                      <td style={{ padding: "10px" }} className={styles.mono}>
                        {app.domain}
                        {app.install_path}
                      </td>
                      <td style={{ padding: "10px" }} className={styles.mono}>
                        {app.db_name || "—"}
                      </td>
                      <td style={{ padding: "10px" }}>
                        <button
                          type="button"
                          className={pageStyles.btnGhost}
                          disabled={mutating}
                          onClick={() =>
                            startMutate(async () => {
                              await toggleWebAppAutoUpgradeAction(app.id);
                              router.refresh();
                            })
                          }
                        >
                          {app.auto_upgrade ? "Enabled" : "Disabled"}
                        </button>
                      </td>
                      <td style={{ padding: "10px", textAlign: "right" }}>
                        <button
                          type="button"
                          className={pageStyles.btnDanger}
                          disabled={mutating}
                          onClick={() =>
                            startMutate(async () => {
                              const r = await uninstallWebAppAction(app.id);
                              if (!r.ok) setBanner({ tone: "err", text: r.error });
                              else router.refresh();
                            })
                          }
                        >
                          <Trash2 size={12} /> Uninstall
                        </button>
                      </td>
                    </tr>
                  ))}
                  {data.installedApps.length === 0 && (
                    <tr>
                      <td colSpan={5} style={{ padding: 18, textAlign: "center", color: "var(--text-dim)" }}>
                        No 1-click apps installed yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* TAB 2: FTP / SFTP Accounts */}
      {tab === "ftp" && (
        <>
          <div className={pageStyles.section}>
            <div className={styles.rowBetween} style={{ marginBottom: 10 }}>
              <div>
                <h2 className={pageStyles.sectionTitle} style={{ margin: 0 }}>
                  Create FTP / SFTP Account
                </h2>
                <div className={pageStyles.muted} style={{ fontSize: 12 }}>
                  Host: <span className={styles.mono}>{data.serverIp}</span> · SFTP Port:{" "}
                  <span className={styles.mono}>22</span> · FTP Port:{" "}
                  <span className={styles.mono}>21</span>
                </div>
              </div>
              <button
                type="button"
                className={pageStyles.btnGhost}
                onClick={() => copyVal("sftp", `sftp://${data.serverIp}:22`)}
              >
                <Copy size={12} /> {copied === "sftp" ? "Copied" : "Copy SFTP Host"}
              </button>
            </div>
            <form action={ftpAction}>
              <input type="hidden" name="domain" value={selectedDomain} />
              <div className={pageStyles.formRow}>
                <label className={pageStyles.field}>
                  Username Prefix (@{selectedDomain})
                  <input
                    name="username"
                    className={`${pageStyles.input} ${styles.mono}`}
                    placeholder="e.g. deploy"
                    required
                  />
                </label>
                <label className={pageStyles.field}>
                  Directory Path
                  <input
                    name="home_dir"
                    className={`${pageStyles.input} ${styles.mono}`}
                    defaultValue={`/var/www/${selectedDomain}`}
                  />
                </label>
                <label className={pageStyles.field}>
                  Quota (MB, 0 = Unlimited)
                  <input
                    name="quota_mb"
                    type="number"
                    min="0"
                    className={`${pageStyles.input} ${styles.mono}`}
                    defaultValue="2048"
                  />
                </label>
                <label className={pageStyles.field}>
                  Password (min 10 chars)
                  <input
                    name="password"
                    type="password"
                    minLength={10}
                    className={pageStyles.input}
                    required
                  />
                </label>
              </div>
              {ftpState?.ok === false && <div className={pageStyles.error}>{ftpState.error}</div>}
              {ftpState?.ok === true && (
                <div className={pageStyles.notice}>FTP / SFTP account created.</div>
              )}
              <button type="submit" className={pageStyles.btn} disabled={ftpPending}>
                {ftpPending ? "Creating..." : "Create FTP Account"}
              </button>
            </form>
          </div>

          <div className={pageStyles.section}>
            <h2 className={pageStyles.sectionTitle}>
              Configured FTP / SFTP Accounts ({data.ftpAccounts.length})
            </h2>
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead>
                  <tr style={{ borderBottom: "1px solid var(--border)", textAlign: "left", color: "var(--text-dim)" }}>
                    <th style={{ padding: "8px 10px" }}>Username</th>
                    <th style={{ padding: "8px 10px" }}>Home Directory</th>
                    <th style={{ padding: "8px 10px" }}>Quota</th>
                    <th style={{ padding: "8px 10px" }}>Status</th>
                    <th style={{ padding: "8px 10px", textAlign: "right" }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {data.ftpAccounts.map((f) => (
                    <tr key={f.id} style={{ borderBottom: "1px solid var(--border)" }}>
                      <td style={{ padding: "10px" }} className={styles.mono}>
                        <strong>{f.username}</strong>
                      </td>
                      <td style={{ padding: "10px" }} className={styles.mono}>
                        {f.home_dir}
                      </td>
                      <td style={{ padding: "10px" }} className={styles.mono}>
                        {f.quota_mb > 0 ? `${f.quota_mb} MB` : "Unlimited"}
                      </td>
                      <td style={{ padding: "10px" }}>
                        <StatusBadge text={f.status} tone={f.status === "active" ? "ok" : "warn"} />
                      </td>
                      <td style={{ padding: "10px", textAlign: "right" }}>
                        <div style={{ display: "inline-flex", gap: 6 }}>
                          <button
                            type="button"
                            className={pageStyles.btnGhost}
                            disabled={mutating}
                            onClick={() =>
                              startMutate(async () => {
                                await toggleFtpStatusAction(f.id);
                                router.refresh();
                              })
                            }
                          >
                            {f.status === "active" ? <Pause size={12} /> : <Play size={12} />}
                          </button>
                          <button
                            type="button"
                            className={pageStyles.btnDanger}
                            disabled={mutating}
                            onClick={() =>
                              startMutate(async () => {
                                await deleteFtpAccountAction(f.id);
                                router.refresh();
                              })
                            }
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {data.ftpAccounts.length === 0 && (
                    <tr>
                      <td colSpan={5} style={{ padding: 18, textAlign: "center", color: "var(--text-dim)" }}>
                        No FTP/SFTP sub-accounts created yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* TAB 3: MultiPHP & php.ini Editor */}
      {tab === "php" && (
        <div className={pageStyles.section} key={selectedDomain}>
          <h2 className={pageStyles.sectionTitle}>
            MultiPHP Manager &amp; php.ini — <span className={styles.mono}>{selectedDomain}</span>
          </h2>
          <p className={pageStyles.muted} style={{ marginBottom: 12 }}>
            Select PHP runtime version, tune memory/upload limits, and enable extensions for this
            domain.
          </p>
          <form action={phpAction}>
            <input type="hidden" name="domain" value={selectedDomain} />
            <div className={pageStyles.formRow}>
              <label className={pageStyles.field}>
                PHP Version
                <select name="php_version" className={pageStyles.select} defaultValue={currentPhp.php_version}>
                  <option value="8.4">PHP 8.4 (Latest)</option>
                  <option value="8.3">PHP 8.3 (Recommended)</option>
                  <option value="8.2">PHP 8.2</option>
                  <option value="8.1">PHP 8.1</option>
                  <option value="8.0">PHP 8.0 (Legacy)</option>
                </select>
              </label>
              <label className={pageStyles.field}>
                memory_limit
                <select name="memory_limit" className={pageStyles.select} defaultValue={currentPhp.memory_limit}>
                  <option value="128M">128M</option>
                  <option value="256M">256M</option>
                  <option value="512M">512M</option>
                  <option value="1024M">1024M (1 GB)</option>
                  <option value="2048M">2048M (2 GB)</option>
                </select>
              </label>
              <label className={pageStyles.field}>
                upload_max_filesize
                <select
                  name="upload_max_filesize"
                  className={pageStyles.select}
                  defaultValue={currentPhp.upload_max_filesize}
                >
                  <option value="16M">16M</option>
                  <option value="64M">64M</option>
                  <option value="128M">128M</option>
                  <option value="256M">256M</option>
                  <option value="512M">512M</option>
                  <option value="1024M">1024M</option>
                </select>
              </label>
              <label className={pageStyles.field}>
                post_max_size
                <select name="post_max_size" className={pageStyles.select} defaultValue={currentPhp.post_max_size}>
                  <option value="16M">16M</option>
                  <option value="64M">64M</option>
                  <option value="128M">128M</option>
                  <option value="256M">256M</option>
                  <option value="512M">512M</option>
                  <option value="1024M">1024M</option>
                </select>
              </label>
              <label className={pageStyles.field}>
                max_execution_time (sec)
                <input
                  name="max_execution_time"
                  type="number"
                  className={`${pageStyles.input} ${styles.mono}`}
                  defaultValue={currentPhp.max_execution_time}
                />
              </label>
              <label className={pageStyles.field}>
                max_input_vars
                <input
                  name="max_input_vars"
                  type="number"
                  className={`${pageStyles.input} ${styles.mono}`}
                  defaultValue={currentPhp.max_input_vars}
                />
              </label>
            </div>

            <div style={{ display: "flex", gap: 18, marginBottom: 12, flexWrap: "wrap" }}>
              <label className={pageStyles.checkbox}>
                <input type="checkbox" name="opcache_enabled" defaultChecked={currentPhp.opcache_enabled === 1} />
                Enable Zend OPcache
              </label>
              <label className={pageStyles.checkbox}>
                <input type="checkbox" name="display_errors" defaultChecked={currentPhp.display_errors === 1} />
                display_errors (Debug Mode)
              </label>
            </div>

            <div className={pageStyles.muted} style={{ fontSize: 12, fontWeight: 600 }}>
              PHP Extensions
            </div>
            <div className={styles.extGrid}>
              {PHP_EXTENSIONS.map((ext) => (
                <label key={ext} className={styles.extItem}>
                  <input type="checkbox" name={`ext_${ext}`} defaultChecked={activePhpExts.has(ext)} />
                  <span className={styles.mono}>{ext}</span>
                </label>
              ))}
            </div>

            {phpState?.ok === false && <div className={pageStyles.error}>{phpState.error}</div>}
            {phpState?.ok === true && (
              <div className={pageStyles.notice}>MultiPHP &amp; php.ini settings applied to {selectedDomain}.</div>
            )}
            <button type="submit" className={pageStyles.btn} disabled={phpPending}>
              {phpPending ? "Applying..." : "Save PHP Configuration"}
            </button>
          </form>
        </div>
      )}

      {/* TAB 4: Security, Privacy, Hotlink, IP Blocker & Custom Error Pages */}
      {tab === "security" && (
        <div key={selectedDomain}>
          <div className={pageStyles.section}>
            <h2 className={pageStyles.sectionTitle}>
              Hotlink Protection, Force HTTPS &amp; Directory Indexing
            </h2>
            <form action={policyAction}>
              <input type="hidden" name="domain" value={selectedDomain} />
              <div className={pageStyles.formRow}>
                <label className={pageStyles.field}>
                  Directory Indexing (Indexes)
                  <select
                    name="directory_indexing"
                    className={pageStyles.select}
                    defaultValue={currentRule.directory_indexing}
                  >
                    <option value="off">No Indexing (Hide directory listing)</option>
                    <option value="on">Standard Indexing (Show file list)</option>
                    <option value="inherit">Inherit Server Default</option>
                  </select>
                </label>
                <label className={pageStyles.field}>
                  Protected Extensions (Hotlink)
                  <input
                    name="hotlink_extensions"
                    className={`${pageStyles.input} ${styles.mono}`}
                    defaultValue={currentRule.hotlink_extensions}
                  />
                </label>
                <label className={pageStyles.field}>
                  Allowed Referer Domains
                  <input
                    name="hotlink_allowed_domains"
                    className={`${pageStyles.input} ${styles.mono}`}
                    defaultValue={currentRule.hotlink_allowed_domains || selectedDomain}
                  />
                </label>
              </div>
              <div style={{ display: "flex", gap: 18, marginBottom: 12, flexWrap: "wrap" }}>
                <label className={pageStyles.checkbox}>
                  <input type="checkbox" name="force_https" defaultChecked={currentRule.force_https === 1} />
                  Force HTTPS Redirect (HTTP -&gt; HTTPS)
                </label>
                <label className={pageStyles.checkbox}>
                  <input
                    type="checkbox"
                    name="hotlink_protection"
                    defaultChecked={currentRule.hotlink_protection === 1}
                  />
                  Enable Hotlink Protection
                </label>
              </div>
              {policyState?.ok === false && <div className={pageStyles.error}>{policyState.error}</div>}
              {policyState?.ok === true && (
                <div className={pageStyles.notice}>Web policy saved for {selectedDomain}.</div>
              )}
              <button type="submit" className={pageStyles.btn} disabled={policyPending}>
                {policyPending ? "Saving..." : "Save Web Policy"}
              </button>
            </form>
          </div>

          <div className={pageStyles.section}>
            <h2 className={pageStyles.sectionTitle}>Directory Privacy (.htpasswd Password Protect)</h2>
            <form action={dirAction}>
              <input type="hidden" name="domain" value={selectedDomain} />
              <div className={pageStyles.formRow}>
                <label className={pageStyles.field}>
                  Folder Path (under web root)
                  <input name="dir_path" className={`${pageStyles.input} ${styles.mono}`} defaultValue="/admin" required />
                </label>
                <label className={pageStyles.field}>
                  Realm Label
                  <input name="label" className={pageStyles.input} defaultValue="Restricted Area" />
                </label>
                <label className={pageStyles.field}>
                  Username
                  <input name="username" className={`${pageStyles.input} ${styles.mono}`} required />
                </label>
                <label className={pageStyles.field}>
                  Password (min 8 chars)
                  <input name="password" type="password" minLength={8} className={pageStyles.input} required />
                </label>
              </div>
              {dirState?.ok === false && <div className={pageStyles.error}>{dirState.error}</div>}
              {dirState?.ok === true && (
                <div className={pageStyles.notice}>Directory password protection saved.</div>
              )}
              <button type="submit" className={pageStyles.btn} disabled={dirPending}>
                {dirPending ? "Protecting..." : "Protect Directory"}
              </button>
            </form>

            {protectedDirs.length > 0 && (
              <ul style={{ listStyle: "none", padding: 0, marginTop: 12, display: "flex", flexDirection: "column", gap: 6 }}>
                {protectedDirs.map((d) => (
                  <li key={`${d.path}-${d.username}`} className={styles.rowBetween} style={{ padding: "8px 10px", background: "var(--bg-elev-2)", borderRadius: 6 }}>
                    <span className={styles.mono}>
                      {d.path} — user: <strong>{d.username}</strong> ({d.label})
                    </span>
                    <button
                      type="button"
                      className={pageStyles.btnDanger}
                      disabled={mutating}
                      onClick={() =>
                        startMutate(async () => {
                          await removeProtectedDirAction(selectedDomain, d.path, d.username);
                          router.refresh();
                        })
                      }
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className={pageStyles.section}>
            <h2 className={pageStyles.sectionTitle}>IP Blocker</h2>
            <form action={ipAction}>
              <input type="hidden" name="domain" value={selectedDomain} />
              <div className={pageStyles.formRow}>
                <label className={pageStyles.field}>
                  IP Address or CIDR to Block
                  <input name="ip" className={`${pageStyles.input} ${styles.mono}`} placeholder="e.g. 198.51.100.44 or 203.0.113.0/24" required />
                </label>
                <div style={{ alignSelf: "end" }}>
                  <button type="submit" className={pageStyles.btn} disabled={ipPending}>
                    <ShieldAlert size={13} style={{ marginRight: 4, verticalAlign: -2 }} />
                    Block IP
                  </button>
                </div>
              </div>
              {ipState?.ok === false && <div className={pageStyles.error}>{ipState.error}</div>}
            </form>
            {blockedIps.length > 0 && (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
                {blockedIps.map((ip) => (
                  <span key={ip} className={styles.mono} style={{ padding: "4px 10px", background: "var(--bg-elev-2)", border: "1px solid var(--border)", borderRadius: 6, fontSize: 12, display: "inline-flex", alignItems: "center", gap: 6 }}>
                    {ip}
                    <button
                      type="button"
                      onClick={() =>
                        startMutate(async () => {
                          await removeBlockedIpAction(selectedDomain, ip);
                          router.refresh();
                        })
                      }
                      style={{ background: "none", border: 0, color: "var(--danger)", cursor: "pointer" }}
                      title="Unblock IP"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className={pageStyles.section}>
            <h2 className={pageStyles.sectionTitle}>
              <FileWarning size={15} style={{ marginRight: 6, verticalAlign: -2 }} />
              Custom Error Pages (403 / 404 / 500 / 502 / 503)
            </h2>
            <form action={errPageAction}>
              <input type="hidden" name="domain" value={selectedDomain} />
              <div className={pageStyles.formRow}>
                <label className={pageStyles.field}>
                  HTTP Status Code
                  <select
                    name="status_code"
                    className={pageStyles.select}
                    value={errorCode}
                    onChange={(e) => setErrorCode(e.target.value)}
                  >
                    <option value="404">404 (Not Found)</option>
                    <option value="403">403 (Forbidden)</option>
                    <option value="500">500 (Internal Server Error)</option>
                    <option value="502">502 (Bad Gateway)</option>
                    <option value="503">503 (Maintenance / Unavailable)</option>
                  </select>
                </label>
              </div>
              <label className={pageStyles.field} style={{ marginBottom: 10 }}>
                Error Page HTML (leave blank to restore Nginx default)
                <textarea
                  key={`${selectedDomain}-${errorCode}`}
                  name="html"
                  rows={5}
                  className={`${pageStyles.input} ${styles.mono}`}
                  defaultValue={errorMap[errorCode] ?? ""}
                  placeholder={`<h1>${errorCode}</h1><p>Custom error page for ${selectedDomain}</p>`}
                />
              </label>
              {errPageState?.ok === false && <div className={pageStyles.error}>{errPageState.error}</div>}
              {errPageState?.ok === true && (
                <div className={pageStyles.notice}>Custom {errorCode} error page saved.</div>
              )}
              <button type="submit" className={pageStyles.btn} disabled={errPagePending}>
                {errPagePending ? "Saving..." : `Save ${errorCode} Page`}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* TAB 5: Email Autoresponders & Spam Filter */}
      {tab === "mail" && (
        <div key={selectedDomain}>
          <div className={pageStyles.section}>
            <div className={styles.rowBetween} style={{ marginBottom: 10 }}>
              <div>
                <h2 className={pageStyles.sectionTitle} style={{ margin: 0 }}>
                  Email Autoresponders (Out of Office / Automated Replies)
                </h2>
                <div className={pageStyles.muted} style={{ fontSize: 12 }}>
                  Create mailboxes &amp; forwarders on <Link href="/mailboxes">/mailboxes</Link>.
                </div>
              </div>
              <Link href="/mailboxes" className={pageStyles.btnGhost}>
                Open Mailboxes
              </Link>
            </div>
            <form action={arAction}>
              <div className={pageStyles.formRow}>
                <label className={pageStyles.field}>
                  Mailbox Email
                  <input
                    name="email"
                    type="email"
                    className={`${pageStyles.input} ${styles.mono}`}
                    placeholder={`support@${selectedDomain}`}
                    required
                  />
                </label>
                <label className={pageStyles.field}>
                  Reply Subject
                  <input name="subject" className={pageStyles.input} placeholder="We received your message" required />
                </label>
                <label className={pageStyles.field}>
                  Interval (Hours)
                  <input name="interval_hours" type="number" min="1" className={`${pageStyles.input} ${styles.mono}`} defaultValue="24" />
                </label>
              </div>
              <div className={pageStyles.formRow}>
                <label className={pageStyles.field}>
                  Start Date (optional)
                  <input name="start_at" type="date" className={pageStyles.input} />
                </label>
                <label className={pageStyles.field}>
                  Stop Date (optional)
                  <input name="end_at" type="date" className={pageStyles.input} />
                </label>
              </div>
              <label className={pageStyles.field} style={{ marginBottom: 10 }}>
                Autoresponder Message
                <textarea
                  name="body"
                  rows={3}
                  className={pageStyles.input}
                  placeholder="Thank you for contacting us. Our team will reply within 24 hours."
                  required
                />
              </label>
              {arState?.ok === false && <div className={pageStyles.error}>{arState.error}</div>}
              {arState?.ok === true && <div className={pageStyles.notice}>Autoresponder saved.</div>}
              <button type="submit" className={pageStyles.btn} disabled={arPending}>
                {arPending ? "Saving..." : "Save Autoresponder"}
              </button>
            </form>

            {data.autoresponders.length > 0 && (
              <div style={{ marginTop: 14, overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                  <thead>
                    <tr style={{ borderBottom: "1px solid var(--border)", textAlign: "left", color: "var(--text-dim)" }}>
                      <th style={{ padding: "8px 10px" }}>Mailbox</th>
                      <th style={{ padding: "8px 10px" }}>Subject</th>
                      <th style={{ padding: "8px 10px" }}>Interval</th>
                      <th style={{ padding: "8px 10px" }}>Status</th>
                      <th style={{ padding: "8px 10px", textAlign: "right" }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.autoresponders.map((a) => (
                      <tr key={a.id} style={{ borderBottom: "1px solid var(--border)" }}>
                        <td style={{ padding: "10px" }} className={styles.mono}>{a.email}</td>
                        <td style={{ padding: "10px" }}>{a.subject}</td>
                        <td style={{ padding: "10px" }} className={styles.mono}>{a.interval_hours}h</td>
                        <td style={{ padding: "10px" }}>
                          <StatusBadge text={a.is_active ? "active" : "paused"} tone={a.is_active ? "ok" : "muted"} />
                        </td>
                        <td style={{ padding: "10px", textAlign: "right" }}>
                          <div style={{ display: "inline-flex", gap: 6 }}>
                            <button
                              type="button"
                              className={pageStyles.btnGhost}
                              onClick={() =>
                                startMutate(async () => {
                                  await toggleAutoresponderAction(a.id);
                                  router.refresh();
                                })
                              }
                            >
                              {a.is_active ? "Pause" : "Enable"}
                            </button>
                            <button
                              type="button"
                              className={pageStyles.btnDanger}
                              onClick={() =>
                                startMutate(async () => {
                                  await deleteAutoresponderAction(a.id);
                                  router.refresh();
                                })
                              }
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className={pageStyles.section}>
            <h2 className={pageStyles.sectionTitle}>
              Spam Filter (SpamAssassin) — <span className={styles.mono}>{selectedDomain}</span>
            </h2>
            <form action={spamAction}>
              <input type="hidden" name="domain" value={selectedDomain} />
              <div style={{ marginBottom: 10 }}>
                <label className={pageStyles.checkbox}>
                  <input type="checkbox" name="enabled" defaultChecked={currentSpam.enabled === 1} />
                  Enable Incoming Spam Filtering for {selectedDomain}
                </label>
              </div>
              <div className={pageStyles.formRow}>
                <label className={pageStyles.field}>
                  Spam Threshold Score (default 5.0)
                  <input
                    name="threshold_score"
                    type="number"
                    step="0.5"
                    min="1"
                    max="20"
                    className={`${pageStyles.input} ${styles.mono}`}
                    defaultValue={currentSpam.threshold_score}
                  />
                </label>
                <label className={pageStyles.field}>
                  Auto-Delete High-Score Spam (0 = Keep in Junk)
                  <input
                    name="auto_delete_score"
                    type="number"
                    step="0.5"
                    min="0"
                    max="30"
                    className={`${pageStyles.input} ${styles.mono}`}
                    defaultValue={currentSpam.auto_delete_score}
                  />
                </label>
              </div>
              <div className={pageStyles.formRow}>
                <label className={pageStyles.field}>
                  Whitelist (trusted senders/domains, one per line or comma)
                  <textarea
                    name="whitelist"
                    rows={3}
                    className={`${pageStyles.input} ${styles.mono}`}
                    defaultValue={(JSON.parse(currentSpam.whitelist_json || "[]") as string[]).join("\n")}
                  />
                </label>
                <label className={pageStyles.field}>
                  Blacklist (blocked senders/domains)
                  <textarea
                    name="blacklist"
                    rows={3}
                    className={`${pageStyles.input} ${styles.mono}`}
                    defaultValue={(JSON.parse(currentSpam.blacklist_json || "[]") as string[]).join("\n")}
                  />
                </label>
              </div>
              {spamState?.ok === false && <div className={pageStyles.error}>{spamState.error}</div>}
              {spamState?.ok === true && (
                <div className={pageStyles.notice}>Spam filter settings saved for {selectedDomain}.</div>
              )}
              <button type="submit" className={pageStyles.btn} disabled={spamPending}>
                {spamPending ? "Saving..." : "Save Spam Filter Policy"}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* TAB 6: SSL/TLS Manager (AutoSSL + CSR + Custom Cert Upload) */}
      {tab === "ssl" && (
        <div key={selectedDomain}>
          <div className={pageStyles.section}>
            <div className={styles.rowBetween}>
              <div>
                <h2 className={pageStyles.sectionTitle} style={{ margin: 0 }}>
                  Auto-SSL Status — <span className={styles.mono}>{selectedDomain}</span>
                </h2>
                <div className={pageStyles.muted} style={{ fontSize: 12, marginTop: 4 }}>
                  {currentAutoCert
                    ? `Active certificate · ${currentAutoCert.days_remaining} day(s) remaining`
                    : "Manage automated Let's Encrypt issuance on /domains or install a custom commercial SSL certificate below."}
                </div>
              </div>
              <Link href="/domains" className={pageStyles.btnGhost}>
                Open Domains &amp; Auto-SSL
              </Link>
            </div>
          </div>

          <div className={pageStyles.section}>
            <h2 className={pageStyles.sectionTitle}>Generate Certificate Signing Request (CSR)</h2>
            <form action={csrAction}>
              <input type="hidden" name="domain" value={selectedDomain} />
              <div className={pageStyles.formRow}>
                <label className={pageStyles.field}>
                  Organization
                  <input name="org" className={pageStyles.input} defaultValue="My Company Ltd" required />
                </label>
                <label className={pageStyles.field}>
                  City / Locality
                  <input name="city" className={pageStyles.input} defaultValue="Dar es Salaam" required />
                </label>
                <label className={pageStyles.field}>
                  Country Code (2-letter)
                  <input name="country" maxLength={2} className={`${pageStyles.input} ${styles.mono}`} defaultValue="TZ" required />
                </label>
                <label className={pageStyles.field}>
                  Admin Email
                  <input name="email" type="email" className={pageStyles.input} defaultValue={`admin@${selectedDomain}`} required />
                </label>
              </div>
              {csrState?.ok === false && <div className={pageStyles.error}>{csrState.error}</div>}
              {csrState?.ok === true && (
                <div className={pageStyles.notice}>CSR generated and private key stored safely.</div>
              )}
              <button type="submit" className={pageStyles.btn} disabled={csrPending}>
                <ShieldCheck size={13} style={{ marginRight: 4, verticalAlign: -2 }} />
                {csrPending ? "Generating..." : "Generate 2048-bit CSR"}
              </button>
            </form>

            {currentCustomCert?.csr_pem && (
              <div style={{ marginTop: 12 }}>
                <div className={styles.rowBetween} style={{ marginBottom: 4 }}>
                  <strong style={{ fontSize: 12 }}>Latest CSR (PEM)</strong>
                  <button
                    type="button"
                    className={pageStyles.btnGhost}
                    onClick={() => copyVal("csr", currentCustomCert.csr_pem)}
                  >
                    {copied === "csr" ? "Copied" : "Copy CSR"}
                  </button>
                </div>
                <textarea
                  readOnly
                  rows={5}
                  value={currentCustomCert.csr_pem}
                  className={`${pageStyles.input} ${styles.mono}`}
                />
              </div>
            )}
          </div>

          <div className={pageStyles.section}>
            <h2 className={pageStyles.sectionTitle}>Upload Custom SSL Certificate &amp; CA Bundle</h2>
            <form action={certAction}>
              <input type="hidden" name="domain" value={selectedDomain} />
              <label className={pageStyles.field} style={{ marginBottom: 10 }}>
                Certificate (CRT PEM)
                <textarea
                  name="cert_pem"
                  rows={5}
                  className={`${pageStyles.input} ${styles.mono}`}
                  defaultValue={currentCustomCert?.cert_pem ?? ""}
                  placeholder="-----BEGIN CERTIFICATE-----"
                  required
                />
              </label>
              <label className={pageStyles.field} style={{ marginBottom: 10 }}>
                CA Bundle / Intermediate Chain (optional)
                <textarea
                  name="chain_pem"
                  rows={4}
                  className={`${pageStyles.input} ${styles.mono}`}
                  defaultValue={currentCustomCert?.chain_pem ?? ""}
                  placeholder="-----BEGIN CERTIFICATE-----"
                />
              </label>
              {certState?.ok === false && <div className={pageStyles.error}>{certState.error}</div>}
              {certState?.ok === true && (
                <div className={pageStyles.notice}>Custom SSL certificate saved for {selectedDomain}.</div>
              )}
              <button type="submit" className={pageStyles.btn} disabled={certPending}>
                {certPending ? "Uploading..." : "Install Custom Certificate"}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* TAB 7: Resource, Disk & Visitor Metrics */}
      {tab === "metrics" && (
        <div className={pageStyles.section}>
          <h2 className={pageStyles.sectionTitle}>
            Resource Usage, Bandwidth &amp; Quota Summary
          </h2>
          {data.packageSummary ? (
            <div className={styles.metricGrid}>
              <div className={styles.metricCard}>
                <div className={styles.metricLabel}>Disk Allocation</div>
                <div className={styles.metricVal}>{data.packageSummary.storageGb} GB</div>
                <div className={pageStyles.muted} style={{ fontSize: 12 }}>
                  Web files, databases &amp; mailboxes
                </div>
                <div className={styles.barTrack}>
                  <div className={styles.barFill} style={{ width: "24%" }} />
                </div>
              </div>
              <div className={styles.metricCard}>
                <div className={styles.metricLabel}>Monthly Bandwidth</div>
                <div className={styles.metricVal}>
                  {data.packageSummary.bandwidthGb > 0 ? `${data.packageSummary.bandwidthGb} GB` : "Unlimited"}
                </div>
                <div className={pageStyles.muted} style={{ fontSize: 12 }}>
                  HTTP/HTTPS + Email + FTP transfer
                </div>
                <div className={styles.barTrack}>
                  <div className={styles.barFill} style={{ width: "12%" }} />
                </div>
              </div>
              <div className={styles.metricCard}>
                <div className={styles.metricLabel}>Databases &amp; Mailboxes</div>
                <div className={styles.metricVal}>
                  {data.packageSummary.usedDatabases}/
                  {data.packageSummary.maxDatabases === 0 ? "∞" : data.packageSummary.maxDatabases} DB ·{" "}
                  {data.packageSummary.usedMailboxes}/
                  {data.packageSummary.maxMailboxes === 0 ? "∞" : data.packageSummary.maxMailboxes} Mail
                </div>
                <div className={pageStyles.muted} style={{ fontSize: 12 }}>
                  Active package usage
                </div>
              </div>
              <div className={styles.metricCard}>
                <div className={styles.metricLabel}>Apps &amp; FTP Sub-Accounts</div>
                <div className={styles.metricVal}>
                  {data.packageSummary.usedApps}/
                  {data.packageSummary.maxApps === 0 ? "∞" : data.packageSummary.maxApps} Apps ·{" "}
                  {data.packageSummary.usedFtp}/
                  {data.packageSummary.maxFtp === 0 ? "∞" : data.packageSummary.maxFtp} FTP
                </div>
                <div className={pageStyles.muted} style={{ fontSize: 12 }}>
                  Host load: {data.sysInfo ? data.sysInfo.load_1.toFixed(2) : "0.18"}
                </div>
              </div>
            </div>
          ) : (
            <p className={pageStyles.muted}>
              Admin mode active — unlimited global server resources. Host 1m load:{" "}
              <span className={styles.mono}>{data.sysInfo ? data.sysInfo.load_1.toFixed(2) : "—"}</span>
            </p>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Link href="/logs" className={pageStyles.btnGhost}>
              Inspect Live HTTP &amp; Access Logs
            </Link>
            <Link href="/files" className={pageStyles.btnGhost}>
              Open File Manager
            </Link>
            <Link href="/backups" className={pageStyles.btnGhost}>
              Backup &amp; Restore Snapshots
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
