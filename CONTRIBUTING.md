# Contributing to OPL Status

Thank you for contributing to **OPL Status**! To keep the platform turnkey and portable across personal labs, startups, and multi-cloud teams, please follow these engineering conventions:

## Three-Axis Decoupling Boundary

1. **Configuration (`config/`)**: Brand copy, service endpoints (`config/endpoints.json`), deployment topology (`config/deploy.config.json`), capability toggles (`config/capabilities.config.ts`), and runtime environment readiness (`config/environment.config.ts`) belong strictly in `config/`. Never hardcode organization domains, billing IDs, or private hostnames inside `src/` or `web/`.
2. **Contracts (`src/contracts/`)**: New cloud probes or billing integrations must implement `ProbeCollectorProvider` or `BillingCollectorProvider` in `src/contracts/providers.ts` and register cleanly in `src/contracts/registry.ts`.
3. **Capabilities**: Optional integrations (cloud billing, GitHub Runners, APNs + HPKE encrypted push, private home-infra topology) must fail open cleanly when disabled or unconfigured.

## Verification Checklist Before Opening a PR

```bash
npm run check:public
npm run typecheck
npm test
```

All PRs must pass `scripts/public-release-check.mjs` with `0` violations, strict TypeScript (`tsc --noEmit`), bundle generation (`scripts/build-bundle.mjs`), and the Vitest suite.
