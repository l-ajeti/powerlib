# powerlib-mcp

Lets AI apps calculate voltages, loadings and losses in electricity grids with [powerlib](../README.md), over the [Model Context Protocol](https://modelcontextprotocol.io). It runs on your computer and talks only to your AI app.

## Set it up

Your AI can do this for you. Give it the link to this page and say: "Set up powerlib for me by following this page."

It works in AI apps that can start programs on your computer, such as those below. In a web browser or on a phone, Claude and ChatGPT cannot do that.

> **Not on npm yet.** Until version 0.1 is published there, `npx -y powerlib-mcp` would look for somebody else's package. Use a copy of this repository instead: run `npm ci && npm run build` in its main folder, and then again in the folder `mcp`. Wherever this page says `npx -y powerlib-mcp`, use `node /full/path/to/powerlib/mcp/dist/index.js`. If macOS asks whether `node` may open the folder, allow it, or keep the copy outside Documents, Desktop and Downloads.

### 1. Check Node

`node --version` has to say v22 or newer. If it does not, install the LTS version from [nodejs.org](https://nodejs.org).

### 2. Add powerlib to the app

Some apps have a command for it:

| App | Command |
|---|---|
| Claude Code | `claude mcp add --scope user powerlib -- npx -y powerlib-mcp` |
| Codex and the ChatGPT desktop app | `codex mcp add powerlib -- npx -y powerlib-mcp` |
| GitHub Copilot, also in VS Code | `copilot mcp add powerlib -- npx -y powerlib-mcp` |
| Antigravity | `agy mcp add powerlib -- npx -y powerlib-mcp` |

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
    "powerlib": { "command": "npx", "args": ["-y", "powerlib-mcp"] }
  }
}
```

Most other apps take the same JSON. VS Code can also do it without the `copilot` command: choose "MCP: Add Server" from the Command Palette, then "Command (stdio)", and enter `npx -y powerlib-mcp`.

### 3. Check that it works

Quit the app completely and open it again. In a terminal app, start a new session. Then ask:

> Use powerlib. A 20 kV grid at its nominal voltage supplies a village over 10 km of NA2XS2Y 1x150 RM/25 12/20 kV cable. The village draws 6 MW and 2 Mvar. How high is the voltage there, how loaded is the cable, and how much power is lost?

The right answer is 0.962 pu or 19.2 kV, 59.5%, and 0.22 MW. The app may first ask whether it can use `run_power_flow`. That tool only calculates.

### If it does not work

- **The app cannot find `npx`.** This is common if Node was installed with nvm. Find the folder of Node with `dirname "$(command -v node)"`. Then give the full path of `npx`, and tell it where Node is:

  ```json
  {
    "mcpServers": {
      "powerlib": {
        "command": "/Users/me/.nvm/versions/node/v24.10.0/bin/npx",
        "args": ["-y", "powerlib-mcp"],
        "env": { "PATH": "/Users/me/.nvm/versions/node/v24.10.0/bin:/usr/bin:/bin" }
      }
    }
  }
  ```

- **It does not start on Windows.** Use `"command": "cmd"` and `"args": ["/c", "npx", "-y", "powerlib-mcp"]`.
- **The first start takes too long.** `npx` downloads powerlib then, and some apps only wait ten seconds. Run `npx -y powerlib-mcp` once in a terminal. When it goes quiet, stop it with Ctrl+C and open the app again.
- **The AI answers without calculating.** Begin the question with "Use powerlib".

### Remove it

Use the same command with `remove powerlib`, such as `claude mcp remove powerlib`, or delete the `powerlib` part from the settings file.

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
