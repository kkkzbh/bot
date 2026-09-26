import './admin-runtime-manager-fixture.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  AdminRestartJobError,
  AdminRuntimeManager,
  resolveApplyRestartUnits,
  resolveManagedServiceUnits
} from '../src/plugins/admin-api/server.js';
import { createRestartHandle, createTempDir, restartJobUnitOutput, restartTargetOutput } from './admin-runtime-manager-fixture.js';

describe('resolveApplyRestartUnits', () => {
  it('maps configuration reasons to the minimal ordered service plan', () => {
    expect(resolveApplyRestartUnits(
      ['tts', 'features'],
      resolveManagedServiceUnits('/tmp/qqbot/.env.local'),
    )).toEqual([
      'qqbot-voice-tts.service',
      'qqbot-koishi.service',
    ]);
    expect(resolveApplyRestartUnits(
      ['features'],
      resolveManagedServiceUnits('/tmp/qqbot/.env.server'),
    )).toEqual(['qqbot-koishi.service']);
  });

  it('fails directly when a pending reason targets an unmanaged service', () => {
    expect(() => resolveApplyRestartUnits(
      ['tts'],
      resolveManagedServiceUnits('/tmp/qqbot/.env.server'),
    )).toThrow('当前运行角色无法重启待应用的 TTS 服务');
  });
});

describe('AdminRuntimeManager.restartForApplyReasons', () => {
  it('captures current invocations and restarts TTS before Koishi', async () => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.local');
    writeFileSync(envFilePath, 'UNMANAGED_FLAG=keep\n', 'utf8');
    const manager = new AdminRuntimeManager({ rootDir: dir, envFilePath });
    const getServiceStatus = vi.spyOn(manager, 'getServiceStatus').mockImplementation(async (unit) => ({
      unit,
      description: unit,
      runtimeState: 'healthy',
      controllerState: {
        loadState: 'loaded',
        activeState: 'active',
        subState: 'running',
        unitFileState: 'enabled',
        result: 'success',
        invocationId: `before-${unit}`,
      },
      checkedAt: Date.now(),
      healthDetail: 'healthy',
      canStart: false,
      canStop: true,
      canRestart: true,
      canEnable: false,
    }));
    const runServiceAction = vi.spyOn(manager, 'runServiceAction').mockImplementation(async (unit) => ({
      ...(await getServiceStatus(unit)),
      controllerState: {
        ...(await getServiceStatus(unit)).controllerState,
        invocationId: `after-${unit}`,
      },
    }));

    await expect(manager.restartForApplyReasons(['features', 'tts'])).resolves.toEqual([
      {
        unit: 'qqbot-voice-tts.service',
        previousInvocationId: 'before-qqbot-voice-tts.service',
      },
      {
        unit: 'qqbot-koishi.service',
        previousInvocationId: 'before-qqbot-koishi.service',
      },
    ]);
    expect(runServiceAction.mock.calls.map(([unit, action]) => [unit, action])).toEqual([
      ['qqbot-voice-tts.service', 'restart'],
      ['qqbot-koishi.service', 'restart'],
    ]);
  });
});

