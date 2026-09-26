# 配置热重载验证

## 修复范围

- 加载器在更新叶插件前解析配置表达式；分组和持久化 YAML 保留原始表达式。
- 回复、模型守卫、表情、附件、原生功能对话共 12 处 ChatLuna 中间件归所属插件清理。
- 语音端点在配置边界校验 HTTP(S) 地址，错误消息不包含配置值。
- 学习通卸载时关闭任务入口并等待旧实例退出，新实例随后恢复队列；连续重载中被卸载的等待实例不会启动。

## 本地验证

- `koishi-config-reload.test.ts` 使用真实 Koishi、NodeLoader、ConfigWriter 与 YAML 文件，检查初次加载、三次叶插件更新、分组更新、表达式及密钥持久化边界。补丁前可复现运行时收到未解析表达式，补丁后通过。
- `chatluna-plugin-reload.test.ts` 使用真实 Koishi 和 ChatLuna ChatChain，每个插件连续安装、卸载三次。修复前可复现处理器残留，修复后 5 个插件均清理全部所属处理器。
- `chaoxing-reload.test.ts` 使用真实 Koishi 更新流程及隔离 SQLite。旧 worker 持有任务时连续更新两次，检查新实例等待、最后一次配置接管、持久进度恢复及仅一次完成通知；另检查账号队列关闭后的拒绝接单与在途排空。
- `chaoxing-video-session.test.ts` 使用真实 StudyRunner 和受控时间推进，检查视频等待中停止后不再上报，任务保持可恢复状态。
- `qq-voice-config.test.ts` 检查未解析表达式、相对路径、错误协议和含凭据地址在加载时明确失败。
- 全量测试：171 个文件、1432 个用例通过。类型检查、运行时构建通过，验证 27 个本地插件产物。原始输出位于 `.runtime/tmp/hot-reload-*.log`。

## 验证边界

本地未启动 QQ/OneBot 完整栈。学习通测试的网络和 QQ 发送边界受控，未操作真实课程或签到。配置重载的插件生命周期验证不等同于所有插件在任意在途负载下都能无缝热更新代码。

## km6 验收

- `deploy/deploy.sh km6` 成功部署代码提交 `f3f3c01`，安装器服务与运行时检查通过。
- 通过原生 Console `manager/reload` 连续更新回复插件三次，最后恢复原配置。保存结果保持 `voiceOutputLanguage: zh`，原始配置和环境变量表达式完整保留。
- 重载期间 Koishi 进程保持运行；重载后 PID 为 `4112293`，服务启动时间早于三次重载。
- 使用 `qqbot-group-probe` 流程、独立临时群和 `sakiko` 预设请求中文语音。探针报告 `terminalStatus: delivered`、`timeout: false`、`firstErrorSignature: null`，捕获一次语音发送。
- 同时段 TTS 上游 `/tts` 和网关 `/synthesize` 均返回 HTTP 200。探针正常退出并完成隔离数据清理，未向真实 QQ 群发送测试内容。
- 本地脱敏结果：`.runtime/tmp/hot-reload-live-probe.json`；部署日志：`.runtime/tmp/hot-reload-deploy.log`。
