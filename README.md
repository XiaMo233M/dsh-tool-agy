# dsh-tool-agy

English | [中文](README.zh-CN.md)

An opt-in [DeepSeek Harness](https://github.com/deepseek-ai/dsh) plugin that gives the agent an `agy` tool backed by the official Antigravity CLI, plus a live subscription quota widget in the sidebar.

![The Antigravity quota ring in the DSH sidebar](docs/sidebar-ring.svg)



*The ring sits at the foot of the sidebar next to Settings. The number inside is the tightest remaining quota across every window.*



## Why this exists

Antigravity ships an official CLI (`agy`) that runs on your Google AI Pro / Ultra subscription instead of per-token API billing. This plugin lets a DSH agent delegate a self-contained task to that CLI and show you how much quota you have left.

**The tool is opt-in.** It is registered as `agy` and never runs unless the agent is asked to use it. Add a line to your `AGENTS.md` such as:

```markdown
Only call the `agy` tool when the user explicitly says so.
```

## Choose this plugin only if you want the agent wrapped



There are two ways to reach Antigravity from DSH, and they answer different needs.



**Provider form** — Antigravity models appear in the model picker, and DSH `@`-switches between them like any other model. This is what you want if you treat Antigravity as *another model to think with*, and you accept that DSH's own agent loop drives it: DSH sends the system prompt, the tool schemas and every turn, then executes whatever comes back. The Antigravity harness becomes an inference endpoint.



**This plugin** — Antigravity gets *tasks*, keeps its own harness, its own loop and its own tools, and hands back a finished answer. DSH cannot steer it turn by turn, and cannot see its intermediate steps as completions.



Pick this plugin when the work is a self-contained job — "read this module and tell me where the state machine breaks", "port this file to TypeScript" — and you care that Antigravity runs on its own subscription quota rather than per-token API billing.



Pick a provider plugin when you need to interleave with Antigravity turn by turn, run DSH's own tools against its output, or keep one conversation spanning both.



### The compliance line, stated plainly



Antigravity's terms permit running the unmodified harness through its supported interfaces — the CLI in headless mode, and its ACP server. They permit calling it as a tool or a subagent.



They do not permit repurposing that harness as a raw model proxy for an external agent loop. That prohibition is what a provider entry amounts to: every turn is a completion request from outside, and the harness is the backend.



This plugin stays on the permitted side on purpose. The reason it is coarse-grained — one task per call, no per-turn steering — is the same reason it is safe.



### Side by side



| | Provider plugin | This plugin |

| --- | --- | --- |

| Who runs the loop | DSH | Antigravity |

| What crosses the boundary | One completion request per turn | One self-contained task |

| Who executes the tools | DSH | Antigravity |

| What comes back | Tokens | A finished answer |

| Antigravity in the model picker | Yes | No |

| Turn-by-turn steering | Yes | No |

| Visible reasoning as it happens | Yes, as streamed tokens | Only what the agent reports |

| Billing | Depends on the endpoint | Your subscription quota |

| Compliance risk | Sits on the prohibited side | Sits on the permitted side |



If you want the first column, use a provider plugin — it is the right tool for that job. This plugin exists for the second column, and it is deliberately narrower.

![Provider plugin versus this plugin](docs/provider-vs-tool.svg)



### Other design choices



- **Opt-in, not ambient.** The tool exists but is never called unless the agent is told to use it. An ambient provider changes the behaviour of every session; a tool changes one call. This matters if you keep Antigravity quota for occasional heavy work.

- **Subscription quota, not API billing.** Calls run against your Google AI Pro / Ultra plan, so the useful number is remaining quota, not token spend. That is why the widget shows quota rather than cost.

- **No RPC bridge.** The browser reads two plain JSON routes over ordinary HTTP, so the plugin does not depend on generated RPC artifacts and survives DSH upgrades that change them.

- **Its own proxy, only for its own process.** The `env` setting injects proxy variables into the CLI child process alone. Your system proxy and the DSH host environment are untouched.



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



![How the pieces fit together](docs/architecture.svg)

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

### Running `agy` inside a VM (optional)

If the host must stay completely proxy-free, run `agy` in a VM that owns a TUN and reach it
through a small **outbound-only** bridge: the VM long-polls the host for tasks, runs the
official CLI, and posts the answer back. The host needs no proxy, no local `agy`, and no
inbound port into the VM.

See [`vm-bridge/`](vm-bridge/) for the scripts, the measured latencies, the egress gate and
the pitfalls. This is a deployment option, not part of the plugin — the plugin itself still
spawns a local `command`.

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

![The expanded quota panel](docs/quota-panel.svg)



Click it for the full breakdown: one row per window, with the group, the reset time and a progress bar. A window whose reset time is unknown shows — instead of a date.

The detail panel positions itself from the ring's own bounding rectangle and opens to the right, so a narrow sidebar rail cannot clip it.

## Settings page

**Settings → Antigravity** is where the tool is configured and inspected.



![The Antigravity settings page](docs/settings.svg)



- **Runtime status** shows what the plugin actually resolved: the CLI path, the per-turn timeout, whether a proxy is set for the child process, and how many models are available. It reflects the live configuration rather than the defaults you wrote, so a wrong `command` is visible before you call the tool.

- **Defaults** sets the model, the reasoning effort and the working directory. The save button stays disabled until something changes, says *已保存* once it is saved, and warns while edits are pending.

- **Quota** repeats the sidebar table with a manual refresh, an option to refresh once a minute while the page is open, and a **重新读取** button that re-reads the configuration.



All three read the same two HTTP routes the widget uses, so the page never shows a value the tool would not act on.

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
