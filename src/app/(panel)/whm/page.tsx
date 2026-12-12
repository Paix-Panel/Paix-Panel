import { agent } from "@/lib/agent";
import { isSuperAdmin, requireSession } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  getHostCapacity,
  listAllHostingAccounts,
  listAllVpsInstances,
} from "@/lib/provisioning";
import { getSetting } from "@/lib/settings";
import { WHM_FEATURE_KEYS, type WhmFeatureMap } from "@/lib/whmCpanelCatalog";
import AccessRestricted from "@/components/AccessRestricted/AccessRestricted";
import CapacityPool from "@/components/CapacityPool/CapacityPool";
import pageStyles from "@/components/page.module.css";
import WhmClient from "./WhmClient";

export const dynamic = "force-dynamic";

export default async function WhmPage() {
  const session = await requireSession();
  if (!isSuperAdmin(session.role)) {
    return (
      <AccessRestricted
        title="WHM Server Center Restricted"
        message="Only Super Admins can access WHM account impersonation, Feature Manager, and host-wide service configuration."
      />
    );
  }

  const [capacity, coreServices, sysInfo] = await Promise.all([
    getHostCapacity(),
    agent.system.services().catch(() => []),
    agent.sysinfo().catch(() => null),
  ]);

  const hostingAccounts = listAllHostingAccounts();
  const vpsInstances = listAllVpsInstances();

  const featRow = db()
    .prepare(`SELECT features_json FROM whm_feature_lists WHERE name = 'default' LIMIT 1`)
    .get() as { features_json: string } | undefined;

  const features: WhmFeatureMap = {};
  for (const item of WHM_FEATURE_KEYS) features[item.key] = true;
  if (featRow?.features_json) {
    try {
      const parsed = JSON.parse(featRow.features_json) as Record<string, boolean>;
      for (const item of WHM_FEATURE_KEYS) {
        if (typeof parsed[item.key] === "boolean") features[item.key] = parsed[item.key];
      }
    } catch {
      // keep defaults
    }
  }

  const globalDefaults = {
    defaultPhp: getSetting("whm.default_php_version", "8.3"),
    defaultPhpMemory: getSetting("whm.default_php_memory", "256M"),
    defaultPhpUpload: getSetting("whm.default_php_upload", "64M"),
    nsPair: getSetting("dns.ns_pair", "ns1.paixpanel.local,ns2.paixpanel.local"),
    sslProvider: getSetting("whm.ssl_provider", "letsencrypt"),
    suspensionNotice: getSetting(
      "whm.suspension_notice",
      "This account has been suspended. Please contact your hosting provider.",
    ),
  };

  return (
    <div>
      <div className={pageStyles.head}>
        <div>
          <h1 className={pageStyles.title}>WHM Administration Center</h1>
          <div className={pageStyles.subtitle}>
            Manage all client accounts, impersonate cPanel/VPS sessions, configure WHM Feature
            Manager, MultiPHP defaults, and core server daemons.
          </div>
        </div>
      </div>

      <CapacityPool
        capacity={capacity}
        title="Host Resource Pool (Live WHM Server Capacity)"
      />

      <WhmClient
        hostingAccounts={hostingAccounts}
        vpsInstances={vpsInstances}
        capacity={capacity}
        features={features}
        globalDefaults={globalDefaults}
        coreServices={coreServices}
        sysInfo={sysInfo}
      />
    </div>
  );
}
