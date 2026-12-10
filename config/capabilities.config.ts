import type { CapabilitiesConfig } from "../src/contracts/providers.ts";

/**
 * Minimal starter template for standalone deployments (Cloudflare Worker only or Dual-Cloud).
 * Copy to `config/capabilities.config.ts` and enable only the cloud collectors & extensions you need.
 */
export const CAPABILITIES_CONFIG: CapabilitiesConfig = {
  collectors: {
    httpProbes: true,
    dnsDriftDoh: true,
    hostTelemetryIngest: true,
    gcpResources: {
      enabled: false,
    },
    githubRunners: {
      enabled: false,
      defaultRepos: [],
    },
  },
  billing: {
    enabled: false,
    tencentCloud: {
      enabled: false,
    },
    gcp: {
      enabled: false,
    },
  },
  alertChannels: {
    email: {
      enabled: true,
    },
    webhook: {
      enabled: true,
    },
    encryptedPush: {
      enabled: false,
      appName: "Mobile Push",
      deviceDefaultName: "iPhone",
      uriScheme: "statuspush",
      bindLabel: "Service Status",
      oidcDevicesPath: "/oauth2/push-devices",
    },
  },
  auth: {
    roleClaims: ["role", "groups"],
    adminRoleValue: "admin",
    allowTokenLogin: true,
    allowMultiTenantLogin: true,
  },
  extensions: {
    homeInfra: {
      enabled: true,
    },
    autoCast: {
      enabled: true,
    },
    suiteSwitcher: {
      enabled: false,
      rootDomain: "example.com",
      currentAppId: "status",
    },
  },
};
