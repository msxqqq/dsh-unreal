import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const installDir = process.env.DSH_INSTALL_DIR;
if (!installDir) throw new Error('DSH_INSTALL_DIR is required for the compatibility fixture.');
const hostRequire = createRequire(join(installDir, 'package.json'));
const hostScope = dirname(installDir);
const repo = dirname(dirname(fileURLToPath(import.meta.url)));

// The composition must use only packages shipped by DSH 0.4.
const { parseEntryYaml } = await import(pathToFileURL(hostRequire.resolve('@deepseek-ai/cordis-plugin-include')).href);
const patches = parseEntryYaml(readFileSync(join(repo, 'cordis.patch.yml'), 'utf8'));
const preset = patches.flatMap(patch => patch.insert ?? []).find(row => row.id === 'preset-unreal');
assert.ok(preset, 'preset-unreal declaration is present');
const rows = [];
const visit = list => {
  for (const row of list) {
    rows.push(row);
    if (row.name === 'cordis:group' && Array.isArray(row.config)) visit(row.config);
  }
};
visit(preset.config.plugins);
for (const row of rows) {
  assert.ok(!['@deepseek-ai/dsh-workflow-ptc', '@deepseek-ai/dsh-tool-workflow'].includes(row.name), `obsolete plugin: ${row.name}`);
  if (row.name === 'cordis:group' || row.name.startsWith('@local/')) continue;
  const [scope, name, ...subpath] = row.name.split('/');
  const packageDir = join(hostScope, name);
  assert.ok(existsSync(packageDir), `installed package for ${row.name}`);
  if (subpath.length > 0) {
    const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
    assert.ok(manifest.exports?.[`./${subpath.join('/')}`], `package export for ${row.name}`);
  }
}
const skillRow = rows.find(row => row.id === 'skill-filesystem');
const skillDir = new Function('ctx', `return (${skillRow.config.customSkillDirs[0].__jsExpr})`)({ get: () => ({}) });
assert.ok(existsSync(skillDir), 'the bundled dsh-doc skill directory resolves');
const manifest = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
const runtimeVersion = JSON.parse(readFileSync(join(installDir, 'package.json'), 'utf8')).version;
assert.ok(hostRequire('semver').satisfies(runtimeVersion, manifest.engines.dsh), 'engines.dsh accepts the running DSH version');

const { apply } = await import(pathToFileURL(join(repo, 'agent.js')).href);
const signal = new AbortController().signal;
const states = new Map();
let refresh = () => {};
let registry;
const listeners = new Map();
const agents = new Map();
const calls = [];
const projectCalls = [];
let listed = { tools: [{ name: 'EditorToolset.AssetToolset.Exists' }], nextCursor: 'next-1' };
let callResult = { content: [{ type: 'text', text: 'summary' }], structuredContent: { toolsets: ['Editor'] } };
const client = {
  advertised: new Set(['list_toolsets', 'describe_toolset', 'call_tool']),
  capabilities: { resources: {} },
  hasTool(name) { return this.advertised.has(name); },
  async callTool(name, args) { calls.push([name, args]); return callResult; },
  async callNativeTool(name, args) { calls.push([name, args]); return callResult; },
  async listTools(args) { calls.push(['tools/list', args]); return listed; },
  async request(method, params) {
    calls.push([method, params]);
    return method === 'resources/list'
      ? { resources: [{ uri: 'ue://project' }] }
      : { contents: [{ uri: params.uri, text: 'project' }] };
  },
};
const projects = {
  visible(agent, { tool, capability } = {}) {
    const state = states.get(agent);
    return Boolean(state?.binding) && (!tool || state.client.hasTool(tool)) && (!capability || Boolean(state.client.capabilities[capability]));
  },
  watch(listener) {
    refresh = listener;
    return () => { refresh = () => {}; };
  },
  async useClient(agent, _signal, operation) {
    const state = states.get(agent);
    assert.ok(state?.client, 'a connected client is required');
    return operation(state.client, signal);
  },
  async perform() { return { ok: true, binding: null, pending: null }; },
  async toolAction(agent, input) { projectCalls.push([agent.id, input]); return { ok: true, binding: null, pending: null }; },
};
const ctx = {
  effect(callback) { return callback(); },
  get(name) { return name === 'unrealProjects' ? projects : undefined; },
  on(name, callback) {
    const list = listeners.get(name) ?? [];
    list.push(callback);
    listeners.set(name, list);
    return () => {};
  },
  agents: { list: () => [...agents.values()], get: id => agents.get(id) },
  tools: { include(value) { registry = value; return () => {}; } },
};
apply(ctx);
const event = (name, payload) => { for (const callback of listeners.get(name) ?? []) callback(payload); };
const names = agent => registry.getAll(agent).map(tool => tool.name);
const connect = (agent, advertised = client.advertised, capabilities = client.capabilities) => {
  const connected = { ...client, advertised, capabilities };
  states.set(agent, { binding: { pid: 1 }, client: connected });
  refresh();
};

