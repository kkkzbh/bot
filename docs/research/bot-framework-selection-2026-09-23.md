# 聊天与任务型机器人框架选型调研

调研日期：2026-09-23。目标：作为具有持续人格、记忆和关系的独立角色存在，能够参与群聊和私聊，也能完成任务，同时显著降低自维护核心代码的负担。

本文是资料选型，未部署候选、未做聊天效果或任务成功率实测。功能事实主要来自项目维护者文档、官方仓库和发布记录；排序和维护成本判断是结合本项目目标的工程推断。主分支文档可能领先稳定版本，实验时应固定版本再核验。

## 结论

建议将替换当前 ChatLuna 深度定制分支作为本轮改造的优先方向，停止把新增需求继续堆进其核心。第一批验证 MaiBot 与 AstrBot：前者验证角色与群聊体验，后者验证完整能力与维护成本。OpenClaw、Hermes 作为任务型助手的对照；Neo-MoFox 保持观察。

这不等于资料已经证明某个替代品效果更好。当前判断依据是产品目标与架构匹配：我们希望将通用运行机制交还给有相同目标的上游，只维护人设、业务工具和少量正式插件。

当前 QQBot 已自行实现主对话循环、活动上下文、压缩和发送检查点，通过 ChatLuna 的模型与工具接口运行。继续维持双仓库核心改动，会持续承担两边状态、类型和模块边界的集成工作。详见 [自然对话核心](../architecture/dialogue-core.md)。此前本地 Git 审计得到的 49 个提交，是相对本地上游引用的差异，不能用来表示与今天最新上游的差异。

## 当前生态分布

没有找到可信的机器人实际部署量或市场份额统计。因此下面呈现路线、公开生态迹象和项目定位，不将 GitHub Star 转换为用户数。

| 路线 | 代表 | 适合解决的问题 | 对本项目的意义 |
| --- | --- | --- | --- |
| 面向 IM 的一体化 AI 机器人 | AstrBot、LangBot | 消息平台接入、模型、工具、插件、后台 | 比较直接的 ChatLuna/自有 AI 管理层替代候选 |
| 面向群聊角色的交互智能体 | MaiBot、Neo-MoFox | 发言时机、人格、记忆、表达、群体关系 | 更直接对应用户的产品目标 |
| 持续运行的个人任务助手 | OpenClaw、Hermes、nanobot | 记忆、工具、任务、自动化、多消息入口 | 执行能力和长期助手机制的对照 |
| 通用消息机器人框架 | Koishi、NoneBot | 事件、适配器、插件、命令 | 可以承载业务；单独换到这一层不会自动补齐人格和任务机制 |
| 可定制的小型 Agent 宿主 | NanoClaw | 容器化 Agent、按个人需求修改 | 项目明确鼓励维护自己的定制分支，与当前减轻自维护的目标存在冲突 |

