# powerlib-mcp

Lets AI apps calculate power flows with powerlib, over the [Model Context Protocol](https://modelcontextprotocol.io). It runs on your computer and sends nothing anywhere.

## Set it up

It needs Node 22 or newer. Build both packages, starting in the powerlib folder:

```bash
npm ci && npm run build
cd mcp && npm ci && npm run build
```

Then tell your AI app how to start it. In Claude Code:

```bash
claude mcp add powerlib -- node /path/to/powerlib/mcp/dist/index.js
```

Most other apps take the same command as JSON:

```json
{ "mcpServers": { "powerlib": { "command": "node", "args": ["/path/to/powerlib/mcp/dist/index.js"] } } }
```

If your usual `node` is older than 22, give the full path of a newer one instead.

## What it offers

| Tool | What it does |
|---|---|
| `run_power_flow` | Calculates a grid. It remembers the grid, so the next question only has to send what changes. One call can compare up to 100 variants, or take out every line, transformer or generator in turn. |
| `find_standard_types` | Lists standard cables, overhead lines and transformers with their data. |

The answers are short on purpose. They start with warnings about values that are probably wrong. If there is no solution, they say how much of the load the grid can carry, and the probable cause.

Grids can have switches, so an AI can open or close one and see what changes. Generators stop at `minQMvar` and `maxQMvar` if a grid gives them, and the answer names those that can no longer hold their voltage. The library itself only does that with the option `enforceReactiveLimits`.

Taking out every line takes about half a second in a grid with 118 buses, and 1.3 seconds with 300 buses. After 30 seconds it gives up and says so, which happens in grids with more than 1,000 buses.

## Tested with AI models

[evals](evals/README.md) asks AI models questions about grids and counts the right answers, compared with the same models writing pandapower code. In the [final round](evals/results/final.md), Haiku, Sonnet and Opus got 90 of 90 right with powerlib, and 87 of 90 with pandapower.

## Before publishing

`package.json` points to the powerlib folder next to it (`file:..`). Replace that with a published version of powerlib first.
