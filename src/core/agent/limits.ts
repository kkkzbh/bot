/**
 * 主智能体循环的上限。
 *
 * 单独放在一个文件里，是为了让网页端只引入类型，不会连带引入 Node 模块。
 */
export interface AgentLimits {
    /** 每次运行最多调用模型的次数，超过后运行以失败结束。 */
    readonly maxSteps: number;
    /** 每次模型调用的输出 token 上限。 */
    readonly maxOutputTokens: number;
    /** 每次运行最多消耗的输入加输出 tokens。 */
    readonly runTokenLimit: number;
    /** 所有运行在智能体时区的一天内最多消耗的输入加输出 tokens。 */
    readonly dailyTokenLimit: number;
}
