import { CAPABILITIES_CONFIG } from "../../config/capabilities.config.ts";
import { collectGcpStatus, isGcpCollectorConfigured } from "../collectors/gcp.ts";
import { collectGitHubRunners } from "../collectors/github-runners.ts";
import { runPublicHttpProbes } from "../collectors/http-probes.ts";
import {
  buildBaselineTencentSnapshot,
  collectTencentBilling,
} from "../collectors/tencent-billing.ts";
import type { IncidentTransition } from "../types.ts";
import type {
  BillingCollectorProvider,
  CapabilitiesConfig,
  CollectorRunContext,
  ProbeCollectorProvider,
  ProviderRegistry,
} from "./providers.ts";

export function createDefaultProviderRegistry(
  capabilities: CapabilitiesConfig = CAPABILITIES_CONFIG,
): ProviderRegistry {
  const httpProbes: ProbeCollectorProvider = {
    id: "http-probes",
    dataSourceKey: "publicProbes",
    isEnabled: (caps) => caps.collectors.httpProbes,
    isConfigured: () => true,
    collect: async (env, nowIso) => {
      const res = await runPublicHttpProbes(env, nowIso, {
        skipDnsCheck: !capabilities.collectors.dnsDriftDoh,
      });
      return {
        configured: true,
        results: res.results,
        transitions: res.transitions,
      };
    },
  };

  const gcpCollector: ProbeCollectorProvider = {
    id: "gcp-resources",
    dataSourceKey: "gcpCollector",
    isEnabled: (caps) => caps.collectors.gcpResources.enabled,
    isConfigured: (env) => isGcpCollectorConfigured(env),
    collect: async (env, nowIso, ctx: CollectorRunContext) => {
      const res = await collectGcpStatus(env, nowIso, {
        includeBilling: ctx.includeBilling && capabilities.billing.enabled && capabilities.billing.gcp.enabled,
        includeBackups: ctx.includeBackups,
      });
      return {
        configured: res.configured,
        transitions: res.transitions,
      };
    },
  };

  const githubRunners: ProbeCollectorProvider = {
    id: "github-runners",
    dataSourceKey: "githubRunners",
    isEnabled: (caps) => caps.collectors.githubRunners.enabled,
    isConfigured: (env) => Boolean(env.GITHUB_RUNNERS_TOKEN?.trim()),
    collect: async (env, nowIso, ctx: CollectorRunContext) => {
      const res = await collectGitHubRunners(env, nowIso, ctx.forceRefresh);
      return {
        configured: res.configured,
        transitions: res.transitions as IncidentTransition[],
      };
    },
  };

  const tencentBilling: BillingCollectorProvider<Awaited<ReturnType<typeof collectTencentBilling>>> = {
    id: "tencent-billing",
    storageProviderKey: "tencent_cloud",
    dataSourceKey: "tencentBilling",
    isEnabled: (caps) => caps.billing.enabled && caps.billing.tencentCloud.enabled,
    isConfigured: (env, edgeCaps) =>
      Boolean(
        (env.TENCENTCLOUD_BILLING_SECRET_ID?.trim() && env.TENCENTCLOUD_BILLING_SECRET_KEY?.trim()) ||
          edgeCaps?.tencentBillingConfigured,
      ),
    collect: (env, nowIso) => collectTencentBilling(env, nowIso),
    buildBaseline: (env, nowIso) => buildBaselineTencentSnapshot(env, nowIso),
  };

  return {
    capabilities,
    httpProbes,
    gcpCollector,
    githubRunners,
    tencentBilling,
  };
}
