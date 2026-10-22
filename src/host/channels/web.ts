/**
 * 网页渠道：有人在浏览器里和智能体对话。网页没有登录，对面是谁由人设文件的 `web.person`
 * 指定，只用于本机测试。
 */
import type { Person } from '../../core/agent/context.js';
import type { OutboundChannel } from '../../core/runtime.js';

/** 网页渠道的名称。 */
export const WEB_CHANNEL = 'web';

/**
 * 网页上的对话。
 *
 * 发言不需要主动投递：打开的页面通过运行时的实时推送收到消息，没打开的页面下次加载对话时
 * 读到；页面显示出来后再回传送达确认。
 */
export class WebChannel implements OutboundChannel {
    /** 写进系统提示词的渠道说明。 */
    readonly label = '网页聊天，对方在浏览器里和你说话';

    /**
     * @param person - 网页上和它说话的人。
     */
    constructor(readonly person: Person) {}

    /** 什么也不做，原因见类说明。 */
    async deliver(): Promise<void> {}
}
