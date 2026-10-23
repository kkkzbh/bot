# 任务委派：把活交给 Codex

日期：2026-10-23。问题：外循环要能发图片和 Word、PDF 等文件，但它自己不写文件。决定由外循环把任务派给 Codex，在任务目录里产出文件。外循环要能派任务、管理任务会话、追问，并在交付前检查结果。需要回答几件事：Codex 用命令行、SDK 还是 app-server；模型通过 bash 还是专门的工具派任务；任务状态怎么保存、怎么通知回来。

相关：[多类消息](multimodal-send-2026-10-23.md)、[Grok Bot 与 Dots 调研](always-on-agent-products-2026-10-21.md)、[运行中途收到新消息](mid-turn-input-2026-10-22.md)。

## 来源

| 对象 | 依据 | 类型 |
| --- | --- | --- |
| Codex CLI 0.157.1 | 本机 `codex --help`、`codex exec --help`、`codex app-server generate-ts` 生成的协议类型 | 一手 |
| Codex TypeScript SDK 0.164.0 | npm 包 `@openai/codex-sdk` 的 `dist/index.js`、`index.d.ts`、README | 源码 |
| Codex app-server 实测 | 本机脚本，2026-10-23，见下文“实测” | 一手 |
| Hermes Agent | 本机源码 `~/code/hermes-agent`（提交 667b232）：`tools/delegate_tool.py`、`tools/async_delegation.py`；技能 `~/.hermes/skills/autonomous-ai-agents/codex/SKILL.md` | 源码 |
| Claude Code（桌面版） | 本会话可用的 `Agent`、`SendMessage`、`start_session` 等工具的说明 | 一手（工具说明原文） |
| Grok Bot、Dots | [Grok Bot 与 Dots 调研](always-on-agent-products-2026-10-21.md)；[Grok Bot 文档《Files and results》](https://docs.x.ai/grok-bot/files-and-results)；[Dots 隐私与安全 FAQ](https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs)、[Flavio Copes 的 Dots 解读](https://flaviocopes.com/openai-dots/) | 官方文档、二手整理 |
| Claude Duet | [Get started with Claude Duet](https://support.claude.com/en/articles/17631495-get-started-with-claude-duet) | 官方 |
| Pi | npm 包 `@earendil-works/pi-coding-agent` 1.4.0：`dist/core/tools/`、`docs/cli.md`、`docs/how-pi-works.md` | 源码与文档 |

## 别人怎么委派

### Hermes：`delegate_task` 工具

- **形式**：一个工具。`tasks` 数组里每项是一个子智能体，带 `goal`、`context`、可选的 `output_schema` 和 `images`。`action` 取 `spawn`、`list`、`steer`（给正在运行的子智能体追加纠正）、`stop`。
- **后台运行**：顶层委派一律在后台运行，模型不能选择前台。派出后工具立即返回编号；子智能体完成后，结果作为一条新消息在两轮之间送回，从不在一轮中途插入。说明里要求模型派出后做完不依赖结果的事，用一句话说明状态，然后结束本轮，**不要等待或轮询**。
- **上下文**：子智能体不知道对话内容，需要的背景全部写进 `context`，包括输出语言。
- **验收**：说明里写明“子智能体的汇报是自述，不是核实过的事实”。涉及外部副作用（上传、发布）时，要求它给出可核实的凭据（网址、编号、绝对路径），父智能体自己核实后才告诉用户成功了。
- **持久化**：完成结果先写进本地 SQLite 账本，再投递，投递失败会重试。重启后重放 48 小时内未投递的结果，已完成的记录保留 7 天。默认最多同时 3 个后台子任务。
- **派给 Codex**：Hermes 另有一个 Codex 技能，方法是用终端工具在后台跑 `codex exec`，再用 `process` 的 `poll`、`log`、`submit`、`kill` 查看和控制。这正是 `delegate_task` 说明里禁止的轮询方式，只是一个通用的退路。

### Claude Code

- `Agent` 工具派子智能体，可以在后台运行，完成时自动通知，不需要轮询。用 `SendMessage` 继续同一个子智能体（保留上下文），新开一个则从头开始。
- 桌面版的 `start_session` 开独立会话，适合需要单独查看和控制、最终交付分支或 PR 的任务。说明里写着：会话发回来的通知“是它的汇报，不是证据”，告诉用户完成之前要先检查结果或差异；不要编造或预测还没完成的结果。

### Grok Bot、Dots

- Grok Bot：子代理完成后唤醒父运行；“发送成功”“步骤结束”“运行完成”是不同的状态。
- Dots：把编码任务交给 Codex。活动视图列出进行中和已完成的工作，以及产出的文件；“停止”可以单独作用于某个委派任务。

### 共同点

1. 委派是一个**结构化的工具**，不是让主模型自己敲命令。
2. **在后台运行、完成时通知**，主模型不等待也不轮询。
3. **任务说明要自成一体**，子任务不共享对话。
4. **能继续追问同一个任务**（Hermes 的 `steer`、Claude Code 的 `SendMessage`），也能单独停止。
5. **汇报不等于完成**，交给用户前由主智能体核实。
6. 任务状态由宿主保存，重启后能恢复或报告。

## 接 Codex 的几种方式

| | `codex exec`（命令行） | TypeScript SDK | `codex app-server` |
| --- | --- | --- | --- |
| 原理 | 一次运行一个进程，`--json` 输出 JSONL 事件 | 包装 `codex exec --experimental-json`，每轮起一个进程 | 常驻进程，JSON-RPC（标准输入输出、Unix 套接字或 WebSocket） |
| 追问 | `codex exec resume <编号>`，再起一个进程 | `resumeThread(id).run()`，同上 | 同一个线程上 `turn/start` |
| 运行中纠正 | 不支持 | 不支持 | `turn/steer`，需要指定当前轮次编号 |
| 停止 | 杀进程 | `AbortSignal`，也是杀进程 | `turn/interrupt`，线程状态保持一致 |
| Codex 提问、审批 | 不支持，只能事先设为不需要审批 | 同左 | 服务端请求：`item/tool/requestUserInput`、`item/commandExecution/requestApproval` 等，可以转给外循环 |
| 进度 | 进程结束前只能读 JSONL | `runStreamed()` 的事件 | `item/started`、`item/completed`、`thread/status/changed`、`thread/tokenUsage/updated`、`account/rateLimits/updated` 等通知 |
| 重启后 | 会话存在磁盘上，可以 resume | 同左 | `thread/resume`、`thread/read` 读历史 |
| 结构化结果 | `--output-schema` | `outputSchema` | `turn/start` 的 `outputSchema` |
| 图片输入 | `-i` | `local_image` | `UserInput` 的 `localImage` |
| 稳定性 | 稳定的命令行 | 正式包 | 标为实验性质，协议随版本变；可以用 `generate-ts` 按版本生成类型 |

Codex 0.157.1 没有 `codex mcp-server` 子命令，以 MCP 工具方式接入这条路不通。

**建议用 app-server。** 外循环的需求正好是它多出来的那几项：追问在同一线程上进行；运行中可以纠正和中断；Codex 提问或请求审批时能转给外循环；有实时状态供网页显示。SDK 和 `exec` 每轮一个进程，Codex 卡住要问问题时无法回答，只能事先关掉审批。实验性质的风险用两个办法控制：固定 Codex 版本，并在宿主里写一层适配，核心只认自己的任务接口。

### 实测（2026-10-23，本机）

用一个 60 行的脚本，通过标准输入输出启动 `codex app-server`，依次调用 `initialize`、`thread/start`（任务目录作为 `cwd`，`approvalPolicy: never`）和 `turn/start`（“在当前目录创建 hello.md……”）：

1. **协议能用。** 依次收到 `thread/started`、`thread/status/changed`（active）、`turn/started`、`item/completed`（用户消息、过程说明、命令、最终回答）、`thread/status/changed`（idle）、`turn/completed`。最终回答的 `phase` 是 `final_answer`，过程说明是 `commentary`。
2. **模型要显式指定。** 第一次用的是用户配置里的 `gpt-6.1-sol`，返回 400，说明这个账号不能用这个模型。本机 Codex 登录的是 ChatGPT 免费账号，`model/list` 只有 `gpt-6-luna`（默认）、`gpt-5.6-terra`、`gpt-5.6-luna`。改用 `gpt-6.1-luna` 也被拒绝，原文是 “The 'gpt-6.1-luna' model is not supported when using Codex with a ChatGPT account.”。magpie 上也没有 `gpt-6.x` 模型。失败原因完整写在 `turn/completed` 的 `error` 里，可以原样保存。
3. **本机的 Codex 沙箱建不起来。** `workspace-write` 下 Codex 的命令都失败，报“cannot establish app-server socket mount isolation”。一开始以为是嵌套在 Claude Code 的沙箱里造成的，移到沙箱外后文件也建好了，就当成了“正常”。实现后复查才发现，命令在沙箱外同样失败，是 Codex 改用其他写文件的方式完成的；`codex sandbox -- ls` 直接运行、换干净的 `CODEX_HOME` 也一样失败。所以 Codex 的沙箱在本机不可用，缺省改为 `danger-full-access`，见下文“已定”。
4. **能产出文件。** 两次都建好了 `hello.md`，内容正确（8.5 秒，`effort: low`；27.8 秒，`effort: high`，命令失败后改用其他方式）。
5. **改动通知不全。** Codex 用 shell 命令写的文件，没有对应的 `fileChange` 事件。产出清单不能只靠事件，见下文“产出与交付”。
6. **会继承用户配置。** 启动时加载了用户配置里的 15 个 MCP 服务和钩子。任务运行器应该用独立的 `CODEX_HOME`（单独的 `config.toml`，不带 MCP 和钩子），在里面单独登录一次。

## 用 bash 跑 Codex，还是用任务工具

外循环有 `bash`（见“外循环自己的工具”），技术上可以直接在 bash 里跑 `codex exec`。**派任务仍然用专门的任务工具**，bash 只用来做外循环自己的事。理由：

- **生命周期**：任务进程、重启恢复、完成通知应该由宿主负责并写进数据库。用 bash 时，这些状态只存在于进程表和模型的记忆里。
- **不轮询**：用 bash 跑后台任务，模型得反复查看输出（Hermes 的 Codex 技能就是这样）。用工具时，完成后由宿主唤醒外循环。
- **结构化**：app-server 给出结构化事件。用 bash 只能从终端输出里猜状态。
- **主流做法**：Hermes 的 `delegate_task`、Claude Code 的 `Agent`、Codex 自己的多智能体工具、Grok Bot 的子代理都是工具。这些产品同时也有 shell，两者并不冲突：shell 做眼前的小事，委派交给有生命周期管理的工具。

做事方式里写明：要派给 Codex 的活用 `task_start`，不要在 bash 里直接运行 `codex`。

## 设计

### 给模型的工具

```ts
task_start({
    title: string,      // 简短标题，网页上显示，通知里引用
    brief: string,      // 自成一体的任务说明：要什么、给谁、什么格式、什么语言
    files?: string[],   // 交给任务的文件：文件库编号或工作区路径，复制进任务目录；图片同时作为图片输入
}) → '已派出任务 t_12「整理周报」。完成、出错或它有问题要问时会通知你。'

task_send({ task_id: string, message: string })
// 正在运行时作为纠正插入（turn/steer）；空闲时开始新一轮（turn/start），用于追问和返工

task_stop({ task_id: string })
// 中断当前一轮（turn/interrupt），保留已经做完的部分
```

- **只有三个工具。** 当前模型更依赖明确、少量的选择。查看状态不需要工具：每次运行开始时，在提醒里列出进行中的任务（编号、标题、状态、已用时间）。这和现在把笔记快照放进提醒的做法相同，不影响缓存。
- **不提供等待工具。** 和 Hermes 一样，派出后告诉对方一声，然后结束本轮。
- **`brief` 要自成一体。** 工具说明里写明 Codex 看不到对话，需要的背景、对方的要求和输出格式都要写进去。

### 通知

任务的变化作为一条新的入站事件送回外循环，来源是新增的 `task`。事件在两轮之间唤醒一次运行，不打断正在进行的一轮，这与“运行中途收到新消息”的规则一致。通知有四种：

| 时机 | 内容 |
| --- | --- |
| 一轮完成 | Codex 的最终回答，以及**宿主核实过的交付清单**（见“产出与交付”）、用时、token |
| 失败 | 失败阶段和具体原因，例如模型不可用、额度用完、超时，原样保留上游的错误信息 |
| Codex 提问 | 问题原文。外循环可以自己回答（`task_send`），也可以转问对方（`send`） |
| 中断 | 被谁中断（对方、外循环、宿主重启），已完成的部分 |

需要审批的操作先不支持：`approvalPolicy` 设为 `never`，用沙箱限定 Codex 只能写任务目录。以后要放开时，再把审批请求转给对方确认，参考 Claude Duet 和 Dots 的分级审批。

### 产出与交付

**别人的做法：**

| 产品 | 交付物怎么确定 | 怎么交给用户 | 谁来核实 |
| --- | --- | --- | --- |
| Grok Bot | Cloud Agent 在**最终报告里引用**的图片、视频和其他文件 | Bot 把这些文件复制到自己的电脑上，附在回复里；Cloud Agent 的卡片上显示同样的文件。中间材料留在共享的 `/workspace`，但对话里要有最终结果或指向它的链接 | 文档建议要求可核实的证据：来源链接、截图、输入输出文件名、操作记录，以及“没能核实的事项”清单；重要的工作要把事实、假设、已做的动作、待批准的动作和未解决的问题分开写 |
| Dots | 每个任务的进度、文件和结果显示在活动视图里 | 把活交给 Codex 或 ChatGPT Work，先检查返回的结果，再向用户汇报；Codex 任务是独立的线程，用户可以直接打开和引导 | Dots 先检查一遍；官方提醒“运行结束不代表结果正确”，用户自己看 diff 和测试输出 |
| Claude Duet | 较大的工作产出可以审阅和编辑的文件（研究简报、财务模型、幻灯片、看板），放在 Make 标签页 | 任务完成或需要决定时在主对话里通知；给出数字或摘要时注明来自哪封邮件、哪个文件 | 它可以提示任务看起来完成了，但**只有用户能把任务标为完成** |
| Claude（claude.ai） | 模型在 `/home/claude` 里工作，把成品复制到 `/mnt/user-data/outputs` | 调用 `present_files` 指定要交的文件 | 用户 |

共同点：**交付物由执行者明确指出**（引用、成品目录或 `present_files`），不是“目录里变了什么就交什么”；**宿主把它们收集起来，放在固定的位置显示**；**核实靠可检查的证据，最后由用户把关**。

我上一版的做法是用 `git status` 列出任务目录里所有新建和修改的文件，问题在于：

- 草稿、临时文件、下载的依赖、生成过程中的中间图都会混进来，分不清哪个是成品；
- 清单只说明“有这些文件”，不说明“哪个是给对方的、它是什么”。

**改成下面这样，更接近上面几家：**

1. **成品放进 `outputs/`。** 任务目录分两块：Codex 随便用的工作区，以及放成品的 `outputs/`，与 Claude 的 outputs 目录、Managed Agents 的 `/mnt/session/outputs/` 相同。任务说明的固定部分（宿主自动加，不靠外循环每次写）要求 Codex 把要交付的文件放进 `outputs/`。
2. **最终报告指出交付物。** 用 `turn/start` 的 `outputSchema` 要求最终回答是结构化的：

   ```ts
   {
       summary: string,                                      // 做了什么
       deliverables: { path: string, description: string }[], // outputs/ 里的成品和用途
       checks: string[],                                     // 自己做过的检查，例如“打开 docx 确认有 3 节”
       unresolved: string[],                                 // 没做完、没核实、需要对方决定的事
   }
   ```

   这对应 Grok Bot 的“报告里引用的文件”和它建议的“没能核实的事项”。
3. **宿主核实并登记。** 一轮结束后，宿主检查每个 `deliverables` 路径：在 `outputs/` 内、文件存在、记录大小和真实类型（看文件头，不看扩展名），然后把文件登记进文件库，得到文件编号。报告里提到但不存在的文件，以及 `outputs/` 里有但报告没提到的文件，都在通知里单独列出。
4. **通知里给外循环的是核实后的清单**：文件编号、名字、类型、大小、用途，加上 `checks` 和 `unresolved`。外循环 `send` 时直接引用文件编号。
5. **其他改动只做记录。** 任务目录仍然 `git init`，每轮结束提交一次。`git status` 的结果只在网页的任务详情里显示，供排查，不作为交付清单。

### 检查交付

做事方式加一条：“任务的汇报是它自己说的。发给对方之前，先看一下交付的文件：图片看一眼，文档读一下要点，有问题就用 `task_send` 让它改；报告里有没核实的事项，要告诉对方。”

- 外循环查看交付物的办法见下文“外循环自己的工具”：图片用 `read` 直接看；PDF 和 Word 先用 `bash` 转成文字再读；需要看版面时，用 `pdftoppm` 把某一页渲染成图片，再用 `read` 看。
- 不要求外循环每次都检查全部内容。核实分两层：宿主核实文件确实存在、类型正确；外循环看内容是否回答了对方的要求。和 Duet 一样，最后由对方判断结果对不对。

### 存储

- **任务目录**：`<数据目录>/workspace/<人>/tasks/<任务编号>/`，其中 `outputs/` 放成品。建任务时 `git init`。Codex 的 `cwd` 指向这里，沙箱只允许写这里。
- **数据库**：
  - `tasks`：编号、所属的人、标题、说明、执行者（`codex`）、Codex 线程编号、状态（运行中、空闲、等待回答、已完成、失败、已停止）、目录、创建和更新时间；
  - `task_turns`：每一轮的输入（谁、说了什么）、状态、最终回答、产出清单、token、错误。
- Codex 自己保存完整过程（线程不设为 `ephemeral`）。网页需要看细节时用 `thread/read` 读取，我们不重复保存。
- **发出文件**：交付物在一轮结束时已经登记进文件库，外循环用 `send` 的 `{type: 'file', file: '<文件编号>'}` 发出。`file` 既可以是文件编号，也可以是工作区路径，见 [多类消息](multimodal-send-2026-10-23.md)。

### 进程与恢复

- 宿主启动时拉起一个 `codex app-server` 子进程（标准输入输出），所有任务共用。使用独立的 `CODEX_HOME`，不连用户自己的 app-server 守护进程。
- 账号直接用本机已经登录的 Codex 账号，不另外登录。用独立的 `CODEX_HOME` 时，只链接现有的 `auth.json`，配置文件单独写。
- 模型和推理强度从配置读，不用 Codex 的默认值。目标是 `gpt-6.1-luna` 加 `high`，但当前账号不支持这个模型（见“实测”），在换账号之前先用 `gpt-6-luna` 加 `high`。改配置就能切换。
- 允许 Codex 联网：沙箱仍然是 `workspace-write`，只写任务目录，同时打开网络访问（沙箱策略的 `networkAccess`）。
- 同时运行的任务数设上限（先定 2 个），每轮设超时。
- 记录 `account/rateLimits/updated` 的额度信息。免费账号额度有限，额度用完要作为失败原因写清楚。
- 宿主重启时，app-server 随之退出，正在进行的一轮中断。启动后把这些任务标为“中断”，通知外循环；需要继续时用 `thread/resume` 恢复线程，再开始新一轮。

### 网页

- 活动页新增任务列表：标题、状态、用时、最近一条进展。
- 任务详情：Codex 的过程（说明、命令、文件改动），运行中通过推送实时更新；产出文件可以预览和下载；有停止按钮。
- 对话页不显示任务细节，只显示外循环发出的消息和文件。

### 核心与宿主的分工

- 核心（`src/core`）定义任务接口和三个工具：开始、发消息、停止，以及“一轮结束”“提问”“失败”等回调。核心不认识 Codex。
- 宿主（`src/host/tasks/codex.ts`）实现这个接口：管理 app-server 进程、JSON-RPC、事件转换、任务目录和 git 操作。
- 以后换成别的执行者（Claude Code、本机脚本），只需要再写一个宿主实现。

## 外循环自己的工具

什么都派任务太重了：一个 Codex 任务至少要十几秒到几十秒，还会占用额度。只是看一眼对方发来的 PDF、读一下 Word 的要点、把一段文字存成 Markdown 文件发出去，外循环应该能自己做。

### Pi 的做法

Pi（`@earendil-works/pi-coding-agent` 1.4.0，看的是 npm 包里的代码和文档）是一个刻意保持最小的智能体：

- **默认 4 个工具**：`read`、`bash`、`edit`、`write`。另有 `grep`、`find`、`ls` 可以按需打开，例如只读审查时用 `--tools read,grep,find,ls`。
- **`read` 一个工具读所有文件**：文本按行读，默认最多 2000 行或 50 KB，用 `offset` 和 `limit` 继续读；图片（jpg、png、gif、webp、bmp）按当前模型的输入限制缩小后作为图片附件返回；模型不支持图片时返回一句说明，不报错。
- **PDF、Word 不在 `read` 里**，靠 `bash` 调用系统里的转换工具。
- **其他能力用扩展加**：扩展可以注册新工具，技能说明需要时才加载。

可以借鉴的是：工具少而通用，`read` 一个入口按文件类型处理，读到的内容有上限并告诉模型怎么继续读。

### 建议的工具

照 Pi 的默认组合，给外循环 `read`、`bash`、`edit`、`write` 四个工具。这样最简单，也不限制外层模型：以后换成更强的模型，不用再改工具（2026-10-23 决定）。

| 工具 | 参数 | 做什么 |
| --- | --- | --- |
| `read` | `file`（路径或文件编号）、`offset?`、`limit?` | 文本和代码按行读，最多 2000 行或 50 KB，结果里写明怎么继续读；图片缩到长边 1568 像素后作为图片返回。和 Pi 一样，`read` 不处理 PDF 和 Office 文档 |
| `bash` | `command`、`timeout?` | 在工作区里执行命令，返回合并的标准输出和错误输出、退出码、用时。PDF、Word 等文档用命令转换，例如 `pdftotext`、`pdftoppm`（把某页渲染成图片，再用 `read` 看）、`pandoc`、LibreOffice，本机都已安装 |
| `edit` | `file`、`edits: {oldText, newText}[]` | 精确替换，每个 `oldText` 在原文件里必须唯一、互不重叠，照 Pi |
| `write` | `file`、`content` | 写文本文件，没有就创建，有就覆盖，自动建目录 |

- **路径**：相对路径以这个人的工作区为起点。外循环不用沙箱，绝对路径也可以访问。对方发来的图片和文件可以直接用文件编号读。
- **超时**：Pi 的 bash 默认不设超时。外循环是常驻的，一条卡住的命令会让这次运行一直挂着，对方的新消息也要排队，所以缺省 120 秒，模型可以设得更长，最长 10 分钟。更久的活派任务。
- **停止**：对方停止运行时，结束整个进程树，与 Pi 一样。
- **输出**：超过 2000 行或 50 KB 时只保留最后一段，完整输出存到工作区里的文件，结果里给出路径，照 Pi。
- **环境变量**：命令继承宿主的环境，但要去掉密钥：从 `.env.local` 读入的变量，以及名字里带 `KEY`、`TOKEN`、`SECRET`、`PASSWORD`、`COOKIE` 的变量都不传。命令的输出会写进对话记录，也会显示在活动页上，按照项目要求，不能把密钥带出来。
- **系统提示词的环境段**写明本机系统、工作区路径，以及常用的转换工具，模型才知道 PDF 和 Word 怎么处理。这一段和渠道说明一样，内容固定，不影响缓存。
- **活动页**显示每条命令和它的输出，与现在显示笔记工具调用一样。
- **界线**：几条命令能做完的事外循环自己做，例如看对方发来的 PDF、把一段内容写成 Markdown 文件、用 `pandoc` 转一下格式。要长时间运行、需要反复修改调试、或者产出要认真检查的复杂文件时，派任务。这条写进做事方式。
- 这四个工具和 `send`、笔记工具、任务工具一样，固定写在工具定义里，不随任务变化。

## 分几步做

1. 外循环自己的 `read`、`bash`、`edit`、`write`，以及文件库和工作区。它们不依赖 Codex，接上后就能处理对方发来的图片和文件，也能自己写简单的文件发出。
2. 宿主侧的 Codex 适配、任务目录和 `tasks` 表；先用测试脚本在本机跑通“开始、完成、追问、停止”，以及 `outputs/` 和结构化报告的核实，不接模型。
3. 三个任务工具、`task` 来源的通知事件和提醒里的任务列表，用真实模型试几个任务：写一份 Markdown 报告、生成一张图表 PNG、生成一份 Word 文档。
4. 网页的任务列表和详情。
5. 接上 `send` 的 `file`、`image`，完成“派任务、检查、发给对方”的整条路径。
6. 加评测：哪些事自己做、哪些事派任务；说明是否自成一体；派出后是否结束本轮而不是编造进度；发出前有没有检查交付物；Codex 提问时能否正确转达。

## 已定（2026-10-23）

- **只在本机运行。** 先不考虑 km6 上怎么部署 Codex。
- **账号**：用本机已经登录的 Codex 账号。
- **模型**：目标 `gpt-6.1-luna` 加 `high`。当前账号不支持，先用 `gpt-6-luna` 加 `high`。
- **联网**：允许。
- **沙箱**：外循环和宿主不使用沙箱。Codex 原定用 `workspace-write`，但本机的 Codex 沙箱建不起来（见“实测”第 3 条），`QQBOT_CORE_CODEX_SANDBOX` 缺省为 `danger-full-access`，沙箱可用后可以改回 `workspace-write`。
- **外循环的工具**：照 Pi 给 `read`、`bash`、`edit`、`write`，不为当前模型削减能力。

## 实现后的调整（2026-10-23）

实现和验收记录见 [多类消息与任务委派本机验收](../validation/multimodal-tasks-2026-10-23.md)。和上文设计不同的地方：

- **隔离个人配置**：用户的 Codex 配置带着插件、MCP 服务、浏览器和电脑操作、钩子和子代理，任务继承它们时会调用个人配置里的工具。app-server 启动时用 `--disable` 关掉这些功能、`-c mcp_servers={}` 去掉 MCP 服务，不另建 `CODEX_HOME`（另建要复制登录信息，令牌刷新后两边会不一致）。`code_mode_host` 是执行命令的方式，不能关。
- **交付物路径**：Codex 报告里会写绝对路径，核实时相对路径和 `outputs/` 内的绝对路径都接受。
- **派完任务要说一声**：`task_start` 的结果里加上“现在用 send 告诉对方一声，然后结束本轮”。没有这句时，评测里一半的情况派完任务直接写文字，对方收不到。
- **上限**：外循环用工具做事要多几步，步数上限从 8 提到 16，单轮 token 上限从 8 万提到 20 万。

## 待定

- 换成支持 `gpt-6.1-luna` 的账号，或确认这个模型的正确名称。
- 交付物登记进文件库后，任务目录里的原文件是否保留：目前两边都保留。
