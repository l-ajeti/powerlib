# powerlib-mcp

Lets AI apps calculate voltages, loadings and losses in electricity grids with [powerlib](../README.md), over the [Model Context Protocol](https://modelcontextprotocol.io). It runs on your computer and talks only to your AI app.

## Set it up

Your AI can do this for you. Tell it:

> Set up powerlib for me by following https://github.com/l-ajeti/powerlib/blob/main/mcp/README.md

It works in AI apps that can start programs on your computer, such as those below. In a web browser or on a phone, Claude and ChatGPT cannot do that.

### 1. Get powerlib

It needs git, and Node 22 or newer. `node --version` shows which one you have, and [nodejs.org](https://nodejs.org) has the current LTS version. powerlib is not on npm yet, so make a copy of it and build it:

```bash
git clone https://github.com/l-ajeti/powerlib.git
cd powerlib && npm ci && npm run build
cd mcp && npm ci && npm run build
```

On macOS, do this in a folder outside Documents, Desktop and Downloads. macOS protects those, and the app may not be allowed to open powerlib there.

### 2. Add powerlib to the app

Replace `/path/to/powerlib` with the full path of the new folder. Some apps have a command for it:

| App | Command |
|---|---|
| Claude Code | `claude mcp add --scope user powerlib -- node /path/to/powerlib/mcp/dist/index.js` |
| Codex and the ChatGPT desktop app | `codex mcp add powerlib -- node /path/to/powerlib/mcp/dist/index.js` |
| GitHub Copilot, also in VS Code | `copilot mcp add powerlib -- node /path/to/powerlib/mcp/dist/index.js` |
| Antigravity | `agy mcp add powerlib -- node /path/to/powerlib/mcp/dist/index.js` |

The others have a settings file:

| App | File |
|---|---|
| Claude desktop app on macOS | `~/Library/Application Support/Claude/claude_desktop_config.json` |
| Claude desktop app on Windows | `%APPDATA%\Claude\claude_desktop_config.json` |
| Cursor and Grok Build | `~/.cursor/mcp.json` |

Add this to it, and keep what is already there:

```json
{
  "mcpServers": {
    "powerlib": { "command": "node", "args": ["/path/to/powerlib/mcp/dist/index.js"] }
  }
}
```

Most other apps take the same JSON. VS Code can also do it without the `copilot` command: choose "MCP: Add Server" from the Command Palette, then "Command (stdio)", and enter `node /path/to/powerlib/mcp/dist/index.js`.

### 3. Check that it works

Quit the app completely and open it again. In a terminal app, start a new session. Then ask:

> Use powerlib. A 20 kV grid at its nominal voltage supplies a village over 10 km of NA2XS2Y 1x150 RM/25 12/20 kV cable. The village draws 6 MW and 2 Mvar. How high is the voltage there, how loaded is the cable, and how much power is lost?

The right answer is 0.962 pu or 19.2 kV, 59.5%, and 0.22 MW. The app may first ask whether it can use `run_power_flow`. That tool only calculates.

### If it does not work

- **The app cannot find `node`.** This is common if Node was installed with nvm. Write the full path in place of `node`. The command `command -v node` shows it.
- **It does not start on Windows.** In a settings file, write the path with `/`, or double every `\`.
- **It does not start on macOS, although the path is right.** powerlib may be in Documents, Desktop or Downloads. If macOS asks whether `node` may open the folder, allow it. Otherwise move powerlib somewhere else, and change the path.
- **The AI answers without calculating.** Begin the question with "Use powerlib".

### Update or remove it

To update it, run this in the folder `powerlib`, and start the app again:

```bash
git pull && npm ci && npm run build
cd mcp && npm ci && npm run build
```

To remove it, use the same command with `remove powerlib`, such as `claude mcp remove powerlib`, or delete the `powerlib` part from the settings file.

## What it offers

| Tool | What it does |
|---|---|
| `run_power_flow` | Calculates a grid. It remembers the grid, so the next question only has to send what changes. One call can compare up to 100 variants, or take out every line, transformer or generator in turn. |
| `find_standard_types` | Lists standard cables, overhead lines and transformers with their data. |

The answers are short on purpose. They start with warnings about values that are probably wrong. If there is no solution, they say how much of the load the grid can carry, and the probable cause.

Grids can have switches, so an AI can open or close one and see what changes. Generators stop at `minQMvar` and `maxQMvar` if a grid gives them, and the answer names those that can no longer hold their voltage. The library itself only does that with the option `enforceReactiveLimits`.

Taking out every line takes about half a second in a grid with 118 buses, and 1.3 seconds with 300 buses. After 30 seconds it gives up and says so, which happens in grids with more than 1,000 buses.

## Tested with AI models

[evals](evals/README.md) asks AI models questions about grids and counts the right answers, compared with the same models writing pandapower code. In the [final round](evals/results/final.md), Haiku, Sonnet and Opus answered 10 questions three times each. They got 90 of 90 right with powerlib, and 87 of 90 with pandapower.

## Licence

[MIT](LICENSE)
