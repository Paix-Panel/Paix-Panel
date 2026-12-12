"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Download,
  KeyRound,
  LogIn,
  Pause,
  Play,
  RefreshCw,
  Server,
  Settings2,
  ShieldCheck,
  Users,
} from "lucide-react";
import type { CoreServiceState, SysInfo } from "@/lib/agent";
import type {
  HostCapacitySummary,
  HostingAccountView,
  VpsInstanceView,
} from "@/lib/provisioning";
import { impersonateUserAction } from "@/server-actions/auth";
import { updateHostingStatusAction } from "@/server-actions/hosting";
import { updateVpsStatusAction } from "@/server-actions/vps";
import { WHM_FEATURE_KEYS, type WhmFeatureMap } from "@/lib/whmCpanelCatalog";
import {
  exportHostingBundleAction,
  resetTenantPasswordAction,
  saveWhmFeatureListAction,
  saveWhmGlobalDefaultsAction,
  whmServiceControlAction,
  type ActionResult,
} from "@/server-actions/whm";
import { useFormActionState } from "@/lib/useFormActionState";
import StatusBadge from "@/components/StatusBadge/StatusBadge";
import ConfirmDialog from "@/components/ConfirmDialog/ConfirmDialog";
import pageStyles from "@/components/page.module.css";
import styles from "./whm.module.css";

type WhmTab = "accounts" | "features" | "config" | "services";

