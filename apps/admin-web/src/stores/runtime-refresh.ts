import type { BotApplicationStatus } from '@contracts';
import { rawApi } from '../api/client';
import { useRuntimeStore, type RuntimeOverviewState } from './runtime';

let overviewRequestVersion = 0;

export async function refreshRuntimeOverview(): Promise<void> {
  const runtime = useRuntimeStore();
  const requestVersion = overviewRequestVersion + 1;
  overviewRequestVersion = requestVersion;
  try {
    const application = await rawApi<BotApplicationStatus>('/application');
    if (requestVersion === overviewRequestVersion) runtime.applicationState = application.runtimeState;
    const running = Number(application.runtimeState === 'healthy' || application.runtimeState === 'degraded');
    if (application.components.find((item) => item.unit === 'qqbot-koishi.service')?.runtimeState === 'stopped') {
      if (requestVersion === overviewRequestVersion) {
        runtime.running = running;
        runtime.total = 1;
        runtime.currentModel = 'QQBot 已停止';
        runtime.shellState = 'ready';
        runtime.shellError = '';
      }
      return;
    }
    const overview = await rawApi<RuntimeOverviewState>('/overview');
    overview.serviceSummary = { total: 1, running };
    if (requestVersion === overviewRequestVersion) runtime.updateOverview(overview);
  } catch (error) {
    if (requestVersion !== overviewRequestVersion) return;
    runtime.markOverviewFailed(
      error instanceof Error ? error.message : '运行摘要加载失败',
    );
  }
}
