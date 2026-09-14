import type { BaseMessage } from '@langchain/core/messages';
import { z } from 'zod';

const references = z.array(z.object({ refId: z.string().min(1), kind: z.string().min(1) }));

/** Keep attachment handles in the selected input so future turns can import them. */
export function includeAttachmentReferences(message: BaseMessage): void {
  const raw = message.additional_kwargs.qqbot_attachment_refs;
  if (raw == null) return;
  const refs = references.parse(raw);
  if (!refs.length) return;
  const text = `会话附件引用：${refs.map((ref) => `[attachment ref=${ref.refId} kind=${ref.kind}]`).join(' ')}。需要处理原文件时使用 qqbot_attachment_import；临时存储地址由附件服务读取。`;
  message.content = [
    ...(typeof message.content === 'string' ? [{ type: 'text' as const, text: message.content }] : message.content),
    { type: 'text', text },
  ];
}