export default function WhmClient({
  hostingAccounts,
  vpsInstances,
  capacity,
  features,
  globalDefaults,
  coreServices,
  sysInfo,
}: {
  hostingAccounts: HostingAccountView[];
  vpsInstances: VpsInstanceView[];
  capacity: HostCapacitySummary;
  features: WhmFeatureMap;
  globalDefaults: {
    defaultPhp: string;
    defaultPhpMemory: string;
    defaultPhpUpload: string;
    nsPair: string;
    sslProvider: string;
    suspensionNotice: string;
  };
  coreServices: CoreServiceState[];
  sysInfo: SysInfo | null;
}) {
  const router = useRouter();
  const [tab, setTab] = useState<WhmTab>("accounts");
  const [search, setSearch] = useState("");
  const [actionMsg, setActionMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [pwTarget, setPwTarget] = useState<{ userId: number; label: string } | null>(null);
  const [mutating, startMutate] = useTransition();

  const [featState, featAction, featPending] = useFormActionState<ActionResult | null>(
    saveWhmFeatureListAction,
    null,
  );
  const [cfgState, cfgAction, cfgPending] = useFormActionState<ActionResult | null>(
    saveWhmGlobalDefaultsAction,
    null,
  );
  const pwBound = useMemo(
    () =>
      pwTarget
        ? resetTenantPasswordAction.bind(null, pwTarget.userId)
        : async () => ({ ok: false as const, error: "None" }),
    [pwTarget],
  );
  const [pwState, pwAction, pwPending] = useFormActionState<ActionResult | null>(pwBound, null);

  const q = search.trim().toLowerCase();
  const filteredHosting = useMemo(
    () =>
      hostingAccounts.filter(
        (h) =>
          !q ||
          h.domain.toLowerCase().includes(q) ||
          h.owner_email.toLowerCase().includes(q) ||
          h.package_name.toLowerCase().includes(q),
      ),
    [hostingAccounts, q],
  );
  const filteredVps = useMemo(
    () =>
      vpsInstances.filter(
        (v) =>
          !q ||
          v.name.toLowerCase().includes(q) ||
          v.owner_email.toLowerCase().includes(q) ||
          v.ssh_ip.toLowerCase().includes(q),
      ),
    [vpsInstances, q],
  );

  function downloadBundle(hostingId: number) {
    setActionMsg(null);
    startMutate(async () => {
      const res = await exportHostingBundleAction(hostingId);
      if (!res.ok) {
        setActionMsg({ tone: "err", text: res.error });
        return;
      }
      if (res.data) {
        const blob = new Blob([res.data.json], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = res.data.filename;
        a.click();
        URL.revokeObjectURL(url);
        setActionMsg({ tone: "ok", text: `Exported ${res.data.filename}` });
      }
    });
  }

  return (
    <div>
      <div className={styles.tabBar} role="tablist" aria-label="WHM Administration">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "accounts"}
          className={`${styles.tabBtn} ${tab === "accounts" ? styles.tabBtnActive : ""}`}
          onClick={() => setTab("accounts")}
        >
          <Users size={14} /> List Accounts ({hostingAccounts.length + vpsInstances.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "features"}
          className={`${styles.tabBtn} ${tab === "features" ? styles.tabBtnActive : ""}`}
          onClick={() => setTab("features")}
        >
          <ShieldCheck size={14} /> Feature Manager
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "config"}
          className={`${styles.tabBtn} ${tab === "config" ? styles.tabBtnActive : ""}`}
          onClick={() => setTab("config")}
        >
          <Settings2 size={14} /> WHM Server &amp; PHP Defaults
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "services"}
          className={`${styles.tabBtn} ${tab === "services" ? styles.tabBtnActive : ""}`}
          onClick={() => setTab("services")}
        >
          <Server size={14} /> Service Status &amp; Host Info
        </button>
      </div>

      {actionMsg && (
        <div className={actionMsg.tone === "err" ? pageStyles.error : pageStyles.notice}>
          {actionMsg.text}
        </div>
      )}

      {tab === "accounts" && (
        <>
          <div className={pageStyles.section}>
            <div className={styles.rowBetween} style={{ marginBottom: 12 }}>
              <div>
                <h2 className={pageStyles.sectionTitle} style={{ margin: 0 }}>
                  Web Hosting Accounts (cPanel Tenants)
                </h2>
                <div className={pageStyles.muted} style={{ fontSize: 12 }}>
                  Impersonate any client into their cPanel workspace, export cpmove bundles,
                  suspend/unsuspend, or reset passwords.
                </div>
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className={pageStyles.input}
                  placeholder="Filter domain, email, IP..."
                  style={{ minWidth: 220 }}
                />
                <Link href="/hosting" className={pageStyles.btn}>
                  + Create Account
                </Link>
              </div>
            </div>

            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead>
                  <tr style={{ borderBottom: "1px solid var(--border)", textAlign: "left", color: "var(--text-dim)" }}>
                    <th style={{ padding: "8px 10px" }}>Domain &amp; IP</th>
                    <th style={{ padding: "8px 10px" }}>Client / Owner</th>
                    <th style={{ padding: "8px 10px" }}>Package &amp; Quota</th>
                    <th style={{ padding: "8px 10px" }}>Status</th>
                    <th style={{ padding: "8px 10px", textAlign: "right" }}>WHM Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredHosting.map((h) => (
                    <tr key={h.id} style={{ borderBottom: "1px solid var(--border)" }}>
                      <td style={{ padding: "10px" }}>
                        <strong>{h.domain}</strong>
                        <div className={`${pageStyles.muted} ${styles.mono}`} style={{ fontSize: 12 }}>
                          {capacity.serverIp} · {h.root_dir}
                        </div>
                      </td>
                      <td style={{ padding: "10px" }}>
                        <div>{h.owner_name || h.owner_email}</div>
                        <div className={`${pageStyles.muted} ${styles.mono}`} style={{ fontSize: 12 }}>
                          {h.owner_email}
                        </div>
                      </td>
                      <td style={{ padding: "10px" }}>
                        <strong>{h.package_name}</strong>
                        <div className={`${pageStyles.muted} ${styles.mono}`} style={{ fontSize: 12 }}>
                          {h.storage_gb} GB Disk · {h.bandwidth_gb > 0 ? `${h.bandwidth_gb} GB` : "∞"} BW
                        </div>
                      </td>
                      <td style={{ padding: "10px" }}>
                        <StatusBadge
                          text={h.status}
                          tone={h.status === "active" ? "ok" : h.status === "suspended" ? "warn" : "danger"}
                        />
                      </td>
                      <td style={{ padding: "10px", textAlign: "right" }}>
                        <div style={{ display: "inline-flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
                          <button
                            type="button"
                            className={pageStyles.btn}
                            disabled={mutating}
                            onClick={() =>
                              startMutate(async () => {
                                await impersonateUserAction(h.user_id);
                              })
                            }
                          >
                            <LogIn size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
                            cPanel Login
                          </button>
                          <button
                            type="button"
                            className={pageStyles.btnGhost}
                            disabled={mutating}
                            onClick={() => setPwTarget({ userId: h.user_id, label: h.owner_email })}
                          >
                            <KeyRound size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
                            Password
                          </button>
                          <button
                            type="button"
                            className={pageStyles.btnGhost}
                            disabled={mutating}
                            onClick={() => downloadBundle(h.id)}
                          >
                            <Download size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
                            Export
                          </button>
                          <button
                            type="button"
                            className={pageStyles.btnGhost}
                            disabled={mutating}
                            onClick={() =>
                              startMutate(async () => {
                                const next = h.status === "active" ? "suspended" : "active";
                                const r = await updateHostingStatusAction(h.id, next);
                                if (!r.ok) setActionMsg({ tone: "err", text: r.error });
                                else router.refresh();
                              })
                            }
                          >
                            {h.status === "active" ? <Pause size={12} /> : <Play size={12} />}
                            {h.status === "active" ? " Suspend" : " Unsuspend"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {filteredHosting.length === 0 && (
                    <tr>
                      <td colSpan={5} style={{ padding: 18, textAlign: "center", color: "var(--text-dim)" }}>
                        No hosting accounts match your filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className={pageStyles.section}>
            <div className={styles.rowBetween} style={{ marginBottom: 12 }}>
              <div>
                <h2 className={pageStyles.sectionTitle} style={{ margin: 0 }}>
                  VPS Instances (Dedicated &amp; Root SSH Nodes)
                </h2>
                <div className={pageStyles.muted} style={{ fontSize: 12 }}>
                  Inspect, impersonate VPS Admin, or adjust status across all allocated VPS tenants.
                </div>
              </div>
              <Link href="/vps" className={pageStyles.btnGhost}>
                Open VPS Provisioner
              </Link>
            </div>

            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead>
                  <tr style={{ borderBottom: "1px solid var(--border)", textAlign: "left", color: "var(--text-dim)" }}>
                    <th style={{ padding: "8px 10px" }}>VPS Hostname &amp; SSH IP</th>
                    <th style={{ padding: "8px 10px" }}>VPS Admin</th>
                    <th style={{ padding: "8px 10px" }}>Allocated Hardware</th>
                    <th style={{ padding: "8px 10px" }}>Panel Choice</th>
                    <th style={{ padding: "8px 10px" }}>Status</th>
                    <th style={{ padding: "8px 10px", textAlign: "right" }}>WHM Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredVps.map((v) => (
                    <tr key={v.id} style={{ borderBottom: "1px solid var(--border)" }}>
                      <td style={{ padding: "10px" }}>
                        <strong>{v.name}</strong>
                        <div className={`${pageStyles.muted} ${styles.mono}`} style={{ fontSize: 12 }}>
                          {v.ssh_user}@{v.ssh_ip}:{v.ssh_port}
                        </div>
                      </td>
                      <td style={{ padding: "10px" }}>
                        <div>{v.owner_name || v.owner_email}</div>
                        <div className={`${pageStyles.muted} ${styles.mono}`} style={{ fontSize: 12 }}>
                          {v.owner_email}
                        </div>
                      </td>
                      <td style={{ padding: "10px" }} className={styles.mono}>
                        {v.cpu_cores} vCPU · {(v.ram_mb / 1024).toFixed(1)} GB · {v.storage_gb} GB
                      </td>
                      <td style={{ padding: "10px" }}>{v.custom_panel_name || v.panel_choice}</td>
                      <td style={{ padding: "10px" }}>
                        <StatusBadge
                          text={v.status}
                          tone={v.status === "active" ? "ok" : v.status === "suspended" ? "warn" : "danger"}
                        />
                      </td>
                      <td style={{ padding: "10px", textAlign: "right" }}>
                        <div style={{ display: "inline-flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
                          <button
                            type="button"
                            className={pageStyles.btn}
                            disabled={mutating}
                            onClick={() =>
                              startMutate(async () => {
                                await impersonateUserAction(v.user_id);
                              })
                            }
                          >
                            <LogIn size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
                            Login VPS
                          </button>
                          <button
                            type="button"
                            className={pageStyles.btnGhost}
                            disabled={mutating}
                            onClick={() => setPwTarget({ userId: v.user_id, label: v.owner_email })}
                          >
                            <KeyRound size={12} />
                          </button>
                          <button
                            type="button"
                            className={pageStyles.btnGhost}
                            disabled={mutating}
                            onClick={() =>
                              startMutate(async () => {
                                const next = v.status === "active" ? "suspended" : "active";
                                const r = await updateVpsStatusAction(v.id, next);
                                if (!r.ok) setActionMsg({ tone: "err", text: r.error });
                                else router.refresh();
                              })
                            }
                          >
                            {v.status === "active" ? <Pause size={12} /> : <Play size={12} />}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {tab === "features" && (
        <div className={pageStyles.section}>
          <h2 className={pageStyles.sectionTitle}>WHM Feature Manager</h2>
          <p className={pageStyles.muted} style={{ marginBottom: 14 }}>
            Control which cPanel tools appear in Hosting client dashboards. Changes take effect
            immediately across all Hosting accounts.
          </p>
          <form action={featAction}>
            <input type="hidden" name="name" value="default" />
            <div className={styles.featureGrid}>
              {WHM_FEATURE_KEYS.map((item) => (
                <label key={item.key} className={styles.featureRow}>
                  <span>{item.label}</span>
                  <input
                    type="checkbox"
                    name={`feat_${item.key}`}
                    defaultChecked={features[item.key] !== false}
                  />
                </label>
              ))}
            </div>
            {featState?.ok === false && <div className={pageStyles.error}>{featState.error}</div>}
            {featState?.ok === true && (
              <div className={pageStyles.notice}>WHM feature profile saved.</div>
            )}
            <button type="submit" className={pageStyles.btn} disabled={featPending}>
              {featPending ? "Saving..." : "Save Feature List"}
            </button>
          </form>
        </div>
      )}

      {tab === "config" && (
        <div className={pageStyles.section}>
          <h2 className={pageStyles.sectionTitle}>WHM Server &amp; MultiPHP Defaults</h2>
          <p className={pageStyles.muted} style={{ marginBottom: 14 }}>
            Default runtime limits, nameservers, SSL certificate authority, and suspension page
            notice applied to newly created accounts.
          </p>
          <form action={cfgAction}>
            <div className={pageStyles.formRow}>
              <label className={pageStyles.field}>
                System Default PHP Version
                <select name="default_php" className={pageStyles.select} defaultValue={globalDefaults.defaultPhp}>
                  <option value="8.4">PHP 8.4</option>
                  <option value="8.3">PHP 8.3 (Recommended)</option>
                  <option value="8.2">PHP 8.2</option>
                  <option value="8.1">PHP 8.1</option>
                  <option value="8.0">PHP 8.0</option>
                </select>
              </label>
              <label className={pageStyles.field}>
                Default memory_limit
                <input
                  name="default_php_memory"
                  className={`${pageStyles.input} ${styles.mono}`}
                  defaultValue={globalDefaults.defaultPhpMemory}
                />
              </label>
              <label className={pageStyles.field}>
                Default upload_max_filesize
                <input
                  name="default_php_upload"
                  className={`${pageStyles.input} ${styles.mono}`}
                  defaultValue={globalDefaults.defaultPhpUpload}
                />
              </label>
              <label className={pageStyles.field}>
                AutoSSL Provider
                <select name="ssl_provider" className={pageStyles.select} defaultValue={globalDefaults.sslProvider}>
                  <option value="letsencrypt">Let&apos;s Encrypt (ACME)</option>
                  <option value="zerossl">ZeroSSL (ACME)</option>
                </select>
              </label>
            </div>
            <div className={pageStyles.formRow}>
              <label className={pageStyles.field}>
                Default Nameserver Pair (comma-separated)
                <input
                  name="ns_pair"
                  className={`${pageStyles.input} ${styles.mono}`}
                  defaultValue={globalDefaults.nsPair}
                  placeholder="ns1.example.com,ns2.example.com"
                />
              </label>
              <label className={pageStyles.field}>
                Account Suspension Message
                <input
                  name="suspension_notice"
                  className={pageStyles.input}
                  defaultValue={globalDefaults.suspensionNotice}
                />
              </label>
            </div>
            {cfgState?.ok === false && <div className={pageStyles.error}>{cfgState.error}</div>}
            {cfgState?.ok === true && (
              <div className={pageStyles.notice}>Global WHM defaults saved.</div>
            )}
            <button type="submit" className={pageStyles.btn} disabled={cfgPending}>
              {cfgPending ? "Saving..." : "Save WHM Defaults"}
            </button>
          </form>
        </div>
      )}

      {tab === "services" && (
        <div className={pageStyles.section}>
          <div className={styles.rowBetween} style={{ marginBottom: 12 }}>
            <div>
              <h2 className={pageStyles.sectionTitle} style={{ margin: 0 }}>
                WHM Service Status &amp; Host Telemetry
              </h2>
              <div className={pageStyles.muted} style={{ fontSize: 12 }}>
                {sysInfo
                  ? `${sysInfo.cpu_count} vCPU · Load ${sysInfo.load_1.toFixed(2)} · ${(
                      sysInfo.mem_total_kb /
                      1024 /
                      1024
                    ).toFixed(1)} GB RAM`
                  : "Host telemetry"}
              </div>
            </div>
            <Link href="/services" className={pageStyles.btnGhost}>
              All System Units
            </Link>
          </div>
          <div className={styles.serviceGrid}>
            {coreServices.map((svc) => (
              <div key={svc.name} className={styles.serviceCard}>
                <div className={styles.rowBetween}>
                  <strong>{svc.name}</strong>
                  <StatusBadge
                    text={svc.active ? "running" : svc.installed ? "stopped" : "not installed"}
                    tone={svc.active ? "ok" : svc.installed ? "warn" : "muted"}
                  />
                </div>
                <div className={`${pageStyles.muted} ${styles.mono}`} style={{ fontSize: 12 }}>
                  unit: {svc.unit} · pkg: {svc.package}
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className={pageStyles.btnGhost}
                    disabled={mutating}
                    onClick={() =>
                      startMutate(async () => {
                        const r = await whmServiceControlAction(svc.unit, "restart");
                        setActionMsg(
                          r.ok
                            ? { tone: "ok", text: `Restarted ${svc.unit}` }
                            : { tone: "err", text: r.error },
                        );
                        router.refresh();
                      })
                    }
                  >
                    <RefreshCw size={12} /> Restart
                  </button>
                  <button
                    type="button"
                    className={pageStyles.btnGhost}
                    disabled={mutating}
                    onClick={() =>
                      startMutate(async () => {
                        const act = svc.active ? "stop" : "start";
                        const r = await whmServiceControlAction(svc.unit, act);
                        setActionMsg(
                          r.ok
                            ? { tone: "ok", text: `${act} sent to ${svc.unit}` }
                            : { tone: "err", text: r.error },
                        );
                        router.refresh();
                      })
                    }
                  >
                    {svc.active ? "Stop" : "Start"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Password Reset Dialog */}
      <ConfirmDialog
        open={pwTarget !== null}
        title={`Reset Client Password — ${pwTarget?.label ?? ""}`}
        hideActions
        pending={pwPending}
        onConfirm={() => {}}
        onCancel={() => !pwPending && setPwTarget(null)}
      >
        {pwTarget && (
          <form action={pwAction}>
            <p className={pageStyles.muted} style={{ marginBottom: 10 }}>
              Revokes active client sessions and updates the panel password for{" "}
              <span className={styles.mono}>{pwTarget.label}</span>.
            </p>
            <label className={pageStyles.field} style={{ marginBottom: 12 }}>
              New Password (min 12 chars)
              <input
                name="password"
                type="password"
                minLength={12}
                required
                className={pageStyles.input}
                autoComplete="new-password"
              />
            </label>
            {pwState?.ok === false && <div className={pageStyles.error}>{pwState.error}</div>}
            {pwState?.ok === true && (
              <div className={pageStyles.notice}>Client password updated.</div>
            )}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button
                type="button"
                className={pageStyles.btnGhost}
                onClick={() => setPwTarget(null)}
              >
                Close
              </button>
              <button type="submit" className={pageStyles.btn} disabled={pwPending}>
                {pwPending ? "Updating..." : "Update Password"}
              </button>
            </div>
          </form>
        )}
      </ConfirmDialog>
    </div>
  );
}
