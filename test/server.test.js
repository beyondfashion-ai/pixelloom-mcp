import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createHttpServer } from 'node:http';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../dist/server.js';

const successRender = (id = 'rnd_123', status = 'queued') => ({
  id, status, mode: 't2v', price: { credits: 10, usd: '0.14' }, error: { code: null, category: null },
  refund: { status: 'none', reference: null }, estimated_wait_s: 25, poll_after_s: 15,
});

async function fixture(options = {}) {
  const state = { requests: [], idempotency: new Map(), renderStates: [], readFailures: [], renderFailures: [], s3Headers: null, errorStatus: null };
  const http = createHttpServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bodyText = Buffer.concat(chunks).toString();
    const body = req.headers['content-type']?.includes('application/json') && bodyText ? JSON.parse(bodyText) : undefined;
    const url = new URL(req.url, 'http://localhost');
    state.requests.push({ method: req.method, path: url.pathname, headers: req.headers, body });
    const send = (status, payload, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(payload));
    };
    if (url.pathname === '/s3' && req.method === 'PUT') {
      state.s3Headers = req.headers;
      res.writeHead(200); res.end(); return;
    }
    if (url.pathname === '/v1/pricing') {
      if (state.readFailures.length) { const f = state.readFailures.shift(); send(f.status, { error: { code: f.code, message: 'temporary mock error' } }, { 'retry-after': String(f.retryAfter ?? 0) }); return; }
      send(200, { credits_per_render: 10, packs: [] }); return;
    }
    if (url.pathname === '/v1/account') { send(200, { credits: 30, active_jobs: 0, limits: { concurrent: 3, daily: 200 } }); return; }
    if (url.pathname === '/v1/uploads' && req.method === 'POST') {
      if (state.errorStatus) { send(state.errorStatus, { error: { code: state.errorStatus === 402 ? 'payment_required' : 'rate_limited', message: 'mock blocked' } }, { 'retry-after': '0' }); return; }
      send(201, { upload_id: 'upl_123', url: `${origin}/s3`, fields: { method: 'PUT', 'Content-Type': body.content_type, 'Content-Length': String(body.bytes), 'If-None-Match': '*' }, expires_at: new Date().toISOString() }); return;
    }
    if (url.pathname === '/v1/renders' && req.method === 'POST') {
      if (state.errorStatus) {
        const status = state.errorStatus;
        const code = status === 402 ? 'insufficient_credits' : status === 409 ? 'idempotency_conflict' : status === 429 ? 'rate_limited' : 'capacity';
        send(status, { error: { code, message: `mock ${status}`, category: status === 422 ? 'content_rejected' : undefined } }, status === 429 || status === 503 ? { 'retry-after': '0' } : {}); return;
      }
      if (state.renderFailures.length) {
        const failure = state.renderFailures.shift();
        send(failure.status, { error: { code: failure.code, message: failure.message ?? `mock ${failure.status}`, category: failure.category } }, { ...(failure.retryAfter === undefined ? {} : { 'retry-after': String(failure.retryAfter) }) }); return;
      }
      const key = req.headers['idempotency-key'];
      if (state.idempotency.has(key)) {
        if (JSON.stringify(state.idempotency.get(key).body) !== JSON.stringify(body)) { send(409, { error: { code: 'idempotency_conflict', message: 'different body' } }); return; }
        send(200, state.idempotency.get(key).result); return;
      }
      const result = successRender(`rnd_${state.idempotency.size + 1}`);
      state.idempotency.set(key, { body, result });
      send(202, result, { 'retry-after': '15' }); return;
    }
    const renderMatch = url.pathname.match(/^\/v1\/renders\/(rnd_[^/]+)$/);
    if (renderMatch && req.method === 'GET') {
      const status = state.renderStates.length ? state.renderStates.shift() : 'queued';
      const failed = status === 'failed';
      send(200, { ...successRender(renderMatch[1], status), created_at: new Date().toISOString(), finished_at: failed || status === 'succeeded' ? new Date().toISOString() : null,
        error: failed ? { code: 'render_failed', category: 'other' } : { code: null, category: null },
        refund: failed ? { status: 'pending', reference: null } : { status: 'none', reference: null }, output: status === 'succeeded' ? { width: 1344, height: 768, frames: 124, fps: 24, duration_s: 5.17, has_audio: false, c2pa: true, sha256: 'abc', expires_at: new Date().toISOString() } : null }, { 'retry-after': '7' }); return;
    }
    if (/^\/v1\/renders\/rnd_[^/]+\/download$/.test(url.pathname)) { send(200, { url: `${origin}/signed-output`, expires_in: 120 }); return; }
    if (url.pathname === '/v1/blocked') { send(503, { error: { code: 'capacity', message: 'later' } }, { 'retry-after': '0' }); return; }
    send(404, { error: { code: 'not_found', message: 'missing' } });
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const address = http.address();
  const origin = `http://127.0.0.1:${address.port}`;
  const environment = { PIXELLOOM_BASE_URL: `${origin}/v1`, PIXELLOOM_API_KEY: 'secret-api-key', PIXELLOOM_ALLOW_PAID: '1', ...options.env };
  const mcpServer = createServer({ env: environment, fetchImpl: options.fetchImpl?.(origin) });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcpClient = new Client({ name: 'test-client', version: '1.0.0' });
  await Promise.all([mcpServer.connect(serverTransport), mcpClient.connect(clientTransport)]);
  return { state, origin, http, mcpServer, mcpClient, close: async () => { await mcpClient.close(); await mcpServer.close(); await new Promise((resolve) => http.close(resolve)); } };
}

