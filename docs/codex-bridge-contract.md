# Codex 桥接请求契约

QQBot 的 `codexBridge` 使用 ChatGPT OAuth 的 Codex Responses 端点。平台 API 文档用于理解 Responses 数据结构；OAuth 端点的约束同时以 Codex 客户端实现与实际响应核验，不能直接套用平台 API 的全部参数。

## 请求与上下文

- 连续的起始 system/developer 指令放入顶层 `instructions`。历史之后的 system 指令在原位置转换为 developer，保留内容、顺序与其他字段。用户消息始终保持 user。
- 固定指令与历史前缀保持稳定，动态轮次信息留在后部。`prompt_cache_key` 沿用会话标识；可复用前缀不等于每次必定命中上游缓存。
- 使用 Responses 与 SSE，设置 `store: false`、`stream: true`。消费增量事件并传播取消信号。
- 保留工具调用的 `id`、`call_id` 与对应输出，保留 `reasoning.encrypted_content`，避免工具续轮丢失协议上下文。
- 思考程度通过 `reasoning.effort` 发送，可选值由当前 OAuth 模型目录提供，经过现有模型配置校验。模型之间不能共用硬编码档位。
- 当前 OAuth 桥接剥离 `temperature`、`top_p`、`stop`、`max_output_tokens`；平台 API 支持某参数并不意味着 OAuth 端点同样接受。应用的上下文预算仍由对话核心管理。
- HTTP 错误保留状态与原始字段。OAuth 返回的字符串 `detail` 映射为下游通用 `error.message`；已有 message/code/type 保留，不虚构错误码。

## 依据

2026-09-14 核对：

- [OpenAI reasoning guide](https://developers.openai.com/api/docs/guides/reasoning)：Responses、模型相关的 effort，以及无状态工具续轮的推理项管理。
- [GPT-5.6 Luna](https://developers.openai.com/api/docs/models/gpt-5.6-luna)：模型能力和平台 API 参数；OAuth 可选档位由实际目录确定。
- 本机官方 Codex 源码 `78121af43`：`codex-rs/protocol/src/models.rs` 的 DeveloperInstructions 转换使用 developer；`codex-rs/core/src/client.rs` 的请求构造使用 instructions、stream、include、会话缓存键。
- 生产端点返回 `400 {"detail":"System messages are not allowed"}`，明确拒绝 input 内的 system 消息。

## 回归覆盖

`tests/codex-oauth-bridge.test.ts` 检查前置指令提取、后置角色转换与位置、工具及推理项保留、思考参数与缓存键、HTTP detail 错误转换、流式首事件与取消。

2026-09-14 验证结果：31 项桥接测试、全量 1388 项测试、`pnpm typecheck` 和 `pnpm build` 通过，部署至 km6。隔离群聊探针使用配置版本 12 的 `gpt-5.6-luna` / `low` 连续三轮：普通聊天、追问雨伞颜色、搜索河北大学官网，均得到确认发送结果。搜索完成工具续轮，三轮无超时或协议错误；发送被探针拦截，未向真实群聊发送，临时会话清理完成。
