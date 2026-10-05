import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
vi.mock('koishi', async () => (await import('node:module')).createRequire(import.meta.url)('koishi'));
import * as progressCard from '../../../src/plugins/chaoxing/progress-card.js';
import { apply } from '../../../src/plugins/chaoxing/index.js';
import { ChaoxingAuthService } from '../../../src/plugins/chaoxing/auth-service.js';
import { ChaoxingMenuService } from '../../../src/plugins/chaoxing/menu.js';
import { ChaoxingTaskStore } from '../../../src/plugins/chaoxing/store.js';
import { commandContext, commandHandler } from '../../support/koishi-command-fixture.js';

describe('chaoxing command availability', () => {
  it('replies to menu, progress and stop while the same account session is occupied', async () => {
    mkdirSync(resolve('.runtime/tmp'), { recursive: true });
    const dir = mkdtempSync(resolve('.runtime/tmp/chaoxing-command-'));
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const entered = new Promise<void>(resolve => { started = resolve; });
    const replies: Array<{commandId:string;reply:unknown;contextText:string}> = [];
    const binding = vi.spyOn(ChaoxingAuthService.prototype, 'startBinding').mockImplementation(async () => {
      started();
      await gate;
      return {link:'https://example.test/bind',expiresAt:Date.now()+60000} as any;
    });
    const menu = vi.spyOn(ChaoxingMenuService.prototype, 'queryMenu').mockResolvedValue({ reply: '功能菜单', contextText: '功能菜单' });
    const jobs = vi.spyOn(ChaoxingTaskStore.prototype, 'listJobs').mockResolvedValue([
      { id: 3, type: 'study', courseId: 'course', classId: 'class', updatedAt: 1 } as any,
    ]);
    const progress = vi.spyOn(progressCard, 'renderStudyProgressImage').mockResolvedValue({ reply: '进度卡片', contextText: '进度卡片' });
    const deletion = vi.spyOn(ChaoxingTaskStore.prototype, 'deleteJob').mockImplementation(async (_owner, id) => id !== 5);
    const cancel = vi.spyOn(ChaoxingTaskStore.prototype, 'cancelJobs').mockResolvedValue(undefined);
    const ctx = commandContext({
      baseDir:dir, model:{extend:vi.fn()}, database:{}, bots:[], puppeteer:{},
      server:{get:vi.fn(),post:vi.fn()}, on:vi.fn(),
      nativeFeatureChat:{registerCapability:()=>()=>{},sendReply:async (_:unknown, reply:any)=>{replies.push(reply);}},
    });
    const invoke = (text:string) => commandHandler(ctx)({platform:'onebot',userId:'100',channelId:'200',guildId:'200',stripped:{content:text,atSelf:true}},async()=>{});
    let held: Promise<void> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await apply(ctx as any,{publicBaseUrl:'https://example.test'});
      held=invoke('学习通绑定');
      await entered;
      await Promise.race([
        (async()=>{await invoke('学习通');await invoke('学习通刷课进度');await invoke('学习通停止刷课');await invoke('学习通删除任务 3 5 8 3');})(),
        new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('controls waited for the occupied session')),1000);}),
      ]);
      expect(replies.map(r=>r.commandId)).toEqual(['menu','study_status','study_stop','job_delete']);
      expect(progress).toHaveBeenCalledOnce();
      expect(deletion.mock.calls.map(call => call.slice(0, 2))).toEqual([['onebot:100',3],['onebot:100',5],['onebot:100',8]]);
      const reply = String(replies.find(item => item.commandId === 'job_delete')!.reply);
      expect(reply).toContain('已删除学习通任务 #3、#8');
      expect(reply).toContain('未找到任务 #5');
      expect(cancel).toHaveBeenCalledWith('onebot:100','study',expect.any(Number));
    } finally {
      clearTimeout(timer);
      release();
      await held;
      deletion.mockRestore();progress.mockRestore();binding.mockRestore();menu.mockRestore();jobs.mockRestore();cancel.mockRestore();
      rmSync(dir,{recursive:true,force:true});
    }
  });
});