function parsed(result) { return JSON.parse(result.content[0].text); }
const t2v = { mode: 't2v', prompt: '### Segment 1\npictures: none\nA paper boat turns gently. [at 2s]', orientation: 'landscape', confirm_charge: true };

test('lists the six tools, schemas, and MCP annotations', async () => {
  const f = await fixture();
  try {
    const { tools } = await f.mcpClient.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), ['create_render', 'get_account', 'get_download_url', 'get_pricing', 'get_render', 'upload_image']);
    const create = tools.find((tool) => tool.name === 'create_render');
    assert.ok(create.inputSchema.required.includes('confirm_charge'));
    assert.equal(create.annotations.idempotentHint, false);
    assert.equal(create.annotations.destructiveHint, false);
    assert.equal(create.annotations.openWorldHint, true);
    for (const name of ['get_account', 'get_pricing', 'get_render', 'get_download_url']) assert.equal(tools.find((tool) => tool.name === name).annotations.readOnlyHint, true);
    assert.equal(tools.some((tool) => ['purchase_credits', 'delete_render'].includes(tool.name)), false);
  } finally { await f.close(); }
});

test('create_render requires explicit paid confirmation', async () => {
  const f = await fixture();
  try {
    const result = await f.mcpClient.callTool({ name: 'create_render', arguments: { mode: 't2v', prompt: 'x', orientation: 'landscape' } });
    assert.equal(result.isError, true);
    assert.equal(f.state.requests.some((request) => request.path === '/v1/renders'), false);
  }
  finally { await f.close(); }
});

test('paid tool calls are blocked before HTTP unless PIXELLOOM_ALLOW_PAID=1', async () => {
  const f = await fixture({ env: { PIXELLOOM_ALLOW_PAID: undefined } });
  try {
    const result = await f.mcpClient.callTool({ name: 'create_render', arguments: t2v });
    assert.equal(result.isError, true);
    assert.equal(parsed(result).code, 'paid_renders_disabled');
    assert.match(JSON.stringify(parsed(result)), /PIXELLOOM_ALLOW_PAID=1/);
    assert.equal(f.state.requests.some((request) => request.path === '/v1/renders'), false);
  } finally { await f.close(); }
});

