# ChatLuna 原生实现与零补丁迁移

QQBot 直接使用官方 npm 插件，固定版本为 core 1.4.0、agent 1.0.45、openai-like-adapter 1.4.1、plugin-common 1.4.0、multimodal-service 1.4.0。完整依赖和完整性校验由 pnpm-lock.yaml 管理；开发、构建、CI 和部署均不依赖相邻源码仓库。

不修改官方源码、运行产物或类型声明。QQBot 使用 Bundler 模式解析官方类型声明，类型检查通过后以 NodeNext 模式生成现有 CommonJS 运行产物。原来的源码构建、Yarn 安装、声明改写脚本及对应构建测试已删除。

此次改动只在本地验证，尚未部署 km6。

## 能力所有权

| 能力 | 实现 |
| --- | --- |
| 会话、锁、Agent 循环、工具调度、历史与压缩 | ChatLuna 原生 |
| 模型协议及请求序列化 | 原生 OpenAI-like adapter，支持 Responses 与 Chat Completions |
| 管理端连接、凭据、模型档案 | QQBot 转换成原生插件配置，每档案注册独立平台 |
| 命令与文件操作 | 原生 Computer → Open Terminal 共享容器 |
| 图片、PDF 等多模态文件读取 | 原生 multimodal-service 的 read_files；格式受模型限制 |
| Agent 数据目录 | 原生 data/chatluna，通过部署符号链接持久化 |
| 群聊触发、QQ 附件、校园等业务 | QQBot 独立插件 |
| 分段、语音、表情、文件交付与回执 | QQBot 工具与发送层 |
| 角色及上下文管理 | QQBot 生成原生预设 YAML |
| 网页工具 | QQBot web_run 插件 |

模型配置补丁来自我们对注册与每模型配置方式的定制。上游已支持 Responses，当前通过配置转换即可使用。无需继续维护自定义协议层。

工作区补丁提供了每群容器、额外文件解析等细粒度定制。当前接受一个共享容器，原生 Open Terminal 接口已经能覆盖命令和文件任务，因此整组补丁移除。共享工作区不会提供群间文件隔离。

多模态补丁扩展的是 file_read 的具体行为。原生 read_files 和容器程序可承担相同类别的任务，但不能宣称原有 PDF 渲染参数、全部格式与协议细节完全等价。

数据目录环境变量补丁用于把可替换的应用目录与持久化数据分开。部署符号链接已经满足这个目的，无需改动 ChatLuna 的路径解析。

## 行为变化

- 主对话恢复原生上下文、工具循环、裁剪与压缩，不再使用独立活动存档和自建固定输入窗口。
- 主对话的温度和思考程度映射原生配置；输出上限来自预设。模型档案的 Top P、输出上限、Thinking mode 用于独立业务请求。原生不支持 ultra 思考程度，注册时明确拒绝。
- 原生 file_read 负责文本/目录，read_files 负责通过链接读取模型支持的多模态文件。原生 file_publish 创建链接，QQ 投递由 qqbot_send_file 完成。
- 原来的每块 token 裁剪、核心块排序覆盖和自定义后处理等无法映射的预设设置明确拒绝。管理端部分旧编辑项仍需进一步收敛。
- 当前产品策略仍关闭 task 子代理。旧子代理模型绑定不作为原生子代理配置使用。
- QQBot 仍维护应用插件、预设转换、诊断与投递账本。最终确认送达内容在原生会话锁内写回消息表，这是需要集成测试保护的上游版本耦合点。

## 部署和迁移

安装器生成一个 `qqbot-open-terminal.service`（Quadlet），使用官方 Open Terminal 镜像；只监听 `127.0.0.1:18890`，挂载 `/opt/qqbot/data/open-terminal` 到 `/home/user`，配置内存、CPU 和进程数限制。API 密钥生成到 `shared/.env.open-terminal`，ChatLuna 配置只保存环境变量引用。服务随 QQBot target 启停。

旧 Podman 配置一次性转换到原生 Open Terminal；关闭本地执行，避免把原先的容器命令转移到宿主机。已配置的原生远程服务保持原配置。旧分群工作区文件不自动合并，原卷不删除。

`app/qqbot/data/chatluna` 链接到 `/opt/qqbot/data/chatluna`，移除 CHATLUNA_AGENT_DATA_DIR 的运行时依赖。迁移后的配置仍归 qqbot 所有。会话与约束表中的模型名称由插件在首次启动迁移，完成后写入版本标记。每次启动还会将已绑定档案的原生模型引用同步到当前 transport model 和思考等级，保留其他平台的显式选择。

部署事务覆盖原生 Agent 配置、旧投递数据库、模型配置、服务单元与凭据文件；失败时按部署说明恢复配套快照。旧源码保存在 `backup/qqbot-core-20260923`（4919f9b2）和 `backup/qqbot-native-core-2112f26d`。

## 验证

官方包的验证覆盖类型检查、完整构建、QQBot 回归、原生 AgentRunner、连续多轮历史、模型名称同步、回执恢复、Responses/Chat Completions 的 HTTP 请求，以及无 OneBot 的隔离启动。测试通过包的导出访问原生实现，不读取相邻源码。

- `pnpm typecheck`、`pnpm build`、`pnpm smoke:start` 通过。
- `pnpm test`：113 个文件、1351 项通过。删除了本地源码构建流程对应的 7 项测试；原生功能回归使用已安装的官方包。
- 独立临时目录中的 `pnpm install --offline --frozen-lockfile` 与 `pnpm smoke:start` 通过；目录中只放 QQBot 文件，没有相邻 ChatLuna 仓库。
- 部署脚本通过 Bash 语法检查，构建清单生成通过；清单记录官方包版本，部署版本判断由包含 lockfile 的 QQBot 提交负责。
- 相邻 ChatLuna 仓库保持干净，可留作历史备份，不参与依赖安装、构建或部署。


共享执行环境已在官方 Open Terminal slim 容器实测连接、附件上传/读取、Python 执行和重启持久化。生产配置仍使用完整镜像，完整镜像本机下载过慢而取消，未完成运行验证。生产 QQ 体验和所有外部模型提供方仍需上线验收。

## 官方资料

[Open Terminal 官方仓库](https://github.com/open-webui/open-terminal) 说明容器镜像、持久化目录、API Key 和预装工具。初次 parallel 搜索未返回结果，随后直接核对官方页面；检索记录位于 `.runtime/tmp/open-terminal-search.json`。
