# dsh-tool-agy

[English](README.md) | 中文

一个**按需启用**的 [DeepSeek Harness](https://github.com/deepseek-ai/dsh) 插件：给智能体一个基于官方 Antigravity CLI 的 `agy` 工具，并在左侧栏显示实时订阅额度。

![DSH 左侧栏中的 Antigravity 额度圆环](docs/sidebar-ring.svg)



*圆环在左侧栏底部、Settings 旁边。环内数字是所有额度窗口中剩余最少的那个。*



## 为什么做这个

Antigravity 提供官方 CLI（`agy`），走 Google AI Pro / Ultra 订阅额度，而不是按 token 的 API 计费。这个插件让 DSH 智能体把一件独立的活交给这个 CLI，同时让你看得见还剩多少额度。

**工具是按需启用的。** 它注册为 `agy`，除非被明确要求，否则不会运行。可以在 `AGENTS.md` 里加一行：

```markdown
只有用户明确说了「用 agy」时，才调用 `agy` 工具。
```

## 和 provider 插件有什么不同



另一种把 Antigravity 接入 DSH 的方式是注册成**模型 provider**，让它的模型出现在模型选择器里，和 DeepSeek 并排。这个方式很有吸引力——在同一个菜单里选模型——但它改变了 Antigravity 被使用的方式。



provider 词条意味着由 DSH 自己的智能体循环驱动模型：DSH 发送系统提示、工具 schema 和每一轮，模型的输出以原始补全的形式返回，再由 DSH 执行。Antigravity 的 harness 被降格成一个推理端点。



**本插件走的是相反的方向。** 它包裹的是智能体，不是模型：



| | provider 插件 | 本插件 |

| --- | --- | --- |

| 谁在跑循环 | DSH | Antigravity |

| 发送什么 | 每轮一次补全请求 | 一件独立任务 |

| 谁执行工具 | DSH | Antigravity |

| 返回什么 | token | 完成的答案 |

| 模型选择器 | 出现 Antigravity 模型 | 不出现 |



![provider 插件与本插件](docs/provider-vs-tool.svg)



实际差别在合规。Antigravity 条款允许通过官方支持的接口运行未经修改的 harness，包括 headless 模式的 CLI 和它的 ACP 服务；但不允许把 harness 改造成外部智能体循环的裸模型代理。provider 插件落在这条线的第二侧，包裹智能体落在第一侧。



由此产生两个结果，它们是诚实的取舍，而不是缺陷：



- **工具是粗粒度的。** 一次调用给一件任务，而不是一个可以逐轮引导的模型。

- **智能体不归你指挥。** 它在你给的任务范围内自己读文件、自己决定。



如果你想让 Antigravity 模型出现在模型选择器里，并且愿意承担条款问题，provider 插件能做。如果你想让 Antigravity 用它自己的 harness 替你干活，同时不给账号带来风险，那就是本插件。



### 其他设计取舍



- **按需启用，而不是常驻。** 工具存在，但除非被告知使用，否则不会被调用。常驻 provider 会改变每个会话的行为；工具只改变一次调用。

- **走订阅额度，不走 API 计费。** 调用消耗的是 Google AI Pro / Ultra 套餐额度，所以有用的数字是额度，而不是 token 数。

- **没有 RPC 桥。** 浏览器通过普通 HTTP 读两个 JSON 路由，插件不依赖生成的 RPC 制品，因此能扛住改变这些制品的 DSH 升级。

- **只用自己进程的代理。** `env` 设置把代理变量注入到 CLI 子进程，你的系统代理和 DSH 宿主环境都不受影响。



## 工作原理

两半互相独立：

| 部分 | 职责 |
| --- | --- |
| 后端（`lib/index.js`） | 注册 `agy` 工具，并在 Web GUI 的 `ctx.webServer` 上注册两个 HTTP 路由。 |
| 前端（`lib/client.js`） | 渲染设置页和左侧栏额度组件。 |

浏览器不走 RPC，只用 `fetch` 请求两个普通 JSON 路由：

```
GET  /plugins/agy/quota      → { rows: [...], fetchedAt }
GET  /plugins/agy/settings   → { model, effort, cwd, models, efforts }
POST /plugins/agy/settings   → 写入 { model, effort, cwd }
```

每次请求 `/plugins/agy/quota` 都会实际执行一次 `agy usage`，返回的就是 CLI 打印的内容——你看到的数字就是真实的订阅状态。



![各部分的连接关系](docs/architecture.svg)

工具本身通过 **ACP**（Agent Client Protocol）走 stdio 驱动 CLI：`agy acp`，然后 `initialize` → `session/new` → `session/set_model` → `session/prompt`。答案通过 `agent_message_chunk` 事件流回，思考链走 `agent_thought_chunk`。被委派的智能体保留自己的循环，自己读文件、自己完成任务。

## 环境要求

- DSH `0.2.2-rc.5` 或更新
- Antigravity CLI：<https://antigravity.google> —— `agy` 需在 `PATH` 中，或把 `command` 设为绝对路径
- 已登录的 Antigravity 会话（凭据由 `agy` 自己管理）

先验证 CLI：

```bash
agy usage
```

## 安装

### 从本地目录

```bash
# 1. 生成运行时文件
cp src/index.js lib/index.js
cp src/client.js lib/client.js

# 2. 链接到 DSH profile
ln -s /path/to/dsh-tool-agy "$DSH_HOME/profiles/<version>/node_modules/dsh-tool-agy"

# 3. 重启 DSH
```

### 手动安装

把整个包复制到 `$DSH_HOME/profiles/<version>/node_modules/dsh-tool-agy/`，然后在 `$DSH_HOME/profiles/<version>/cordis.patch.yml` 里追加：

```yaml
- insert:
    - id: tool-agy
      name: dsh-tool-agy
      config:
        command: agy
        defaultModel: hydrogen
        defaultEffort: high
```

重启 DSH，`plugin_manager` 应显示该插件为 active。

## 配置项

| 键 | 默认值 | 含义 |
| --- | --- | --- |
| `command` | `agy` | CLI 的路径或名称。只写名称时从 `PATH` 解析。 |
| `defaultModel` | `hydrogen` | 调用未指定 `model` 时使用的模型。 |
| `defaultEffort` | `high` | 调用未指定 `effort` 时使用的思考强度。 |
| `cwd` | 进程工作目录 | 交给被委派智能体的工作目录。 |
| `env` | — | 仅注入给 CLI 子进程的额外环境变量。 |

### 走代理

在 patch 行里设置 `env`。只影响 `agy` 子进程——宿主环境和你的系统代理完全不受影响：

```yaml
    env:
      HTTPS_PROXY: http://127.0.0.1:10812
      HTTP_PROXY: http://127.0.0.1:10812
      NO_PROXY: 127.0.0.1,localhost,::1
```

## `agy` 工具

```
agy(task, cwd?, model?, effort?)
```

| 参数 | 含义 |
| --- | --- |
| `task` | 要委派的独立任务。 |
| `cwd` | 被委派智能体的工作目录。 |
| `model` | `neon`、`hydrogen`、`carbon`、`claude-sonnet`、`claude-opus`。 |
| `effort` | `low`、`medium`、`high`、`xhigh`。 |

返回最终答案、思考链、被委派智能体用过的工具列表，以及一行带模型、强度和耗时的页脚。

## 额度组件

位于左侧栏底部、Settings 旁边的一个圆环。环内数字是所有额度窗口中**剩余最少**的那个百分比。配色：≥50% 绿色，20%–49% 琥珀色，<20% 红色。

![展开后的额度明细](docs/quota-panel.svg)



点击展开完整明细：每个窗口一行，含分组、重置时间和进度条。重置时间未知的窗口显示 — 而不是日期。

明细面板以圆环自身的边界矩形为锚点向右展开，因此窄侧栏也不会把它裁掉。

## 设置页

**设置 → Antigravity** 是配置和检查这个工具的地方。



![Antigravity 设置页](docs/settings.svg)



- **运行状态** 显示插件实际解析到的值：CLI 路径、单轮超时、是否为子进程设置了代理、有多少模型可用。它反映的是实时配置而不是你写下的默认值，因此 `command` 配错时，在调用工具之前就能看见。

- **默认参数** 设置模型、思考强度和默认工作目录。没有改动时保存按钮保持禁用，保存后显示「已保存」，有未保存改动时会提示。

- **订阅额度** 重复左侧栏的额度表，带手动刷新、页面打开时每分钟自动刷新的选项，以及一个「重新读取」按钮用来重新拉配置。



这三块读的是组件用的同样两个 HTTP 路由，所以页面上不会出现工具不会照做的值。

## 注意事项与限制

- **工具是阻塞的。** 一次 `agy` 调用约 3–15 秒，取决于模型和任务。
- **一次调用一个任务。** ACP 流程每次开新会话，没有后续追问。
- **工具结果不流式输出。** 答案和思考链在整轮结束后一次性返回。
- **额度窗口随套餐不同。** CLI 没有数据时，某些窗口的重置时间会报 `1970-01-01`，组件对这类显示 `—`。

## 合规说明

本插件通过官方支持的接口使用**未经修改**的 Antigravity CLI：headless CLI 和 ACP 服务。它不修改 `agy.exe`，不提取凭据，不暴露任何模型端点。

它**不是**网关。它不把 ACP 转成 OpenAI 兼容接口，不汇聚账号，也不允许宿主智能体循环之外的任何东西发起逐 token 补全。被委派的智能体保留自己的 harness 和自己的循环；本插件只读取那个智能体发出的内容。

这个区分就是关键。把智能体包起来是 Antigravity 条款允许的；把它的 harness 当作外部循环的裸模型代理来改造是不允许的。

## 许可证

GPL-3.0-or-later，见 [LICENSE](LICENSE)。

本程序是自由软件：你可以依据自由软件基金会发布的 GNU 通用公共许可证条款
（第 3 版，或你选择的任何更新版本）重新发布和/或修改它。
