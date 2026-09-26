import './admin-api-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import {
  AdminRestartJobError,
  AdminRuntimeManager
} from '../src/plugins/admin-api/server.js';
import { createKoaCtx, createRuntime, createScheduledRestartHandle, createTempDir, saveModelConfiguration, stubSuccessfulModelTransport } from './admin-api-fixture.js';

describe('admin API plugin / apply', () => {
  it('restarts the services implied by pending configuration and clears apply state', async () => {
    const restartForApplyReasons = vi
      .spyOn(AdminRuntimeManager.prototype, 'restartForApplyReasons')
      .mockResolvedValue([{
        unit: 'qqbot-koishi.service',
        previousInvocationId: 'old-invocation',
      }]);
    const { server } = createRuntime(createTempDir());
    const patchTts = server.patch.mock.calls.find((call) => call[0] === '/api/admin/v1/tts')?.[1];
    const restart = server.post.mock.calls.find((call) => call[0] === '/api/admin/v1/apply/restart')?.[1];

    const patchCtx = createKoaCtx({
      origin: 'https://admin.example.com',
      body: { botChanges: [{ key: 'QQ_VOICE_TTS_BASE_URL', value: 'http://tts.example.test' }] },
    });
    await patchTts(patchCtx);
    expect((patchCtx.body as any).apply.restartRequired).toBe(true);

    const restartCtx = createKoaCtx({
      origin: 'https://admin.example.com',
      body: {},
    });
    await restart(restartCtx);

    expect(restartForApplyReasons).toHaveBeenCalledWith(['features']);
    expect(restartCtx.status).toBe(200);
    expect(restartCtx.body).toEqual({
      targets: [{
        unit: 'qqbot-koishi.service',
        previousInvocationId: 'old-invocation',
      }],
      apply: { restartRequired: false, reasons: [] },
    });
  });

  it('applies only the saved model revision by restarting Koishi', async () => {
    const status = {
      unit: 'qqbot-koishi.service' as const,
      description: 'QQBot Koishi',
      runtimeState: 'healthy' as const,
      controllerState: {
        loadState: 'loaded',
        activeState: 'active',
        subState: 'running',
        unitFileState: 'enabled',
        result: 'success',
        invocationId: 'before-model-apply',
      },
      checkedAt: Date.now(),
      healthDetail: 'healthy',
      canStart: false,
      canStop: true,
      canRestart: true,
      canEnable: false,
    };
    const getServiceStatus = vi
      .spyOn(AdminRuntimeManager.prototype, 'getServiceStatus')
      .mockResolvedValue(status);
    const restartJob = createScheduledRestartHandle();
    const scheduleRestart = vi
      .spyOn(AdminRuntimeManager.prototype, 'scheduleRestart')
      .mockResolvedValue(restartJob);
    const superviseScheduledRestart = vi
      .spyOn(AdminRuntimeManager.prototype, 'superviseScheduledRestart')
      .mockResolvedValue({ state: 'restart_observed', job: null });
    stubSuccessfulModelTransport();
    const { server, modelConfig } = createRuntime(createTempDir());
    await saveModelConfiguration(server);
    const restart = server.post.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/apply/restart',
    )?.[1];

    const request = createKoaCtx({
      origin: 'https://admin.example.com',
      body: {},
    });
    await restart(request);

    expect(modelConfig.reserveApply).toHaveBeenCalledWith(3);
    expect(getServiceStatus).toHaveBeenCalledWith('qqbot-koishi.service');
    expect(scheduleRestart).toHaveBeenCalledWith('qqbot-koishi.service');
    expect(superviseScheduledRestart).toHaveBeenCalledWith(
      restartJob,
      'before-model-apply',
    );
    const reservation = await modelConfig.reserveApply.mock.results[0]?.value;
    expect(reservation?.release).not.toHaveBeenCalled();
    expect(request.status).toBe(200);
    expect(request.body).toEqual({
      targets: [{
        unit: 'qqbot-koishi.service',
        previousInvocationId: 'before-model-apply',
      }],
      apply: { restartRequired: false, reasons: [] },
    });
  });

  it('releases the model apply reservation after a failed restart job is cancelled', async () => {
    const status = {
      unit: 'qqbot-koishi.service' as const,
      description: 'QQBot Koishi',
      runtimeState: 'healthy' as const,
      controllerState: {
        loadState: 'loaded',
        activeState: 'active',
        subState: 'running',
        unitFileState: 'enabled',
        result: 'success',
        invocationId: 'before-model-apply',
      },
      checkedAt: Date.now(),
      healthDetail: 'healthy',
      canStart: false,
      canStop: true,
      canRestart: true,
      canEnable: false,
    };
    const restartJob = createScheduledRestartHandle();
    vi.spyOn(AdminRuntimeManager.prototype, 'getServiceStatus').mockResolvedValue(status);
    vi.spyOn(AdminRuntimeManager.prototype, 'scheduleRestart').mockResolvedValue(restartJob);
    vi.spyOn(AdminRuntimeManager.prototype, 'superviseScheduledRestart').mockResolvedValue({
      state: 'safe_to_release',
      reason: 'job_failed',
      job: null,
    });
    stubSuccessfulModelTransport();
    const { server, modelConfig } = createRuntime(createTempDir());
    await saveModelConfiguration(server);
    const restart = server.post.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/apply/restart',
    )?.[1];

    const request = createKoaCtx({
      origin: 'https://admin.example.com',
      body: {},
    });
    await restart(request);

    const reservation = await modelConfig.reserveApply.mock.results[0]?.value;
    await vi.waitFor(() => expect(reservation?.release).toHaveBeenCalledOnce());
    expect(request.status).toBe(200);
  });

  it('releases the model apply reservation when restart scheduling fails with typed details', async () => {
    const status = {
      unit: 'qqbot-koishi.service' as const,
      description: 'QQBot Koishi',
      runtimeState: 'healthy' as const,
      controllerState: {
        loadState: 'loaded',
        activeState: 'active',
        subState: 'running',
        unitFileState: 'enabled',
        result: 'success',
        invocationId: 'before-model-apply',
      },
      checkedAt: Date.now(),
      healthDetail: 'healthy',
      canStart: false,
      canStop: true,
      canRestart: true,
      canEnable: false,
    };
    vi.spyOn(AdminRuntimeManager.prototype, 'getServiceStatus').mockResolvedValue(status);
    vi.spyOn(AdminRuntimeManager.prototype, 'scheduleRestart').mockRejectedValue(
      new AdminRestartJobError({
        message: '无法调度 qqbot-koishi.service 重启任务',
        stage: 'schedule',
        targetUnit: 'qqbot-koishi.service',
        transientUnit: 'qqbot-koishi-service-restart-123',
        cause: new Error('token=must-not-surface'),
      }),
    );
    stubSuccessfulModelTransport();
    const { server, modelConfig } = createRuntime(createTempDir());
    await saveModelConfiguration(server);
    const restart = server.post.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/apply/restart',
    )?.[1];

    const request = createKoaCtx({
      origin: 'https://admin.example.com',
      body: {},
    });
    await restart(request);

    const reservation = await modelConfig.reserveApply.mock.results[0]?.value;
    expect(reservation?.release).toHaveBeenCalledOnce();
    expect(request.status).toBe(503);
    expect(request.body).toMatchObject({
      error: {
        code: 'service_unavailable',
        details: {
          restartJobErrorCode: 'restart_job_failed',
          operation: 'restart_service',
          stage: 'schedule',
          targetUnit: 'qqbot-koishi.service',
          transientUnit: 'qqbot-koishi-service-restart-123',
          savedRevision: 3,
        },
      },
    });
    expect(JSON.stringify(request.body)).not.toContain('must-not-surface');
  });
});
