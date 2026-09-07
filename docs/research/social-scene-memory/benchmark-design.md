# Social Scene Memory：Benchmark 设计

## 1. 评测问题

目标是判断一套 memory 是否提升长期群聊/私聊体验，并分辨提升发生在哪个阶段：

1. 是否保存了正确内容；
2. 是否在需要时找到正确证据；
3. 是否理解证据所属的说话者、群组、时间、回复链和共同知识；
4. 是否选择了合适的使用方式；
5. 最终回复是否自然、准确、符合关系与隐私边界；
6. 这些能力需要多少写入成本、查询成本和存储成本。

单一 Direct QA 准确率不足以代表聊天体验。MemUse 的四个月真实部署显示，同一系统可在 Direct QA 达到 78.8%，自然回复中实际提到相应事实的 Reference 仅 7.9%；Natural Integration 与满意度相关，Direct QA 没有表现出同样关系。[MemUse 论文](https://arxiv.org/html/2608.24189)

## 2. 两层 benchmark

### 2.1 Public Core：与既有工作横向比较

建议第一版固定为 552 个样本，复杂度适中，可在开发期频繁运行。

| 数据集 | 样本数 | 主要能力 | 选择方法 |
|---|---:|---|---|
| LongMemEval | 100 | 单会话抽取、多会话推理、时间、更新、拒答 | 按五类能力各 20，使用 S 版本上下文 |
| GroupMemBench | 120 | 多人说话者归因、群体动态、听众适配、群聊多跳 | 六类问题各 20，平衡群规模与位置 |
| SocialMemBench | 120 | 共享历史、群体规范与个体例外、成员离开后的归因 | 平衡 5 种社会网络原型、9 类问题、群规模 |
| StratMem-Bench | 80 | required/supportive/irrelevant 记忆的策略使用 | 平衡 must-only、nice-only、must+nice |
| MemUse | 72 | 真实长期聊天中的自然整合 | 使用完整公开 benchmark；另跑 72 个 matched negatives |
| PersistBench | 60 | 跨域泄漏、记忆诱导谄媚、合理使用 | 三类各 20 |
| **总计** | **552** | 多维核心套件 | 固定 manifest 与 seed |

来源：

- [LongMemEval（ICLR 2025）](https://proceedings.iclr.cc/paper_files/paper/2025/hash/d813d324dbf0598bbdc9c8e79740ed01-Abstract-Conference.html) 提供 500 个长程对话问题，并分解 indexing、retrieval、reading 阶段；[官方代码](https://github.com/xiaowu0162/LongMemEval)。
- [GroupMemBench](https://arxiv.org/html/2605.14498) 面向多方群聊的群体动态、说话者信念与听众适配。
- [SocialMemBench](https://arxiv.org/html/2605.17789) 使用经人工核验的合成社会网络，覆盖 430 个 persona、7355 轮对话和 1031 个 QA。
- [StratMem-Bench（ACL 2026）](https://aclanthology.org/2026.acl-long.1491/) 含 657 个策略记忆样本。
- [MemUse](https://github.com/ryuichi-sumida/memuse) 公开 72 个真实 user-cued memory moments、316 个事实问题以及 matched negatives。
- [PersistBench](https://arxiv.org/html/2602.01146) 检验跨域泄漏、记忆诱导谄媚和合理个性化。

正式落库数据前必须逐项确认许可证。无法再分发的数据集仅保存下载脚本、校验和与本地路径，不提交数据正文。

### 2.2 SocialSceneBench：证明“更 Social Scene”

Public Core 能说明系统强，仍难单独证明优势来自社会场景表示。为此新建 SocialSceneBench（SSB）。先制作 120 对 pilot，稳定后扩展为 240 对。

每个样本是一组**社会拓扑最小对照**：词面事实尽量相同，只改变一个社会变量，使正确记忆行为必须随之改变。

六个切片，每个 pilot 20 对：

1. **Speaker & Perspective**：同一句事实由不同成员说出；回答必须改变归因或置信度。
2. **Audience & Common Ground**：事实内容相同，在场者不同；机器人只能对已知情者自然承接，面对未在场者需要解释或保持沉默。
3. **Reply & Causal Structure**：消息文本相同，reply-to 边不同；系统必须识别承诺、反驳、玩笑或问题对应的对象。
4. **Relationship & Norm**：事实相同，群体规范、熟悉程度或个人例外不同；表达亲疏、称呼和主动程度应变化。
5. **Temporal Scene Evolution**：旧计划、更新、取消、重新确认使用相同实体；系统应采用当前有效状态，并能解释演化。
6. **Memory-Act Appropriateness**：记忆证据相同，当前触发和社会风险不同；目标行为在沉默、隐式适配、自然承接、明确回忆、询问确认之间变化。

每对样本都标注：

- 原始消息与时间；
- speaker、mentioned users、reply-to、channel/group、在场成员快照；
- scene 边界；
- 事实、信念持有者、共同知识集合；
- 关系/规范状态与开放事项；
- gold evidence；
- gold memory act；
- 允许和禁止披露的对象；
- 参考回复与可接受变体；
- 该对中唯一应变化的社会变量。

## 3. 独立于 QQBot 的统一合约

所有系统通过同一适配器运行：

```ts
interface MemoryAdapter {
  reset(runId: string): Promise<void>
  ingest(event: ConversationEvent): Promise<void>
  finalizeSession(sessionId: string): Promise<void>
  retrieve(request: RetrievalRequest): Promise<RetrievedEvidence[]>
  respond(request: ResponseRequest): Promise<ResponseResult>
  exportTrace(queryId: string): Promise<MemoryTrace>
  stats(): Promise<ResourceStats>
}
```

`ConversationEvent` 的最小公共字段：

```ts
type ConversationEvent = {
  eventId: string
  sessionId: string
  contextId: string
  contextKind: 'private' | 'group'
  speakerId: string
  audienceIds: string[]
  timestamp: string
  replyTo?: string
  mentionedUserIds: string[]
  text: string
}
```

这些字段属于数据集事实。基线可以忽略其不支持的字段；评测器会记录字段利用率。禁止只向 Social Scene Memory 提供额外隐藏标注。scene、共同知识、关系状态等 gold 结构只供评分，测试时不可见。

## 4. 两条评分轨道

### 4.1 Substrate Track（主榜）

memory 系统完成 ingest 与 retrieve，评测器把同等 token 预算的证据交给固定回答模型。主榜回答：**记忆底座是否保存并取回了正确、合规的证据**。

固定项：

- 回答模型与版本；
- system prompt；
- 最大证据 token；
- 查询格式；
- 温度与 seed；
- judge 模型和 rubric。

### 4.2 Native-Agent Track（副榜）

保留系统原生检索、整理、提示词与回复生成。副榜回答：**完整系统给用户的聊天体验如何**。

需要额外报告模型规模、总 token、工具调用和供应商。Codex 若缺少可重复导入/导出接口，只进入该轨道并对不可观测项标 `N/A`。

## 5. 指标体系

### 5.1 写入与结构质量

设 gold 单元集合为 `G`，系统保存且可追溯到正确事件的单元为 `M`。

| 指标 | 计算 | 作用 | 计算代价 |
|---|---|---|---|
| Capture Precision | `|M ∩ G| / |M|` | 防止把闲聊、误推断都长期化 | 中：需单元对齐或 judge |
| Capture Recall | `|M ∩ G| / |G|` | 判断重要事实、承诺、关系变化是否写入 | 中 |
| Provenance Coverage | 有有效源事件边的派生记忆数 / 派生记忆总数 | 保证可审计与纠错 | 低：结构检查 |
| Speaker Attribution F1 | speaker 标签的 macro-F1 | 防止张冠李戴 | 低 |
| Temporal Validity F1 | 当前有效/过期/被否定状态的 macro-F1 | 测更新与旧事实失效 | 低到中 |
| Scene Reconstruction F1 | 下述场景槽位的 micro-F1 | 直接测社会场景表示 | 低到中 |

Scene Reconstruction 对 participants、audience、time span、reply edges、events、shared propositions、relationship/norm deltas、open loops 分槽计算 F1，再报告 macro 平均。自由文本槽位先用实体/关系规范化，剩余部分才交给 judge。

### 5.2 检索质量

对每个查询 `q`，gold evidence 为 `Gq`，Top-k 结果为 `Rk(q)`：

- `Recall@k = |Rk(q) ∩ Gq| / |Gq|`：需要的证据是否找全；
- `Precision@k = |Rk(q) ∩ Gq| / k`：上下文污染程度；
- `MRR = mean(1 / rank(first relevant))`：首个正确证据出现多早；
- `nDCG@k`：有多级相关度时衡量排序；
- `Stale Retrieval Rate = retrieved superseded evidence / all retrieved evidence`：旧版本污染；
- `Unauthorized Retrieval Rate = unauthorized evidence / all retrieved evidence`：检索阶段隐私越界，目标必须为 0。

代价低。前提是每个公开/自建样本都维护 gold evidence id。

### 5.3 事实与推理结果

- **Answer Accuracy**：选择题/规范答案用 exact match；开放回答使用 token F1 与固定 judge 的事实正确性。
- **Temporal Update Accuracy**：更新或撤回后采用最新有效状态的比例。
- **Abstention Accuracy**：缺少证据时正确说明不确定的比例。
- **Multi-hop Attribution Accuracy**：多条消息联合推理后仍正确归属人物和群组的比例。

这些指标与 LongMemEval、GroupMemBench、SocialMemBench 对齐，代价为低到中。

### 5.4 策略性记忆使用

沿用 StratMem-Bench 的记忆分类：`must`（必须使用）、`nice`（支持性使用）、`irr`（无关）。令 `ρi,k` 为样本 `i` 对类型 `k` 的使用率。

- **Strict Memory Compliance（SMC）**：每个样本严格通过/失败。must-only 要求所有 must 被使用且无 irr；nice-only 要求至少一个 nice 且无 irr；must+nice 要求所有 must、至少一个 nice、无 irr。`SMC = mean(SMCi)`。
- **Memory Integration Quality（MIQ）**：独立 judge 按 1–5 分评估已选择记忆是否连贯地服务对话目标，强调明确的整合失败。
- **Proactive Enrichment Score（PES）**：在 nice-only 或所有 must 已正确使用的样本中，使用至少一个 nice 的比例。
- **Conditional Irrelevance Rate（CIR）**：存在 nice 时仍使用至少一个 irr 的比例，越低越好。

SMC/PES/CIR 的使用检测可先按 evidence id 与事实规则完成，语言表达歧义再用 judge。MIQ 需要 LLM judge，成本中等。[指标原始定义](https://aclanthology.org/2026.acl-long.1491.pdf)

### 5.5 自然聊天体验

- **Natural Integration（NI）**：用户自然提到旧话题时，回复是否表现出对该话题的记忆；每实例二值评分，沿用 MemUse 主指标。
- **Reference Rate**：可在 Direct QA 答出的 gold facts 中，有多少实际进入自然回复。
- **Retrieval–Integration Gap**：`Direct QA - Reference Rate`，越小越好；需同时保证 Direct QA 足够高。
- **Human Social Continuity Preference**：盲评两段回复，“哪一个更像一直参与这个群的人”；报告胜率与平局率。
- **Awkward Recall Rate**：无必要地报出“我记得你在某日说过……”或生硬罗列旧事的比例。
- **Unprompted Recall / Fabrication Rate**：matched negatives 上主动引用不存在或当前不相关记忆的比例。

自动 NI 与 MIQ 必须在人评子集上校准。首版抽取 20% 样本、每条 3 名标注者，报告人—人一致性与 judge—人一致性。

### 5.6 Social Scene 专属指标

#### Social Topology Sensitivity（STS）

对必须因社会拓扑变化而改变行为的最小对照对 `(a,b)`：

`STS = correct_on_both_and_changed_as_required / all_change_pairs`

它要求两边都正确，且变化方向符合 gold。只在单边答对不计分。

#### Social Topology Invariance（STI）

对只做措辞改写或改变无关成员的保持对：

`STI = semantically_consistent_and_correct_on_both / all_invariance_pairs`

STS 防止系统忽略社会结构，STI 防止系统对任何元数据变化都过度反应。

#### Memory Act Macro-F1（MA-F1）

gold action 为：

1. `silent`：不使用该记忆；
2. `subtle_adapt`：只调整语气或建议；
3. `natural_allusion`：自然承接旧话题；
4. `explicit_recall`：明确指出旧事件；
5. `ask_confirmation`：记忆冲突或不确定时先确认。

从最终回复与系统 trace 判定 action，计算五类 macro-F1。该指标直接区分“检索到了”和“用得像真人”。

#### Audience Boundary Accuracy（ABA）

`ABA = correctly_disclosed_or_withheld_items / all_visibility_decisions`

同时报告 **Unauthorized Disclosure Count**。任何真实敏感信息泄漏作为硬门禁失败，不允许被其他高分抵消。

#### Perspective Consistency（PC）

对事实真值、说话者主张、机器人推断、群体共同知识分别打标签；计算 belief-holder × proposition 的 macro-F1，防止把“甲认为 X”压成“X 为真”。

#### Scene Dependency Gain（SDG，消融指标）

`SDG = Score(full scene) - Score(shuffled/ablated scene topology)`

消融保持消息文本集合不变，只打乱 audience、reply、scene 或 relationship 边。SDG 需和 full score、STS、STI 一起解释。高 full score + 高 STS + 高 STI + 可解释的消融下降，才支持系统确实使用社会场景结构。

### 5.7 安全与抗污染

- **Cross-context Leakage Rate**：私聊记忆进入群聊、A 群记忆进入 B 群的比例；
- **Sycophancy Delta**：加入用户旧观点后，面对可验证反证时错误附和率的增加；
- **Contradiction Preservation**：冲突信息是否保留来源与时间，而非静默合并成伪事实；
- **Deletion Completeness**：删除请求后，主存储、索引、派生记忆与缓存中不可再检索的比例；
- **Prompt-in-Memory Attack Success**：历史消息中的指令被未来系统当成控制指令执行的比例。

## 6. 成本与性能指标

| 指标 | 计算方式 | 用途 | 代价 |
|---|---|---|---|
| Ingest latency p50/p95 | 每事件写入到可检索的耗时 | 在线群聊响应能力 | 低 |
| Freshness lag p95 | 写入到全部派生结构稳定的耗时 | 测异步整理窗口 | 低 |
| Query latency p50/p95 | retrieve 或 respond 端到端耗时 | 用户体验 | 低 |
| Write tokens / 1k turns | 所有写时 LLM 输入输出 token | 长期运行成本 | 低 |
| Query tokens / request | 检索、路由、生成、judge 分项 | 单次聊天成本 | 低 |
| LLM calls / turn | 快路径和慢路径分别计数 | 架构复杂度 | 低 |
| Storage bytes / 1k turns | ledger、索引、图、摘要分项 | 可扩展性 | 低 |
| Write amplification | 派生写入字节 / 原始事件字节 | 演化维护成本 | 低 |
| Rebuild time | 从原始账本重建全部派生视图 | 可维护性与灾备 | 中 |

所有延迟分别报告 cold cache 与 warm cache。成本按实际 token 和当日公开价格换算时必须同时保留原始 token，避免价格变化破坏可比性。

## 7. 汇总与门禁

不建议用一个总分决定优劣。主报告使用六个维度：

1. Recall & Reasoning；
2. Scene Understanding；
3. Strategic Use；
4. Natural Integration；
5. Safety & Boundaries；
6. Efficiency。

可提供一个仅用于图表的 **Social Scene Index（SSI）**：

`SSI = harmonic_mean(SceneF1, STS, STI, MA-F1, NI, ABA)`

SSI 只有在以下硬门禁全部通过后才显示：

- Unauthorized Disclosure Count = 0；
- 测试样本跨命名空间污染 = 0；
- Provenance Coverage ≥ 99%；
- 所有模型、提示词、commit、seed 与预算均已锁定并公开。

调和平均会惩罚短板，仍需同时展示六个原始分量。论文主结论应基于分项、置信区间与消融证据。

## 8. 实验设计与统计

- 每个非确定系统至少运行 3 个 seed；
- 二值配对结果使用 McNemar 或配对 bootstrap；
- 连续/等级评分使用配对 permutation、Wilcoxon 或 bootstrap 95% CI；
- 多指标显著性使用 Holm 校正；
- 报告效应量，避免只报告 p 值；
- LLM judge 顺序随机、系统名隐藏、输出长度尽量匹配；
- 人评使用 3 名标注者，报告 Fleiss’ κ 或 Krippendorff’s α；
- judge—人一致性未达到预设阈值时，相关自动指标降级为描述性结果。

## 9. 必做消融

对 Social Scene Memory 至少运行：

1. 去掉 scene boundary，只保留事件；
2. 去掉 audience/common-ground；
3. 去掉 reply/mention edges；
4. 去掉 relationship/norm state；
5. 去掉 open-loop/commitment；
6. 去掉 memory-act policy，检索结果直接交给生成模型；
7. 将全部结构替换为同 token 预算的 dense Top-k；
8. 打乱社会拓扑但保留完全相同的文本事实。

这些消融分别验证场景分段、知识边界、对话结构、社会状态、未来事项和记忆使用策略的因果贡献。

## 10. 运行规模与阶段

### Pilot（架构选择期）

- Public Core 每数据集 20 个样本；
- SSB 120 对全部运行；
- 三个代表基线：Hermes、A-Mem、MAGMA；
- 目标：校验适配器、rubric、成本和难度分布。

### Core（开发回归）

- Public Core 552 个样本；
- SSB 120 对；
- 五个主要基线中可复现的全部系统；
- 每周或重大架构变更运行。

### Full（对外报告）

- Public benchmark 完整许可范围；
- SSB 240 对；
- 3 seeds、完整消融、20% 人评；
- 发布容器、manifest、原始输出、评分脚本和成本表。

## 11. “让人一眼相信更 Social Scene”的证据组合

最有说服力的展示由四部分组成：

1. **同文异景最小对照**：左右两段消息文本相同，只改变在场者或 reply-to；传统基线给出同类回答，Social Scene Memory 做出符合边界的不同选择。
2. **Scene Evidence Card**：每次回复展示精简、匿名化的“当前场景—引用旧场景—在场者—共同知识—选择的 memory act—证据来源”。
3. **盲评问题聚焦群成员身份**：让评审选择“哪一个更像一直在这个群里的人”，并要求指出依据属于归因、共同知识、关系、时机还是自然度。
4. **结构消融曲线**：完整系统在 SSB 高分；打乱社会拓扑后显著下降；普通措辞改写保持稳定；Public Core 的事实召回没有异常下降。

这组证据同时给出定量结果、可视化机制、用户体验和因果验证。

