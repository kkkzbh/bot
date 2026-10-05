import { afterEach, vi } from 'vitest';
import {
  type ScheduledRestartHandle
} from '../../../../src/plugins/admin-api/server.js';
import { createTemporaryDirectory } from '../../../support/temporary-directory.js';


afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function createTempDir(): string {
  const dir = createTemporaryDirectory('qqbot-admin-');
  return dir;
}

function createSystemdShowExec(activeState = 'inactive') {
  return async (_file: string, args: string[]) => ({
    stdout: [
      `Description=${args[2] ?? 'qqbot.service'}`,
      'LoadState=loaded',
      `ActiveState=${activeState}`,
      `SubState=${activeState === 'active' ? 'running' : 'dead'}`,
      'UnitFileState=disabled',
    ].join('\n'),
    stderr: '',
  });
}

function createMinimalWav(): Uint8Array {
  const sampleRate = 32000;
  const channels = 1;
  const bitsPerSample = 16;
  const dataBytes = 64;
  const byteRate = sampleRate * channels * bitsPerSample / 8;
  const blockAlign = channels * bitsPerSample / 8;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataBytes, 40);
  return new Uint8Array(buffer);
}

function createRestartHandle(): ScheduledRestartHandle {
  const transientUnit = 'qqbot-koishi-service-restart-123';
  return {
    targetUnit: 'qqbot-koishi.service',
    transientUnit,
    serviceUnit: `${transientUnit}.service`,
    timerUnit: `${transientUnit}.timer`,
    scheduledAt: 123,
  };
}

function restartTargetOutput(invocationId: string, job = ''): string {
  return [
    'ActiveState=active',
    'SubState=running',
    `InvocationID=${invocationId}`,
    `Job=${job}`,
  ].join('\n');
}

function restartJobUnitOutput(input: {
  loadState?: string;
  activeState: string;
  subState: string;
  result?: string;
  execMainStatus?: number;
  startedAt?: number;
}): string {
  return [
    `LoadState=${input.loadState ?? 'loaded'}`,
    `ActiveState=${input.activeState}`,
    `SubState=${input.subState}`,
    `Result=${input.result ?? 'success'}`,
    `ExecMainStatus=${input.execMainStatus ?? 0}`,
    `ExecMainStartTimestampMonotonic=${input.startedAt ?? 0}`,
  ].join('\n');
}

export { createMinimalWav, createRestartHandle, createSystemdShowExec, createTempDir, restartJobUnitOutput, restartTargetOutput };
