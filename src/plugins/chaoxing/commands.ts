import type { FeatureCommands } from '../../shared/feature-commands.js';

export type ChaoxingCommand =
  | { kind: 'menu' | 'bind' | 'confirm_help' | 'status' | 'unbind' | 'courses' | 'todo' | 'works' | 'exams' | 'sign_quick' | 'sign_list' | 'sign_stop' | 'job_status' | 'study_status' | 'study_stop' | 'answer_stop' | 'wrong_answers' }
  | { kind: 'job_delete'; jobIds: number[] }
  | { kind: 'study_resume'; jobId?: number }
  | { kind: 'confirm'; code: string }
  | { kind: 'chapters' | 'sign_watch' | 'study_start' | 'answer_start'; courseQuery: string }
  | { kind: 'sign_execute'; activityId: string; code?: string }
  | { kind: 'answer_supplement'; jobId: number; questionPosition: number; answer: string }
  | { kind: 'answer_save' | 'answer_submit'; jobId: number };

const positiveId = (value?: string) => value && /^[1-9]\d*$/.test(value) ? Number(value) : null;
const course = <K extends 'chapters' | 'sign_watch' | 'study_start' | 'answer_start'>(kind: K) =>
  (courseQuery?: string) => courseQuery ? { kind, courseQuery } as ChaoxingCommand : null;

export function defineChaoxingCommands(commands: FeatureCommands<ChaoxingCommand>): FeatureCommands<ChaoxingCommand> {
  return commands
    .add('学习通', '学习通功能菜单', () => ({ kind: 'menu' }))
    .add('学习通绑定', '绑定学习通账号', () => ({ kind: 'bind' }))
    .add('学习通确认 [确认码]', '确认学习通绑定', (code) => {
      if (code === undefined) return { kind: 'confirm_help' };
      return /^\d{6}$/.test(code) ? { kind: 'confirm', code } : null;
    })
    .add('学习通状态', '查看学习通绑定状态', () => ({ kind: 'status' }))
    .add('学习通解绑', '解除学习通绑定并清除记录', () => ({ kind: 'unbind' }))
    .add('学习通课程', '列出学习通课程', () => ({ kind: 'courses' }))
    .add('学习通章节 <课程:text>', '列出课程章节', course('chapters'))
    .add('学习通待办', '查看作业、考试和活动待办', () => ({ kind: 'todo' }))
    .add('学习通作业', '查看作业', () => ({ kind: 'works' }))
    .add('学习通考试', '查看考试', () => ({ kind: 'exams' }))
    .add('学习通签到 [活动ID] [签到码:text]', '生成签到链接或提交签到', (activityId, code) =>
      activityId === undefined ? { kind: 'sign_quick' } : { kind: 'sign_execute', activityId, code })
    .add('学习通签到状态', '查看进行中的签到', () => ({ kind: 'sign_list' }))
    .add('学习通签到监听 [课程:text]', '启动签到监听', (courseQuery = '') => ({ kind: 'sign_watch', courseQuery }))
    .add('学习通停止签到', '停止签到监听', () => ({ kind: 'sign_stop' }))
    .add('学习通刷课 <课程:text>', '启动刷课任务', (courseQuery) =>
      courseQuery && courseQuery !== '状态' ? { kind: 'study_start', courseQuery } : null)
    .add('学习通刷课状态', '查看刷课进度', () => ({ kind: 'study_status' }), ['学习通刷课进度'])
    .add('学习通恢复刷课 [任务号]', '从断点恢复刷课', (jobId) => {
      if (jobId === undefined) return { kind: 'study_resume' };
      return /^\d+$/.test(jobId) ? { kind: 'study_resume', jobId: Number(jobId) } : null;
    })
    .add('学习通停止刷课', '停止刷课', () => ({ kind: 'study_stop' }))
    .add('学习通删除任务 <任务号:text>', '删除学习通任务', (value) => {
      const jobIds = value?.split(/\s+/u).map(item => positiveId(item.replace(/^#/u, '')));
      return jobIds?.every((id): id is number => id !== null && Number.isSafeInteger(id))
        ? { kind: 'job_delete', jobIds: [...new Set(jobIds)] }
        : null;
    })
    .add('学习通任务状态', '查看学习通任务', () => ({ kind: 'job_status' }))
    .add('学习通答题 <课程:text>', '启动答题任务', course('answer_start'))
    .add('学习通答题补充 <任务号> <题号> <答案:text>', '补充答题答案', (jobId, position, answer) =>
      jobId && position && answer && /^\d+$/.test(jobId) && /^\d+$/.test(position)
        ? { kind: 'answer_supplement', jobId: Number(jobId), questionPosition: Number(position), answer }
        : null)
    .add('学习通答题保存 <任务号>', '保存答题结果', (jobId) =>
      jobId && /^\d+$/.test(jobId) ? { kind: 'answer_save', jobId: Number(jobId) } : null)
    .add('学习通答题提交 <任务号>', '提交答题结果', (jobId) =>
      jobId && /^\d+$/.test(jobId) ? { kind: 'answer_submit', jobId: Number(jobId) } : null)
    .add('学习通停止答题', '停止答题任务', () => ({ kind: 'answer_stop' }))
    .add('学习通错题', '查看错题记录', () => ({ kind: 'wrong_answers' }));
}

// Local controls operate on persisted task state and must remain available while
// an upstream session is occupied by a long-running study operation.
export function requiresChaoxingSession(command: ChaoxingCommand): boolean {
  return !['menu', 'confirm_help', 'status', 'job_status', 'job_delete', 'study_status', 'study_stop', 'answer_stop', 'sign_stop', 'wrong_answers'].includes(command.kind);
}
