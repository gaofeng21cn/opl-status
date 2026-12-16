import type {
  EdgeCapabilitiesSnapshot,
  Env,
  GcpBillingSnapshot,
  IncidentTransition,
  ServiceCheckRecord,
  TencentBillingSnapshot,
} from "../types.ts";

/**
 * Declarative capability switches & protocol bindings.
 * Decouples optional cloud collectors, billing adapters, alert channels, OIDC claim mapping,
 * and UI extensions from the core status & failover engine.
 */
export interface PresetSharedSpaceSpec {
  readonly slug: string;
  readonly name: string;
  readonly description?: string;
  readonly visibilityMode?: "members_only" | "internal_members" | "all_authenticated";
  readonly viewerDomains?: readonly string[];
  readonly hideIpForViewers?: boolean;
  readonly ownerEmail?: string;
  readonly adminEmails?: readonly string[];
}

export interface CapabilitiesConfig {
  readonly collectors: {
    readonly httpProbes: boolean;
    readonly dnsDriftDoh: boolean;
    readonly hostTelemetryIngest: boolean;
    readonly gcpResources: {
      readonly enabled: boolean;
    };
    readonly githubRunners: {
      readonly enabled: boolean;
      readonly defaultRepos: readonly string[];
    };
  };
  readonly billing: {
    readonly enabled: boolean;
    readonly tencentCloud: {
      readonly enabled: boolean;
    };
    readonly gcp: {
      readonly enabled: boolean;
    };
  };
  readonly alertChannels: {
    readonly email: {
      readonly enabled: boolean;
    };
    readonly webhook: {
      readonly enabled: boolean;
    };
    readonly encryptedPush: {
      readonly enabled: boolean;
      readonly appName: string;
      readonly deviceDefaultName: string;
      readonly uriScheme: string;
      readonly bindLabel: string;
      readonly oidcDevicesPath: string;
    };
  };
  readonly auth: {
    readonly roleClaims: readonly string[];
    readonly adminRoleValue: string;
    readonly allowTokenLogin?: boolean;
    readonly allowMultiTenantLogin?: boolean;
    readonly internalEmailDomains?: readonly string[];
    readonly internalSegmentValues?: readonly string[];
    readonly allowTenantCreateSharedSpaces?: boolean;
  };
  readonly extensions: {
    readonly homeInfra: {
      readonly enabled: boolean;
      readonly presetSharedSpaces?: readonly PresetSharedSpaceSpec[];
      readonly retiredSharedSpaceSlugs?: readonly string[];
    };
    readonly autoCast?: {
      readonly enabled: boolean;
    };
    readonly suiteSwitcher: {
      readonly enabled: boolean;
      readonly rootDomain: string;
      readonly currentAppId: string;
    };
  };
}

export interface CollectorRunContext {
  readonly includeBilling: boolean;
  readonly includeBackups: boolean;
  readonly forceRefresh: boolean;
}

export interface CollectorExecutionResult {
  readonly configured: boolean;
  readonly results?: ServiceCheckRecord[];
  readonly transitions: IncidentTransition[];
}

/**
 * Pluggable health / infrastructure collector interface.
 * Implement this interface to add AWS, Azure, Cloudflare, Kubernetes, or custom collectors.
 */
export interface ProbeCollectorProvider {
  readonly id: string;
  readonly dataSourceKey: string;
  isEnabled(caps: CapabilitiesConfig): boolean;
  isConfigured(env: Env, edgeCaps?: EdgeCapabilitiesSnapshot | null): boolean;
  collect(env: Env, nowIso: string, ctx: CollectorRunContext): Promise<CollectorExecutionResult>;
}

/**
 * Pluggable cloud billing / quota collector interface.
 */
export interface BillingCollectorProvider<TSnapshot> {
  readonly id: string;
  readonly storageProviderKey: string;
  readonly dataSourceKey: string;
  isEnabled(caps: CapabilitiesConfig): boolean;
  isConfigured(env: Env, edgeCaps?: EdgeCapabilitiesSnapshot | null): boolean;
  collect(env: Env, nowIso: string): Promise<TSnapshot>;
  buildBaseline(env: Env, nowIso: string): TSnapshot;
}

export interface ProviderRegistry {
  readonly capabilities: CapabilitiesConfig;
  readonly httpProbes: ProbeCollectorProvider;
  readonly gcpCollector: ProbeCollectorProvider;
  readonly githubRunners: ProbeCollectorProvider;
  readonly tencentBilling: BillingCollectorProvider<TencentBillingSnapshot>;
}

export type MinimalBillingPair = {
  tencent?: TencentBillingSnapshot;
  gcp?: GcpBillingSnapshot;
};

/**
 * Extracts an admin role string or group membership from arbitrary OIDC ID Token / UserInfo JSON
 * according to `CapabilitiesConfig.auth.roleClaims` (supports string claims and string[] group claims).
 */
export function extractConfiguredOidcRole(
  claimsRecord: Record<string, unknown>,
  authConfig: CapabilitiesConfig["auth"],
): string | undefined {
  const targetAdmin = authConfig.adminRoleValue.trim().toLowerCase();
  for (const claimKey of authConfig.roleClaims) {
    const val = claimsRecord[claimKey];
    if (typeof val === "string" && val.trim()) {
      return val.trim();
    }
    if (Array.isArray(val)) {
      const normalized = val.filter((v): v is string => typeof v === "string").map((v) => v.trim());
      const matched = normalized.find((v) => v.toLowerCase() === targetAdmin);
      if (matched) return authConfig.adminRoleValue;
      if (normalized[0]) return normalized[0];
    }
  }
  return undefined;
}
