# 回复历史与投递确认

ChatLuna 负责会话历史和会话锁。QQBot 在发送前保存投递检查点，确认后将实际送达内容同步回对应的 assistant 历史行。

## 历史回写

[`reply/native-history.ts`](../../src/plugins/reply/native-history.ts) 在原生会话锁内加载历史，以用户消息的 `additional_kwargs.qqbot_request_id` 定位请求，再以 `qqbot_delivery_request` 定位其最终 assistant 消息。只更新这条消息的内容及会话更新时间，保留用户输入、工具记录、消息标识和前后消息链。

没有确认送达内容时记录“本轮没有确认送达的回复”。已写入相同文本时不再更新。无法找到已持久化的请求边界会令恢复失败，诊断信息留在检查点中。

## 外部消息与缓存

[`shared/chatluna-history.ts`](../../src/plugins/shared/chatluna-history.ts) 为原生功能和实时窗口提供写入入口：获取同一会话锁，通过消息 `recordId` 去重，附加批次请求标记，写入后清除原生会话缓存。下一次模型调用由 ChatLuna 重新读取历史。

命令插件通过 `native-feature-chat` 在收到 QQ 回执后写入命令和模型语义正文；图片内容从展示数据生成，仅留在历史侧。回复契约、脱敏和插件知识查询见 [命令上下文](native-feature-context.md)。

## 重启恢复

检查点保存已确认发送单元与最终回写文本。恢复只对账历史，不重新发送 QQ 消息。发送途中进程退出时，投递状态记为结果未知并保留诊断。数据库历史与检查点更新有先后顺序，通过可重复执行的历史回写完成恢复。

SQLite 回归测试覆盖确认内容回写、后续消息及空字段保留、旧检查点历史标记迁移和重复恢复。检查点测试覆盖缺失请求边界时保留失败状态。
