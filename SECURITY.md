# Security

## Reporting a vulnerability

If you believe you have found a security issue in this package or in the Reseeko service, write to **support@reseeko.com** with the steps to reproduce it. Please do not open a public issue for security reports.

We acknowledge reports within two business days, keep you informed while we fix the issue, and will not pursue researchers who act in good faith, avoid accessing other customers' data and give us reasonable time to respond.

The service-wide statement of what Reseeko holds, how it is protected and what it does not claim is published at <https://reseeko.com/security>.

## What this package does and does not do

- **No runtime dependencies.** The only peer dependency is `n8n-workflow`, provided by the n8n host. Cryptography uses Node's built-in `crypto`.
- **No environment variables, no file system.** Every value flows through node parameters and the `Reseeko API` credential, as the n8n verification guidelines require.
- **One outbound host.** The node talks only to `https://reseeko.com` over HTTPS; the host is fixed in the code, not configurable.
- **Webhook deliveries are authenticated.** The trigger verifies an HMAC-SHA256 signature over `timestamp.rawBody` with the per-subscription secret returned once at activation, and rejects anything else with 401. The secret is kept in the workflow's static data, never logged.
- **Credentials are never echoed.** The credential test calls `GET /api/v1/me`, which returns the workspace identity and no credential values.

## Supported versions

Only the latest published version receives fixes. Releases are published from GitHub Actions with an npm provenance attestation, so you can check that a version on npm was built from this repository at a given commit.
