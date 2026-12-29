# DSH Unreal

[简体中文](README.md)

Connect to, open, or create Unreal projects from DeepSeek Harness on Windows. The plugin uses Unreal Editor’s built-in MCP server; no separate relay is needed.

## Requirements

- DeepSeek Harness Desktop and Unreal Editor on the same PC. This release targets DSH **0.4.0-rc.1**; UE **5.8 / 5.9** support is retained from the v0.1.1 compatibility validation on UE **5.8.4 / 5.9.0**.
- New projects enable `ModelContextProtocol` and `EditorToolset`, not `AllToolsets`. Existing project settings are left unchanged. Enable additional toolsets as needed.
- Unreal Engine **5.8 or 5.9**. Enable `ModelContextProtocol` in existing projects. Both versions support native **Tool Search**, or direct tool discovery and calls with Tool Search off. For running editors using a custom MCP path, use **MCP connection options** (default: `/mcp`).

## Install and use

### Install

In DeepSeek Harness, open **Settings → Plugins → Add plugin** and paste the following URL:

```text
https://github.com/msxqqq/dsh-unreal/releases/download/v0.2.1/dsh-unreal-0.2.1.tgz
```

Alternatively, install the `.tgz` file from the [GitHub Release](https://github.com/msxqqq/dsh-unreal/releases/tag/v0.2.1). If prompted, fully quit and reopen DSH, then start a new Unreal session.

### Use

1. Start a new conversation in **Unreal mode**. Open **Unreal Projects** next to the workspace permission control to connect to a running project, browse for a `.uproject` file, or create a blank project in a folder you choose.
2. DSH attempts to start MCP when it launches Unreal Editor. If an already-running editor has not started MCP, run the displayed `ModelContextProtocol.StartServer <port>` command in Unreal’s **Output Log** command box and wait for DSH to connect.

The button shows the project name once connected. Each conversation has its own connection. While connected, choose another project, open a project, or create a project to replace this conversation’s connection directly — no need to disconnect first. Disconnecting or switching does not close Unreal Editor.

The agent can also switch the project bound to its conversation directly: `unreal_project_discover` lists running editors and installed engines, `unreal_project_connect` connects or switches using a `.uproject` path (with optional `pid`, `engineId`, and `endpointPath`), and `unreal_project_disconnect` clears the binding. Switching leaves other editors and conversations untouched.

### Screenshots

![Unreal mode and the project button](docs/images/unreal-mode.png)

![Unreal project picker](docs/images/unreal-project-picker.png)
