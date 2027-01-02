# powerlib-mcp

Lets AI apps calculate voltages, loadings, losses and short-circuit currents in electricity grids with [powerlib](../README.md), over the [Model Context Protocol](https://modelcontextprotocol.io). It runs on your computer and talks only to your AI app.

## Set it up

Your AI can do this for you. Tell it:

> Set up powerlib for me by following https://github.com/l-ajeti/powerlib/blob/main/mcp/README.md

It works in AI apps that can start programs on your computer, such as those below. In a web browser or on a phone, Claude and ChatGPT cannot do that.

### 1. Check Node

powerlib needs Node 22 or newer. `node --version` shows which one you have, and [nodejs.org](https://nodejs.org) has the current LTS version.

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

The right answer is 0.962 pu or 19.25 kV, 59.5%, and 0.22 MW. The app may first ask whether it can use `run_power_flow`. That tool calculates and can open grid files, but it never changes anything.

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

### Update or remove it

To update it, start the app again. `npx` looks for the newest version at every start. Without internet, it tries for more than a minute before it starts powerlib, and some apps give up sooner.

To remove it, use the same command with `remove powerlib`, such as `claude mcp remove powerlib`, or delete the `powerlib` part from the settings file.

## Ask about a grid file

If your grid is in a file, give the path of the file in your question:

> Take the grid in ~/Documents/oberrhein.json. Which lines are overloaded if one of the two transformers fails?

To try it with this one, download [oberrhein.json](evals/files/oberrhein.json) first. powerlib can open:

- grids that [pandapower](https://www.pandapower.org) 2.0 or newer has saved with `pandapower.to_json(net, "grid.json")`
- case files of [MATPOWER](https://matpower.org), which end with `.m`
- JSON with the lists and fields that [powerlib itself uses](../README.md#describe-a-grid)

To copy the path of a file on a Mac, select it in Finder and press Option+Command+C. On Windows, right-click it and choose "Copy as path". Do not attach the file to the chat, because powerlib cannot see attachments.

The first time, macOS may ask whether the app can open files in that folder. If you said no by mistake, you can change it in System Settings under Privacy & Security, Files and Folders.

The file stays on your computer, and powerlib never changes it. The AI only sees the answers. They begin with what is in the file, and name everything that was converted or left out. powerlib only opens files that end with `.json`, `.m`, `.csv` or `.tsv`, and if one of them is something else, the answer does not repeat what is in it.

## Ask about a day or a year

> The grid of our village is in ~/Documents/village.json. How many hours a year is the transformer overloaded if every second home gets a heat pump, and how high does the voltage rise on sunny days? Every roof will have 10 kW of solar.

powerlib calculates every quarter hour of a year, and the AI gets the hours above a limit, the worst moments, and the energy that gets lost. For this village, that takes about a second. One question can also compare several options, such as other cables or more solar panels.

The values over time can come from:

- **A CSV file,** from a meter or a spreadsheet. Give its path in your question, as with grid files. The first column has the times, and each other one a title such as "Shop (kW)". Excel can save a sheet as CSV. The AI never sees the values themselves, only the results.
- **The question.** For a typical day, a few numbers are enough.
- **The grid file,** if pandapower has saved values over time in it.
- **A built-in year.** Without anything else, powerlib takes measured values of homes, heat pumps and solar plants in Germany in 2019, and simulated ones of electric cars. The answer always says so. They are averages, so the peaks of a single home are much higher. [How equipment is modelled](../docs/modelling.md#the-built-in-year) says how much.

An answer never takes longer than about 30 seconds. In very large grids, powerlib only calculates one quarter hour in a few for that, and says so. If the phases in a town with thousands of homes are unknown, it may tell the AI to split the question.

## Ask about equipment on a single phase

> The grid of our village is in ~/Documents/village.json, and a home uses about 3.5 MWh a year. Every second one gets a 3.7 kW charger on a single phase, and every roof has 4.6 kW of solar, also on a single phase. Does the voltage stay within 10% over a year, and how loaded is the transformer on its busiest phase?

Most likely it does. In 95 of 100 draws, the voltage stays between 220 and 248 V, and the busiest phase of the transformer never gets above 83%. If everybody picked the same phase, it would go wrong, with 262 V and 163%. To try it yourself, download [village.json](evals/files/village.json) first.

If you know which phase something is on, say so, such as "L2". If nobody knows, powerlib draws the phases by chance, 100 times for a year and 1,000 times for one moment. It also takes them in turn from house to house, which only leads to 239 V and 54% here. What you don't mention as single-phase is spread evenly over all three.

Ask about a whole year, as in the example. In a single moment, all homes and chargers have their full power at once, which hardly ever happens. In this village, the transformer then looks overloaded, with 133%.

Your answer can be a little different, because the draws depend on the names that the AI gives the chargers and solar panels. That moves the voltages by 1 or 2 V, but the 83% could also be 71%. Thousands of draws lead to 77%. In about 1 of 1,000, the voltage rises above 253 V, which is too much.

Two more things about the grid matter for this:

- **how thick the neutral is,** the fourth wire of a low-voltage cable. The name of the cable often says that. In this village, they are "NAYY 4x150" and "NAYY 4x50", with four equal wires. In an older "NAKBA 3x95/50", the neutral is thinner
- **how the windings of the transformer are connected,** such as Dyn5. Its nameplate says that

powerlib reads both from the file, if it has them. If neither the file nor your question says so, powerlib assumes equal wires and the connection that is usual in Europe, and the answer tells you. A thinner neutral makes the voltages worse. With one half as thick, the 248 V in this village would be 254 V, which is too much.

## Ask about batteries

> The grid of our village is in ~/Documents/village.json, and a home uses about 3.5 MWh a year. Every roof has 4.6 kW of solar, and every second home gets a 10 kWh battery that charges from its own roof first. How much does that lower the highest voltage and the load on the transformer over a year, and how much less power flows back?

Neither of the two gets any lower. On the worst day of the year, the batteries have been full since 10:00, and the sun is strongest at 13:30. But over the year, 20% less energy flows back: 137 instead of 172 MWh. You can try it with [village.json](evals/files/village.json) too.

You only need to say how large a battery is. powerlib works out when it charges, for every quarter hour. There are three ways:

- **From its own roof,** as soon as that makes more than the home uses. Most home batteries do this, so powerlib does it too if you say nothing else.
- **In the sunniest hours.** In this village, the transformer then reaches 42% instead of 54%. This is the best case, because powerlib knows how sunny each day will be, and a real battery only has a forecast.
- **At cheap hours,** such as from midnight to 5:00. If every home in this village did that, all batteries would start at once, and the transformer would reach 80% at midnight.

One question can compare all of them. For everything that you don't mention, powerlib takes usual values: 10 kWh charge with up to 5 kW, and 90% of the energy comes back out. The answer names them, and also says how much of their solar power the homes use themselves. If the roofs are on a single phase that nobody knows, say so. Each battery is then on the phase of its roof.

Ask about a whole year, or at least a day. In a single moment, a battery does nothing unless you say how much power it takes or gives.

## Ask about limits on feed-in

> The grid of our village is in ~/Documents/village.json, and a home uses about 3.5 MWh a year. Every home gets 10 kW of solar. What changes over a year if each roof may feed in at most 60% of its size, or 50%? And what if every second home also has a 10 kWh battery that waits for the sunniest hours?

Without a limit, the transformer is overloaded for 28 hours a year, by up to 21%. With 60%, it never gets above 84%, and with 50%, not above 70%. That costs 1.7% or 5.7% of the solar energy. With the batteries, 60% only costs 0.9%. You can try it with [village.json](evals/files/village.json) too.

You only need to say the limit. powerlib works out how much each roof is held back, for every quarter hour:

- **The home comes first.** The limit counts where the home meets the grid. So what the home needs and what its battery takes never gets held back. This is the rule in Germany, for example.
- **Real roofs lose more than the built-in one.** That is the average of roofs that face south, east and west. It hides how some of them are above the limit while others are below it. So the answer also says what would get lost if each roof faced one way: 2.8% with 60% here, or 5.6% if all of them faced south.
- **A battery that charges from its roof first changes nothing here,** because it is full before the sun is strongest.
- **With these limits, batteries do not lower the load on the transformer any further,** even if every home has one that waits for the sunniest hours. On summer nights, homes use so little that a battery has no room for all that is above the limit on the next day.
- **The limit goes by the size of the solar panels.** If you have measured values in kW, also say how large the roof is. Otherwise, powerlib takes the highest value in the file, and the answer says so.

Ask about a whole year, or at least a day. In a single moment, the answer cannot say how much energy gets lost.

## Ask about short circuits

> Take the grid in ~/Documents/oberrhein.json. The 110 kV grid has a short-circuit power of 5,000 MVA. How high is the short-circuit current at each bus, and can 20 kV switchgear for 16 kA and a peak of 40 kA take it?

powerlib calculates the highest or the lowest current after the standard IEC 60909, for faults between phases and for faults to earth. The lowest one decides whether a fuse trips:

> A street gets its power from a transformer of the type 0.4 MVA 20/0.4 kV, through 320 m of NAYY 4x150 SE. The cable starts at a 250 A fuse, which needs 1,650 A to trip in time. The 20 kV grid has a short-circuit power of at least 200 MVA. Does the fuse trip, whatever kind of short circuit happens at the end of the street?

It does not. Between two phases, 1,776 A flow there, but from one phase to earth only 1,115 A.

A grid needs some more data for this, in the file or in your question:

- the short-circuit power of the wider grid, which its operator knows
- for generators, the rated power and the subtransient reactance
- for motors, the starting current
- for faults to earth, how the windings of each transformer are connected, such as Dyn5. Its nameplate says that, and powerlib knows it for standard transformers. Above 1 kV, the zero-sequence impedance of the lines and of the wider grid can matter too

If something is missing, powerlib names it, so that the AI can ask you for it. If only faults to earth depend on it, the other currents still come. The answer also lists the usual values that it assumed, such as the temperature of a cable at the end of the fault.

## What it offers

| Tool | What it does |
|---|---|
| `run_power_flow` | Calculates a grid, from the question or from a file, at one moment or over a day or year. If something is on a single phase, it calculates each phase, and over time, it works out when batteries charge, and how much limits on feed-in hold back. It remembers the grid, so the next question only has to send what changes. One call can compare up to 100 variants, or take out every line, transformer or generator in turn. |
| `run_short_circuit` | Calculates the short-circuit current at every bus after IEC 60909, between phases and to earth, and whether switchgear can take it. The grid needs some more data for that. If any is missing, the answer names all of it. |
| `find_standard_types` | Lists standard cables, overhead lines and transformers with their data. |

The answers are short on purpose. They start with warnings about values that are probably wrong. If there is no solution, they say how much of the load the grid can carry, and the probable cause.

Grids can have switches, so an AI can open or close one and see what changes. Transformers can have taps that move by themselves to keep the voltage in a band, and the answer says where they end. Solar inverters can react to the voltage, as many of them have to today. Generators stop at `minQMvar` and `maxQMvar` if a grid gives them, and the answer names those that can no longer hold their voltage. The library itself only does that with the option `enforceReactiveLimits`.

Taking out every line and transformer takes about 0.1 seconds in a grid with 118 buses, and 8 seconds with 1,354 buses. What carries the most power comes first. In much larger grids it stops after about 30 seconds, and the answer says how many are missing.

## Tested with AI models

[evals](evals/README.md) asks AI models questions about grids and counts the right answers, compared with the same models writing pandapower code. In the [final round](evals/results/final.md), Haiku, Sonnet and Opus answered 10 questions three times each. They got 90 of 90 right with powerlib, and 87 of 90 with pandapower.

They also answered eight questions about grid files. In a [first round](evals/results/files.md), 21 of 22 answers were right. powerlib was improved with what went wrong there, and in the [second round](evals/results/files-2.md) it was 24 of 24.

Eight questions about short circuits were [answered right](evals/results/short-circuits.md) in 24 of 24 cases. Two of them left out data that the answer depends on, and no model made it up.

Eight questions about version 0.4, such as faults to earth and tap changers, got [23 of 24](evals/results/version-0.4.md) right answers. In the other one, the question was not clear, and a model left a part of the answer open.

Six questions about a day or a year, and two older ones, got [22 of 24](evals/results/over-time.md) right answers. One model used the solar power of all of Germany for a single roof, which powerlib warns about now. Another one calculated with a hotter cable, because the question was not clear.

Six questions about equipment on a single phase, and two older ones, were [answered right](evals/results/single-phase.md) in 24 of 24 cases. All models told powerlib what is on a single phase, even where a question only mentioned ordinary sockets.

Six questions about batteries, and two older ones, got [23 of 24](evals/results/batteries.md) right answers. In the other one, a model gave each home a thousandth of the energy it needs. powerlib warns about that now.

Four questions about limits on feed-in, and two older ones, were [answered right](evals/results/feed-in.md) in 17 of 17 cases. Two models did not want the average of all roofs, and gave each roof a direction of its own. Since then, the answer has both. In Claude Code, only one of three conversations used powerlib at first, because its introduction did not say that it can calculate a whole year. Now it does, and all of the next three used it.

## Licence

[MIT](LICENSE)
