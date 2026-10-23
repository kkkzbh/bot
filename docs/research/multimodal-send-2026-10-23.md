# 多类消息：图片、文件、代码、HTML 怎么发

日期：2026-10-23。问题：`send` 现在只能发文字。下一步要让模型在同一段回复里协调地发出普通文字、图片、Word/PDF 等文件、带语法高亮的代码块，以及内嵌显示的 HTML；图片和文件要有存放和维护的办法；网页要能显示这些消息。

## 来源

| 对象 | 依据 | 类型 |
| --- | --- | --- |
| 旧 qqbot | 本仓库 `src/plugins/reply`（`finalizer/tool.ts`、`pipeline/types.ts`、`delivery/deliver.ts`、`native-chat.ts`）、`src/plugins/sticker`、`src/plugins/attachment`、`src/plugins/memory/card.ts`、`src/plugins/hbu-jw/course-guidance.ts` | 源码 |
| Hermes Agent | 本机源码 `~/code/hermes-agent`（提交 667b232）：`agent/prompt_builder.py`、`gateway/platforms/base.py`、`tools/send_message_tool.py`、`agent/provider_media.py` | 源码 |
| Claude（claude.ai、Cowork） | 泄露的系统提示词（[Sonnet 4.6](https://github.com/asgeirtj/system_prompts_leaks/blob/main/Anthropic/claude-sonnet-4.6.md)、[Opus 4.6](https://gist.github.com/alespignaNT/55449283a0d873a6ec51598482fb85e7)）、[DEV 文章](https://dev.to/h1gbosn/inside-claudes-sandbox-what-happens-when-claudeai-creates-a-file-4gna)、[Managed Agents 文件文档](https://platform.claude.com/docs/en/managed-agents/files)、[Cowork 制品指南](https://coworkhow.com/guides/artifacts-guide) | 非官方泄露、二手整理、官方文档 |
| Claude Code 桌面版 | 本会话中可用工具的定义：`SendUserFile`、`Artifact`、`show_widget` | 一手（工具说明原文） |
| ChatGPT | [OpenAI 社区讨论](https://community.openai.com/t/retrieve-openai-llm-generated-documents-using-responses-api/1268452)、[MDHero 说明](https://mdhero.app/blogs/mnt-data-pasted-markdown-md/) | 二手 |
| MCP Apps | [规范 2026-01-26](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx)、[发布博客](https://blog.modelcontextprotocol.io/posts/2025-11-21-mcp-apps/) | 官方 |
| NapCat / OneBot 11 | [NapCat 接口文档](https://doc.napneko.icu/onebot/api)、[兼容表](https://napneko.github.io/develop/api)、[hermes-napcat-plugin](https://github.com/No-22-Github/hermes-napcat-plugin)、[AstrBot 插件](https://github.com/SunflowerYuuka/astrbot-plugin-jmdownloader) | 官方文档与第三方实现 |
| Grok Bot | [非官方 harness 分析](https://gist.github.com/gfsaaser24/9f785c0c095b693b31b5efbcbae7bcd0) | 代码恢复分析 |
| DeepSeek Harness（dsh） | 本机安装包 `~/.local/lib/node_modules/@deepseek-ai/dsh` | 源码 |

Grok Bot 的分析只写到 `SendToUser` 有 `end_turn`，没有给出完整参数，也没有写对外发送文件或图片的方式；入站附件会作为说明附在新的用户消息里。dsh 的代码里没有图片和附件相关的处理，是纯文字的编码智能体。这两个下文不再单独列出。Dots 和 Claude Duet 闭源，公开资料只说明会产出文件并在活动视图里列出，没有说明消息格式。

## 各产品的做法

### 旧 qqbot

终结工具 `qqbot_submit_reply` 的参数是一个带类型的数组，每项用 `type` 区分：

| 类型 | 字段 | 怎么发 |
| --- | --- | --- |
| `message` | `content` | 一行聊天文字。多行时每个非空行拆成一条消息 |
| `structured_block` | `content` | 搜索结果、步骤、代码、引文等需要放在一起的多行内容，整块作为一条文字消息发出，不拆行 |
| `voice` | `content`（≤180 字） | 交给本机 TTS 服务合成后作为语音发出 |
| `meme` | `content`（≤80 字，描述想要的表情） | 按描述在表情包目录里匹配一张，作为图片发出 |
| `image` | `assetRef`、`alt` | 只能引用本轮由可信工具产出的图片 |

另外几点：

- **图片**：只有登记过的工具产出的图片能发，目前只有课程建议卡片（`hbu_jw_course_guidance_context`）。卡片和记忆卡片一样，都是先写 HTML，再用 Puppeteer 截图成 PNG，存进 ChatLuna 的临时存储，用本机地址引用。模型给出的 `assetRef` 不在本轮登记的列表里时，工具直接报错。
- **表情包**：图片放在目录里，离线用视觉模型给每张生成说明、关键词、情绪和场景，写进 `catalog.generated.json`。模型只写“想表达什么”，程序按关键词打分挑一张。
- **文件**：单独的工具 `qqbot_send_file(paths)` 把工作区里的文件发布成链接，再通过 OneBot 上传。对话记录里写成“[已发送文件：名字]”。
- **收到的附件**：附件用 `att_` 编号引用，模型调用 `qqbot_attachment_import` 把它复制进工作区，再用读文件或命令行工具处理。
- **Markdown**：QQ 不渲染 Markdown，`structured_block` 里写的就是纯文本。

`structured_block` 的存在，是因为普通文字按行拆成多条消息，代码这种多行内容需要另一个类型来保持完整。

### Hermes Agent

Hermes 不给“发图片”单独的参数，而是在回复文字里写指令，由网关在发送前取出：

- 文字里写 `MEDIA:/绝对路径` 就发这个文件。网关按扩展名决定发法：图片发成照片，视频直接播放，其他文件发成文档。
- 单独一行 `[[audio_as_voice]]` 表示把音频发成语音气泡，`[[as_document]]` 表示把图片按原文件发出。
- Markdown 里的 `![说明](网址)` 也会作为图片发出。
- 代码块、行内代码、引用和 JSON 字符串里的 `MEDIA:` 不算指令（`_mask_media_scan_text`）。这是修过的问题：模型举例说明时写的路径曾被真的发了出去（#35695、#34375）。
- 同一个文件在一条回复里引用两次只发一次（#29131）。
- 文件不存在或不允许发时不发，结果里写明丢了几个附件（`media_dropped`），作为错误返回给模型。

每个平台在系统提示词里有一段说明，写明这个平台渲染哪些 Markdown（例如 Telegram 支持代码块，各平台都不支持表格）、能发哪些文件、怎么发。模型照常写 Markdown，由网关转换成平台格式。

图片、音频、文档分别存在 `~/.hermes/cache/images`、`audio`、`documents` 下，包括收到的和工具生成的。网关定时删除超过 24 小时的文件（`MEDIA_CACHE_MAX_AGE_HOURS = 24`）。

### Claude（claude.ai 与 Cowork）

- **两个目录**：`/home/claude` 是模型自己的工作区，用户看不到；`/mnt/user-data/outputs` 放交付的成品。收到的上传文件在 `/mnt/user-data/uploads`。
- **交付**：成品复制到 outputs 后调用 `present_files`，再写一两句总结。提示词要求交文件而不是文件夹，链接后不要长篇说明。
- **格式选择**：“写一份文档或报告”默认产出 `.md` 或 `.html`；只有明确要 Word 或正式交付物时才用 `.docx`。
- **渲染**：`.html`、`.jsx`、`.svg`、`.mermaid`、`.md`、`.pdf` 这几类在界面里直接显示，HTML 运行在 claudeusercontent.com 域名下的沙箱 iframe 里；其他类型只提供下载。
- **代码**：短代码直接写在回复的 Markdown 代码块里，由界面高亮；长代码作为文件交付。
- **Managed Agents**：智能体写进 `/mnt/session/outputs/` 的文件通过 Files API 取得，只在本次会话里可见。

### Claude Code 桌面版

本会话里的几个工具正好对应这几类需求：

- **`SendUserFile(files, caption, display)`**：把本地已有的文件发给用户。`display` 取 `render` 时在侧栏直接显示（HTML、SVG、图片、PDF），取 `attach` 时只给下载卡片，不填就按文件类型决定。说明里要求只发交付物，不发草稿和中间文件。
- **`Artifact`**：把一个 HTML 文件发布成一个可分享的页面。页面在严格的 CSP 下运行，外部脚本只能从几个 CDN 加载，不能访问其他网络地址。
- **`show_widget`**：在对话里直接嵌入 SVG 或 HTML 片段，随回复一起显示。

这里也是“先把文件写好，再引用路径发送”，HTML 只在受限的环境里运行。

### ChatGPT

- 代码解释器把文件写到容器里的 `/mnt/data`，模型在回复里写 Markdown 链接 `sandbox:/mnt/data/报告.docx`，界面把它变成下载卡片。
- 常见问题：模型把路径写成普通文字，或者引用了不存在的文件，链接打不开；容器会过期，过期后文件就没有了。
- 画布（Canvas）是单独的文档或代码编辑区，可以导出为 PDF、Markdown、Word。

### MCP Apps

MCP 的正式扩展（2026-01-26 定稿）。工具在 `_meta.ui.resourceUri` 里指向一个 `ui://` 资源，资源的类型必须是 `text/html;profile=mcp-app`，内容是完整的 HTML5 文档。宿主把它放进沙箱 iframe，默认拒绝一切网络访问，资源在 `_meta.ui.csp` 里声明需要的域名。iframe 只能通过 JSON-RPC 与宿主通信，界面发起的工具调用可以要求用户确认。

### QQ（NapCat / OneBot 11）

- 文字、图片（`image`）、语音（`record`）、视频（`video`）、引用回复（`reply`）、合并转发（`forward`/`node`）都是标准消息段。
- 文件用 `upload_private_file`、`upload_group_file` 上传，它们不在 OneBot 11 标准里，是 go-cqhttp 的扩展，NapCat 支持。有的版本用 `file` 消息段只显示一个占位图标，所以第三方实现都直接调上传接口。
- NapCat 和 QQ 不在同一台机器时，要么用 v4.8.115 以后的 `upload_file_stream`，要么把文件放到 NapCat 能访问的 HTTP 地址上。
- 普通 QQ 账号不渲染 Markdown。第三方实现把发出的 Markdown 转成纯文本，或者截图成图片发出。

## 规律

1. **大文件只传引用。** 图片、文件、语音都不经过模型参数传内容，模型给出路径或编号，程序读文件发送。所有产品都是这样。
2. **文件先写好，再发送。** 模型先在工作区里写好文件（Claude 的 outputs、ChatGPT 的 `/mnt/data`、Hermes 的缓存目录、旧 qqbot 的工作区），然后用一个动作发出。写和发是两步，发之前能检查文件存在。
3. **代码不单独成类。** 代码写成 Markdown 代码块，由显示端高亮。旧 qqbot 的 `structured_block` 是为“按行拆消息”打的补丁，不是一个独立的消息类型。
4. **发送的方式有两种。**
   - 在文字里写指令：Hermes 的 `MEDIA:`、ChatGPT 的 `sandbox:` 链接。好处是模型不用学新参数，代价是要从文字里解析，会把举例误当成指令，也会出现引用不存在的文件。Hermes 为此修过几次。
   - 带类型的参数：旧 qqbot 的 `type` 联合、Claude 的 `present_files`、桌面版的 `SendUserFile`。由参数校验保证格式，写错时直接得到错误。
5. **HTML 只在沙箱里运行。** Claude 的制品、`show_widget`、MCP Apps 都放在独立来源的 iframe 里，默认禁止网络访问。没有浏览器的渠道（QQ）就截图成图片发出，旧 qqbot 的卡片就是这么做的。
6. **由渠道说明能显示什么。** Hermes 每个平台一段说明；工具定义本身不变。
7. **文件的保存期限按用途分。** 中间文件和缓存会过期（Hermes 24 小时，ChatGPT 容器过期即删）；发给用户的成品要保留，因为对话记录里引用着它们，网页翻看历史时还要显示。

## 建议的设计

### `send` 的消息项

```ts
send({
    messages: Array<
        | string                                           // 文字，可以写 Markdown，包括代码块
        | { type: 'image'; file: string; caption?: string } // 图片
        | { type: 'file'; file: string; name?: string }     // Word、PDF、表格、压缩包等文件
        | { type: 'html'; title: string; html: string }     // 内嵌显示的 HTML 卡片
        | { type: 'voice'; text: string }                  // 合成语音
        | { type: 'sticker'; mood: string }                // 按想表达的意思选一张表情包
    >,
    end_turn: boolean,
})
```

- **文字仍然是字符串。** 对话记录里已有的 `send` 调用继续有效。模型最常用的写法不变，只在需要时写对象。
- **代码用 Markdown 代码块写在文字里**，例如 ` ```python `。这是模型最熟悉的写法，不另设类型。显示由渠道负责：网页渲染 Markdown 并按语言高亮；QQ 保留原文，代码很长时可以截图成图片，或者转成文件发出。
- **图片和文件用 `file` 引用工作区里的路径**，而不是网址或文件内容。发送前先检查所有项：路径都存在、在工作区内、大小和类型允许。有一项不合格就一条也不发，把原因作为工具错误返回，让模型改正后重发。这样不会出现“文字发出去了，图片没发”的半截回复。旧 qqbot 的 `hasImageAssetRef` 和 Hermes 的 `media_dropped` 都是做同一件事，这里改成先整体检查。
- **`html` 直接带内容。** 它和代码一样是模型写出来的文字，不需要先存文件。网页把它放进沙箱 iframe 显示；QQ 用 Puppeteer 截图成图片发出，沿用旧 qqbot 卡片的做法。很大的页面应该写成文件，用 `file` 发出。
- **`voice` 和 `sticker` 沿用旧 qqbot**：语音交给 `services/voice-tts`，表情包按 `mood` 在现有表情包目录里匹配。
- **工具定义不随渠道变化**，保持缓存前缀稳定。渠道发不了的类型在执行时处理：能降级的降级（网页没有语音时显示文字和播放器），不能降级的作为错误返回。渠道说明写进系统提示词，例如“网页：显示 Markdown、代码高亮、图片、文件和 HTML 卡片”“QQ：不显示 Markdown”，与 Hermes 每个平台一段说明的做法相同。
- **说明写在哪里。** 工具说明只写每类是什么、怎么引用；做事方式加一条“图片、文件放进 messages，和相关的文字排在一起；代码写在 Markdown 代码块里”。上次的实验表明，这个模型更看重系统提示词里的规则，示例的作用不如明确的规则。

为什么选带类型的参数，而不是 Hermes 那样在文字里写指令：我们已经决定说话必须调用 `send`，模型本来就在写结构化参数。在这里加类型不增加新的动作，而且参数校验能直接拦下引用错误的文件。文字指令要解析，还要防止把举例当成指令，Hermes 在这上面修过的问题我们没必要再遇到一遍。

### 文件存在哪里，怎么维护

分成两块：工作区和文件库。

**工作区**：每个人一个目录，例如 `.runtime/core/workspace/<人>/`，模型在这里生成和修改文件，相当于 Claude 的 `/home/claude`。它是草稿区：

- 只有通过 `send` 发出去的文件才会进入文件库；
- 以后可以像 Hermes 的缓存那样，定期清理长时间没有改动的文件。目前先不清理，见下文“已定”。

**文件库**：发出和收到的图片、文件都存在这里，对话记录和网页只引用文件编号。

- 内容按 SHA-256 存放，例如 `.runtime/core/files/ab/abcdef….png`；相同的内容只存一份。
- 数据库新增 `files` 表，记录编号、SHA-256、类型、文件名、大小、来源（发出、收到、生成）和时间。
- 发送记录新增类型和内容字段（`kind`、`payload` 为 JSON），图片和文件项在里面引用文件编号。
- 被发送记录或收到的消息引用的文件一直保留，因为它们是对话历史的一部分。以后加清理时，只删没有被引用的文件，删之前先检查引用。
- 生产环境放在 `/opt/qqbot/shared` 下，和数据库一起备份。

收到的图片和文件也先进文件库，再复制一份到工作区，模型才能处理，与旧 qqbot 的 `att_` 加导入的做法相同。模型能否直接看图片，取决于当前模型是否支持图片输入，这一点还没有确认。

### 网页

- **文字**：用 Markdown 渲染，HTML 先过一遍净化（例如 DOMPurify），代码块按语言高亮（Shiki 或 highlight.js）。现在的网页只显示纯文本。
- **图片**：显示缩略图，点击看大图。新增接口 `/api/files/:id` 读文件库，带正确的类型和文件名。
- **文件**：显示文件卡片（图标、文件名、大小），点击下载。PDF 可以直接在页面里预览。
- **HTML**：`<iframe sandbox="allow-scripts" srcdoc="…">`，不给 `allow-same-origin`，用 CSP 禁止网络访问；高度按内容自动调整。
- **语音、表情包**：音频播放器，表情包显示为小图。
- **活动页**：`send` 的参数按类型显示，例如“图片 chart.png”“HTML：本周安排”，不直接把 HTML 源码铺在页面上。

### 分几步做

现在的核心还没有工作区，也没有能产出文件的工具，模型拿不到要发的图片和文件。按依赖关系：

1. **文字的 Markdown 和代码高亮**：只改网页，加一个评测场景看模型会不会用代码块。
2. **`html` 卡片**：模型直接写内容，不依赖其他部分。网页用 iframe 显示；以后接 QQ 时再加截图。
3. **文件库加 `image`、`file`，以及收到的图片**：需要先有文件库和工作区。要发的文件由派出去的任务产出，见 [任务委派](task-delegation-2026-10-23.md)。
4. **`voice`、`sticker`**：接回现有的 TTS 服务和表情包目录。

每一步都先提交，再跑评测，并加上对应场景：该发图时有没有用 `image`；代码是否写在代码块里；引用不存在的文件时能否根据错误改正；HTML 是否写成完整、自成一体的页面。

## 实现后的实测（2026-10-23）

实现和验收记录见 [多类消息与任务委派本机验收](../validation/multimodal-tasks-2026-10-23.md)。和本文设计有关的结果：

- 代码块、HTML 卡片、读图片、读 PDF、写小文件发回都按预期工作，评测里基本都是 6/6。
- **系统提示词不写工作区绝对路径**：写了以后，不同人、不同评测采样的前缀不同，首次缓存命中从 78% 掉到 17%。
- **`messages` 的参数结构**：对“字符串，或三种对象之一”这种写法是否让新对话更容易直接写文字，做过几组对比，差别在噪声范围内（见验收记录），保留原结构。

## 已定（2026-10-23）

- **只做网页。** 还没有接入 QQ，上文关于 QQ 的部分（截图、上传接口、Markdown 降级）留到接入时再看。
- **上限。** 一次 `send` 里图片和文件合计最多 10 个，附件总大小不超过 512 MB。为了放得下 10 个附件和相关文字，`messages` 的总条数上限从 5 提高到 15；纯文字最多几条，实测后再定。
- **文件库。** 容量上限 64 GB，暂时不清理。工作区的草稿也先不清理。
- **产出文件靠派任务。** 外循环不自己写文件，而是把任务派给 Codex，由它在任务目录里产出。设计见 [任务委派：把活交给 Codex](task-delegation-2026-10-23.md)。

## 收到的图片

### 当前模型能看图

2026-10-23 在本机用 `workbuddy-ai/deepseek-v4.1-flash`（经 magpie）实测，网关的模型列表也声明输入支持 `text` 和 `image`：

| 测试 | 结果 |
| --- | --- |
| 用户消息里带一张 520×340 的 PNG：蓝色三角形、红色圆形，底部一行“编号 K-4719 周四交” | 3 次全部答对形状、颜色和文字原文；输入约 216 个 token |
| 同一张图放在工具结果里（模拟“查看图片”工具） | 答对形状和颜色 |
| 不给图问同样的问题 | 回答“没有提供图片”，没有编造 |
| 第一张测试图的文字因参数错误没有画出来 | 回答“底部没有编号”，没有编造 |

### 采用的方式

各家的通用做法：收到的图片作为用户消息里的图片部分交给模型。Claude Code 粘贴的图片、Codex 的 `UserInput` 里的 `image` 和 `localImage`、Hermes 对支持看图的模型都是这样。需要看本地图片文件时，再用一个工具把图片放进工具结果，例如 Claude Code 的 `Read` 和 Hermes 的 `vision_analyze`。

1. **存储。** 网页上传的图片和文件先存进文件库，入站消息记录引用文件编号。
2. **交给模型。** 组装对话时，把消息里的图片展开成 `image_url` 部分，同时加一行文字标签，例如 `[图片 f_3a9c，photo.jpg]`，让模型能在 `send` 或派任务时引用它。对话记录只存文件编号，组装时读取文件内容；同一个文件每次展开的结果相同，不影响提示词缓存。
3. **控制体积。** 图片在每次调用模型时都会重新发送。Hermes 曾经出现一个子智能体在 15 分钟里把 5 张截图重复加载 158 次的情况，后来把每张嵌入的图片压到约 256 KB。我们在交给模型前把长边缩到 1568 像素以内，文件库保留原图。缩小对识别的影响见下文“缩图实测”。
4. **压缩。** 对话记录压缩时，旧图片在摘要里改写成文字描述，不再保留图片本身。
5. **非图片文件**（PDF、Word 等）不展开内容，只给标签（文件名、大小、编号），由模型决定是否派任务处理。
6. **查看产出的图片。** 任务产出的图片，外循环发出前要先看一眼。做法是用 `read` 读图片文件，把图片放进工具结果，和 Pi、Claude Code 的 `read` 一样，见 [任务委派](task-delegation-2026-10-23.md) 的“外循环自己的工具”。上面的实测说明这条路可行。

### 缩图实测

用一张 2800×1800 的表格截图测试：40 行，每行有编号、姓名、金额和小字备注，行高 42 像素，字号 22 像素。要求模型照原文给出第 17、29、36 行，每种尺寸采样 3 次。

| 尺寸 | 输入 token | 3 次 × 3 行中读对的行数 | 错误 |
| --- | --- | --- | --- |
| 原图 2800 像素 | 1052 | 8/9 | 有一次把 `k59` 读成 `f59` |
| 长边 1568 像素 | 988 | 9/9 | 无 |
| 长边 1024 像素 | 468 | 6/9 | 每次都把 `u22` 读成 `n22` |

- 从 2800 缩到 1568，token 只少了约 6%。说明网关或模型自己会把大图缩小，我们传原图也省不下多少，缩到 1568 也没有损失。
- 缩到 1024 时 token 减半，但小字开始出错。
- 结论：长边上限定为 1568，不再往下压。如果模型需要看清局部的小字（例如一张很长的截图），以后可以给 `read` 加一个裁剪参数，只看一块区域，不要整体放大。

这只是一次测试，换模型后要重测。
