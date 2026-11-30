// The MCP server, driven twice: directly through the pure handler (fast, no IO) and once through the
// real binary over a pipe, so the stdio transport is covered too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createMcpHandler } from '../src/mcp.mjs';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const call = (handle, id, method, params) => handle({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
const callTool = (handle, id, name, args) => call(handle, id, 'tools/call', { name, arguments: args ?? {} });

test('initialize returns the MCP handshake shape', async () => {
  const handle = createMcpHandler();
  const res = await call(handle, 1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'probe', version: '1' } });
  assert.equal(res.jsonrpc, '2.0');
  assert.equal(res.id, 1);
  assert.equal(typeof res.result.protocolVersion, 'string');
  assert.deepEqual(res.result.capabilities, { tools: {} });
  assert.equal(res.result.serverInfo.name, 'codwen-standard');
  assert.equal(typeof res.result.serverInfo.version, 'string');
  assert.equal(res.error, undefined);
});

test('notifications/initialized produces no response', async () => {
  const handle = createMcpHandler();
  assert.equal(await call(handle, undefined, 'notifications/initialized'), null);
});

test('tools/list exposes exactly six tools, each with a valid inputSchema', async () => {
  const handle = createMcpHandler();
  const res = await call(handle, 2, 'tools/list');
  const tools = res.result.tools;
  assert.equal(tools.length, 6);
  for (const tool of tools) {
    assert.equal(typeof tool.name, 'string', 'tool name is a string');
    assert.equal(typeof tool.description, 'string', `${tool.name} has a description`);
    assert.equal(typeof tool.inputSchema, 'object', `${tool.name} has an inputSchema object`);
    assert.equal(tool.inputSchema.type, 'object', `${tool.name} inputSchema is an object schema`);
    assert.equal(typeof tool.inputSchema.properties, 'object', `${tool.name} inputSchema has properties`);
  }
  assert.deepEqual(
    tools.map((t) => t.name).sort(),
    ['codwen_track', 'standard_check', 'standard_explain', 'standard_fix_tips', 'standard_list_facets', 'standard_perf'],
  );
});

test('standard_list_facets lists the catalog facets', async () => {
  const handle = createMcpHandler();
  const res = await callTool(handle, 3, 'standard_list_facets', {});
  assert.equal(res.result.isError, undefined);
  assert.equal(res.result.content[0].type, 'text');
  assert.match(res.result.content[0].text, /observability\.health/);
});

test('standard_explain fails softly on an unknown facet', async () => {
  const handle = createMcpHandler();
  const res = await callTool(handle, 4, 'standard_explain', { facet: 'nope.nope' });
  assert.equal(res.result.isError, true);
  assert.match(res.result.content[0].text, /unknown facet/);
  assert.equal(res.error, undefined, 'a tool error is a result, never a transport error');
});

test('standard_explain on a known facet renders its checks', async () => {
  const handle = createMcpHandler();
  const res = await callTool(handle, 5, 'standard_explain', { facet: 'observability.health' });
  assert.equal(res.result.isError, undefined);
  assert.match(res.result.content[0].text, /liveness-endpoint/);
});

test('an unknown method is -32601', async () => {
  const handle = createMcpHandler();
  const res = await call(handle, 6, 'does/not/exist');
  assert.equal(res.error.code, -32601);
  assert.equal(res.result, undefined);
});

test('invalid params on tools/call is -32602', async () => {
  const handle = createMcpHandler();
  const missing = await call(handle, 7, 'tools/call', { name: 'standard_explain', arguments: {} });
  assert.equal(missing.error.code, -32602);
  const wrongType = await callTool(handle, 8, 'standard_check', { deep: 'yes' });
  assert.equal(wrongType.error.code, -32602);
});

test('the real bin answers initialize and tools/list over a pipe', async () => {
  const child = spawn(process.execPath, ['bin/codwen.mjs', 'mcp'], { cwd: PKG_ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  const closed = new Promise((resolve) => child.on('close', resolve));
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
  child.stdin.end();
  const code = await closed;
  assert.equal(code, 0, `the server exited cleanly (stderr: ${err.trim()})`);
  const lines = out.split('\n').filter(Boolean);
  assert.equal(lines.length, 2, `one JSON object per line (got: ${out})`);
  const [init, list] = lines.map((l) => JSON.parse(l));
  assert.equal(init.result.serverInfo.name, 'codwen-standard');
  assert.equal(list.result.tools.length, 6);
});

test('standard_perf returns the hook facts and the gate table', async () => {
  const handle = createMcpHandler({ root: process.cwd() });
  const res = await callTool(handle, 11, 'standard_perf', {});
  assert.equal(res.result.isError ?? false, false, `unexpected error: ${res.result.content?.[0]?.text}`);
  assert.match(res.result.content[0].text, /hooks: staged=/);
});