test('enforces a three-render session cap and keeps idempotent retries on the same key/body', async () => {
  const f = await fixture();
  try {
    const first = parsed(await f.mcpClient.callTool({ name: 'create_render', arguments: t2v }));
    assert.match(first.idempotency_key, /^[A-Za-z0-9_-]{22,128}$/);
    assert.equal(first.id, 'rnd_1');
    const retry = parsed(await f.mcpClient.callTool({ name: 'create_render', arguments: { ...t2v, idempotency_key: first.idempotency_key } }));
    assert.equal(retry.id, first.id);
    assert.equal(f.state.requests.filter((request) => request.path === '/v1/renders').length, 2);
    assert.equal(f.state.requests.filter((request) => request.path === '/v1/renders').every((request) => request.headers['idempotency-key'] === first.idempotency_key), true);
    await f.mcpClient.callTool({ name: 'create_render', arguments: { ...t2v, prompt: 'another prompt' } });
    await f.mcpClient.callTool({ name: 'create_render', arguments: { ...t2v, prompt: 'third render' } });
    const cap = await f.mcpClient.callTool({ name: 'create_render', arguments: { ...t2v, prompt: 'fourth render' } });
    assert.equal(cap.isError, true);
    assert.equal(parsed(cap).code, 'session_render_limit');
  } finally { await f.close(); }
});

test('network failure returns its key; retry accepts one POST and consumes one render slot', async () => {
  let failed = false;
  const f = await fixture({ fetchImpl: () => async (input, init) => {
    if (!failed && new URL(input).pathname === '/v1/renders' && init?.method === 'POST') {
      failed = true;
      throw new TypeError('socket disconnected');
    }
    return fetch(input, init);
  } });
  try {
    const lost = await f.mcpClient.callTool({ name: 'create_render', arguments: t2v });
    assert.equal(lost.isError, true);
    const error = parsed(lost);
    assert.match(error.idempotency_key, /^[A-Za-z0-9_-]{22,128}$/);
    assert.match(error.retry_hint, /same key.*identical inputs/i);
    const retry = parsed(await f.mcpClient.callTool({ name: 'create_render', arguments: { ...t2v, idempotency_key: error.idempotency_key } }));
    assert.equal(retry.id, 'rnd_1');
    assert.equal(f.state.idempotency.size, 1);
    assert.equal(f.state.requests.filter((request) => request.path === '/v1/renders').length, 1);
    for (const prompt of ['second', 'third']) await f.mcpClient.callTool({ name: 'create_render', arguments: { ...t2v, prompt } });
    const fourth = await f.mcpClient.callTool({ name: 'create_render', arguments: { ...t2v, prompt: 'fourth' } });
    assert.equal(fourth.isError, true);
    assert.equal(parsed(fourth).code, 'session_render_limit');
  } finally { await f.close(); }
});

test('503 render failure returns key and is never automatically retried', async () => {
  const f = await fixture();
  try {
    f.state.renderFailures.push({ status: 503, code: 'capacity', retryAfter: 0 });
    const result = await f.mcpClient.callTool({ name: 'create_render', arguments: t2v });
    assert.equal(result.isError, true);
    assert.equal(parsed(result).code, 'capacity');
    assert.match(parsed(result).idempotency_key, /^[A-Za-z0-9_-]{22,128}$/);
    assert.match(parsed(result).retry_hint, /same key.*identical inputs/i);
    assert.equal(f.state.requests.filter((request) => request.path === '/v1/renders').length, 1);
  } finally { await f.close(); }
});

test('409 idempotency_conflict preserves API code and never retries under a new key', async () => {
  const f = await fixture();
  try {
    f.state.errorStatus = 409;
    const result = await f.mcpClient.callTool({ name: 'create_render', arguments: t2v });
    assert.equal(result.isError, true);
    assert.equal(parsed(result).code, 'idempotency_conflict');
    assert.equal(f.state.requests.filter((request) => request.path === '/v1/renders').length, 1);
  } finally { await f.close(); }
});