依据：[AstrBot](https://github.com/AstrBotDevs/AstrBot)、[LangBot](https://github.com/langbot-app/LangBot)、[MaiBot](https://github.com/Mai-with-u/MaiBot)、[Neo-MoFox](https://docs.mofox-sama.com/)、[OpenClaw](https://github.com/openclaw/openclaw)、[Hermes](https://github.com/NousResearch/hermes-agent)、[nanobot](https://github.com/HKUDS/nanobot)、[Koishi](https://koishi.chat/zh-CN/)、[NoneBot](https://nonebot.dev/)、[NanoClaw](https://github.com/nanocoai/nanoclaw)。

本次读取的 GitHub 页面显示：AstrBot 约 40.9k Stars，LangBot 约 18.0k，MaiBot 约 6.0k，Neo-MoFox 约 101；OpenClaw 约 390.3k，Hermes 约 248.2k。搜索缓存与页面即时数字存在差异，这些只作关注度量级参考，跨受众、跨项目年龄不可直接比较质量。[各仓库页面见上]

本次读取官方 releases.atom 的前三项，观察到 AstrBot v4.28.1、MaiBot 1.2.5、Hermes v0.21.4 的记录在 2026 年 9 月更新；LangBot 有 4.11.0 beta 记录，Neo-MoFox 最新显示 1.2.0-rc.2。Atom 的 updated 是条目更新时间，不能当作严格发布日期；候选拥有发布记录也不能证明无回归。正式试验应从 releases 页面选择明确的稳定标签。

## 候选分析

### MaiBot：最贴近角色目标，优先验证聊天体验

官方目标直接指向自然参与群体对话、表达学习以及对人的持续理解。更有价值的是已文档化的机制：Planner 决定何时说话、回复谁、调用哪些工具；Replyer 负责最终表达。发言配置包含群聊/私聊频率、新消息触发方式、规划阶段新消息打断、等待和不回复后的退避。[项目](https://github.com/Mai-with-u/MaiBot)、[模型配置](https://docs.mai-mai.org/manual/configuration/model-config)、[聊天配置](https://docs.mai-mai.org/manual/configuration/bot-config)

A_Memorix 提供长期记忆配置，支持按聊天流划分检索范围和共享组；人物画像与聊天记忆有不同的作用范围。不能把“跨平台同一人格”直接等同于“所有私聊和群聊共享全部信息”。这是产品行为的必要验收项。[记忆配置](https://docs.mai-mai.org/manual/configuration/amemorix-config)

当前文档提供 MCP 工具接入与插件系统，因此它具备任务扩展入口。QQ 有 NapCat 适配器；能否直接连接本项目现有 LLBot，需要核对 OneBot 事件、文件和语音行为，尚未验证。[MCP 配置](https://docs.mai-mai.org/manual/configuration/mcp-config)、[NapCat 适配器](https://docs.mai-mai.org/manual/adapters/napcat)

限制：官方模型配置说明一次典型回复触发 3–6 次 LLM 调用。角色相关流程可能改善表达，也可能增加延迟、成本与调参工作，不能假定更快。MCP 可调用工具证明了扩展能力，尚不能证明长任务持久化、任务中继续聊天、取消、恢复和文件交付满足我们的要求。

判断：角色体验第一候选；任务可靠性和日常聊天延迟是必须通过的关卡。

### AstrBot：完整平台候选，优先验证维护成本

上游提供 QQ 等 IM 接入、模型、工具调用、MCP、Skills、上下文压缩、知识库、WebUI 和 Agent 沙盒。官方宣称有 1000+ 插件，这表示可选扩展规模，不代表每个插件都活跃或可组合。[项目说明](https://github.com/AstrBotDevs/AstrBot)

正式插件钩子覆盖模型请求、工具调用前后等位置，业务能力可注册为工具。相比直接修改核心，这为我们保留较小的扩展边界提供条件。[插件事件 API](https://docs.astrbot.app/dev/star/guides/listen-message-event.html)

自然参与群聊、长期记忆、自学习等能力的一部分来自社区插件。官方首页也明确把主动交流、记忆和人物相关能力放在插件生态中介绍。原生 Proactive Agent 文档主要描述未来任务/定时唤醒，页面仍标记实验性；这与实时判断群聊中何时接话是不同机制。[首页](https://astrbot.app/)、[主动能力](https://docs.astrbot.app/use/proactive-agent.html)

已找到实际的群聊增强插件，其作者提供读空气、注意力、与自学习插件配合的说明，同时列出提示词注入、工具参数串扰和插件兼容排查。说明这种组合确实存在，也说明插件组合不能视为零维护。[group_chat_plus](https://github.com/Him666233/astrbot_plugin_group_chat_plus)

沙盒文档列出 Shipyard / Shipyard Neo，涉及额外服务和会话生命周期配置。应核对现有 Fedora/Podman 部署环境的支持情况，再估计运维成本。[沙盒说明](https://docs.astrbot.app/use/astrbot-agent-sandbox.html)

判断：完整能力和减少自有后台/执行环境代码的主要候选。先测试原生能力加最小插件集合；若为了自然聊天需要重新接管整条 Agent 循环，应降低优先级。

### OpenClaw 与 Hermes：任务型对照

OpenClaw 提供长期运行的 Gateway、会话、人格文件和记忆机制。SOUL.md 定义语气、立场和风格，记忆有持久文件、检索和整理机制。这些对持续角色有借鉴价值，实际群聊表现仍需验证。[架构](https://docs.openclaw.ai/concepts/architecture)、[人格](https://docs.openclaw.ai/concepts/soul)、[记忆](https://docs.openclaw.ai/concepts/memory)

Hermes 提供持久记忆、历史搜索、从任务经验形成 Skills、定时任务和执行后端。它值得作为“任务中学习、长期使用”的对照，文档中的自我改进宣称不等于本次已经测得学习收益。[项目](https://github.com/NousResearch/hermes-agent)

QQ 接入必须单独判断：本次查到的 OpenClaw 官方 QQ 插件和 Hermes QQ 文档均使用腾讯官方 Bot API。OpenClaw 有社区 NapCat/OneBot 插件，但需要单独审查维护、消息能力和升级适配，不能将官方 QQ 支持直接视为当前个人号链路的平替。[OpenClaw QQ](https://docs.openclaw.ai/channels/qqbot)、[Hermes QQ](https://hermes-agent.nousresearch.com/docs/zh-Hans/user-guide/messaging/qqbot)、[社区 OneBot 实现](https://github.com/RicterZ/Openclaw-NapcatQQ)

判断：如果完整试验发现它们同时满足对话和任务，可以进入主候选；现阶段资料不足以把它们排为当前 QQ 群聊场景的第一选择。

### 其他候选的取舍

- **LangBot**：上游明确提供 IM 接入、Agent、RAG、MCP、Skills、沙盒和多 Pipeline，平台与业务接入能力完整。已读资料对工作流和知识库描述更充分；持续角色与群聊参与机制的证据较少，因此本轮排在 MaiBot/AstrBot 之后。这是目标匹配判断，不是断言它无法实现人格。[文档](https://docs.langbot.app/en/insight/guide)
- **Neo-MoFox**：当前文档有 OneBot、Booku 记忆、Skill 管理器及事件驱动 Chatter，设计与需求很接近。应区分当前 Neo-MoFox 与历史 MoFox_Bot 分支，不能将旧版特性、生态和稳定性全部移到新版。当前公开生态较小且 release feed 显示 RC，维护优先的目标下列为观察候选。[内置插件](https://docs.mofox-sama.com/docs/builtin_plugins/)、[当前仓库](https://github.com/MoFox-Studio/Neo-MoFox)
- **nanobot**：上游提供较小的 Agent 核心、记忆、MCP、任务和消息入口，适合阅读和二次集成。当前资料不足以证明其 QQ 自然群聊路径比前两个候选更省工作。[项目](https://github.com/HKUDS/nanobot)
- **NanoClaw**：官方明确把维护自己的 fork、通过改代码完成个性化作为设计方式。虽然代码较小、容器边界清楚，这条维护模式与本轮减少定制分支负担的目标不合。[项目](https://github.com/nanocoai/nanoclaw)
- **Koishi / NoneBot**：是消息与插件基础设施。仅更换这层，人格、记忆、发言决策和任务运行仍需要上层提供。是否保留 Koishi 承载既有校园业务，与是否保留 ChatLuna 是两个独立决定。[Koishi](https://koishi.chat/zh-CN/)、[NoneBot](https://nonebot.dev/)

## 对 ChatLuna 的决策边界

不建议继续当前模式：QQBot 自己持有对话循环，同时为了它修改另一套对话框架的内部实现。问题判断来自当前项目结构及用户反馈，本文没有把聊天体验差归因到某个尚未实测的单一模块。

ChatLuna 可保留为对照基线。如果上游原生版本配合正式插件就能满足目标，且维护投入低于替代者，可以重新进入候选；当前已经拥有的大量 Patch 不应成为继续选择它的理由。

替代品也必须遵守同样约束：优先配置、正式插件和稳定接口。若关键体验要求替换框架的会话循环、修改上下文内部结构或长期维护非公开钩子，则没有达成本轮降低维护成本的目标。

迁移涉及的现有资产至少包括：教务/超星等业务、账号绑定、群级权限、语音、附件与文件交付、模型认证桥接和历史数据。资料选型阶段不承诺这些可以直接搬迁。业务模块可以考虑通过正式工具接口逐步接入；是否暂时保留 Koishi 应在接口审计后决定，避免先重写所有业务。

## 建议的下一轮验证

使用固定版本、相同基础人格和可比较的模型预算，分别配置 MaiBot 与 AstrBot；同时保留框架推荐配置的单独结果，避免只用一种模型设置造成不公平比较。验证环境不启动本地 QQ/OneBot 完整栈；现有生产服务不在资料调研中变更。

| 验证场景 | 要观察的行为 |
| --- | --- |
| 多人交错的日常群聊 | 分清说话人、接对话题，避免机械逐条回答 |
| 无关话题与沉默 | 能保持安静，不靠固定概率制造存在感 |
| 点名、引用、补充与纠正 | 接住隐含指代，及时采用新的信息 |
| 跨天和重启 | 记住有效事实、偏好与约定，纠正后不反复引用旧信息 |
| 群聊与私聊切换 | 人格连续，关系和记忆范围符合设计 |
| 查资料、处理附件、生成文件 | 输出正确、来源可追溯、文件真正交付 |
| 长任务期间继续聊天 | 能接受补充、取消或转向，任务状态不冒充完成 |
| 工具失败和进程重启 | 明确报告失败，恢复后不重复副作用或重复交付 |
| 一次上游升级 | 插件和配置可继续工作，记录实际修复投入 |

记录：人格与接话的人工盲评、误插话次数、遗漏明确请求数、回复延迟中位数/P95、每次有效交流调用数与 token、任务完成与交付成功情况、需要修改的核心文件数、插件数量和升级修复时间。先商定可接受阈值，再决定迁移，避免看到一次好回复就定方案。

架构上先争取一个上游同时满足聊天与常用任务。如果重任务确实超出其能力，再通过公开工具接口接一个执行后端；人格、关系记忆和对外发言应有明确的单一归属，避免两个对话核心各自维护一份人设和历史。

## 来源与检索记录

主要来源为各节就近链接的项目官方仓库、维护者文档以及插件作者仓库。发布记录核对使用以下 feeds：

- [AstrBot releases](https://github.com/AstrBotDevs/AstrBot/releases.atom)
- [MaiBot releases](https://github.com/Mai-with-u/MaiBot/releases.atom)
- [LangBot releases](https://github.com/langbot-app/LangBot/releases.atom)
- [Neo-MoFox releases](https://github.com/MoFox-Studio/Neo-MoFox/releases.atom)
- [OpenClaw releases](https://github.com/openclaw/openclaw/releases.atom)
- [Hermes releases](https://github.com/NousResearch/hermes-agent/releases.atom)

GitHub 未认证 REST API 本次返回 403 rate limit exceeded，因此未使用该 API 统计结果。关注度来自实际读取的仓库页面；没有以搜索结果的过期 fork、排行榜或营销比较文章作为技术结论依据。

原始检索与提取结果保存于工作区 `.runtime/tmp/bot-framework-research-20260923/`，包括候选发现、角色机制、QQ 接入、扩展边界与发布 feed 快照。数字和文档会继续变化，本文件是本次调研快照。
