# Security Policy

## Scope & Safety Boundaries

`opl-status` provides a public availability dashboard alongside an authenticated operations, FinOps billing, and encrypted alerting console.

1. **Zero Credential Persistence in Git**: Configuration files under `config/` and `wrangler.jsonc` store only declarative endpoint metadata, region layout, and non-secret identifiers. Runtime secrets are injected exclusively via Cloudflare Worker Secrets or Google Cloud Secret Manager and are never committed to version control.
2. **Public vs. Admin Payload Isolation**: Anonymous `/api/status` responses omit internal probes (`visibility: "private"`), host vitals, cloud billing snapshots, runtime environment diagnostics, and private multi-site topology data.
3. **Constant-Time Verification & Same-Origin Enforcement**: Bearer tokens, session HMAC signatures, and Zero-IdP admin passcodes use constant-time HMAC equality (`timingSafeEqualStrings`), and cookie-authenticated mutation routes enforce strict `Origin` checks (`verifySameOrigin`).
4. **End-to-End Encrypted Mobile Push**: Mobile push alerts are sealed using RFC 9180 HPKE (`X25519_HKDF_SHA256` + `AES-256-GCM`) against each device's X25519 public key prior to APNs transport, ensuring neither intermediate relays nor push gateways can read alert payloads in transit.
5. **Automated Zero-Disclosure Gate**: Run `npm run check:public` before committing; CI enforces zero private domains, LAN/origin IPv4 addresses, cloud account IDs, or private key blocks.

## Reporting a Vulnerability

Please report security issues privately via GitHub Security Advisories on `gaofeng21cn/opl-status` rather than opening public issues containing exploit details or live endpoint data.