const first = { id: 'session-unreal-1' };
agents.set(first.id, first);
event('agent/created', { agent: first });
assert.deepEqual(names(first), [
  'unreal_project_status',
  'unreal_project_discover',
  'unreal_project_connect',
  'unreal_project_disconnect',
]);

connect(first);
assert.deepEqual(names(first), [
  'unreal_project_status',
  'unreal_project_discover',
  'unreal_project_connect',
  'unreal_project_disconnect',
  'mcp__ue__list_toolsets',
  'mcp__ue__describe_toolset',
  'mcp__ue__call_tool',
  'mcp__ue__call_native_tool',
  'mcp__ue__list_native_tools',
  'mcp__ue__list_resources',
  'mcp__ue__read_resource',
]);

const second = { id: 'session-unreal-2' };
agents.set(second.id, second);
event('agent/created', { agent: second });
assert.deepEqual(names(second), [
  'unreal_project_status',
  'unreal_project_discover',
  'unreal_project_connect',
  'unreal_project_disconnect',
], 'new Agents start disconnected');

connect(first, new Set(['list_toolsets', 'describe_toolsets', 'describe_tools', 'call_tool']), {});
assert.deepEqual(names(first), [
  'unreal_project_status',
  'unreal_project_discover',
  'unreal_project_connect',
  'unreal_project_disconnect',
  'mcp__ue__list_toolsets',
  'mcp__ue__describe_toolsets',
  'mcp__ue__describe_tools',
  'mcp__ue__call_tool',
  'mcp__ue__call_native_tool',
  'mcp__ue__list_native_tools',
]);

const connectProject = registry.get('unreal_project_connect', first);
assert.equal(connectProject.host, 'independent');
assert.notEqual(connectProject.isConcurrencySafe?.({}), true, 'binding changes must be exclusive');
await connectProject.execute({ path: 'D:\\Projects\\Other.uproject', pid: 7, endpointPath: '/mcp', engineId: 'UE_5.9' }, { agent: first, signal });
assert.deepEqual(projectCalls.at(-1), [first.id, {
  action: 'connect', path: 'D:\\Projects\\Other.uproject', pid: 7, endpointPath: '/mcp', engineId: 'UE_5.9',
}]);
await connectProject.execute({ path: 'D:\\Projects\\Other.uproject', engineId: 'UE_5.9' }, { agent: first, signal });
assert.deepEqual(projectCalls.at(-1), [first.id, { action: 'open', path: 'D:\\Projects\\Other.uproject', engineId: 'UE_5.9' }]);
const discoverProjects = registry.get('unreal_project_discover', first);
await discoverProjects.execute({}, { agent: first, signal });
assert.deepEqual(projectCalls.at(-1), [first.id, { action: 'discover' }]);
const disconnectProject = registry.get('unreal_project_disconnect', first);
assert.equal(disconnectProject.isConcurrencySafe, undefined);
await disconnectProject.execute({}, { agent: first, signal });
assert.deepEqual(projectCalls.at(-1), [first.id, { action: 'disconnect' }]);

const listNative = registry.get('mcp__ue__list_native_tools', first);
assert.equal(listNative.host, 'independent');
const listedValue = await listNative.execute({}, { agent: first, signal });
assert.deepEqual(JSON.parse(listNative.output.render({}, listedValue)[0].text), listed);
assert.deepEqual(calls.at(-1), ['tools/list', {}]);

const listToolsets = registry.get('mcp__ue__list_toolsets', first);
const toolsetsValue = await listToolsets.execute({}, { agent: first, signal });
const rendered = listToolsets.output.render({}, toolsetsValue).map(block => block.text).join('\n');
assert.match(rendered, /summary/);
assert.match(rendered, /"toolsets":\["Editor"\]/);

const readResource = registry.get('mcp__ue__read_resource', first);
assert.equal(readResource, undefined, 'resource tools stay hidden without the capability');
states.set(first, { binding: null, client: null });
refresh();
assert.deepEqual(names(first), [
  'unreal_project_status',
  'unreal_project_discover',
  'unreal_project_connect',
  'unreal_project_disconnect',
], 'disconnect hides MCP tools');

console.log('DSH 0.4 compatibility fixture passed');