describe('admin manager / restart', () => {
  it('schedules qqbot.target restart through a transient user unit', async () => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.local');
    writeFileSync(envFilePath, 'UNMANAGED_FLAG=keep\n', 'utf8');
    const execFile = vi
      .fn()
      .mockResolvedValueOnce({ stdout: '', stderr: '' })
      .mockResolvedValueOnce({
        stdout: [
          'Description=QQ Bot target',
          'LoadState=loaded',
          'ActiveState=active',
          'SubState=active',
          'UnitFileState=enabled',
        ].join('\n'),
        stderr: '',
      });

    const manager = new AdminRuntimeManager({
      rootDir: dir,
      envFilePath,
      execFile,
      fetchFn: vi.fn(async () => new Response('{}', { status: 200 })),
    });
    const status = await manager.runServiceAction('qqbot.target', 'restart');

    expect(execFile).toHaveBeenNthCalledWith(
      1,
      'systemd-run',
      ['--user', '--quiet', '--on-active=1s', expect.stringMatching(/^--unit=qqbot-target-restart-\d+$/), 'systemctl', '--user', 'restart', 'qqbot.target'],
      expect.objectContaining({ cwd: dir, timeout: 15_000 }),
    );
    expect(execFile).toHaveBeenNthCalledWith(
      2,
      'systemctl',
      ['--user', 'show', 'qqbot.target', '--property', 'Description,LoadState,ActiveState,SubState,UnitFileState,Result,InvocationID'],
      expect.objectContaining({ cwd: dir, timeout: 15_000 }),
    );
    expect(status.controllerState.activeState).toBe('active');
  });

  it('schedules qqbot-koishi.service restart through a transient user unit', async () => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.local');
    writeFileSync(envFilePath, 'UNMANAGED_FLAG=keep\n', 'utf8');
    const execFile = vi
      .fn()
      .mockResolvedValueOnce({ stdout: '', stderr: '' })
      .mockResolvedValueOnce({
        stdout: [
          'Description=QQBot Koishi Service',
          'LoadState=loaded',
          'ActiveState=active',
          'SubState=running',
          'UnitFileState=enabled',
        ].join('\n'),
        stderr: '',
      });

    const manager = new AdminRuntimeManager({ rootDir: dir, envFilePath, execFile });
    const status = await manager.runServiceAction('qqbot-koishi.service', 'restart');

    expect(execFile).toHaveBeenNthCalledWith(
      1,
      'systemd-run',
      ['--user', '--quiet', '--on-active=1s', expect.stringMatching(/^--unit=qqbot-koishi-service-restart-\d+$/), 'systemctl', '--user', 'restart', 'qqbot-koishi.service'],
      expect.objectContaining({ cwd: dir, timeout: 15_000 }),
    );
    expect(execFile).toHaveBeenNthCalledWith(
      2,
      'systemctl',
      ['--user', 'show', 'qqbot-koishi.service', '--property', 'Description,LoadState,ActiveState,SubState,UnitFileState,Result,InvocationID'],
      expect.objectContaining({ cwd: dir, timeout: 15_000 }),
    );
    expect(status.controllerState.activeState).toBe('active');
  });

  it('uses the privileged service controller for server-mode service actions', async () => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.server');
    writeFileSync(envFilePath, 'UNMANAGED_FLAG=keep\n', 'utf8');
    const execFile = vi
      .fn()
      .mockResolvedValueOnce({ stdout: '', stderr: '' })
      .mockResolvedValueOnce({
        stdout: [
          'Description=QQBot Koishi Service',
          'LoadState=loaded',
          'ActiveState=active',
          'SubState=running',
          'UnitFileState=enabled',
        ].join('\n'),
        stderr: '',
      });

    const manager = new AdminRuntimeManager({ rootDir: dir, envFilePath, execFile });
    const status = await manager.runServiceAction('qqbot-koishi.service', 'restart');

    expect(execFile).toHaveBeenNthCalledWith(
      1,
      'sudo',
      ['-n', '/usr/bin/systemd-run', '--quiet', '--on-active=1s', expect.stringMatching(/^--unit=qqbot-koishi-service-restart-\d+$/), 'systemctl', 'restart', 'qqbot-koishi.service'],
      expect.objectContaining({ cwd: dir, timeout: 15_000 }),
    );
    expect(execFile).toHaveBeenNthCalledWith(
      2,
      'systemctl',
      ['show', 'qqbot-koishi.service', '--property', 'Description,LoadState,ActiveState,SubState,UnitFileState,Result,InvocationID'],
      expect.objectContaining({ cwd: dir, timeout: 15_000 }),
    );
    expect(status.controllerState.activeState).toBe('active');
  });

  it('returns a trackable handle when a delayed restart is scheduled', async () => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.server');
    writeFileSync(envFilePath, 'UNMANAGED_FLAG=keep\n', 'utf8');
    const execFile = vi.fn(async () => ({ stdout: '', stderr: '' }));
    const manager = new AdminRuntimeManager({ rootDir: dir, envFilePath, execFile });

    const handle = await manager.scheduleRestart('qqbot-koishi.service');

    expect(handle).toMatchObject({
      targetUnit: 'qqbot-koishi.service',
      transientUnit: expect.stringMatching(/^qqbot-koishi-service-restart-\d+$/),
      serviceUnit: expect.stringMatching(/^qqbot-koishi-service-restart-\d+\.service$/),
      timerUnit: expect.stringMatching(/^qqbot-koishi-service-restart-\d+\.timer$/),
      scheduledAt: expect.any(Number),
    });
    expect(execFile).toHaveBeenCalledWith(
      'sudo',
      ['-n', '/usr/bin/systemd-run', '--quiet', '--on-active=1s', `--unit=${handle.transientUnit}`, 'systemctl', 'restart', 'qqbot-koishi.service'],
      expect.objectContaining({ cwd: dir, timeout: 15_000 }),
    );
  });

  it('keeps the apply lease when the target restart is observed', async () => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.server');
    writeFileSync(envFilePath, 'UNMANAGED_FLAG=keep\n', 'utf8');
    const handle = createRestartHandle();
    const execFile = vi.fn(async (_file: string, args: string[]) => {
      if (args.includes(handle.targetUnit) && args.includes('ActiveState,SubState,InvocationID,Job')) {
        return { stdout: restartTargetOutput('new-invocation'), stderr: '' };
      }
      throw new Error(`unexpected systemd call: ${args.join(' ')}`);
    });
    const manager = new AdminRuntimeManager({ rootDir: dir, envFilePath, execFile });

    await expect(
      manager.superviseScheduledRestart(handle, 'old-invocation', {
        timeoutMs: 0,
        pollIntervalMs: 0,
      }),
    ).resolves.toEqual({
      state: 'restart_observed',
      job: null,
    });
    expect(execFile.mock.calls.some(([, args]) => args.includes('stop'))).toBe(false);
  });

  it('cancels a failed restart job before allowing the apply lease to release', async () => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.server');
    writeFileSync(envFilePath, 'UNMANAGED_FLAG=keep\n', 'utf8');
    const handle = createRestartHandle();
    const execFile = vi.fn(async (_file: string, args: string[]) => {
      if (args.includes('stop')) return { stdout: '', stderr: '' };
      if (args.includes(handle.targetUnit) && args.includes('ActiveState,SubState,InvocationID,Job')) {
        return { stdout: restartTargetOutput('old-invocation'), stderr: '' };
      }
      if (args.includes(handle.timerUnit)) {
        return {
          stdout: restartJobUnitOutput({
            activeState: 'inactive',
            subState: 'dead',
          }),
          stderr: '',
        };
      }
      if (args.includes(handle.serviceUnit)) {
        return {
          stdout: restartJobUnitOutput({
            activeState: 'failed',
            subState: 'failed',
            result: 'exit-code',
            execMainStatus: 1,
            startedAt: 123,
          }),
          stderr: '',
        };
      }
      throw new Error(`unexpected systemd call: ${args.join(' ')}`);
    });
    const manager = new AdminRuntimeManager({ rootDir: dir, envFilePath, execFile });

    await expect(
      manager.superviseScheduledRestart(handle, 'old-invocation', {
        timeoutMs: 0,
        pollIntervalMs: 0,
      }),
    ).resolves.toMatchObject({
      state: 'safe_to_release',
      reason: 'job_failed',
      job: {
        phase: 'failed',
        result: 'exit-code',
        execMainStatus: 1,
      },
    });

    const stopCall = execFile.mock.calls.find(([, args]) => args.includes('stop'));
    expect(stopCall).toEqual([
      'sudo',
      ['-n', '/usr/bin/systemctl', 'stop', handle.timerUnit, handle.serviceUnit],
      expect.objectContaining({ cwd: dir, timeout: 5_000 }),
    ]);
    const targetChecks = execFile.mock.calls.filter(
      ([, args]) => args.includes(handle.targetUnit)
        && args.includes('ActiveState,SubState,InvocationID,Job'),
    );
    expect(targetChecks).toHaveLength(2);
  });

  it('cancels an externally cancelled restart job before releasing the apply lease', async () => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.server');
    writeFileSync(envFilePath, 'UNMANAGED_FLAG=keep\n', 'utf8');
    const handle = createRestartHandle();
    const execFile = vi.fn(async (_file: string, args: string[]) => {
      if (args.includes('stop')) return { stdout: '', stderr: '' };
      if (args.includes(handle.targetUnit) && args.includes('ActiveState,SubState,InvocationID,Job')) {
        return { stdout: restartTargetOutput('old-invocation'), stderr: '' };
      }
      if (args.includes(handle.timerUnit) || args.includes(handle.serviceUnit)) {
        return {
          stdout: restartJobUnitOutput({
            activeState: 'inactive',
            subState: 'dead',
          }),
          stderr: '',
        };
      }
      throw new Error(`unexpected systemd call: ${args.join(' ')}`);
    });
    const manager = new AdminRuntimeManager({ rootDir: dir, envFilePath, execFile });

    await expect(
      manager.superviseScheduledRestart(handle, 'old-invocation', {
        timeoutMs: 0,
        pollIntervalMs: 0,
      }),
    ).resolves.toMatchObject({
      state: 'safe_to_release',
      reason: 'job_cancelled',
      job: { phase: 'cancelled' },
    });
    expect(execFile.mock.calls.some(([, args]) => args.includes('stop'))).toBe(true);
  });

  it('retains the apply lease when cancelling a delayed restart cannot be confirmed', async () => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.server');
    writeFileSync(envFilePath, 'UNMANAGED_FLAG=keep\n', 'utf8');
    const handle = createRestartHandle();
    const execFile = vi.fn(async (_file: string, args: string[]) => {
      if (args.includes('stop')) throw new Error('systemd unavailable token=must-not-surface');
      if (args.includes(handle.targetUnit) && args.includes('ActiveState,SubState,InvocationID,Job')) {
        return { stdout: restartTargetOutput('old-invocation'), stderr: '' };
      }
      if (args.includes(handle.timerUnit)) {
        return {
          stdout: restartJobUnitOutput({
            activeState: 'active',
            subState: 'waiting',
          }),
          stderr: '',
        };
      }
      if (args.includes(handle.serviceUnit)) {
        return {
          stdout: restartJobUnitOutput({
            activeState: 'inactive',
            subState: 'dead',
          }),
          stderr: '',
        };
      }
      throw new Error(`unexpected systemd call: ${args.join(' ')}`);
    });
    const manager = new AdminRuntimeManager({ rootDir: dir, envFilePath, execFile });

    const error = await manager.superviseScheduledRestart(
      handle,
      'old-invocation',
      { timeoutMs: 0, pollIntervalMs: 0 },
    ).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(AdminRestartJobError);
    expect(error).toMatchObject({
      code: 'restart_job_failed',
      operation: 'restart_service',
      stage: 'cancel',
      targetUnit: 'qqbot-koishi.service',
      transientUnit: handle.transientUnit,
      jobPhase: 'scheduled',
    });
    expect((error as Error).message).not.toContain('must-not-surface');
  });
});
