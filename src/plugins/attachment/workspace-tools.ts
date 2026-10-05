import { requireWorkspaceComputer } from '../../shared/workspace.js';
import { DynamicStructuredTool } from '@langchain/core/tools';
import type { Context, Session } from 'koishi';
import type { ChatLunaToolRunnable } from 'koishi-plugin-chatluna/llm-core/platform/types';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { z } from 'zod';
import type { QqbotAttachmentServiceLike } from '../../types/attachment.js';

const MAX_FILE_BYTES = 32 * 1024 * 1024;

export function workspaceAttachmentPath(root: string, key: string, filename: string): string {
  const name = posix.basename(filename.replaceAll('\\', '/')).replace(/[^\p{L}\p{N}._-]/gu, '_');
  if (!name || name === '.' || name === '..') throw new Error('Attachment filename is invalid.');
  return `${root.replace(/\/$/, '')}/attachments/${createHash('sha256').update(key).digest('hex').slice(0, 20)}/${name}`;
}

async function importBytes(ctx: Context, config: ChatLunaToolRunnable, key: string, name: string, data: Buffer) {
  if (data.length > MAX_FILE_BYTES) throw new Error('File exceeds the 32 MiB import limit.');
  const workspace = await requireWorkspaceComputer(ctx).getToolSession(config);
  const path = workspaceAttachmentPath(workspace.cwd, key, name);
  await workspace.writeFile(path, data);
  return JSON.stringify({ path, bytes: data.length, next: 'Use file_read for text; use bash and suitable parsers for binary documents.' });
}

export function createAttachmentImportTool(ctx: Context, attachments: QqbotAttachmentServiceLike) {
  return new DynamicStructuredTool({
    name: 'qqbot_attachment_import',
    description: 'Copy a conversation attachment by att_ reference into the current workspace for reading, editing, PDF processing, or creating derived files.',
    schema: z.object({ ref: z.string().min(1) }),
    func: async ({ ref }, _manager, rawConfig) => {
      const config = rawConfig as ChatLunaToolRunnable;
      const conversationId = config.configurable?.agentContext?.conversationId;
      if (typeof conversationId !== 'string') throw new Error('Attachment import requires the current conversation.');
      const { record, data } = await attachments.readAttachment({ conversationId, refId: ref });
      return importBytes(ctx, config, ref, record.filename ?? `${ref}.bin`, data);
    },
  });
}

export function createGroupFilesTool(ctx: Context) {
  return new DynamicStructuredTool({
    name: 'qqbot_group_files',
    description: 'List files in the current QQ group, or import a listed file into the conversation workspace. Use when someone refers to a group-uploaded file. List first to obtain the exact file id; folder selects a listed folder. No other group can be addressed.',
    schema: z.object({
      action: z.enum(['list', 'import']),
      folder: z.string().optional(),
      fileId: z.string().optional(),
    }),
    func: async ({ action, folder, fileId }, _manager, rawConfig) => {
      const config = rawConfig as ChatLunaToolRunnable;
      const session = config.configurable?.session as Session;
      if (!session || session.platform !== 'onebot' || session.isDirect || !session.guildId) throw new Error('Group files require the current QQ group session.');
      const api = session.bot.internal as unknown as {
        getGroupRootFiles(id: string): Promise<{ files?: Array<{ file_id: string; file_name: string; busid: number; file_size: number }>; folders?: unknown[] }>;
        getGroupFilesByFolder(id: string, folder: string): ReturnType<typeof api.getGroupRootFiles>;
        getGroupFileUrl(id: string, fileId: string, busid: number): Promise<string>;
      };
      const listing = folder ? await api.getGroupFilesByFolder(session.guildId, folder) : await api.getGroupRootFiles(session.guildId);
      if (action === 'list') return JSON.stringify({ files: (listing.files ?? []).slice(0, 100), folders: (listing.folders ?? []).slice(0, 100), totalFiles: listing.files?.length ?? 0 });
      const file = listing.files?.find((item) => item.file_id === fileId);
      if (!file) throw new Error('The requested file is not in the current group folder. List files again.');
      if (file.file_size > MAX_FILE_BYTES) throw new Error('Group file exceeds the 32 MiB import limit.');
      const url = await api.getGroupFileUrl(session.guildId, file.file_id, file.busid);
      const signal = config.signal ? AbortSignal.any([config.signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000);
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error(`Group file download failed: HTTP ${response.status}`);
      if (!response.body) throw new Error('Group file download returned no body.');
      const reader = response.body.getReader();
      const chunks: Buffer[] = [];
      let size = 0;
      try {
        while (true) {
          const item = await reader.read();
          if (item.done) break;
          size += item.value.byteLength;
          if (size > MAX_FILE_BYTES) throw new Error('Group file exceeds the 32 MiB import limit.');
          chunks.push(Buffer.from(item.value));
        }
      } finally { await reader.cancel(); reader.releaseLock(); }
      return importBytes(ctx, config, `${session.guildId}:${file.file_id}`, file.file_name, Buffer.concat(chunks));
    },
  });
}
