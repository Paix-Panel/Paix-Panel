"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Activity,
  Copy,
  Download,
  Flame,
  Gauge,
  Globe,
  KeyRound,
  Network,
  Pause,
  Play,
  RefreshCw,
  Route,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Zap,
} from "lucide-react";
import type {
  EdgeDomainSettings,
  EdgeOriginCert,
  EdgePageRule,
  EdgeSecurityEvent,
  EdgeTunnel,
  EdgeWafRule,
  WafProbeDecision,
} from "@/lib/edgeEngine";
import {
  createEdgePageRuleAction,
  createEdgeTunnelAction,
  createEdgeWafRuleAction,
  deleteEdgePageRuleAction,
  deleteEdgeTunnelAction,
  deleteEdgeWafRuleAction,
  deleteOriginCertAction,
  importBindZoneAction,
  issueOriginCertAction,
  purgeEdgeCacheAction,
  saveEdgeCacheSpeedAction,
  saveEdgeSslSettingsAction,
  saveEdgeWafSettingsAction,
  simulateEdgeRequestAction,
  toggleDevModeAction,
  toggleEdgePageRuleAction,
  toggleEdgeProxyAction,
  toggleEdgeTunnelAction,
  toggleEdgeWafRuleAction,
  toggleUnderAttackAction,
  type EdgeActionResult,
} from "@/server-actions/edge";
import { useFormActionState } from "@/lib/useFormActionState";
import StatusBadge from "@/components/StatusBadge/StatusBadge";
import pageStyles from "@/components/page.module.css";
import styles from "./edge.module.css";

export type EdgeTab = "overview" | "waf" | "cache" | "rules" | "ssl" | "tunnels";

export type EdgeData = {
  domains: string[];
  settingsByDomain: Record<string, EdgeDomainSettings>;
  wafRules: EdgeWafRule[];
  pageRules: EdgePageRule[];
  originCerts: EdgeOriginCert[];
  tunnels: EdgeTunnel[];
  events: EdgeSecurityEvent[];
  nginxConfigsByDomain: Record<string, string>;
  bindExportsByDomain: Record<string, string>;
  serverIp: string;
  nameservers: string;
};

