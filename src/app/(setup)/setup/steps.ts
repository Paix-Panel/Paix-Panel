// First startup uses the server IP. Inside the panel, operators configure
// Domain & Nameservers first, then SSL email, then Host Panel Domain
// (panel.domain.com) + optional IP/IP:Port access lock switch.
export const SETUP_STEPS = [
  "welcome",
  "network",
  "nameservers",
  "acme",
  "hostname",
  "services",
  "security",
  "apps",
  "password",
] as const;

export type SetupStep = (typeof SETUP_STEPS)[number];
