import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const hostRequire = createRequire(import.meta.url);
const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const requests = [];
let sessionDeleted;
const deleted = new Promise(resolve => { sessionDeleted = resolve; });
let newPort;

const server = createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length === 0 ? undefined : JSON.parse(Buffer.concat(chunks));
    if (request.method === 'DELETE') {
      sessionDeleted();
      response.writeHead(204).end();
      return;
    }
    if (body.method === 'initialize') {
      response.setHeader('Mcp-Session-Id', 'switched-editor');
      response.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: {
        protocolVersion: '2025-06-18', capabilities: { tools: {} },
      } }));
      return;
    }
    if (body.method === 'notifications/initialized') {
      response.writeHead(202).end();
      return;
    }
    if (body.method === 'tools/list') {
      response.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: {
        tools: [{ name: 'list_toolsets' }, { name: 'describe_toolset' }, { name: 'call_tool' }],
      } }));
      return;
    }
    response.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [] } }));
  } catch (error) {
    response.writeHead(400).end(String(error));
  }
});
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
newPort = server.address().port;

const projectA = 'D:\\Projects\\A.uproject';
const projectB = 'D:\\Projects\\B.uproject';
const oldPort = newPort + 1;
const editorA = { path: projectA, pid: 1, name: 'A', ports: [oldPort] };
const editorB = { path: projectB, pid: 99, name: 'B', ports: [newPort] };

// The installer script would call Windows PowerShell and launch an editor. Stub
// only that process boundary so the binding state machine runs for real.
const childProcess = hostRequire('node:child_process');
childProcess.execFile = (_exe, _args, options, callback) => {
  const request = JSON.parse(options.env.DSH_UNREAL_REQUEST);
  requests.push(request);
  setImmediate(() => {
    let result;
    if (request.action === 'discover') {
      result = { ok: true, projects: [editorA, editorB], engines: [{ id: 'UE_5.9', name: 'Unreal Engine 5.9' }] };
    } else if (request.action === 'prepare') {
      const project = request.path === projectB ? editorB : editorA;
      result = { ok: true, status: 'ready', project, port: project.ports[0] };
    } else if (request.action === 'verify') {
      result = { ok: true, status: 'ready', project: request.path === projectB ? editorB : editorA, port: request.port };
    } else {
      result = { ok: false, status: 'windows_error', error: 'Unexpected launcher request.' };
    }
    callback(null, { stdout: JSON.stringify(result), stderr: '' });
  });
};

const { UnrealProjects } = await import(pathToFileURL(join(repo, 'index.js')).href);
const agent = { id: 'session-1', session: { id: 'session-1' }, status: 'running' };
const ctx = {
  logger: { warn() {} },
  agents: { get: id => id === agent.id ? agent : undefined, list: () => [agent] },
  agentPresets: { presetForSession: () => 'unreal' },
  workingDirectory: { get: () => 'C:\\Projects' },
  tools: { get: () => undefined },
};
const projects = Object.create(UnrealProjects.prototype);
Object.assign(projects, {
  ctx,
  state: new WeakMap(),
  watchers: new Set(),
  editorQueues: new Map(),
  preparing: false,
  browsing: false,
  lifetime: new AbortController(),
});

let oldClosed = false;
let resolveOldClosed;
const oldClosedPromise = new Promise(resolve => { resolveOldClosed = resolve; });
const oldClient = {
  capabilities: {},
  hasTool: () => true,
  async close() { oldClosed = true; resolveOldClosed(); },
};
const state = projects.sessionState(agent);
state.binding = { path: projectA, pid: 1, name: 'A', port: oldPort };
state.client = oldClient;
state.checkedAt = Date.now();
let changes = 0;
projects.watch(() => { changes++; });

try {
  // The toolbar path keeps its original idle guard.
  const toolbar = await projects.perform(agent, { action: 'open', path: projectB }, AbortSignal.timeout(2000));
  assert.equal(toolbar.ok, false);
  assert.match(toolbar.error, /Wait for this conversation to finish/);
  assert.equal(requests.length, 0);
  assert.equal(state.binding.path, projectA);

  // Agent tools accept only their documented fields and actions.
  for (const input of [
    { action: 'browse', mode: 'directory' },
    { action: 'create', directory: 'C:\\Projects', name: 'NewProject' },
    { action: 'connect', path: projectB },
    { action: 'open', path: projectB, sessionId: 'session-1' },
  ]) {
    const invalid = await projects.toolAction(agent, input, AbortSignal.timeout(2000));
    assert.equal(invalid.ok, false, JSON.stringify(input));
  }
  assert.equal(state.binding.path, projectA);

  const discovered = await projects.toolAction(agent, { action: 'discover' }, AbortSignal.timeout(2000));
  assert.equal(discovered.ok, true);
  assert.deepEqual(discovered.projects, [editorA, editorB]);
  assert.equal(discovered.binding.path, projectA);

  // The agent may replace a live binding while its own turn is running.
  const switched = await projects.toolAction(agent, { action: 'connect', path: projectB, pid: 99 }, AbortSignal.timeout(8000));
  assert.equal(switched.ok, true);
  assert.equal(switched.pending, null);
  assert.equal(switched.binding.path, projectB);
  assert.equal(switched.binding.pid, 99);
  assert.equal(switched.binding.port, newPort);
  assert.equal(state.binding.path, projectB);
  assert.equal(projects.visible(agent), true);
  assert.ok(requests.some(request => request.action === 'prepare' && request.path === projectB && request.pid === 99));
  await Promise.race([oldClosedPromise, new Promise((_, reject) => setTimeout(() => reject(new Error('The old MCP session was not closed.')), 2000))]);
  assert.equal(oldClosed, true);
  assert.ok(changes >= 2, 'tool visibility listeners are notified for both binding changes');

  const removed = await projects.toolAction(agent, { action: 'disconnect' }, AbortSignal.timeout(4000));
  assert.equal(removed.ok, true);
  assert.equal(removed.binding, null);
  assert.equal(removed.pending, null);
  assert.equal(state.binding, null);
  assert.equal(projects.visible(agent), false);
  await Promise.race([deleted, new Promise((_, reject) => setTimeout(() => reject(new Error('The new MCP session was not closed.')), 2000))]);

  const opened = await projects.toolAction(agent, { action: 'open', path: projectB, endpointPath: '/custom' }, AbortSignal.timeout(8000));
  assert.equal(opened.ok, true);
  assert.equal(opened.binding.path, projectB);
  assert.equal(opened.binding.endpointPath, '/custom');
  await projects.toolAction(agent, { action: 'disconnect' }, AbortSignal.timeout(2000));
  console.log('DSH 0.4 Unreal binding fixture passed');
} finally {
  projects.lifetime.abort();
  await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
}