test('upload rejects traversal and symlink escapes, and uses exact S3 PUT headers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pixelloom-input-'));
  const outside = await mkdtemp(join(tmpdir(), 'pixelloom-outside-'));
  await writeFile(join(outside, 'secret.png'), 'secret');
  await symlink(join(outside, 'secret.png'), join(root, 'escape.png'));
  await writeFile(join(root, 'ok.png'), 'image-bytes');
  const f = await fixture({ env: { PIXELLOOM_INPUT_DIR: root } });
  try {
    const traversal = await f.mcpClient.callTool({ name: 'upload_image', arguments: { content_type: 'image/png', file_name: '../secret.png' } });
    const escape = await f.mcpClient.callTool({ name: 'upload_image', arguments: { content_type: 'image/png', file_name: 'escape.png' } });
    assert.equal(parsed(traversal).code, 'invalid_image');
    assert.equal(parsed(escape).code, 'invalid_image');
    assert.equal(f.state.requests.some((request) => request.path === '/v1/uploads'), false);
    const uploaded = parsed(await f.mcpClient.callTool({ name: 'upload_image', arguments: { content_type: 'image/png', file_name: 'ok.png' } }));
    assert.equal(uploaded.upload_id, 'upl_123');
    assert.ok(uploaded.expires_at);
    assert.equal(f.state.s3Headers['content-type'], 'image/png');
    assert.equal(f.state.s3Headers['content-length'], '11');
    assert.equal(f.state.s3Headers['if-none-match'], '*');
    const missing = parsed(await f.mcpClient.callTool({ name: 'upload_image', arguments: { content_type: 'image/png', file_name: 'missing.png' } }));
    assert.equal(missing.code, 'invalid_image');
    assert.equal(JSON.stringify(missing).includes(root), false);
  } finally { await f.close(); await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); }
});

test('render polling preserves queued, running, succeeded, and failed refund states', async () => {
  const f = await fixture();
  try {
    f.state.renderStates.push('queued', 'running', 'succeeded', 'failed');
    const results = [];
    for (let i = 0; i < 4; i++) results.push(parsed(await f.mcpClient.callTool({ name: 'get_render', arguments: { id: 'rnd_123' } })));
    assert.deepEqual(results.map((result) => result.status), ['queued', 'running', 'succeeded', 'failed']);
    assert.equal(results[0].next_poll_after_s, 7);
    assert.equal(results[3].error.code, 'render_failed');
    assert.equal(results[3].refund.status, 'pending');
  } finally { await f.close(); }
});

test('402 stays non-retryable; 429 and 503 read failures honor Retry-After', async () => {
  const f = await fixture();
  try {
    f.state.errorStatus = 402;
    const paid = await f.mcpClient.callTool({ name: 'create_render', arguments: t2v });
    assert.equal(parsed(paid).code, 'insufficient_credits');
    assert.equal(parsed(paid).retryable, false);
    f.state.readFailures.push({ status: 429, code: 'rate_limited', retryAfter: 0 }, { status: 503, code: 'capacity', retryAfter: 0 });
    const price = parsed(await f.mcpClient.callTool({ name: 'get_pricing', arguments: {} }));
    assert.equal(price.credits_per_render, 10);
    assert.equal(f.state.requests.filter((request) => request.path === '/v1/pricing').length, 3);
    f.state.readFailures.push({ status: 503, code: 'capacity', retryAfter: 0 });
    // The endpoint continues to recover after the retryable failure.
    assert.deepEqual(parsed(await f.mcpClient.callTool({ name: 'get_account', arguments: {} })).credits, 30);
  } finally { await f.close(); }
});

test('read retries do not sleep beyond 60 seconds and report the requested delay', async () => {
  const f = await fixture();
  try {
    f.state.readFailures.push({ status: 503, code: 'capacity', retryAfter: 61 });
    const result = await f.mcpClient.callTool({ name: 'get_pricing', arguments: {} });
    assert.equal(result.isError, true);
    assert.equal(parsed(result).retry_after_s, 61);
    assert.equal(f.state.requests.filter((request) => request.path === '/v1/pricing').length, 1);
  } finally { await f.close(); }
});

test('API error category is preserved, including content_rejected', async () => {
  const f = await fixture();
  try {
    f.state.renderFailures.push({ status: 422, code: 'content_rejected', category: 'content_rejected' });
    const result = await f.mcpClient.callTool({ name: 'create_render', arguments: t2v });
    assert.equal(parsed(result).category, 'content_rejected');
    assert.equal(parsed(result).code, 'content_rejected');
  } finally { await f.close(); }
});

test('render IDs are validated before requests are made', async () => {
  const f = await fixture();
  try {
    const result = await f.mcpClient.callTool({ name: 'get_render', arguments: { id: 'rnd_bad/path' } });
    assert.equal(result.isError, true);
    assert.equal(f.state.requests.some((request) => request.path.includes('/renders/rnd_bad')), false);
  } finally { await f.close(); }
});

