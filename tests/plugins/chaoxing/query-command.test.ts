import '../../support/koishi-command-fixture.js';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { h } from 'koishi';
import { expect, it, vi } from 'vitest';
import { commandContext, commandHandler } from '../../support/koishi-command-fixture.js';
import { apply } from '../../../src/plugins/chaoxing/index.js';
import { ChaoxingCatalogService } from '../../../src/plugins/chaoxing/catalog-service.js';
import { ChaoxingDeadlineService } from '../../../src/plugins/chaoxing/deadline-service.js';
import * as cards from '../../../src/plugins/chaoxing/query-card.js';
import type { NativeFeatureReplyInput } from '../../../src/types/native-feature-chat.js';

it('delivers cards and readable result context for course, chapter, homework, exam and todo commands', async () => {
  await mkdir('.runtime/tmp', { recursive: true });
  const directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/chaoxing-query-command-'));
  const course = { courseId: '100', classId: '200', cpi: '300', name: '课程', className: '', teacherName: '', schoolName: '', imageUrl: '', state: 1, isRetired: 0 };
  const courses = vi.spyOn(ChaoxingCatalogService.prototype, 'listCourses').mockResolvedValue([course]);
  const chapters = vi.spyOn(ChaoxingCatalogService.prototype, 'listChapters').mockResolvedValue({ course, chapters: [{ chapterId: '1', courseId: '100', classId: '200', title: '第一章', enc: 'private', position: 0, courseOrigin: 'https://mooc1.chaoxing.com' }] });
  const query = vi.spyOn(ChaoxingDeadlineService.prototype, 'query').mockResolvedValue({ items: [], updatedAt: 0, warnings: [] });
  const render = vi.spyOn(cards, 'renderQueryCardImages').mockResolvedValue([h.image('https://example.test/card.png')]);
  const replies: NativeFeatureReplyInput[] = [];
  const ctx = commandContext({
    baseDir: directory, model: { extend: vi.fn() }, database: {}, bots: [], puppeteer: {},
    server: { get: vi.fn(), post: vi.fn() }, on: vi.fn(),
    nativeFeatureChat: { registerCapability: () => () => {}, sendReply: async (_session: unknown, reply: NativeFeatureReplyInput) => { replies.push(reply); } },
  });
  try {
    await apply(ctx, { publicBaseUrl: 'https://example.test' });
    for (const text of ['学习通课程', '学习通章节 课程', '学习通作业', '学习通考试', '学习通待办']) {
      await commandHandler(ctx)({ platform: 'onebot', userId: '100', channelId: '200', guildId: '200', stripped: { content: text, atSelf: true } });
    }
    expect(replies.map(reply => reply.commandId)).toEqual(['courses', 'chapters', 'works', 'exams', 'todo']);
    expect(replies.every(reply => String(reply.reply).includes('<img src="https://example.test/card.png"'))).toBe(true);
    expect(replies.map(reply => reply.contextText.split('\n')[0])).toEqual(['学习通课程', '学习通章节', '学习通作业', '学习通考试', '学习通待办']);
    expect(replies[1]!.contextText).toContain('第一章');
    expect(replies[1]!.contextText).not.toContain('private');
    expect(query.mock.calls.map(call => call[1])).toEqual(['work', 'exam', undefined]);
  } finally {
    courses.mockRestore(); chapters.mockRestore(); query.mockRestore(); render.mockRestore();
    await rm(directory, { recursive: true, force: true });
  }
});
