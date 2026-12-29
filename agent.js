import { fromHost } from './runtime.js';
const { createMcpToolDefinition } = await fromHost('@deepseek-ai/dsh-mcp-client');
const { AgentToolRegistry } = await fromHost('@deepseek-ai/dsh-tools/pipeline');

export const inject = ['tools', 'agents', 'unrealProjects'];

const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const string = { type: 'string' };
const names = { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } };
const argumentsObject = { type: 'object', additionalProperties: {} };
const text = value => [{ type: 'text', text: JSON.stringify(value) }];
const has = tool => ({ tool });
const sends = name => (client, args, signal) => client.callTool(name, args, signal);
const jsonResult = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
const tools = [
  ['list_toolsets', 'List Unreal Editor toolsets in the selected project.', object({}), has('list_toolsets'), sends('list_toolsets')],
  ['describe_toolset', 'UE 5.8: get the schemas and names for one toolset.', object({ toolset_name: string }, ['toolset_name']), has('describe_toolset'), sends('describe_toolset')],
  ['describe_toolsets', 'UE 5.9: describe one or more toolsets. Set include_schemas to true for input and output schemas.',
    object({ toolset_names: names, include_schemas: { type: 'boolean' } }, ['toolset_names']), has('describe_toolsets'), sends('describe_toolsets')],
  ['describe_tools', 'UE 5.9: describe qualified Toolset.Tool names or bare top-level tool names.',
    object({ tool_names: names }, ['tool_names']), has('describe_tools'), sends('describe_tools')],
  ['call_tool', 'Call a discovered tool. Use toolset_name and short tool_name on both versions; UE 5.9 also accepts a qualified tool_name alone. Omit toolset_name for top-level tools.',
    object({ toolset_name: string, tool_name: string, arguments: argumentsObject }, ['tool_name']), has('call_tool'),
    (client, args, signal) => client.callTool('call_tool', { ...args, arguments: args.arguments ?? {} }, signal)],
  ['call_native_tool', 'Call an exact native MCP name returned by mcp__ue__list_native_tools, including when Unreal Tool Search is disabled.',
    object({ name: string, arguments: argumentsObject }, ['name']), {},
    (client, args, signal) => client.callNativeTool(args.name, args.arguments ?? {}, signal)],
];