export default function EdgeClient({
  data,
  initialTab,
  initialDomain,
}: {
  data: EdgeData;
  initialTab: EdgeTab;
  initialDomain?: string;
}) {
  const router = useRouter();
  const [tab, setTab] = useState<EdgeTab>(initialTab);
  const [selectedDomain, setSelectedDomain] = useState<string>(
    initialDomain && data.domains.includes(initialDomain)
      ? initialDomain
      : (data.domains[0] ?? ""),
  );
  const [eventFilter, setEventFilter] = useState<"all" | "blocked" | "challenged" | "cached">("all");
  const [eventSearch, setEventSearch] = useState("");
  const [purgeUrlInput, setPurgeUrlInput] = useState("");
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [pending, startMutate] = useTransition();

  const settings = data.settingsByDomain[selectedDomain];
  const domainWafRules = useMemo(
    () => data.wafRules.filter((r) => r.domain.toLowerCase() === selectedDomain.toLowerCase()),
    [data.wafRules, selectedDomain],
  );
  const domainPageRules = useMemo(
    () => data.pageRules.filter((r) => r.domain.toLowerCase() === selectedDomain.toLowerCase()),
    [data.pageRules, selectedDomain],
  );
  const domainCerts = useMemo(
    () => data.originCerts.filter((c) => c.domain.toLowerCase() === selectedDomain.toLowerCase()),
    [data.originCerts, selectedDomain],
  );
  const domainEvents = useMemo(() => {
    const q = eventSearch.trim().toLowerCase();
    return data.events.filter((e) => {
      if (selectedDomain && e.domain.toLowerCase() !== selectedDomain.toLowerCase()) return false;
      if (eventFilter !== "all" && e.action !== eventFilter) return false;
      if (
        q &&
        !e.client_ip.toLowerCase().includes(q) &&
        !e.path.toLowerCase().includes(q) &&
        !e.rule_name.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [data.events, selectedDomain, eventFilter, eventSearch]);

  const devModeActive = Boolean(
    settings?.dev_mode_until && Date.parse(settings.dev_mode_until) > Date.now(),
  );

  const [wafSettingsState, wafSettingsForm, wafSettingsPending] = useFormActionState<
    EdgeActionResult | null
  >(saveEdgeWafSettingsAction, null);

  const [wafRuleState, wafRuleForm, wafRulePending] = useFormActionState<
    EdgeActionResult | null
  >(createEdgeWafRuleAction, null);

  const [cacheState, cacheForm, cachePending] = useFormActionState<
    EdgeActionResult | null
  >(saveEdgeCacheSpeedAction, null);

  const [pageRuleState, pageRuleForm, pageRulePending] = useFormActionState<
    EdgeActionResult | null
  >(createEdgePageRuleAction, null);

  const [sslState, sslForm, sslPending] = useFormActionState<
    EdgeActionResult | null
  >(saveEdgeSslSettingsAction, null);

  const [originCertState, originCertForm, originCertPending] = useFormActionState<
    EdgeActionResult<{ certPem: string; privateKeyPem: string; fingerprint: string }> | null
  >(issueOriginCertAction, null);

  const [tunnelState, tunnelForm, tunnelPending] = useFormActionState<
    EdgeActionResult<{ token: string }> | null
  >(createEdgeTunnelAction, null);

  const [bindImportState, bindImportForm, bindImportPending] = useFormActionState<
    EdgeActionResult<{ imported: number }> | null
  >(importBindZoneAction, null);

  const [simState, simForm, simPending] = useFormActionState<
    EdgeActionResult<WafProbeDecision> | null
  >(simulateEdgeRequestAction, null);

  const runQuick = (fn: () => Promise<EdgeActionResult>) => {
    setActionMsg(null);
    setActionErr(null);
    startMutate(async () => {
      const r = await fn();
      if (!r.ok) {
        setActionErr(r.error);
      } else {
        setActionMsg(r.message ?? "Saved.");
        router.refresh();
      }
    });
  };

  const copyText = (text: string, label: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(text);
      setActionMsg(`${label} copied to clipboard.`);
    }
  };

  const blockedCount = data.events.filter(
    (e) =>
      e.domain.toLowerCase() === selectedDomain.toLowerCase() &&
      (e.action === "blocked" || e.action === "challenged" || e.action === "rate_limited"),
  ).length;
  const cachedCount = data.events.filter(
    (e) => e.domain.toLowerCase() === selectedDomain.toLowerCase() && e.action === "cached",
  ).length;

  return (
    <div>
      {data.domains.length === 0 ? (
        <div className={pageStyles.section}>
          <h2 className={pageStyles.sectionTitle}>No Domains Registered Yet</h2>
          <p className={pageStyles.muted}>
            Add your first domain under Domains &amp; SSL to activate Paix Edge DNS, WAF, Caching, and Origin SSL without needing Cloudflare.
          </p>
          <Link href="/domains" className={pageStyles.btn}>
            Go to Domains &amp; DNS
          </Link>
        </div>
      ) : (
        <>
          <div className={styles.topBar}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Zone / Domain:{" "}
                <select
                  className={pageStyles.select}
                  value={selectedDomain}
                  onChange={(e) => setSelectedDomain(e.target.value)}
                  style={{ width: "auto", minWidth: 220, marginLeft: 6 }}
                >
                  {data.domains.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </label>
              {settings && (
                <StatusBadge
                  text={settings.proxy_enabled ? "Paix Edge Proxied (WAF + CDN)" : "DNS-Only"}
                  tone={settings.proxy_enabled ? "ok" : "muted"}
                />
              )}
              {settings?.under_attack_mode ? (
                <StatusBadge text="Under Attack Mode" tone="warn" />
              ) : null}
              {devModeActive && <StatusBadge text="Dev Mode (No Cache)" tone="info" />}
            </div>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <span className={`${pageStyles.muted} ${styles.mono}`} style={{ fontSize: 12 }}>
                NS: {data.nameservers} · IP: {data.serverIp}
              </span>
              <Link
                href={`/domains/${encodeURIComponent(selectedDomain)}`}
                className={pageStyles.btnGhost}
                style={{ textDecoration: "none" }}
              >
                Edit DNS Records
              </Link>
            </div>
          </div>

          <div className={styles.tabBar} role="tablist" aria-label="Edge CDN and WAF sections">
            {[
              { id: "overview" as const, label: "Overview & Telemetry", icon: <Activity size={14} /> },
              { id: "waf" as const, label: `WAF & DDoS (${domainWafRules.length})`, icon: <ShieldAlert size={14} /> },
              { id: "cache" as const, label: "CDN Cache & Speed", icon: <Gauge size={14} /> },
              { id: "rules" as const, label: `Page Rules (${domainPageRules.length})`, icon: <Route size={14} /> },
              { id: "ssl" as const, label: `SSL/TLS & Origin CA (${domainCerts.length})`, icon: <ShieldCheck size={14} /> },
              { id: "tunnels" as const, label: `Zero-CF Tunnels & BIND (${data.tunnels.length})`, icon: <Network size={14} /> },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className={`${styles.tabBtn} ${tab === t.id ? styles.tabBtnActive : ""}`}
                onClick={() => {
                  setTab(t.id);
                  setActionMsg(null);
                  setActionErr(null);
                }}
              >
                {t.icon}
                {t.label}
              </button>
            ))}
          </div>

          {actionErr && (
            <div className={pageStyles.error} style={{ marginBottom: 12 }}>
              {actionErr}
            </div>
          )}
          {actionMsg && (
            <div className={pageStyles.notice} style={{ marginBottom: 12 }}>
              {actionMsg}
            </div>
          )}

          {/* TAB 1: OVERVIEW & TELEMETRY */}
          {tab === "overview" && settings && (
            <>
              <div className={styles.statGrid}>
                <div className={styles.statCard}>
                  <div className={styles.statLabel}>Edge Protection</div>
                  <div className={styles.statValue}>
                    {settings.proxy_enabled ? "Proxied" : "DNS-Only"}
                  </div>
                  <div className={styles.statHint}>
                    {settings.waf_owasp_enabled ? "OWASP WAF Active" : "WAF Paused"} ·{" "}
                    {settings.bot_fight_enabled ? "Bot Fight On" : "Bot Fight Off"}
                  </div>
                </div>
                <div className={styles.statCard}>
                  <div className={styles.statLabel}>Rate Limit Threshold</div>
                  <div className={styles.statValue}>{settings.ddos_rate_limit_rpm} req/min</div>
                  <div className={styles.statHint}>Burst allowance: {settings.ddos_burst} req</div>
                </div>
                <div className={styles.statCard}>
                  <div className={styles.statLabel}>Threats Mitigated</div>
                  <div className={styles.statValue}>{blockedCount}</div>
                  <div className={styles.statHint}>Blocked, challenged or rate-limited</div>
                </div>
                <div className={styles.statCard}>
                  <div className={styles.statLabel}>SSL &amp; Edge Cache</div>
                  <div className={styles.statValue}>
                    {settings.ssl_mode.replace("_", " ").toUpperCase()}
                  </div>
                  <div className={styles.statHint}>
                    Cache: {settings.cache_level} · Hits logged: {cachedCount}
                  </div>
                </div>
              </div>

              <div className={styles.quickGrid}>
                <div className={styles.quickCard}>
                  <div>
                    <div className={styles.rowBetween}>
                      <strong>Built-in Edge Proxy (Orange Cloud)</strong>
                      <StatusBadge
                        text={settings.proxy_enabled ? "Proxied" : "Bypass"}
                        tone={settings.proxy_enabled ? "ok" : "muted"}
                      />
                    </div>
                    <p className={pageStyles.muted} style={{ fontSize: 12, marginTop: 6 }}>
                      Routes {selectedDomain} through Paix Nginx WAF, DDoS rate limiter, Brotli, and micro-cache without needing Cloudflare.
                    </p>
                  </div>
                  <button
                    type="button"
                    className={settings.proxy_enabled ? pageStyles.btnGhost : pageStyles.btn}
                    disabled={pending}
                    onClick={() =>
                      runQuick(() => toggleEdgeProxyAction(selectedDomain, !settings.proxy_enabled))
                    }
                  >
                    {settings.proxy_enabled ? "Switch to DNS-Only" : "Enable Paix Edge Proxy"}
                  </button>
                </div>

                <div className={styles.quickCard}>
                  <div>
                    <div className={styles.rowBetween}>
                      <strong>Under Attack Mode</strong>
                      <StatusBadge
                        text={settings.under_attack_mode ? "ACTIVE" : "Normal"}
                        tone={settings.under_attack_mode ? "warn" : "muted"}
                      />
                    </div>
                    <p className={pageStyles.muted} style={{ fontSize: 12, marginTop: 6 }}>
                      Displays a 5-second JavaScript browser challenge to stop Layer-7 HTTP floods and automated botnets immediately.
                    </p>
                  </div>
                  <button
                    type="button"
                    className={settings.under_attack_mode ? pageStyles.btnDanger : pageStyles.btnGhost}
                    disabled={pending}
                    onClick={() =>
                      runQuick(() =>
                        toggleUnderAttackAction(selectedDomain, !settings.under_attack_mode),
                      )
                    }
                  >
                    <Flame size={14} style={{ marginRight: 5 }} />
                    {settings.under_attack_mode
                      ? "Disable Under Attack Mode"
                      : "Enable Under Attack Mode"}
                  </button>
                </div>

                <div className={styles.quickCard}>
                  <div>
                    <div className={styles.rowBetween}>
                      <strong>Edge Cache Purge &amp; Dev Mode</strong>
                      <StatusBadge
                        text={devModeActive ? "Dev Mode" : "Cached"}
                        tone={devModeActive ? "info" : "ok"}
                      />
                    </div>
                    <p className={pageStyles.muted} style={{ fontSize: 12, marginTop: 6 }}>
                      Instantly clear stale Nginx edge cache across {selectedDomain} or bypass cache for 3 hours while editing code.
                    </p>
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className={pageStyles.btn}
                      disabled={pending}
                      onClick={() => runQuick(() => purgeEdgeCacheAction(selectedDomain))}
                    >
                      <RefreshCw size={13} style={{ marginRight: 5 }} />
                      Purge Everything
                    </button>
                    <button
                      type="button"
                      className={pageStyles.btnGhost}
                      disabled={pending}
                      onClick={() => runQuick(() => toggleDevModeAction(selectedDomain, !devModeActive))}
                    >
                      {devModeActive ? "End Dev Mode" : "Dev Mode (3h)"}
                    </button>
                  </div>
                </div>
              </div>

              <div className={pageStyles.section}>
                <h2 className={pageStyles.sectionTitle}>Live Edge &amp; WAF Request Simulator</h2>
                <p className={pageStyles.muted} style={{ marginTop: 0, fontSize: 13 }}>
                  Test how your active WAF rules, OWASP SQLi/XSS shields, Bot Fight Mode, Under Attack Mode, and Page Rules evaluate any request before deploying.
                </p>
                <form action={simForm} style={{ display: "grid", gap: 10 }}>
                  <input type="hidden" name="domain" value={selectedDomain} />
                  <div className={pageStyles.formRow}>
                    <label className={pageStyles.field}>
                      Client IP
                      <input name="ip" className={pageStyles.input} defaultValue="185.220.101.44" />
                    </label>
                    <label className={pageStyles.field}>
                      Country ISO
                      <input name="country" className={pageStyles.input} defaultValue="TZ" maxLength={2} />
                    </label>
                    <label className={pageStyles.field}>
                      HTTP Method
                      <select name="method" className={pageStyles.select} defaultValue="GET">
                        <option value="GET">GET</option>
                        <option value="POST">POST</option>
                        <option value="PUT">PUT</option>
                        <option value="DELETE">DELETE</option>
                      </select>
                    </label>
                  </div>
                  <div className={pageStyles.formRow}>
                    <label className={pageStyles.field}>
                      Request Path &amp; Query
                      <input
                        name="path"
                        className={pageStyles.input}
                        defaultValue="/wp-login.php"
                        placeholder="/?id=1 UNION SELECT * FROM users"
                      />
                    </label>
                    <label className={pageStyles.field}>
                      User-Agent
                      <input
                        name="user_agent"
                        className={pageStyles.input}
                        defaultValue="Mozilla/5.0"
                        placeholder="sqlmap/1.7"
                      />
                    </label>
                  </div>
                  {simState?.ok === false && <div className={pageStyles.error}>{simState.error}</div>}
                  {simState?.ok === true && simState.data && (
                    <div className={pageStyles.notice}>
                      Decision: <strong>{simState.data.decision}</strong> — {simState.data.ruleName} (
                      {simState.data.details})
                    </div>
                  )}
                  <div>
                    <button type="submit" className={pageStyles.btn} disabled={simPending}>
                      {simPending ? "Evaluating..." : "Test Request Against Edge Engine"}
                    </button>
                  </div>
                </form>
              </div>

              <div className={pageStyles.section}>
                <div className={styles.rowBetween} style={{ marginBottom: 10 }}>
                  <h2 className={pageStyles.sectionTitle} style={{ margin: 0 }}>
                    Edge Security &amp; Cache Events ({domainEvents.length})
                  </h2>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    {(["all", "blocked", "challenged", "cached"] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        className={
                          eventFilter === f ? pageStyles.btn : pageStyles.btnGhost
                        }
                        onClick={() => setEventFilter(f)}
                      >
                        {f === "all" ? "All" : f.charAt(0).toUpperCase() + f.slice(1)}
                      </button>
                    ))}
                    <input
                      className={pageStyles.input}
                      placeholder="Filter IP, path, or rule..."
                      value={eventSearch}
                      onChange={(e) => setEventSearch(e.target.value)}
                      style={{ width: 200 }}
                    />
                  </div>
                </div>
                {domainEvents.length === 0 ? (
                  <p className={pageStyles.muted}>No edge security events match this filter.</p>
                ) : (
                  <div className={styles.tableWrap}>
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th>Action</th>
                          <th>Client IP</th>
                          <th>Country</th>
                          <th>Rule / Reason</th>
                          <th>Path</th>
                          <th>Timestamp</th>
                        </tr>
                      </thead>
                      <tbody>
                        {domainEvents.map((ev) => (
                          <tr key={ev.id}>
                            <td>
                              <StatusBadge
                                text={ev.action}
                                tone={
                                  ev.action === "blocked" || ev.action === "rate_limited"
                                    ? "danger"
                                    : ev.action === "challenged"
                                      ? "warn"
                                      : "ok"
                                }
                              />
                            </td>
                            <td className={styles.numCell}>{ev.client_ip}</td>
                            <td className={styles.numCell}>{ev.country}</td>
                            <td>{ev.rule_name}</td>
                            <td className={styles.mono}>{ev.path}</td>
                            <td className={styles.numCell}>{ev.ts}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}

          {/* TAB 2: WAF, DDOS & BOT SHIELD */}
          {tab === "waf" && settings && (
            <>
              <div className={pageStyles.section}>
                <h2 className={pageStyles.sectionTitle}>Managed WAF, DDoS Rate Limit &amp; Bot Fight</h2>
                <form action={wafSettingsForm} style={{ display: "grid", gap: 12 }}>
                  <input type="hidden" name="domain" value={selectedDomain} />
                  <div className={pageStyles.formRow}>
                    <label className={pageStyles.field}>
                      Security Level
                      <select
                        name="security_level"
                        className={pageStyles.select}
                        defaultValue={settings.security_level}
                      >
                        <option value="off">Essentially Off</option>
                        <option value="low">Low</option>
                        <option value="medium">Medium (Recommended)</option>
                        <option value="high">High</option>
                        <option value="under_attack">I&apos;m Under Attack! (JS Challenge)</option>
                      </select>
                    </label>
                    <label className={pageStyles.field}>
                      DDoS Rate Limit (Requests / Min / IP)
                      <input
                        name="ddos_rate_limit_rpm"
                        type="number"
                        min={10}
                        max={100000}
                        className={pageStyles.input}
                        defaultValue={settings.ddos_rate_limit_rpm}
                      />
                    </label>
                    <label className={pageStyles.field}>
                      Burst Allowance
                      <input
                        name="ddos_burst"
                        type="number"
                        min={5}
                        max={5000}
                        className={pageStyles.input}
                        defaultValue={settings.ddos_burst}
                      />
                    </label>
                  </div>
                  <div className={styles.checkGrid}>
                    <label className={styles.checkItem}>
                      <input
                        type="checkbox"
                        name="waf_owasp_enabled"
                        defaultChecked={settings.waf_owasp_enabled === 1}
                      />
                      OWASP Core Rules (SQLi, XSS, LFI, .env Shield)
                    </label>
                    <label className={styles.checkItem}>
                      <input
                        type="checkbox"
                        name="bot_fight_enabled"
                        defaultChecked={settings.bot_fight_enabled === 1}
                      />
                      Bot Fight Mode (Block Scrapers &amp; Scanners)
                    </label>
                  </div>
                  {wafSettingsState?.ok === false && (
                    <div className={pageStyles.error}>{wafSettingsState.error}</div>
                  )}
                  {wafSettingsState?.ok === true && (
                    <div className={pageStyles.notice}>{wafSettingsState.message}</div>
                  )}
                  <div>
                    <button type="submit" className={pageStyles.btn} disabled={wafSettingsPending}>
                      {wafSettingsPending ? "Saving..." : "Save WAF & DDoS Policy"}
                    </button>
                  </div>
                </form>
              </div>

              <div className={pageStyles.section}>
                <h2 className={pageStyles.sectionTitle}>Create Custom WAF Rule (Geo, IP, Path, UA)</h2>
                <form action={wafRuleForm} style={{ display: "grid", gap: 10 }}>
                  <input type="hidden" name="domain" value={selectedDomain} />
                  <div className={pageStyles.formRow}>
                    <label className={pageStyles.field}>
                      Rule Name
                      <input
                        name="name"
                        className={pageStyles.input}
                        placeholder="Block Admin Access outside TZ"
                        required
                      />
                    </label>
                    <label className={pageStyles.field}>
                      Match Field
                      <select name="field" className={pageStyles.select} defaultValue="uri_path">
                        <option value="uri_path">URI Path</option>
                        <option value="country">Country Code (ISO)</option>
                        <option value="ip">Client IP</option>
                        <option value="user_agent">User-Agent</option>
                        <option value="method">HTTP Method</option>
                      </select>
                    </label>
                    <label className={pageStyles.field}>
                      Operator
                      <select name="operator" className={pageStyles.select} defaultValue="contains">
                        <option value="contains">Contains</option>
                        <option value="equals">Equals</option>
                        <option value="not_equals">Not Equals</option>
                        <option value="starts_with">Starts With</option>
                        <option value="in_list">In Comma List</option>
                      </select>
                    </label>
                  </div>
                  <div className={pageStyles.formRow}>
                    <label className={pageStyles.field}>
                      Match Value (comma-separated for multiple)
                      <input
                        name="value"
                        className={pageStyles.input}
                        placeholder="/wp-admin, /xmlrpc.php"
                        required
                      />
                    </label>
                    <label className={pageStyles.field}>
                      Action
                      <select name="action" className={pageStyles.select} defaultValue="block">
                        <option value="block">Block (HTTP 403)</option>
                        <option value="js_challenge">JS Challenge</option>
                        <option value="rate_limit">Rate Limit (HTTP 429)</option>
                        <option value="allow">Allow / Whitelist</option>
                        <option value="log">Log Only</option>
                      </select>
                    </label>
                    <label className={pageStyles.field}>
                      Priority
                      <input
                        name="priority"
                        type="number"
                        className={pageStyles.input}
                        defaultValue={50}
                      />
                    </label>
                  </div>
                  {wafRuleState?.ok === false && (
                    <div className={pageStyles.error}>{wafRuleState.error}</div>
                  )}
                  {wafRuleState?.ok === true && (
                    <div className={pageStyles.notice}>{wafRuleState.message}</div>
                  )}
                  <div>
                    <button type="submit" className={pageStyles.btn} disabled={wafRulePending}>
                      {wafRulePending ? "Adding Rule..." : "Deploy WAF Rule"}
                    </button>
                  </div>
                </form>

                <div className={styles.tableWrap} style={{ marginTop: 16 }}>
                  {domainWafRules.length === 0 ? (
                    <p className={pageStyles.muted}>No custom WAF rules for {selectedDomain} yet.</p>
                  ) : (
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th>Priority</th>
                          <th>Rule Name</th>
                          <th>Expression</th>
                          <th>Action</th>
                          <th>Hits</th>
                          <th>Status</th>
                          <th>Controls</th>
                        </tr>
                      </thead>
                      <tbody>
                        {domainWafRules.map((r) => (
                          <tr key={r.id}>
                            <td className={styles.numCell}>{r.priority}</td>
                            <td>{r.name}</td>
                            <td className={styles.mono}>
                              {r.field} {r.operator} &quot;{r.value}&quot;
                            </td>
                            <td>
                              <StatusBadge
                                text={r.action}
                                tone={
                                  r.action === "block"
                                    ? "danger"
                                    : r.action === "allow"
                                      ? "ok"
                                      : "warn"
                                }
                              />
                            </td>
                            <td className={styles.numCell}>{r.hits}</td>
                            <td>
                              <StatusBadge
                                text={r.enabled ? "Active" : "Paused"}
                                tone={r.enabled ? "ok" : "muted"}
                              />
                            </td>
                            <td>
                              <div style={{ display: "flex", gap: 6 }}>
                                <button
                                  type="button"
                                  className={pageStyles.btnGhost}
                                  disabled={pending}
                                  onClick={() =>
                                    runQuick(() => toggleEdgeWafRuleAction(r.id, !r.enabled))
                                  }
                                >
                                  {r.enabled ? <Pause size={13} /> : <Play size={13} />}
                                </button>
                                <button
                                  type="button"
                                  className={pageStyles.btnDanger}
                                  disabled={pending}
                                  onClick={() => runQuick(() => deleteEdgeWafRuleAction(r.id))}
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            </>
          )}

          {/* TAB 3: CDN CACHE & SPEED */}
          {tab === "cache" && settings && (
            <div className={pageStyles.section}>
              <div className={styles.rowBetween} style={{ marginBottom: 14 }}>
                <h2 className={pageStyles.sectionTitle} style={{ margin: 0 }}>
                  Edge Caching, Compression &amp; Speed Optimization
                </h2>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <input
                    className={pageStyles.input}
                    placeholder="/wp-content/uploads/style.css"
                    value={purgeUrlInput}
                    onChange={(e) => setPurgeUrlInput(e.target.value)}
                    style={{ width: 220 }}
                  />
                  <button
                    type="button"
                    className={pageStyles.btnGhost}
                    disabled={pending || !purgeUrlInput.trim()}
                    onClick={() => runQuick(() => purgeEdgeCacheAction(selectedDomain, purgeUrlInput.trim()))}
                  >
                    Purge URL
                  </button>
                  <button
                    type="button"
                    className={pageStyles.btn}
                    disabled={pending}
                    onClick={() => runQuick(() => purgeEdgeCacheAction(selectedDomain))}
                  >
                    Purge All
                  </button>
                </div>
              </div>

              <form action={cacheForm} style={{ display: "grid", gap: 12 }}>
                <input type="hidden" name="domain" value={selectedDomain} />
                <div className={pageStyles.formRow}>
                  <label className={pageStyles.field}>
                    Caching Level
                    <select
                      name="cache_level"
                      className={pageStyles.select}
                      defaultValue={settings.cache_level}
                    >
                      <option value="bypass">Bypass Cache</option>
                      <option value="standard">Standard (Static + Query String)</option>
                      <option value="aggressive">Aggressive (Ignore Query String)</option>
                      <option value="cache_everything">Cache Everything (Full HTML + Assets)</option>
                    </select>
                  </label>
                  <label className={pageStyles.field}>
                    Edge Cache TTL (seconds)
                    <input
                      name="edge_cache_ttl_sec"
                      type="number"
                      className={pageStyles.input}
                      defaultValue={settings.edge_cache_ttl_sec}
                    />
                  </label>
                  <label className={pageStyles.field}>
                    Browser Cache TTL (seconds)
                    <input
                      name="browser_cache_ttl_sec"
                      type="number"
                      className={pageStyles.input}
                      defaultValue={settings.browser_cache_ttl_sec}
                    />
                  </label>
                </div>

                <div className={styles.checkGrid}>
                  <label className={styles.checkItem}>
                    <input type="checkbox" name="brotli_enabled" defaultChecked={settings.brotli_enabled === 1} />
                    Brotli Compression
                  </label>
                  <label className={styles.checkItem}>
                    <input type="checkbox" name="gzip_enabled" defaultChecked={settings.gzip_enabled === 1} />
                    Gzip Fallback Compression
                  </label>
                  <label className={styles.checkItem}>
                    <input type="checkbox" name="minify_html" defaultChecked={settings.minify_html === 1} />
                    Auto-Minify HTML
                  </label>
                  <label className={styles.checkItem}>
                    <input type="checkbox" name="minify_css" defaultChecked={settings.minify_css === 1} />
                    Auto-Minify CSS
                  </label>
                  <label className={styles.checkItem}>
                    <input type="checkbox" name="minify_js" defaultChecked={settings.minify_js === 1} />
                    Auto-Minify JavaScript
                  </label>
                  <label className={styles.checkItem}>
                    <input type="checkbox" name="http3_quic" defaultChecked={settings.http3_quic === 1} />
                    HTTP/3 (QUIC) &amp; 0-RTT
                  </label>
                  <label className={styles.checkItem}>
                    <input type="checkbox" name="early_hints" defaultChecked={settings.early_hints === 1} />
                    103 Early Hints
                  </label>
                  <label className={styles.checkItem}>
                    <input type="checkbox" name="always_online" defaultChecked={settings.always_online === 1} />
                    Always Online (Stale Cache Fallback)
                  </label>
                </div>

                {settings.last_purged_at && (
                  <div className={pageStyles.muted} style={{ fontSize: 12 }}>
                    Last cache purge: <span className={styles.numCell}>{settings.last_purged_at}</span>
                  </div>
                )}

                {cacheState?.ok === false && <div className={pageStyles.error}>{cacheState.error}</div>}
                {cacheState?.ok === true && <div className={pageStyles.notice}>{cacheState.message}</div>}
                <div>
                  <button type="submit" className={pageStyles.btn} disabled={cachePending}>
                    <Zap size={14} style={{ marginRight: 5 }} />
                    {cachePending ? "Saving..." : "Save Cache & Speed Settings"}
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* TAB 4: PAGE RULES, REDIRECTS & HEADERS */}
          {tab === "rules" && (
            <>
              <div className={pageStyles.section}>
                <h2 className={pageStyles.sectionTitle}>Page Rules, Redirects &amp; Response Headers</h2>
                <form action={pageRuleForm} style={{ display: "grid", gap: 10 }}>
                  <input type="hidden" name="domain" value={selectedDomain} />
                  <div className={pageStyles.formRow}>
                    <label className={pageStyles.field}>
                      URL Pattern
                      <input
                        name="url_pattern"
                        className={pageStyles.input}
                        defaultValue={`${selectedDomain}/uploads/*`}
                        placeholder={`${selectedDomain}/old-path/*`}
                        required
                      />
                    </label>
                    <label className={pageStyles.field}>
                      Rule Action
                      <select name="rule_type" className={pageStyles.select} defaultValue="cache">
                        <option value="cache">Cache Override (TTL Seconds)</option>
                        <option value="forward_301">Forwarding URL (301 Permanent)</option>
                        <option value="forward_302">Forwarding URL (302 Temporary)</option>
                        <option value="security_header">Add Security Header</option>
                        <option value="cors">Inject CORS Header</option>
                        <option value="maintenance">Maintenance Fallback Notice</option>
                      </select>
                    </label>
                    <label className={pageStyles.field}>
                      Value / Destination / Header
                      <input
                        name="target_value"
                        className={pageStyles.input}
                        placeholder="86400 OR https://newdomain.com/$1 OR X-Frame-Options: DENY"
                      />
                    </label>
                  </div>
                  {pageRuleState?.ok === false && (
                    <div className={pageStyles.error}>{pageRuleState.error}</div>
                  )}
                  {pageRuleState?.ok === true && (
                    <div className={pageStyles.notice}>{pageRuleState.message}</div>
                  )}
                  <div>
                    <button type="submit" className={pageStyles.btn} disabled={pageRulePending}>
                      {pageRulePending ? "Saving..." : "Add Page Rule"}
                    </button>
                  </div>
                </form>

                <div className={styles.tableWrap} style={{ marginTop: 16 }}>
                  {domainPageRules.length === 0 ? (
                    <p className={pageStyles.muted}>No Page Rules configured for {selectedDomain}.</p>
                  ) : (
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th>URL Pattern</th>
                          <th>Type</th>
                          <th>Target Value</th>
                          <th>Status</th>
                          <th>Controls</th>
                        </tr>
                      </thead>
                      <tbody>
                        {domainPageRules.map((pr) => (
                          <tr key={pr.id}>
                            <td className={styles.mono}>{pr.url_pattern}</td>
                            <td>
                              <StatusBadge text={pr.rule_type} tone="info" />
                            </td>
                            <td className={styles.mono}>{pr.target_value || "—"}</td>
                            <td>
                              <StatusBadge
                                text={pr.enabled ? "Active" : "Paused"}
                                tone={pr.enabled ? "ok" : "muted"}
                              />
                            </td>
                            <td>
                              <div style={{ display: "flex", gap: 6 }}>
                                <button
                                  type="button"
                                  className={pageStyles.btnGhost}
                                  disabled={pending}
                                  onClick={() =>
                                    runQuick(() => toggleEdgePageRuleAction(pr.id, !pr.enabled))
                                  }
                                >
                                  {pr.enabled ? <Pause size={13} /> : <Play size={13} />}
                                </button>
                                <button
                                  type="button"
                                  className={pageStyles.btnDanger}
                                  disabled={pending}
                                  onClick={() => runQuick(() => deleteEdgePageRuleAction(pr.id))}
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>

              <div className={pageStyles.section}>
                <div className={styles.rowBetween} style={{ marginBottom: 10 }}>
                  <h2 className={pageStyles.sectionTitle} style={{ margin: 0 }}>
                    Compiled Nginx Edge &amp; WAF Configuration ({selectedDomain})
                  </h2>
                  <button
                    type="button"
                    className={pageStyles.btnGhost}
                    onClick={() =>
                      copyText(data.nginxConfigsByDomain[selectedDomain] ?? "", "Nginx Edge config")
                    }
                  >
                    <Copy size={13} style={{ marginRight: 5 }} />
                    Copy Nginx Drop-In
                  </button>
                </div>
                <pre className={styles.codeBlock}>
                  {data.nginxConfigsByDomain[selectedDomain] ?? ""}
                </pre>
              </div>
            </>
          )}

          {/* TAB 5: SSL/TLS & ORIGIN CA */}
          {tab === "ssl" && settings && (
            <>
              <div className={pageStyles.section}>
                <h2 className={pageStyles.sectionTitle}>Edge SSL/TLS Encryption Mode</h2>
                <form action={sslForm} style={{ display: "grid", gap: 12 }}>
                  <input type="hidden" name="domain" value={selectedDomain} />
                  <div className={pageStyles.formRow}>
                    <label className={pageStyles.field}>
                      Encryption Mode
                      <select
                        name="ssl_mode"
                        className={pageStyles.select}
                        defaultValue={settings.ssl_mode}
                      >
                        <option value="off">Off (HTTP Only)</option>
                        <option value="flexible">Flexible (HTTPS to Edge, HTTP to Origin)</option>
                        <option value="full">Full (Self-Signed Origin Allowed)</option>
                        <option value="full_strict">Full (Strict — Origin CA / Let&apos;s Encrypt)</option>
                      </select>
                    </label>
                    <label className={pageStyles.field}>
                      Minimum TLS Version
                      <select
                        name="min_tls_version"
                        className={pageStyles.select}
                        defaultValue={settings.min_tls_version}
                      >
                        <option value="TLSv1.2">TLS 1.2 (Recommended)</option>
                        <option value="TLSv1.3">TLS 1.3 Only</option>
                      </select>
                    </label>
                  </div>
                  <div className={styles.checkGrid}>
                    <label className={styles.checkItem}>
                      <input
                        type="checkbox"
                        name="always_use_https"
                        defaultChecked={settings.always_use_https === 1}
                      />
                      Always Use HTTPS (301 Redirect HTTP)
                    </label>
                    <label className={styles.checkItem}>
                      <input
                        type="checkbox"
                        name="hsts_enabled"
                        defaultChecked={settings.hsts_enabled === 1}
                      />
                      HSTS Strict Transport Security (1 Year)
                    </label>
                  </div>
                  {sslState?.ok === false && <div className={pageStyles.error}>{sslState.error}</div>}
                  {sslState?.ok === true && <div className={pageStyles.notice}>{sslState.message}</div>}
                  <div>
                    <button type="submit" className={pageStyles.btn} disabled={sslPending}>
                      {sslPending ? "Saving..." : "Save SSL/TLS Policy"}
                    </button>
                  </div>
                </form>
              </div>

              <div className={pageStyles.section}>
                <h2 className={pageStyles.sectionTitle}>
                  Paix Origin CA Generator (15-Year Origin Certificates — No Cloudflare Required)
                </h2>
                <p className={pageStyles.muted} style={{ marginTop: 0, fontSize: 13 }}>
                  Generate long-lived 2048-bit RSA Origin CA certificates signed by Paix Edge Origin Root so upstream Nginx/app servers run encrypted TLS even before public DNS propagates.
                </p>
                <form action={originCertForm} style={{ display: "grid", gap: 10 }}>
                  <input type="hidden" name="domain" value={selectedDomain} />
                  <div className={pageStyles.formRow}>
                    <label className={pageStyles.field}>
                      SAN Hostnames (comma-separated)
                      <input
                        name="hostnames"
                        className={pageStyles.input}
                        defaultValue={`${selectedDomain}, *.${selectedDomain}`}
                      />
                    </label>
                    <label className={pageStyles.field}>
                      Validity Duration
                      <select name="validity_years" className={pageStyles.select} defaultValue="15">
                        <option value="15">15 Years (Maximum Origin CA)</option>
                        <option value="10">10 Years</option>
                        <option value="5">5 Years</option>
                      </select>
                    </label>
                  </div>
                  {originCertState?.ok === false && (
                    <div className={pageStyles.error}>{originCertState.error}</div>
                  )}
                  {originCertState?.ok === true && originCertState.data && (
                    <div style={{ display: "grid", gap: 8 }}>
                      <div className={pageStyles.notice}>
                        {originCertState.message} (Fingerprint:{" "}
                        <span className={styles.mono}>{originCertState.data.fingerprint}</span>)
                      </div>
                      <div className={styles.rowBetween}>
                        <strong style={{ fontSize: 12 }}>Origin Certificate (PEM)</strong>
                        <button
                          type="button"
                          className={pageStyles.btnGhost}
                          onClick={() =>
                            copyText(originCertState.data?.certPem ?? "", "Origin Certificate PEM")
                          }
                        >
                          <Copy size={12} style={{ marginRight: 4 }} />
                          Copy Cert
                        </button>
                      </div>
                      <pre className={styles.codeBlock}>{originCertState.data.certPem}</pre>
                      <div className={styles.rowBetween}>
                        <strong style={{ fontSize: 12 }}>Private Key (Save Now)</strong>
                        <button
                          type="button"
                          className={pageStyles.btnGhost}
                          onClick={() =>
                            copyText(originCertState.data?.privateKeyPem ?? "", "Private Key PEM")
                          }
                        >
                          <Copy size={12} style={{ marginRight: 4 }} />
                          Copy Private Key
                        </button>
                      </div>
                      <pre className={styles.codeBlock}>{originCertState.data.privateKeyPem}</pre>
                    </div>
                  )}
                  <div>
                    <button type="submit" className={pageStyles.btn} disabled={originCertPending}>
                      <KeyRound size={14} style={{ marginRight: 5 }} />
                      {originCertPending ? "Generating RSA-2048 Cert..." : "Issue 15-Year Origin CA Certificate"}
                    </button>
                  </div>
                </form>

                {domainCerts.length > 0 && (
                  <div className={styles.tableWrap} style={{ marginTop: 16 }}>
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th>Hostnames</th>
                          <th>Validity</th>
                          <th>SHA-256 Fingerprint</th>
                          <th>Expires</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {domainCerts.map((c) => (
                          <tr key={c.id}>
                            <td className={styles.mono}>{c.hostnames}</td>
                            <td className={styles.numCell}>{c.validity_years} yrs</td>
                            <td className={styles.mono}>{c.fingerprint}</td>
                            <td className={styles.numCell}>{c.expires_at}</td>
                            <td>
                              <div style={{ display: "flex", gap: 6 }}>
                                <button
                                  type="button"
                                  className={pageStyles.btnGhost}
                                  onClick={() => copyText(c.cert_pem, "Origin Certificate PEM")}
                                >
                                  <Copy size={13} />
                                </button>
                                <button
                                  type="button"
                                  className={pageStyles.btnDanger}
                                  disabled={pending}
                                  onClick={() => runQuick(() => deleteOriginCertAction(c.id))}
                                >
                                  <Trash2 size={13} />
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
            </>
          )}

          {/* TAB 6: ZERO-CF TUNNELS & BIND ZONE IMPORT/EXPORT */}
          {tab === "tunnels" && (
            <>
              <div className={pageStyles.section}>
                <h2 className={pageStyles.sectionTitle}>
                  Self-Hosted Edge Tunnels (Zero-Cloudflare CGNAT / Hotspot Bypass)
                </h2>
                <p className={pageStyles.muted} style={{ marginTop: 0, fontSize: 13 }}>
                  Expose local origins behind hotspots, NAT routers, or dynamic ISP IPs directly through Paix Mesh Tunnel (WireGuard / SSH Reverse / QUIC Relay) without relying on Cloudflare Zero Trust.
                </p>

                <form action={tunnelForm} style={{ display: "grid", gap: 10 }}>
                  <div className={pageStyles.formRow}>
                    <label className={pageStyles.field}>
                      Tunnel Name
                      <input
                        name="name"
                        className={pageStyles.input}
                        placeholder="office-edge-node"
                        required
                      />
                    </label>
                    <label className={pageStyles.field}>
                      Public Hostname
                      <select
                        name="hostname"
                        className={pageStyles.select}
                        defaultValue={selectedDomain}
                      >
                        {data.domains.map((d) => (
                          <option key={d} value={d}>
                            {d}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className={pageStyles.field}>
                      Local Origin Service
                      <input
                        name="local_target"
                        className={pageStyles.input}
                        defaultValue="http://127.0.0.1:80"
                      />
                    </label>
                    <label className={pageStyles.field}>
                      Transport
                      <select
                        name="transport"
                        className={pageStyles.select}
                        defaultValue="wireguard_mesh"
                      >
                        <option value="wireguard_mesh">WireGuard Mesh (Built-in)</option>
                        <option value="ssh_reverse">SSH Reverse Tunnel</option>
                        <option value="quic_relay">QUIC Relay</option>
                      </select>
                    </label>
                  </div>
                  {tunnelState?.ok === false && (
                    <div className={pageStyles.error}>{tunnelState.error}</div>
                  )}
                  {tunnelState?.ok === true && (
                    <div className={pageStyles.notice}>
                      {tunnelState.message} Token:{" "}
                      <span className={styles.mono}>{tunnelState.data?.token}</span>
                    </div>
                  )}
                  <div>
                    <button type="submit" className={pageStyles.btn} disabled={tunnelPending}>
                      {tunnelPending ? "Creating Tunnel..." : "Create Self-Hosted Tunnel"}
                    </button>
                  </div>
                </form>

                <div className={styles.tableWrap} style={{ marginTop: 16 }}>
                  {data.tunnels.length === 0 ? (
                    <p className={pageStyles.muted}>No self-hosted tunnels configured yet.</p>
                  ) : (
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th>Name</th>
                          <th>Hostname</th>
                          <th>Target</th>
                          <th>Transport</th>
                          <th>Token</th>
                          <th>Status</th>
                          <th>Controls</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.tunnels.map((t) => (
                          <tr key={t.id}>
                            <td>
                              <strong>{t.name}</strong>
                            </td>
                            <td className={styles.mono}>{t.hostname}</td>
                            <td className={styles.mono}>{t.local_target}</td>
                            <td>{t.transport.replace(/_/g, " ")}</td>
                            <td className={styles.mono}>{t.tunnel_token}</td>
                            <td>
                              <StatusBadge
                                text={t.status}
                                tone={t.status === "active" ? "ok" : "muted"}
                              />
                            </td>
                            <td>
                              <div style={{ display: "flex", gap: 6 }}>
                                <button
                                  type="button"
                                  className={pageStyles.btnGhost}
                                  onClick={() =>
                                    copyText(
                                      `paix-edge-tunnel connect --token ${t.tunnel_token} --target ${t.local_target}`,
                                      "Tunnel connect command",
                                    )
                                  }
                                >
                                  <Copy size={13} />
                                </button>
                                <button
                                  type="button"
                                  className={pageStyles.btnGhost}
                                  disabled={pending}
                                  onClick={() =>
                                    runQuick(() =>
                                      toggleEdgeTunnelAction(t.id, t.status !== "active"),
                                    )
                                  }
                                >
                                  {t.status === "active" ? <Pause size={13} /> : <Play size={13} />}
                                </button>
                                <button
                                  type="button"
                                  className={pageStyles.btnDanger}
                                  disabled={pending}
                                  onClick={() => runQuick(() => deleteEdgeTunnelAction(t.id))}
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>

              <div className={pageStyles.section}>
                <div className={styles.rowBetween} style={{ marginBottom: 10 }}>
                  <h2 className={pageStyles.sectionTitle} style={{ margin: 0 }}>
                    Authoritative PowerDNS BIND Import &amp; Export ({selectedDomain})
                  </h2>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      type="button"
                      className={pageStyles.btnGhost}
                      onClick={() =>
                        copyText(
                          data.bindExportsByDomain[selectedDomain] ?? "",
                          `BIND zone export (${selectedDomain})`,
                        )
                      }
                    >
                      <Download size={13} style={{ marginRight: 5 }} />
                      Copy BIND Export
                    </button>
                    <Link
                      href="/settings?tab=live-access"
                      className={pageStyles.btnGhost}
                      style={{ textDecoration: "none" }}
                    >
                      <Globe size={13} style={{ marginRight: 5 }} />
                      Self-Edge DDNS Settings
                    </Link>
                  </div>
                </div>
                <p className={pageStyles.muted} style={{ marginTop: 0, fontSize: 13 }}>
                  Migrate away from Cloudflare or another registrar in one click: paste an exported BIND zone file below to push A, AAAA, CNAME, MX, TXT, NS, SRV, and CAA records directly into local PowerDNS.
                </p>

                <pre className={styles.codeBlock} style={{ marginBottom: 14 }}>
                  {data.bindExportsByDomain[selectedDomain] ?? ""}
                </pre>

                <form action={bindImportForm} style={{ display: "grid", gap: 10 }}>
                  <input type="hidden" name="domain" value={selectedDomain} />
                  <label className={pageStyles.field}>
                    Import BIND Zone Records (e.g., from Cloudflare Export DNS)
                    <textarea
                      name="bind_text"
                      rows={5}
                      className={pageStyles.textarea}
                      placeholder={`@ 300 IN A ${data.serverIp}\nwww 300 IN CNAME ${selectedDomain}.\n@ 300 IN MX 10 mail.${selectedDomain}.`}
                    />
                  </label>
                  {bindImportState?.ok === false && (
                    <div className={pageStyles.error}>{bindImportState.error}</div>
                  )}
                  {bindImportState?.ok === true && (
                    <div className={pageStyles.notice}>{bindImportState.message}</div>
                  )}
                  <div>
                    <button type="submit" className={pageStyles.btn} disabled={bindImportPending}>
                      {bindImportPending ? "Importing into PowerDNS..." : "Import BIND Records into Local DNS"}
                    </button>
                  </div>
                </form>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
