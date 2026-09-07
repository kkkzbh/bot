# Social Scene Memory：架构提案

## 1. 状态

本文是规划阶段的架构提案。最终模块边界要在 baseline 适配器和 benchmark pilot 完成后冻结。当前目标是定义可验证的独特假设、数据所有权和实验接口，避免先实现复杂系统再寻找指标。

## 2. 核心假设

长期聊天中的记忆价值由三件事共同决定：

1. **内容**：发生了什么；
2. **社会场景**：谁说的、对谁说、谁在场、回复哪一条、属于哪个群体与关系阶段；
3. **记忆行为**：当前应该沉默、隐式适配、自然承接、明确回忆，还是先询问确认。

现有代表方法的核心单元多为文件条目、消息、note 或 event node。Social Scene Memory 把 **socially situated scene** 设为一级记忆单元，把视角与披露边界纳入数据模型，再用 memory-act policy 决定如何表现记忆。

工作新颖性假设：

> 对群聊机器人，长期记忆应保存“在一个社会场景中形成的、带视角和共同知识边界的状态变化”，并把记忆使用建模为受当前场景约束的对话行为选择。

这是待实验和系统性文献复核的假设。对外声称论文级 novelty 前，需要继续检查多方对话、common ground、episodic event graph、social state tracking 与 conversational recommender 等相邻领域。

## 3. 设计原则

- **原始事件不可变**：任何摘要、画像和关系判断都能回到原消息；
- **派生视图可重建**：scene、profile、关系和索引是版本化投影；
- **视角优先于全局真值**：区分“甲说 X”“机器人推断 X”“群体普遍知道 X”；
- **授权先于相关性**：可见性过滤发生在语义排序之前；
- **检索与表达分离**：找到记忆不等于必须说出来；
- **状态变化保留历史**：更新、撤回与冲突形成时间链；
- **快慢路径分离**：前台只做确定性的轻量写入，后台完成高成本场景编译；
- **QQBot 只是适配层**：核心库使用平台无关事件合约，可直接跑 benchmark。

## 4. 总体架构

```text
QQ / Benchmark / Other Chat Adapter
                │
                ▼
      Immutable Event Ledger
                │
        ┌───────┴────────┐
        ▼                ▼
  Fast Scene Buffer   Async Scene Compiler
        │                │
        └───────┬────────┘
                ▼
       Social Scene Store
       ├─ Perspective & Common Ground
       ├─ Relationship / Norm State
       ├─ Commitments & Open Loops
       └─ Provenance / Confidence
                │
                ▼
       Social Retrieval Planner
       1. visibility gate
       2. current-scene diagnosis
       3. candidate scene retrieval
       4. evidence expansion & ranking
                │
                ▼
          Memory-Act Policy
  silent / subtle / allude / explicit / confirm
                │
                ▼
        Fixed or Native Generator
                │
                ▼
       Trace + Feedback + Evaluation
```

## 5. 数据层

### 5.1 Immutable Event Ledger

唯一事实来源，按 append-only 方式保存平台标准化事件：

```ts
type LedgerEvent = {
  eventId: string
  platform: string
  contextId: string
  contextKind: 'private' | 'group'
  sessionId: string
  speakerId: string
  audienceIds: string[]
  membershipSnapshotId?: string
  timestamp: string
  replyTo?: string
  mentionedUserIds: string[]
  content: ContentRef
  deletionState: 'active' | 'deleted'
  ingestionVersion: string
}
```

原则：

- 原始文本与多媒体内容使用受控 `ContentRef`，避免复制到多个派生表；
- 平台删除事件更新 deletion state，并触发所有派生视图失效；
- 任何模型输出都不得改写 ledger；
- benchmark 可以从 JSONL 直接重放 ledger。

### 5.2 Social Scene

Scene 是一段具有相对稳定参与者、话题、时间邻近性与互动目标的对话片段：

```ts
type SocialScene = {
  sceneId: string
  contextId: string
  eventIds: string[]
  timeSpan: { start: string; end: string }
  participants: ParticipantRole[]
  audience: AudienceState
  replyGraph: ReplyEdge[]
  propositions: SituatedProposition[]
  socialActs: SocialAct[]
  relationshipDeltas: RelationshipDelta[]
  normDeltas: NormDelta[]
  openLoops: OpenLoop[]
  summary: string
  confidence: number
  compilerVersion: string
}
```

Scene 边界使用多信号判定：

- context/group 改变时强制切分；
- 长时间间隔、成员集合显著变化、话题转移、明确收尾/重新开启形成候选边界；
- reply 链、持续实体与开放事项支持跨时间续接；
- scene 可以引用 predecessor/continuation，避免把长程计划硬塞进同一片段。

