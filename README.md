# dsh-tool-agy

English | [中文](README.zh-CN.md)

An opt-in [DeepSeek Harness](https://github.com/deepseek-ai/dsh) plugin that gives the agent an `agy` tool backed by the official Antigravity CLI, plus a live subscription quota widget in the sidebar.

![Antigravity quota in the DSH sidebar](docs/screenshot.png)

## Why this exists

Antigravity ships an official CLI (`agy`) that runs on your Google AI Pro / Ultra subscription instead of per-token API billing. This plugin lets a DSH agent delegate a self-contained task to that CLI and show you how much quota you have left.

**The tool is opt-in.** It is registered as `agy` and never runs unless the agent is asked to use it. Add a line to your `AGENTS.md` such as:

```markdown
Only call the `agy` tool when the user explicitly says so.
```

## How it works

Two independent halves:

| Half | What it does |
| --- | --- |
| Host (`lib/index.js`) | Registers the `agy` tool and two HTTP routes on the web GUI's `ctx.webServer`. |
| Client (`lib/client.js`) | Renders a settings page and the sidebar quota widget. |

The browser never speaks RPC. It `fetch`es two plain JSON routes:

```
GET  /plugins/agy/quota      → { rows: [...], fetchedAt }
GET  /plugins/agy/settings   → { model, effort, cwd, models, efforts }
POST /plugins/agy/settings   → write { model, effort, cwd }
```

Each `/plugins/agy/quota` call runs `agy usage` and returns what the CLI printed, so the number you see is the real subscription state.

The tool itself drives the CLI over **ACP** (Agent Client Protocol) on stdio: `agy acp`, then `initialize` → `session/new` → `session/set_model` → `session/prompt`. The answer streams back as `agent_message_chunk` events; reasoning arrives as `agent_thought_chunk`. The delegated agent keeps its own loop, reads its own files and finishes the task itself.

## Requirements

- DSH `0.2.2-rc.5` or newer
- The Antigravity CLI: <https://antigravity.google> — `agy` must be on `PATH`, or set `command` to its absolute path
- A signed-in Antigravity session (`agy` handles its own credentials)

Verify the CLI first:

```bash
agy usage
```

## Install

### From a local checkout

```bash
# 1. Build the runtime files
cp src/index.js lib/index.js
cp src/client.js lib/client.js

# 2. Link the package into your DSH profile
ln -s /path/to/dsh-tool-agy "$DSH_HOME/profiles/<version>/node_modules/dsh-tool-agy"

# 3. Restart DSH
```

### Manually

Copy the package into `$DSH_HOME/profiles/<version>/node_modules/dsh-tool-agy/`, then add the patch row to `$DSH_HOME/profiles/<version>/cordis.patch.yml`:

```yaml
- insert:
    - id: tool-agy
      name: dsh-tool-agy
      config:
        command: agy
        defaultModel: hydrogen
        defaultEffort: high
```

Restart DSH. `plugin_manager` should report the plugin as active.

## Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `command` | `agy` | Path or name of the CLI. Resolved from `PATH` when it is a bare name. |
| `defaultModel` | `hydrogen` | Model used when a call sets no `model`. |
| `defaultEffort` | `high` | Reasoning effort used when a call sets no `effort`. |
| `cwd` | process cwd | Working directory handed to the delegated agent. |
| `env` | — | Extra environment variables for the CLI child process only. |

### Running behind a proxy

Set `env` on the patch row. Only the `agy` child process is affected — the host environment and your system proxy are never touched:

```yaml
    env:
      HTTPS_PROXY: http://127.0.0.1:10812
      HTTP_PROXY: http://127.0.0.1:10812
      NO_PROXY: 127.0.0.1,localhost,::1
```

## The `agy` tool

```
agy(task, cwd?, model?, effort?)
```

| Parameter | Meaning |
| --- | --- |
| `task` | The self-contained task to delegate. |
| `cwd` | Working directory for the delegated agent. |
| `model` | `neon`, `hydrogen`, `carbon`, `claude-sonnet`, `claude-opus`. |
| `effort` | `low`, `medium`, `high`, `xhigh`. |

Returns the final answer, the reasoning trace, a short list of the tools the delegated agent used, and a footer with the model, effort and timing.

## The quota widget

A ring in the sidebar footer, next to Settings. The number inside is the tightest remaining percentage across all quota windows. Colours: green at 50% or more, amber from 20% to 49%, red below 20%.

Click it for the full breakdown: one row per window, with the group, the reset time and a progress bar.

The detail panel positions itself from the ring's own bounding rectangle and opens to the right, so a narrow sidebar rail cannot clip it.

## Settings page

**Settings → Antigravity** holds the defaults the tool uses (model, effort, working directory) and repeats the quota table with a refresh button.

## Notes and limitations

- **The tool blocks.** One `agy` call takes roughly 3–15 seconds depending on the model and the task.
- **One task per call.** The ACP flow opens a fresh session each time; there is no follow-up turn.
- **No token streaming in the tool result.** The answer and the reasoning trace are returned once the turn finishes.
- **Quota windows differ by plan.** Some windows report `1970-01-01` as their reset time when the CLI has no data; the widget shows `—` for those.

## Compliance

This plugin uses the **unmodified** Antigravity CLI through its supported interfaces: the headless CLI and the ACP server. It does not modify `agy.exe`, does not extract credentials, and does not expose a model endpoint.

It is **not** a gateway. It does not translate ACP into an OpenAI-compatible surface, does not pool accounts, and does not let anything outside the hosted agent loop issue per-token completions. The delegated agent keeps its own harness and its own loop; this plugin only reads what that agent emits.

That distinction is the point. Wrapping the agent is permitted by the Antigravity terms; repurposing its harness as a raw model proxy for an external loop is not.

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).

This program is free software: you can redistribute it and/or modify it under
the terms of the GNU General Public License as published by the Free Software
Foundation, either version 3 of the License, or (at your option) any later
version.