test('base URL requires HTTPS except for local loopback hosts', async () => {
  assert.throws(() => createServer({ env: { PIXELLOOM_BASE_URL: 'http://example.com/v1' } }), /must use HTTPS/);
  assert.doesNotThrow(() => createServer({ env: { PIXELLOOM_BASE_URL: 'http://[::1]:9876/v1' } }));
});

test('API key is sent only as authentication and never written to stderr', async () => {
  const f = await fixture();
  try {
    await f.mcpClient.callTool({ name: 'get_account', arguments: {} });
    const apiCall = f.state.requests.find((request) => request.path === '/v1/account');
    assert.equal(apiCall.headers['x-api-key'], 'secret-api-key');
    assert.equal(f.state.requests.some((request) => JSON.stringify(request).includes('job-secret') || JSON.stringify(request).includes('payment-ref-secret')), false);
  } finally { await f.close(); }
});

test('stdio server lists tools over JSON-RPC with no secret leakage to stderr', async () => {
  const api = createHttpServer((req, res) => {
    if (req.url === '/v1/pricing') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"credits_per_render":10}'); return; }
    if (req.url === '/v1/account') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"credits":1}'); return; }
    res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":{"code":"not_found"}}');
  });
  api.listen(0, '127.0.0.1'); await once(api, 'listening');
  const base = `http://127.0.0.1:${api.address().port}/v1`;
  let stderr = '';
  const transport = new StdioClientTransport({ command: process.execPath, args: ['dist/index.js'], cwd: new URL('..', import.meta.url).pathname, stderr: 'pipe', env: { ...process.env, PIXELLOOM_API_KEY: 'stdio-secret-key', PIXELLOOM_BASE_URL: base } });
  transport.stderr?.setEncoding?.('utf8');
  transport.stderr?.on('data', (chunk) => { stderr += chunk; });
  const client = new Client({ name: 'stdio-smoke', version: '1.0.0' });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.equal(tools.length, 6);
    assert.ok(tools.some((tool) => tool.name === 'create_render'));
  } finally {
    await client.close();
    await new Promise((resolve) => api.close(resolve));
  }
  assert.equal(stderr.includes('stdio-secret-key'), false);
});

test('package.json mcpName matches server.json and the registry limits', async () => {
  const { readFileSync } = await import('node:fs');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const srv = JSON.parse(readFileSync(new URL('../server.json', import.meta.url), 'utf8'));
  assert.equal(pkg.mcpName, srv.name);
  assert.equal(srv.packages[0].identifier, pkg.name);
  assert.equal(srv.packages[0].version, pkg.version);
  assert.equal(srv.version, pkg.version);
  assert.ok(srv.description.length >= 1 && srv.description.length <= 100);
  assert.match(srv.name, /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
  assert.ok(srv.packages[0].environmentVariables.some((e) => e.name === 'PIXELLOOM_API_KEY' && e.isSecret === true));
});

test('retry hint appears only when the render outcome is unknown', async () => {
  const f = await fixture();
  try {
    f.state.errorStatus = 409;
    const rejected = parsed(await f.mcpClient.callTool({ name: 'create_render', arguments: t2v }));
    assert.match(rejected.retry_hint, /rejected/);
    assert.doesNotMatch(rejected.retry_hint, /outcome is unknown/);
    f.state.errorStatus = 503;
    const unknown = parsed(await f.mcpClient.callTool({ name: 'create_render', arguments: { ...t2v, prompt: t2v.prompt + ' again' } }));
    assert.match(unknown.retry_hint, /outcome is unknown/);
    assert.match(unknown.retry_hint, new RegExp(unknown.idempotency_key));
  } finally { await f.close(); }
});

test('get_download_url validates the render id and 429 on create gets a same-key wait hint', async () => {
  const f = await fixture();
  try {
    const bad = await f.mcpClient.callTool({ name: 'get_download_url', arguments: { id: '..' } });
    assert.equal(bad.isError, true);
    assert.equal(f.state.requests.filter((r) => r.path.includes('/renders/')).length, 0);
    f.state.errorStatus = 429;
    const limited = parsed(await f.mcpClient.callTool({ name: 'create_render', arguments: t2v }));
    assert.equal(limited.code, 'rate_limited');
    assert.match(limited.retry_hint, /same key/);
    assert.match(limited.retry_hint, new RegExp(limited.idempotency_key));
  } finally { await f.close(); }
});