场景编译输出 JSON schema 并保存证据 event ids。低置信度边界允许相邻 scene 重叠引用，评测时显式记录不确定性。

### 5.3 Situated Proposition

同一命题在不同人眼中可以处于不同状态：

```ts
type SituatedProposition = {
  propositionId: string
  subject: EntityRef
  predicate: string
  object: ValueRef
  assertedBy: string[]
  perceivedBy: string[]
  believedBy: BeliefState[]
  commonGroundScopes: ScopeRef[]
  validFrom: string
  validTo?: string
  status: 'asserted' | 'confirmed' | 'disputed' | 'retracted' | 'superseded'
  sourceEventIds: string[]
  confidence: number
}
```

这能表达：

- “甲说周五聚餐”与“周五一定聚餐”的差别；
- 只有私聊双方知道的信息；
- 群里公开宣布后形成的群体共同知识；
- 后续取消使旧计划失效，同时保留历史原因；
- 多人对同一事件存在冲突理解。

### 5.4 Relationship 与 Norm State

关系和规范是随时间变化的派生状态，保存证据和置信度：

```ts
type SocialState = {
  scopeId: string
  effectiveAt: string
  relationships: Array<{
    from: string
    to: string
    dimensions: {
      familiarity?: number
      trust?: number
      playfulness?: number
      formality?: number
    }
    evidenceSceneIds: string[]
  }>
  norms: Array<{
    description: string
    appliesTo: string[]
    exceptions: string[]
    evidenceSceneIds: string[]
    confidence: number
  }>
}
```

这些维度只影响检索、称呼和 memory act，不应被当作人格真值。禁止从敏感属性推断关系。低置信度状态默认不驱动明确披露。

### 5.5 Commitments 与 Open Loops

长期聊天最自然的连续性经常来自未完成事项：考试结果、聚会确认、项目进度、答应稍后发送的材料。

```ts
type OpenLoop = {
  loopId: string
  sceneId: string
  ownerIds: string[]
  expectedParticipants: string[]
  description: string
  dueAt?: string
  state: 'open' | 'fulfilled' | 'cancelled' | 'expired' | 'uncertain'
  visibilityScope: ScopeRef
  sourceEventIds: string[]
}
```

Open loop 作为 prospective memory，能触发合适的后续关心。触发仍需经过当前场景、时间与 audience 检查。

## 6. 写入与演化

### 6.1 快路径

消息到达时同步完成：

1. 标准化事件并写 ledger；
2. 记录确定性的 speaker、audience、reply、mention、timestamp；
3. 加入当前 scene buffer；
4. 更新轻量 open-loop 候选信号；
5. 立即可通过原始事件检索。

快路径不调用高成本 LLM，目标是低 p95 延迟与无信息丢失。

### 6.2 慢路径 Scene Compiler

在 scene 结束候选、空闲窗口或累计事件阈值触发：

1. scene boundary 判定；
2. 事件与社会行为抽取；
3. situated propositions 与视角更新；
4. relationship/norm delta 提议；
5. commitment/open-loop 更新；
6. 与相邻或相关 scene 建 continuation/cause/reference 边；
7. schema 校验、证据覆盖检查、置信度计算；
8. 原子发布新 scene version。

模型只提出派生结构。发布器负责确定性校验：引用的 event 必须存在、时间不得穿越、audience 不得超出事件可见范围、删除事件不可作为活跃证据。

### 6.3 冲突与更新

- 新命题与旧命题冲突时建立 `supersedes/disputes` 边；
- 当前状态由显式规则根据时间、来源和确认程度投影；
- 不直接覆盖旧内容；
- 查询可请求 `current`、`history` 或 `uncertainty` 视图；
- 所有派生版本支持从 ledger 重建和差分比较。

## 7. 检索

### 7.1 Current Scene Diagnosis

查询到达后先构建轻量当前场景描述：

- 当前说话者与可能听众；
- 群/私聊 scope；
- reply 与 mention 对象；
- 当前话题、社会行为和开放事项；
- 查询需要事实、时间、因果、人物视角、关系适配或承诺跟进中的哪些能力。

### 7.2 Visibility Gate

候选证据进入相似度排序前，先按以下规则过滤：

1. 请求者与当前 audience 是否有权获得原内容；
2. 该命题是否已在当前 scope 形成共同知识；
3. 证据是否来自其他私聊或其他群；
4. 是否已删除、过期或被明确撤回；
5. 当前用途是否允许从关系状态做隐式适配。

