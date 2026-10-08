# 异环绑定自动签到验收

日期：2026-10-09（UTC+8）。生产运行提交为 `9be24601086f8b4002e21eac387570ca751f5a7e`，目标为 `km6`。

## 运行契约

- 在群聊或私聊完成绑定确认后，立即开启每日自动签到并执行社区、游戏签到，首次结果合并到当前确认回复。当天已签到时显示今日已签到。
- 每日结果使用个人提醒位置，默认私聊；再次绑定保留提醒位置并重新启用自动签到。用户仍可通过“异环自动签到 关闭”停用。
- 首次签到失败保留绑定和每日任务，并保存具体失败原因。执行前持久化到期任务，进程中断后的下一次轮询可以继续执行；与轮询、开关和提醒位置变更共用串行边界。

## 验证结果

- 先运行新增回归用例，确认绑定后签到入口缺失导致两项失败。
- `pnpm test tests/plugins/nte/automation.integration.test.ts tests/plugins/nte/commands.integration.test.ts`：2 个文件、12 项通过。覆盖群聊和私聊确认、默认私聊、部分签到失败、再次绑定恢复任务并保留群提醒、任务重启恢复、与轮询串行、无效确认，以及主动停用。
- `pnpm typecheck`：通过。
- `scripts/deploy/deploy.sh km6`：通过。部署快照完成类型检查、完整测试（210 个文件、1610 项通过）、`pnpm build` 和生产运行验收。
- 生产清单与上述运行提交一致，Koishi、LLBot、PMHQ 和异环 Tunnel 均运行正常，部署事务已清理。PMHQ 保持 PID 2618，启动时间保持 2026-10-05 19:16:57（UTC+8）。

## 现有账号线上核验

通过正在运行的 Koishi 进程调用 `NteAutomation.signAfterBinding`，使用现有绑定和提醒目标，执行真实签到服务及其上游状态查询：

- 社区返回 `already_done`，消息为“社区今日已签到”。
- 游戏返回 `already_done`，消息为“游戏今日已签到”。
- 每日任务持久化为开启、私聊提醒，`lastError` 为空，下一次执行时间为 2026-10-09 09:10（UTC+8）。
- 诊断所用的回环 Inspector 已关闭。

该账号在此前同日验收中已实际签到成功，详见[会话恢复验收记录](nte-session-recovery-2026-10-09.md)。本次线上验证覆盖真实服务的绑定后签到入口；群聊和私聊确认编排由集成测试验证，本次未重新发起短信绑定或发送 QQ 测试消息。

证据目录：`.runtime/tmp/nte-bind-sign/`，包含 `before.log`、`targeted.log`、`typecheck.log`、`deploy.log` 与脱敏的 `live-result.json`。