export function apply(ctx) {
  const projects = ctx.get('unrealProjects');
  const withClient = (exec, operation) => projects.useClient(exec.agent, exec.signal, operation);
  const registry = new AgentToolRegistry();
  const conditions = new Map();
  function register(definition, condition) {
    ctx.effect(() => registry.register({ ...definition, host: 'independent' }), `unreal-tool: ${definition.name}`);
    conditions.set(definition.name, condition);
  }
  register({
    name: 'unreal_project_status',
    description: 'Read the current conversation’s Unreal MCP project binding and connection status. Call this after switching projects or when MCP tools are missing.',
    parameters: object({}),
    output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
    async execute(_args, exec) { return projects.perform(exec.agent, { action: 'status' }, exec.signal); },
    isConcurrencySafe: () => true,
  }, null);
  register({
    name: 'unreal_project_discover',
    description: 'List Unreal Editors currently running on this Windows host, available Unreal Engine installations, the workspace folder, and this conversation’s current binding. Use it before unreal_project_connect to choose a project path and PID. Does not change the binding.',
    parameters: object({}),
    output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
    async execute(_args, exec) { return projects.toolAction(exec.agent, { action: 'discover' }, exec.signal); },
    isConcurrencySafe: () => true,
  }, null);
  register({
    name: 'unreal_project_connect',
    description: 'Bind this conversation to an Unreal project, replacing any current binding. Pass the absolute local .uproject path. Pass pid from unreal_project_discover to target a specific running editor, or omit it to use the only matching running editor or open the project with a compatible Unreal Engine when none is running. Does not close other editors. Waits briefly for MCP readiness and returns the binding or pending status. After switching, re-check the available MCP tools and schemas because the engine version or project may differ. If the result is still pending or reports an error, relay the status and check unreal_project_status before assuming the switch succeeded.',
    parameters: object({
      path: { type: 'string', description: 'Absolute local path ending in .uproject.' },
      pid: { type: 'integer', description: 'PID of the running Unreal Editor to bind. Omit to use the only running editor or launch the project.' },
      endpointPath: { type: 'string', description: 'MCP HTTP path on the local editor, such as /mcp.' },
      engineId: { type: 'string', description: 'Unreal Engine installation id to use when the project is not already running.' },
    }, ['path']),
    output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      return projects.toolAction(exec.agent, {
        action: args.pid === undefined ? 'open' : 'connect',
        path: args.path,
        ...(args.pid !== undefined ? { pid: args.pid } : {}),
        ...(args.endpointPath !== undefined ? { endpointPath: args.endpointPath } : {}),
        ...(args.engineId !== undefined ? { engineId: args.engineId } : {}),
      }, exec.signal);
    },
    timeoutMs: 120_000,
  }, null);
  register({
    name: 'unreal_project_disconnect',
    description: 'Clear this conversation’s Unreal project binding and end its MCP session. Does not close Unreal Editor or affect other conversations.',
    parameters: object({}),
    output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
    async execute(_args, exec) { return projects.toolAction(exec.agent, { action: 'disconnect' }, exec.signal); },
  }, null);
  function registerJson(name, description, parameters, condition, run) {
    register({ ...createMcpToolDefinition(ctx, {
      name, rawName: name, description, inputSchema: parameters,
      call: (args, exec) => withClient(exec, async (client, signal) => jsonResult(await run(client, args, signal))),
    }), timeoutMs: 180_000 }, condition);
  }
  for (const [name, description, inputSchema, condition, run] of tools) {
    const definition = createMcpToolDefinition(ctx, {
      name: `mcp__ue__${name}`, rawName: name, description, inputSchema,
      call: (args, exec) => withClient(exec, async (client, signal) => {
        const result = await run(client, args, signal);
        // DSH renders content blocks, so surface structured data alongside images/text without duplicating identical JSON.
        if (result?.structuredContent !== undefined) {
          const content = Array.isArray(result.content) ? result.content : [];
          const structured = text(result.structuredContent)[0];
          if (!content.some(block => block.type === 'text' && block.text === structured.text)) {
            return { ...result, content: [...content, structured] };
          }
        }
        return result;
      }),
    });
    register({ ...definition, timeoutMs: 180_000 }, condition);
  }
  registerJson('mcp__ue__list_native_tools', 'Read the selected Unreal server’s live tools/list catalog and input schemas. Pass nextCursor back as cursor to get the next page.',
    object({ cursor: string }), {}, (client, args, signal) => client.listTools(args, signal));
  registerJson('mcp__ue__list_resources', 'List resources exposed by the selected Unreal MCP server. Follow nextCursor if present.',
    object({ cursor: string }), { capability: 'resources' }, (client, args, signal) => client.request('resources/list', args, signal));
  registerJson('mcp__ue__read_resource', 'Read a URI returned by the selected Unreal MCP server’s resource list.',
    object({ uri: string }, ['uri']), { capability: 'resources' }, (client, args, signal) => client.request('resources/read', args, signal));
  ctx.tools.include(registry);
  const sync = agent => registry.set(agent, [...conditions]
    .filter(([, condition]) => condition === null || projects.visible(agent, condition))
    .map(([name]) => name));
  const syncAll = () => {
    for (const agent of ctx.agents.list()) sync(agent);
  };
  syncAll();
  ctx.effect(() => projects.watch(syncAll), 'unreal-tools: connection changes');
  ctx.on('agent/created', ({ agent }) => sync(agent));
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'agent-preset/selected') return;
    const agent = ctx.agents.get(session.id);
    if (agent) sync(agent);
  });
}
