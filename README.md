# n8n-nodes-reseeko

Community nodes for [n8n](https://n8n.io) that put a [Reseeko](https://reseeko.com) verification gate into your workflows: ask Reseeko to check that a payment, refund or email really happened, read the verdict, and start workflows when verifications complete or are corrected.

Reseeko is a second, independent look at what an automation says it did. A step that reports "refund sent" is only treated as done when the Reseeko gate says `verified`. Everything else (pending, contradicted, unverifiable) means **not done**.

See it work: a two-minute film recorded on a clean n8n instance (n8n 2.49.8, this package at 0.2.0) on 12 December 2026 (install, credential, request, wait for the verdict, branch on `gate.state`, the node as a tool for an AI agent, the Trigger), with captions and a transcript: https://reseeko.com/videos#n8n.

## Nodes

### Reseeko

| Resource | Operation | What it does |
| --- | --- | --- |
| Verification | Request | `POST /api/v1/claims`. Submits one claim: payment received, refund sent or email sent, with the exact amount/currency or recipient/subject your previous step produced. Returns `verification_id`, `status`, `detail_url`, `http_status` (201 new, 202 stored but paused or over limit, 200 replay of an identical earlier claim) and `replayed`. Acceptance is not verification: this response has no gate. |
| Verification | Get | `GET /api/v1/claims/{id}`. Returns the current detail including `gate`. Only `gate.state == "verified"` authorises treating the action as done. |
| Verification | Wait for Verdict | Polls the detail until `gate.state` leaves `pending` or the wait budget (default 120 s, max 600 s) is spent. Reads are at least five seconds apart and follow the API's `retry_after_seconds` and `Retry-After`. A spent budget is **not** an error: the last detail is returned with `gate.state` still `pending`, plus `waited_seconds` and `polls`, so an IF node can branch on it. |
| Verification | Search | `GET /api/v1/claims` by exact verification ID or by literal, case-insensitive words in the title, optionally narrowed with Filters → Status. Pages through the cursor when Return All is on. |
| Event | Get Many | `GET /api/v1/events`. Resolved verification events, newest first; the same seven fields the trigger delivers. Filters → Problems Only keeps contradicted outcomes. |
| Connection | Get Many | `GET /api/v1/connections`. The connected accounts (Stripe, Gmail) that can check actions. |
| Workspace | Get | `GET /api/v1/me`. The authenticated workspace identity. |

The node is marked `usableAsTool`, so an n8n AI Agent can call it as a tool.

A `409 Conflict` (the same idempotency key with different details) is raised as an error with the API's own explanation: change the step's title or fields, or recreate the step. The original claim is kept. Enable *Continue (using error output)* on the node if you want to route conflicts instead.

### Reseeko Trigger

Starts the workflow for each `verification.completed` or `verification.corrected` event. On activation the node subscribes with `POST /api/v1/hooks` using the workflow's public webhook URL and stores the one-time HMAC secret in the workflow's static data; on deactivation it unsubscribes.

Every delivery is checked before it reaches the workflow: HMAC-SHA256 over `timestamp.rawBody` under the stored secret version, a timestamp within five minutes, and an `X-Reseeko-Event-Id` header that matches the body. Failed checks are answered with `401` and dropped; Reseeko retries on its own schedule.

Requirements and limits:

- Reseeko only delivers to **public HTTPS URLs on port 443**. Set `WEBHOOK_URL` on your n8n instance accordingly; `http://localhost` will be refused at activation.
- The API has no subscription listing. The node treats its stored subscription for the current webhook URL as the record. If the static data is lost while the subscription still exists server-side, activation fails with `409`; delete the earlier subscription (`DELETE /api/v1/hooks/{id}`) and activate again.
- A subscription expires after one year; deactivate and reactivate the workflow to renew it.
- Outcomes can be *All* or *Problems only* (contradicted outcomes; a later correction to verified is not included).

## Credentials

**Reseeko API**: one field, the API key that starts with `rsko_`, created in Reseeko under Settings → API & Zapier. The credential sends `Authorization: Bearer …` and `Reseeko-Schema: 1` and is tested against `GET /api/v1/me`.

Only responses that echo `Reseeko-Schema: 1` are accepted; anything else is reported as a schema mismatch rather than read as data.

## Installation

Community nodes: in n8n go to Settings → Community Nodes → Install and enter `n8n-nodes-reseeko`. Self-hosted instances can also install with `npm install n8n-nodes-reseeko` in the n8n user folder. See the [n8n documentation](https://docs.n8n.io/integrations/community-nodes/installation/) for details and for enabling community nodes as AI tools (`N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE=true`).

## Example: gate a refund

1. Your Stripe (or any) step issues the refund and outputs `amount`, `currency`, `id`.
2. **Reseeko → Verification → Request**: *Refund Sent*, title "Refund {{ $json.amount / 100 }} to {{ $json.customer }}", amount `{{ $json.amount }}`, currency `{{ $json.currency }}`, and under Additional Fields the Stripe object ID `{{ $json.id }}`.
3. **Reseeko → Verification → Wait for Verdict** with `{{ $json.verification_id }}`.
4. **IF** `{{ $json.gate.state === "verified" }}` → notify the customer. Otherwise → alert a human. Pending after the budget is a "not yet", not a success.

## Development

```bash
npm install
npm run lint     # ESLint with n8n's node and credential rules (eslint-plugin-n8n-nodes-base)
npm run build    # tsc, then the icons are copied → dist/
npm test         # node --test on the built output
npm run scan     # @n8n/scan-community-package: the check n8n runs on every published version
npm run gate     # all four, in that order; CI runs the same
```

Zero runtime dependencies: only `n8n-workflow` as a peer dependency and Node's `crypto`. All data flows through node parameters and credentials; the package reads no environment variables and no files.

## Verify a verdict record without Reseeko

Every resolved verification can be published as a **verdict record**: a small JSON document signed with Ed25519. You do not have to trust Reseeko, or this package, to check one. The record page at `https://reseeko.com/v/<record-id>` returns the signed envelope as JSON when asked for it, and `examples/verify-record.cjs` is the same offline checker that page serves.

```bash
mkdir check && cp examples/verify-record.cjs check/ && cd check
curl -sS -H 'Accept: application/json' -o record.json https://reseeko.com/v/<record-id>
curl -sS -o keys.json https://reseeko.com/v/keys.json
npm i canonicalize@2.1.0 tweetnacl@1.0.3
node verify-record.cjs record.json keys.json
# signature=valid window=inside key=active   → exit 0
```

The checker is copied into a scratch directory so the two helper libraries are installed there, not into this package. `record.json` carries the record and its detached signature; `canonical_url` inside it serves the exact signed bytes (RFC 8785) if you want to hash them yourself.

The checker prints three facts and exits non-zero if any fails: the signature verifies against the key named in the record, the signed `observed_at` falls inside that key's validity window, and the key has not been revoked. Key states (active, retired, revoked) come from the keys document, which may be cached for up to five minutes. A record attests a verdict at an observed time, not an amount.

## Security

- Vulnerability reports: see [SECURITY.md](SECURITY.md). Reports are acknowledged within two business days.
- What Reseeko holds, how provider access and keys are protected, and what is **not** claimed (no SOC 2 or ISO 27001 audit at this stage): <https://reseeko.com/security>.
- Releases are published from GitHub Actions with an npm provenance attestation; `npm view n8n-nodes-reseeko dist.attestations` shows it. A release is a pushed version tag; the workflow runs the gate first, and `npm publish` refuses to run anywhere else.

## License

MIT
