import { describe, expect, it, vi } from 'vitest';
import { createAttachmentImportTool, createGroupFilesTool, workspaceAttachmentPath } from '../src/plugins/attachment/workspace-tools.js';

it('imports an attachment using the current conversation and workspace identity', async () => {
  const data = Buffer.from('report');
  const readAttachment = vi.fn(async () => ({ record: { filename: '../报告.txt' }, data }));
  const writeFile = vi.fn();
  const getToolSession = vi.fn(async () => ({ cwd: '/native/workspace', writeFile }));
  const tool = createAttachmentImportTool({ chatluna_agent: { computer: { getToolSession } } } as never, { readAttachment } as never);
  const config = { configurable: { agentContext: { conversationId: 'current' }, session: { userId: 'u' } } };
  const result = JSON.parse(await tool.invoke({ ref: 'att_1' }, config));
  expect(readAttachment).toHaveBeenCalledWith({ conversationId: 'current', refId: 'att_1' });
  expect(getToolSession).toHaveBeenCalledWith(expect.objectContaining({ configurable: config.configurable }));
  expect(result.path).toBe(workspaceAttachmentPath('/native/workspace', 'att_1', '报告.txt'));
  expect(writeFile).toHaveBeenCalledWith(result.path, data);
});

it('rejects imports of files not listed in the current QQ group', async () => {
  const api = { getGroupRootFiles: vi.fn(async () => ({ files: [] })), getGroupFileUrl: vi.fn() };
  const tool = createGroupFilesTool({} as never);
  await expect(tool.invoke({ action: 'import', fileId: 'foreign' }, { configurable: { session: {
    platform: 'onebot', guildId: 'current-group', isDirect: false, bot: { internal: api },
  } } })).rejects.toThrow('not in the current group');
  expect(api.getGroupRootFiles).toHaveBeenCalledWith('current-group');
  expect(api.getGroupFileUrl).not.toHaveBeenCalled();
});

it('does not allow private sessions to address group files', async () => {
  const tool = createGroupFilesTool({} as never);
  await expect(tool.invoke({ action: 'list' }, { configurable: { session: { platform: 'onebot', isDirect: true } } })).rejects.toThrow('current QQ group');
});
