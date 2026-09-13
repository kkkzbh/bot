import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { redactAdminLogContent } from '../plugins/shared/log-redaction.js';
import type { BotApplicationStatus, BotServiceStatus } from '../types/admin.js';
import { AdminRuntimeManager } from '../plugins/admin-api/server.js';
import { AdminHttpError } from '../plugins/shared/internal-access-policy.js';

export function applicationStatus(units: BotServiceStatus[]): BotApplicationStatus {
  const target = units.find((unit) => unit.unit === 'qqbot.target');
  if (!target) throw new Error('QQBot application target is missing');
  const components = units.filter((unit) => unit.unit !== 'qqbot.target');
  const stopped = units.every((unit) => unit.runtimeState === 'stopped');
  const healthy = units.every((unit) => unit.runtimeState === 'healthy');
  return {
    name: 'QQBot',
    runtimeState: stopped ? 'stopped' : healthy ? 'healthy' : units.every((unit) => unit.runtimeState === 'unknown') ? 'unknown' : 'degraded',
    components,
    canStart: !healthy,
    canStop: !stopped,
    canRestart: !stopped,
  };
}

export class ApplicationControl {
  private operating = false;

  constructor(private readonly manager: AdminRuntimeManager) {}

  async status(): Promise<BotApplicationStatus> {
    return applicationStatus(await this.manager.getServiceStatuses());
  }

  async logs(input: Parameters<AdminRuntimeManager['readRuntimeLogs']>[0]) {
    const response = await this.manager.readRuntimeLogs(input);
    return { ...response, entries: response.entries.map((entry) => ({ ...entry, content: redactAdminLogContent(entry.content) })) };
  }

  async run(action: 'start' | 'stop' | 'restart'): Promise<BotApplicationStatus> {
    if (this.operating) throw new AdminHttpError(409, 'conflict', 'QQBot 正在执行启停操作。');
    if (existsSync(join(dirname(this.manager.envFiles.editTarget), 'deployment-transaction.state'))) {
      throw new AdminHttpError(409, 'conflict', '部署事务尚未完成，请先完成部署或恢复。');
    }
    this.operating = true;
    try {
      // The controller lives outside the application target. Restarting application
      // workers retains the QQ login process; an explicit stop also stops PMHQ.
      await this.manager.execFile('sudo', [
        '-n', '/usr/bin/systemctl', action, 'qqbot.target',
        ...(action === 'restart' ? [] : ['qqbot-pmhq.service']),
      ], { timeout: 300_000 });
      const status = await this.status();
      if (status.runtimeState !== (action === 'stop' ? 'stopped' : 'healthy')) {
        throw new AdminHttpError(503, 'service_unavailable', 'QQBot 部分组件未完成启停操作，请检查组件状态和运行日志。', {
          operation: action, stage: 'verify_components',
          components: status.components.filter((component) => component.runtimeState !== 'healthy').map((component) => ({ unit: component.unit, state: component.runtimeState, detail: component.healthDetail })),
        });
      }
      return status;
    } catch (error) {
      if (error instanceof AdminHttpError) throw error;
      console.error('[application]', action, error);
      const cause = error as { code?: string | number; signal?: string };
      throw new AdminHttpError(503, 'service_unavailable', `QQBot ${action === 'start' ? '启动' : action === 'stop' ? '停止' : '重启'}失败，请检查运行日志。`, {
        operation: action, stage: 'systemd', exitCode: cause.code, signal: cause.signal,
      });
    } finally {
      this.operating = false;
    }
  }
}
