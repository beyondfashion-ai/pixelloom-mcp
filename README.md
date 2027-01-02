# Pixelloom MCP Server

A local-only Model Context Protocol server that connects MCP clients to Pixelloom over stdio. It uses the official MCP TypeScript SDK and talks to the Pixelloom API from the user's machine.

> **Limited preview open.** Direct API renders are open (1 active render, 3 per UTC day). Credit purchases are temporarily paused — join the waitlist and sign in with the same email for 30 free trial credits (3 renders): https://pixelloom.dev/waitlist?source=mcp

## Product limits

- Renders are silent MP4 clips, about 5.17 seconds long (124 frames at 24 fps).
- Landscape output is 1344×768; portrait output is 768×1344.
- This server cannot send the `likeness_consent` confirmation, so input images that show a photoreal person are rejected here. Use the direct API for those. Drawings, illustrations, objects and places work normally.
- Credit checkout is PayPal-only. This server never buys credits.
- One render costs 10 credits according to the published API pricing. Check `get_pricing` for current pricing before creating a render.
- Uploads require available render credits (at least 10) or a completed credit purchase.

## Install and run

Requires Node.js 20 or later. Install the package from npm when it is published, or run the built entry point from a local checkout:

```sh
npm install
npm run build
PIXELLOOM_API_KEY='your-api-key' node dist/index.js
```

Configure the MCP client to launch `pixelloom-mcp` (or `node /path/to/dist/index.js`) as a stdio server. Set `PIXELLOOM_API_KEY` in that process environment. The canonical API base is `https://pixelloom.dev/v1`; `PIXELLOOM_BASE_URL` can point to a compatible test server. The server sends `X-API-Key` and an identifying User-Agent.

For file-based image upload, set `PIXELLOOM_INPUT_DIR` and pass only a relative `file_name` within that directory. The server rejects absolute paths, `..`, symlinks that resolve outside the directory, non-files, unsupported formats, and images larger than 20 MiB. Alternatively pass base64 image data. URL fetching is not supported.

Paid renders are off by default. `create_render` deducts 10 credits from the account that owns your API key, so it refuses to run until you set `PIXELLOOM_ALLOW_PAID=1` in the MCP server environment and restart the server. When it is off, the tool returns an error that tells the agent how to ask you to enable it. Account, pricing, upload, status and download tools work either way. `PIXELLOOM_MAX_RENDERS_PER_SESSION` limits unique render requests per server process and defaults to 3. Every call to `create_render` must include `confirm_charge: true`. The tool returns promptly with the job ID, status, polling interval, and generated idempotency key; it never waits for completion. On an uncertain submission, retry with that same key and identical request inputs. A 409 idempotency conflict is surfaced without retrying under a new key. A failed render is never automatically recreated, and payment errors never trigger a purchase.

## Prompt guidance

Prompts are passed through as supplied and must be at most 1,500 characters. Pixelloom accepts one image for `i2v` (`first_frame`) and two for `flf2v` (`first_frame`, `last_frame`); image references in prose do not upload images. Use English and one `### Segment 1` with a `pictures:` line. For `t2v`, write `pictures: none`; for `i2v`, describe `<Picture 1>` as the first frame; for `flf2v`, identify `<Picture 1>` as the first and `<Picture 2>` as the last frame and describe continuous action between them. Time cues use `[at Xs]` within 0–5.17 seconds. This tool cannot send the `likeness_consent` confirmation, so input images that show a photoreal person are rejected here. Use the direct API for those.

## Tools

`get_account`, `get_pricing`, `upload_image`, `create_render`, `get_render`, and `get_download_url`. Status and download calls are separate; use `poll_after_s` or `Retry-After` (15 seconds by default) for polling. Download URLs are short-lived (120 seconds) and are issued only after success.

The server does not provide batch rendering, credit purchases, or deletion. It never logs API keys, job tokens, or payment references. Stdio carries MCP JSON-RPC; diagnostics, if added, belong on stderr.

## Development

```sh
npm install
npm run build
npm test
npm run lint
```

Tests use only local mock HTTP servers and an MCP stdio smoke test. They do not call the live Pixelloom API or create a real render.
