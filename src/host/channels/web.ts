/**
 * 网页渠道：主人在浏览器里和智能体对话。
 */
import type { OutboundChannel } from '../../core/runtime.js';

/** 网页渠道的名称。 */
export const WEB_CHANNEL = 'web';

/**
 * 主人的浏览器。
 *
 * 发言不需要主动投递：打开的页面通过运行时的实时推送收到消息，没打开的页面下次加载对话时
 * 读到；页面显示出来后再回传送达确认。
 */
export class WebChannel implements OutboundChannel {
    /** 写进系统提示词的渠道说明。 */
    readonly label = '网页对话，主人在浏览器中与你交谈';

    /** 什么也不做，原因见类说明。 */
    async deliver(): Promise<void> {}
}
