/**
 * 任务工具：`task_start` 派出任务，`task_send` 追问或纠正，`task_stop` 停止。
 *
 * 任务在后台运行，完成、失败或中断时外循环会收到通知，不需要等待或轮询。设计见
 * `docs/research/task-delegation-2026-10-23.md`。
 */
import { z } from 'zod/v4';
import type { TaskManager } from '../tasks.js';
import { defineTool, type AgentTool } from './registry.js';

/**
 * 创建任务工具。
 *
 * @param tasks - 任务管理。
 * @returns `task_start`、`task_send`、`task_stop` 三个工具。
 */
export function taskTools(tasks: TaskManager): AgentTool<any>[] {
    return [
        defineTool({
            name: 'task_start',
            description:
                '把需要多步操作、生成 Word/PDF/图表等文件或要写代码运行的活派给 Codex，在后台进行。Codex 看不到对话，brief 要写清要什么、给谁、什么格式和语言。派出后告诉对方一声就结束本轮，不要等待，也不要编造进度；完成、出错或它有问题时你会收到通知。',
            parameters: z.object({
                title: z.string().trim().min(1).max(60).describe('简短标题'),
                brief: z
                    .string()
                    .trim()
                    .min(1)
                    .max(20_000)
                    .describe('自成一体的任务说明：要什么、给谁、什么格式和语言、有什么限制'),
                files: z
                    .array(z.string().trim().min(1).max(1000))
                    .max(20)
                    .optional()
                    .describe('交给任务的文件：文件编号或工作区路径，图片它也能看到'),
            }),
            async execute({ title, brief, files }, context) {
                const task = await tasks.start({
                    channel: context.run.channel,
                    workspace: context.workspace,
                    title,
                    brief,
                    fileRefs: files ?? [],
                    runId: context.run.id,
                });
                return {
                    content: `已派出任务 ${task.id}「${task.title}」，在后台进行。完成、出错或它有问题时会通知你。现在用 send 告诉对方一声，然后结束本轮。`,
                };
            },
        }),
        defineTool({
            name: 'task_send',
            description:
                '给已派出的任务发消息：它还在做时插进去纠正方向；已经做完时开始新一轮，用来追问、返工或补充要求。',
            parameters: z.object({
                task_id: z.string().trim().min(1).max(40).describe('任务编号，例如 t_4f2a91'),
                message: z.string().trim().min(1).max(20_000).describe('要交给它的话'),
            }),
            async execute({ task_id, message }, context) {
                const { mode, task } = await tasks.send(task_id, message, context.run.id);
                return {
                    content:
                        mode === 'steered'
                            ? `已把消息交给正在进行的任务 ${task.id}。`
                            : `任务 ${task.id} 开始新一轮，完成后会通知你。`,
                };
            },
        }),
        defineTool({
            name: 'task_stop',
            description: '停止任务当前的一轮，已经做完的部分保留。',
            parameters: z.object({
                task_id: z.string().trim().min(1).max(40).describe('任务编号'),
            }),
            async execute({ task_id }) {
                const stopped = await tasks.stop(task_id);
                return {
                    content: stopped
                        ? `已请求停止任务 ${task_id}，结束后会通知你。`
                        : `任务 ${task_id} 现在没有在运行。`,
                };
            },
        }),
    ];
}
