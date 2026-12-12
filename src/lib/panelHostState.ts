import "server-only";
import { config } from "./config";
import { getSetting } from "./settings";
import { isValidDomainHostname, readIpPanelLockState, writeIpPanelLockState } from "./ipPanelLock";

export const IP_LOCK_SETTING_KEY = "panel.block_direct_ip_access";
export const EFFECTIVE_HOST_KEY = "panel.effective_host";

/**
 * Returns the active Host Panel Domain (e.g. `panel.domain.com`) or `""`
 * when running in IP-only startup mode.
 */
export function getEffectivePanelHost(): string {
  const fromSetting = getSetting(EFFECTIVE_HOST_KEY, "").trim().toLowerCase();
  if (isValidDomainHostname(fromSetting)) {
    return fromSetting;
  }
  const fromEnv = config.panelHost.trim().toLowerCase();
  if (isValidDomainHostname(fromEnv)) {
    return fromEnv;
  }
  // If `.env` was initialized in IP-only mode (e.g. 203.0.113.42), still return
  // the raw config.panelHost so callers can display the startup IP, while
  // domain-only features check `isValidDomainHostname(host)`.
  return fromEnv;
}

export function getIpPanelAccessBlocked(): boolean {
  const host = getEffectivePanelHost();
  if (!isValidDomainHostname(host)) return false;
  const blocked = getSetting(IP_LOCK_SETTING_KEY, "false") === "true";
  const fileState = readIpPanelLockState();
  if (fileState.blockDirectIp !== blocked || fileState.panelHost !== host) {
    writeIpPanelLockState({ blockDirectIp: blocked, panelHost: host });
  }
  return blocked;
}