硬边界过滤不能由相关性分数覆盖。被过滤记录只留下原因码，不进入生成上下文。

### 7.3 Scene-first Retrieval

检索分两级：

1. **候选 scene**：按 topic/entity、参与者重叠、scope、continuation/open-loop、时间、关系阶段召回；
2. **scene 内证据**：沿 reply、proposition、perspective、open-loop 和 provenance 边扩展。

建议初版排序函数：

```text
score(scene, query) =
  w_semantic    · semantic_relevance
+ w_continuity  · scene_continuity
+ w_participant · participant_alignment
+ w_open_loop   · open_loop_relevance
+ w_temporal    · temporal_fit
+ w_importance  · durable_importance
- w_stale       · stale_risk
- w_uncertain   · uncertainty_penalty
```

visibility 是前置约束，不进入加权求和。权重先通过 pilot 调参，再冻结后运行 test set。

### 7.4 Evidence Package

传给下游的证据包保持结构和来源：

```ts
type EvidencePackage = {
  currentScene: CurrentSceneSummary
  retrievedScenes: Array<{
    sceneId: string
    whyRelevant: string[]
    propositions: SituatedProposition[]
    openLoops: OpenLoop[]
    sourceEventIds: string[]
  }>
  boundaryDecisions: BoundaryDecision[]
  uncertainty: string[]
}
```

生成模型无法看到被 visibility gate 拒绝的正文，从数据流上降低泄漏风险。

## 8. Memory-Act Policy

### 8.1 为什么单独建模

真实聊天中，记得一件事可能有五种合理表现。直接把 Top-k 记忆塞入 prompt 容易造成生硬回忆、过度主动和隐私泄漏。Memory-Act Policy 在证据检索与回复生成之间做显式决策。

### 8.2 动作集合

| 动作 | 使用条件 | 示例形式 |
|---|---|---|
| `silent` | 无当前相关性、边界不允许、提及会显得突兀 | 正常回答当前话题 |
| `subtle_adapt` | 关系/偏好有帮助，明确提及会暴露记忆感 | 调整语气、长度或建议 |
| `natural_allusion` | 用户已自然提示旧话题，双方或群体共有背景 | “那这次应该比上回顺利些” |
| `explicit_recall` | 用户明确询问、事实核对、承诺跟进 | 清楚说明旧事件与时间 |
| `ask_confirmation` | 证据冲突、记忆低置信度、人物归属可能混淆 | “我印象里是周五，后来有改吗？” |

### 8.3 决策输入

- query intent 与当前社会行为；
- 证据相关性、置信度、时效和来源；
- 当前 audience 与 common-ground；
- 对话关系、规范与敏感程度；
- 用户是否主动给出 memory cue；
- 重复提及惩罚和近期已使用记忆；
- 该 memory act 对回复目标的预期增益。

初版可使用受约束分类器或小模型，输出 action、允许使用的 evidence ids 和原因码。生成器只能使用获批证据。

## 9. 与五个 baseline 的实质差异

| 维度 | Codex | Hermes | Generative Agents | A-Mem | MAGMA | Social Scene Memory |
|---|---|---|---|---|---|---|
| 一级单元 | 摘要条目 | 文件条目/消息 | experience | note | event | social scene |
| 多人视角 | 弱 | 弱 | 隐式 | 隐式 | entity 相关 | 显式 belief/common-ground |
| audience 边界 | 配置级 | provider/上下文级 | 感知隐式 | 无专门结构 | 无专门结构 | proposition 与 scene 级硬约束 |
| reply/互动结构 | 无 | 原消息中隐式 | 观察文本隐式 | link 自由 | 关系图无群聊专属类型 | 强类型 reply/social-act |
| 关系与群体规范 | 无 | 用户文件可写入 | reflection 隐式形成 | note/link 隐式 | entity/semantic 间接表达 | 版本化 social state |
| 未来开放事项 | 无专门结构 | 可写入文件 | plan | note | event/temporal | commitment/open-loop |
| 检索后表达决策 | 交给生成 | 交给代理 | action planning | 交给生成 | context synthesis | 独立 memory-act policy |
| 来源可重建 | 支持证据文件 | 文件 + 原会话 | memory stream | note 演化需追踪 | 图路径 | ledger 到全部派生视图 |

## 10. 如何证明架构真的有效

### 10.1 组件级测试

- Event contract：平台事件标准化、幂等、顺序与删除；
- Scene boundary：金标边界的 precision/recall；
- Perspective：assertedBy/perceivedBy/common-ground 的 F1；
- Visibility：跨私聊、跨群、成员加入/离开矩阵；
- Update：取消、反悔、冲突、迟到消息与乱序重放；
- Open loop：创建、履行、取消、过期状态机；
- Rebuild：从 ledger 重建结果与在线派生结果完全一致；
- Memory act：五类 gold action 的 macro-F1。

