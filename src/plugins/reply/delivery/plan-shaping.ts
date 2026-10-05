import {
  buildOutboundMessagePlanFromReplyPlan,
  renderModelFacingMessageText,
  sanitizeStructuredReplyText,
  type OutboundMessagePlan,
  type OutboundMessageSegment,
  type ReplyTransportPlan,
} from '../../../shared/outbound/index.js';
import { type ReplyCompilerOutputProtocol } from '../pipeline/compiler.js';
import { type ResolvedAction } from '../pipeline/types.js';
import { type ReplyDeliveryPlannedUnit } from './checkpoint-store.js';
import {
  type PreparedStickerDelivery,
  type PreparedVoiceDelivery,
  type VoiceOutputFailure,
} from '../types.js';

export function downgradeVoiceSegmentsToText(plan: ReplyTransportPlan): ReplyTransportPlan {
  return {
    segments: plan.segments.map((segment) =>
      segment.kind === 'voice'
        ? {
            kind: 'message',
            parts: [{ kind: 'text', content: segment.content }],
          }
        : segment,
    ),
  };
}

export function formatVoiceOutputFailure(failure: VoiceOutputFailure): string {
  const providerCode = failure.providerCode ? `，error_code=${failure.providerCode}` : '';
  const oneBotCode = failure.providerCode ? `，retcode=${failure.providerCode}` : '';
  switch (failure.code) {
    case 'feature_disabled':
      return '我这会儿发不了语音，语音输出还没有启用。';
    case 'tts_not_configured':
      return `我这会儿发不了语音，语音合成还没有配置好（${failure.operation}）。`;
    case 'platform_record_unsupported':
      return 'QQ 这边现在不让我发语音（onebot.can_send_record=false）。';
    case 'platform_capability_rpc':
      return `我刚才没问到 QQ 能不能发语音（${failure.operation}${oneBotCode}）。`;
    case 'tts_health_pending':
      return '语音服务还没准备好，过一会儿再叫我试试。';
    case 'tts_health_http':
      return `语音服务的健康检查出错了（${failure.operation}，HTTP ${failure.httpStatus ?? 'unknown'}${providerCode}）。`;
    case 'tts_health_timeout':
      return `语音服务一直没回应，健康检查超时了（${failure.operation}）。`;
    case 'tts_health_transport':
      return `我刚才没连上语音服务（${failure.operation}）。`;
    case 'tts_synthesis_http':
      return `刚才的语音没合成出来（${failure.operation}，HTTP ${failure.httpStatus ?? 'unknown'}${providerCode}）。`;
    case 'tts_synthesis_timeout':
      return `语音服务一直没回应，合成请求超时了（${failure.operation}）。`;
    case 'tts_synthesis_transport':
      return `我刚才没连上语音合成服务（${failure.operation}）。`;
    case 'tts_synthesis_invalid_audio':
      return `语音服务刚才返回的音频有问题（${failure.operation}）。`;
    case 'voice_delivery_rpc':
      return `语音发出去时被 QQ 拒绝了（${failure.operation}${oneBotCode}）。`;
    case 'voice_content_empty':
      return '这段话没有可以朗读的内容，所以没法发成语音。';
    case 'voice_content_word_limit':
      return `这段话太长了，超过单段 ${failure.limit ?? 'unknown'} 词的语音限制。`;
    case 'voice_content_duration_limit':
      return `这段语音太长了，超过单段 ${failure.limit ?? 'unknown'} 秒的限制。`;
  }
}

export function replaceRequestedVoiceWithFailure(
  plan: ReplyTransportPlan,
  failure: VoiceOutputFailure,
  preserveExistingWhenVoiceAbsent = false,
): ReplyTransportPlan {
  let inserted = false;
  const failureSegment = {
    kind: 'message' as const,
    parts: [{ kind: 'text' as const, content: formatVoiceOutputFailure(failure) }],
  };
  if (!plan.segments.some((segment) => segment.kind === 'voice')) {
    return {
      segments: preserveExistingWhenVoiceAbsent && plan.segments.length > 0
        ? [...plan.segments, failureSegment]
        : [failureSegment],
    };
  }
  return {
    segments: plan.segments.flatMap((segment) => {
      if (segment.kind !== 'voice') return [segment];
      if (inserted) return [];
      inserted = true;
      return [failureSegment];
    }),
  };
}

export function removeStickerSegments(plan: ReplyTransportPlan): ReplyTransportPlan {
  return {
    segments: plan.segments.filter((segment) => segment.kind !== 'sticker'),
  };
}

export function replaceStickerSegmentsWithFailure(plan: ReplyTransportPlan): ReplyTransportPlan {
  let inserted = false;
  const failureSegment = {
    kind: 'message' as const,
    parts: [{ kind: 'text' as const, content: '这次没找到合适的表情，我先不乱发。' }],
  };
  return {
    segments: plan.segments.flatMap((segment) => {
      if (segment.kind !== 'sticker') return [segment];
      if (inserted) return [];
      inserted = true;
      return [failureSegment];
    }),
  };
}

