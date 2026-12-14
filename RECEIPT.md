# Implementation receipt

## Scope and outcome

Applied the independent review fixes to the Pixelloom MCP package. All work stayed under `clients/pixelloom-mcp/`. No commits, pushes, publishing, live API calls, or renders were performed.

## Changes made in this fix round

- Every `create_render` error after key generation returns the `idempotency_key`. The `retry_hint` depends on the outcome. Network errors and 5xx say the outcome is unknown and to retry with the same key and identical inputs. 429 says to wait `retry_after_s` and then retry with the same key. All other errors say the request was rejected and not to retry under a new key. Same-key retries use one in-memory session-cap slot and are never submitted automatically.
- Set `create_render` annotations to `idempotentHint: false`, `destructiveHint: false`, and `openWorldHint: true`.
- Preserve API error categories; cap read retry sleeps at 60 seconds and return longer `retry_after_s` values without sleeping.
- Return upload `expires_at`, validate render IDs in get_render and get_download_url, require HTTPS except local loopback HTTP, and normalize file-system errors without exposing local paths.
- Add repository metadata and future standalone-repository workflow notes; the manual publish workflow now runs tests on Node 22 and documents the manual registry steps requiring an organization Owner.
- Add regression coverage for network failure/retry and cap accounting, one-attempt 503 handling, categories, long Retry-After, upload expiry/path privacy, render ID validation, and base URL validation.
- Rebuilt package output under `dist/`.

## Verification output

`npm run build`:

```text
> @pixelloom/mcp-server@0.1.0 build
> tsc -p tsconfig.json
```

`npm test`:

```text
✔ lists the six tools, schemas, and MCP annotations (281.136371ms)
✔ create_render requires explicit paid confirmation (111.643677ms)
✔ paid tool calls are blocked before HTTP unless PIXELLOOM_ALLOW_PAID=1 (60.993484ms)
✔ enforces a three-render session cap and keeps idempotent retries on the same key/body (822.409845ms)
✔ network failure returns its key; retry accepts one POST and consumes one render slot (458.840792ms)
✔ 503 render failure returns key and is never automatically retried (148.478243ms)
✔ 409 idempotency_conflict preserves API code and never retries under a new key (108.13815ms)
✔ upload rejects traversal and symlink escapes, and uses exact S3 PUT headers (164.017008ms)
✔ render polling preserves queued, running, succeeded, and failed refund states (72.931169ms)
✔ 402 stays non-retryable; 429 and 503 read failures honor Retry-After (122.90674ms)
✔ read retries do not sleep beyond 60 seconds and report the requested delay (58.515312ms)
✔ API error category is preserved, including content_rejected (28.280756ms)
✔ render IDs are validated before requests are made (23.586763ms)
✔ base URL requires HTTPS except for local loopback hosts (6.718642ms)
✔ API key is sent only as authentication and never written to stderr (32.074929ms)
✔ stdio server lists tools over JSON-RPC with no secret leakage to stderr (1394.468343ms)
✔ package.json mcpName matches server.json and the registry limits (3.838521ms)
✔ retry hint appears only when the render outcome is unknown (40.874251ms)
✔ get_download_url validates the render id and 429 on create gets a same-key wait hint (25.209218ms)
ℹ tests 19
ℹ pass 19
ℹ fail 0
```

`npm run lint`:

```text
> @pixelloom/mcp-server@0.1.0 lint
> tsc --noEmit -p tsconfig.json
```

## Open risks and follow-up

- Real S3-compatible upload behavior has not been verified; the test uses a local mock.
- MCP Inspector and installation in a real MCP client have not been exercised.
- The in-memory session render cap resets when the client restarts the server process.
- `confirm_charge` is supplied by the agent and does not replace human approval.
- Ownership/availability of npm scope `@pixelloom` is unverified.
- Publishing in the Registry namespace requires an organization Owner; registry login and publish remain manual follow-up steps.
- No live Pixelloom API response, payment flow, or real render was exercised.