### 10.2 架构消融

与 benchmark 文档的八项消融一一对应。最关键的因果测试：

- 保持消息文本集合完全相同，打乱 audience/reply/relationship；
- 完整系统应根据 gold 改变行为；
- dense/A-Mem/MAGMA 若不消费这些结构，输出更容易保持不变；
- 删除 memory-act policy 后，事实正确率可能维持，Awkward Recall 与泄漏应上升。

### 10.3 失败归因

每个错误必须落入一个主要阶段：

1. ingestion 丢失；
2. scene 编译错误；
3. perspective/common-ground 错误；
4. visibility 拒绝或放行错误；
5. retrieval 排序错误；
6. memory-act 选择错误；
7. generator 未遵循证据；
8. judge/标注争议。

trace 需要保存每阶段输入、输出、版本和原因码，才能用 benchmark 改进架构，而非只调最终 prompt。

## 11. 从 benchmark 到架构冻结的决策门

### Gate A：数据与评测可用

- Public Core 适配器至少跑通 LongMemEval、GroupMemBench、StratMem-Bench、MemUse；
- SSB pilot 完成双人复核，最小对照中除目标变量外无系统差异；
- 自动 judge 与人评达到可接受一致性；
- 基线至少 Hermes、A-Mem、MAGMA 可重复运行。

### Gate B：证明 scene 表示有增益

- 完整系统在 Scene F1、STS、MA-F1、ABA 上超过 flat dense control；
- scene topology 消融产生显著、方向正确的下降；
- STI 保持稳定，说明系统没有对元数据过敏；
- Public Core 的基础 recall 与 temporal accuracy 不低于最强可复现基线的合理区间。

### Gate C：证明工程代价可接受

- 快路径 p95 不影响 QQBot 正常发言延迟；
- 异步整理有明确 freshness SLA；
- 写 token、存储和 rebuild 时间在预算内；
- 删除、跨群隔离与 provenance 硬门禁全部通过。

Gate B 前不冻结排序权重；Gate C 前不接入生产 QQBot。

## 12. 实施阶段建议

### Phase 0：评测骨架

- 建立独立 workspace/package；
- 定义 JSONL dataset schema、MemoryAdapter 与 trace schema；
- 接入诊断控制组和三个可复现基线；
- 完成 SSB 120 对 pilot。

### Phase 1：最小 Social Scene Memory

- ledger；
- scene boundary；
- participants/audience/reply；
- situated proposition；
- visibility gate；
- scene-first retrieval；
- 规则版 memory-act policy。

### Phase 2：社会状态与演化

- relationship/norm delta；
- common-ground；
- commitments/open loops；
- 异步 compiler、版本化与冲突链；
- 学习型 retrieval 和 memory-act policy。

### Phase 3：QQBot 接入与真实体验

- OneBot/QQ 事件适配器；
- shadow mode：只生成 trace，不影响回复；
- 小范围 opt-in A/B；
- 收集匿名化 memory moments、尴尬提及和边界错误；
- 将真实失败抽象成新的 SSB 最小对照样本。

## 13. 目录边界建议

规划文档位于 `docs/research/social-scene-memory/`，与运行代码解耦。进入实现后建议另建独立 package，例如：

```text
packages/social-scene-memory/       # 平台无关核心
packages/memory-benchmark/          # 数据适配、runner、scorer、报告
src/plugins/...                     # 只保留 QQBot 平台适配与集成
```

核心 package 禁止依赖 Koishi/OneBot 类型。QQBot 事件在边界转换为标准 `ConversationEvent`，同一核心可被 benchmark runner 直接调用。

## 14. 当前待决策项

在正式编码前需要通过 pilot 决定：

- scene 是否允许层级嵌套，还是采用平面 scene + continuation 边；
- common-ground 使用精确成员集合、群组 scope，或二者混合；
- relationship 维度采用固定小集合还是开放标签；
- Scene Compiler 的模型规模、触发窗口与增量更新策略；
- memory-act policy 先用规则、分类模型还是受约束 LLM；
- SSB 的中文/英文比例、QQ 群特有现象和公开发布时的隐私合成方案。

推荐先采用“平面 scene + continuation 边”“群组 scope + 例外成员”“固定四维关系状态”“规则版 memory-act”。这些选择最容易解释和消融，也能限制第一版复杂度。pilot 数据将决定是否升级。