export function buildReplyTransportPlanFromResolvedActions(actions: ResolvedAction[]): ReplyTransportPlan {
  const segments: ReplyTransportPlan['segments'] = [];

  for (const action of actions) {
    if (action.kind === 'no_reply') {
      continue;
    }
    if (action.kind === 'message') {
      segments.push({
        kind: 'message' as const,
        parts: action.parts,
      });
      continue;
    }
    if (action.kind === 'structured_block') {
      segments.push({
        kind: 'structured_block' as const,
        content: action.content,
      });
      continue;
    }
    if (action.kind === 'voice') {
      segments.push({
        kind: 'voice' as const,
        content: action.content,
      });
      continue;
    }
    if (action.kind === 'sticker') {
      segments.push({
        kind: 'sticker' as const,
        content: action.intent,
      });
      continue;
    }
    if (action.kind === 'image') {
      segments.push({
        kind: 'image' as const,
        assetRef: action.assetRef,
        alt: action.alt,
      });
      continue;
    }
  }

  return { segments };
}

export function renderDeliveredReplyPlanHistoryText(
  plan: ReplyTransportPlan,
  preparedStickerByRaw: Map<string, PreparedStickerDelivery> = new Map(),
): string {
  const outboundPlan = buildOutboundMessagePlanFromReplyPlan(plan);
  const stickerHistoryByRaw = new Map(
    [...preparedStickerByRaw.entries()].map(([raw, prepared]) => [raw, prepared.historyLine] as const),
  );
  const stickerSegments = outboundPlan.segments.filter(
    (segment): segment is OutboundMessageSegment & { kind: 'sticker-block' } => segment.kind === 'sticker-block',
  );
  let stickerIndex = 0;

  return plan.segments
    .map((segment) => {
      if (segment.kind === 'image') {
        return segment.alt ? `（发送图片：${segment.alt}）` : '（发送图片）';
      }

      if (segment.kind === 'voice') {
        return `（发送语音：${sanitizeStructuredReplyText(segment.content, 'voice')}）`;
      }

      if (segment.kind === 'message') {
        return renderModelFacingMessageText(segment);
      }

      if (segment.kind === 'sticker') {
        const outboundSticker = stickerSegments[stickerIndex];
        stickerIndex += 1;
        return outboundSticker ? stickerHistoryByRaw.get(outboundSticker.raw) ?? '（发送表情包）' : '（发送表情包）';
      }

      return sanitizeStructuredReplyText(segment.content, 'structured_block');
    })
    .filter((segment) => segment.trim().length > 0)
    .join('\n')
    .trim();
}

export function buildPlannedUnitHistoryLines(args: {
  outboundPlan: OutboundMessagePlan;
  preparedVoiceByRaw: Map<string, PreparedVoiceDelivery>;
  preparedStickerByRaw: Map<string, PreparedStickerDelivery>;
}): string[] {
  const { outboundPlan, preparedVoiceByRaw, preparedStickerByRaw } = args;
  return outboundPlan.segments.map((segment) => {
    if (segment.kind === 'text-line') {
      return segment.content;
    }
    if (segment.kind === 'message-block') {
      return renderModelFacingMessageText(segment);
    }
    if (segment.kind === 'structured-block') {
      return sanitizeStructuredReplyText(segment.content, 'structured_block');
    }
    if (segment.kind === 'image-block') {
      return segment.alt ? `（发送图片：${segment.alt}）` : '（发送图片）';
    }
    if (segment.kind === 'sticker-block') {
      return preparedStickerByRaw.get(segment.raw)?.historyLine ?? '（发送表情包）';
    }
    return `（发送语音：${preparedVoiceByRaw.get(segment.raw)?.text ?? segment.content}）`;
  });
}

export function buildPlannedDeliveryUnits(args: {
  outboundPlan: OutboundMessagePlan;
  historyLines: readonly string[];
  preparedVoiceByRaw: Map<string, PreparedVoiceDelivery>;
  preparedStickerByRaw: Map<string, PreparedStickerDelivery>;
}): ReplyDeliveryPlannedUnit[] {
  return args.outboundPlan.segments.map((segment, index) => {
    const historyText = args.historyLines[index]?.trim() ?? '';
    if (!historyText) {
      throw new Error(`reply delivery unit ${index} has no visible history text.`);
    }
    let payload: Record<string, unknown>;
    if (segment.kind === 'text-line' || segment.kind === 'structured-block') {
      payload = { content: segment.content };
    } else if (segment.kind === 'message-block') {
      payload = { content: renderModelFacingMessageText(segment) };
    } else if (segment.kind === 'image-block') {
      payload = { assetRef: segment.assetRef, alt: segment.alt };
    } else if (segment.kind === 'sticker-block') {
      payload = {
        selection: args.preparedStickerByRaw.get(segment.raw)?.historyLine ?? historyText,
      };
    } else {
      payload = {
        content: args.preparedVoiceByRaw.get(segment.raw)?.text ?? segment.content,
      };
    }
    return {
      index,
      kind: segment.kind,
      payload,
      historyText,
      persistToHistory: true,
    };
  });
}

export function buildOptimisticPlannedUnitHistoryLines(plan: ReplyTransportPlan): string[] {
  return buildPlannedUnitHistoryLines({
    outboundPlan: buildOutboundMessagePlanFromReplyPlan(plan),
    preparedVoiceByRaw: new Map(),
    preparedStickerByRaw: new Map(),
  });
}

export function buildTextOnlyAssistantHistoryText(
  text: string,
  _outputProtocol: ReplyCompilerOutputProtocol | undefined,
): string {
  return text.trim();
}

export function hasVoiceSegments(plan: OutboundMessagePlan): boolean {
  return plan.segments.some((segment) => segment.kind === 'voice-block');
}

export function hasStickerSegments(plan: OutboundMessagePlan): boolean {
  return plan.segments.some((segment) => segment.kind === 'sticker-block');
}
