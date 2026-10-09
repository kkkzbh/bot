import './fixtures.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  AdminRuntimeManager,
  parseJournalDiskUsageBytes,
  parseSystemdShowOutput,
  readProcessLines,
  resolveManagedServiceUnits
} from '../../../../src/plugins/admin-api/server.js';
import { createTempDir } from './fixtures.js';

describe('parseJournalDiskUsageBytes', () => {
  it('parses the human-readable journal disk usage reported by systemd', () => {
    expect(parseJournalDiskUsageBytes('Archived and active journals take up 1.4G in the file system.'))
      .toBe(Math.round(1.4 * 1024 ** 3));
  });
});

describe('admin systemd helpers', () => {
  it('streams process output beyond the child_process exec buffer limit', async () => {
    const payloadBytes = 2_048;
    const lineCount = 1_024;
    const result = await readProcessLines(process.execPath, [
      '-e',
      `for (let index = 0; index < ${lineCount}; index += 1) console.log(String(index).padStart(4, '0') + ':' + 'x'.repeat(${payloadBytes}))`,
    ], { timeout: 15_000 });

    expect(result.lines).toHaveLength(lineCount);
    expect(result.lines[0]).toMatch(/^0000:x+$/);
    expect(result.lines.at(-1)).toMatch(/^1023:x+$/);
    expect(result.stderr).toBe('');
  });

  it('parses systemctl show output into service status flags', () => {
    const status = parseSystemdShowOutput(
      [
        'Description=QQ Bot target',
        'LoadState=loaded',
        'ActiveState=active',
        'SubState=active',
        'UnitFileState=enabled',
      ].join('\n'),
      'qqbot.target',
    );

    expect(status.description).toBe('QQ Bot target');
    expect(status.canRestart).toBe(true);
    expect(status.canStart).toBe(false);
    expect(status.canStop).toBe(true);
    expect(status.canEnable).toBe(false);
    expect(status.runtimeState).toBe('healthy');
    expect(status.controllerState).toMatchObject({ activeState: 'active', subState: 'active' });
  });

  it('reports a healthy PMHQ workload with a failed controller as degraded', async () => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.server');
    writeFileSync(envFilePath, '', 'utf8');
    const execFile = vi.fn().mockResolvedValue({
      stdout: [
        'Description=QQBot PMHQ Service',
        'LoadState=loaded',
        'ActiveState=failed',
        'SubState=failed',
        'UnitFileState=generated',
        'Result=exit-code',
        'InvocationID=a030b1fd7f4c49d2b54c3e7c339eb284',
      ].join('\n'),
      stderr: '',
    });
    const manager = new AdminRuntimeManager({
      rootDir: dir,
      envFilePath,
      execFile,
      fetchFn: vi.fn(async () => new Response('{}', { status: 200 })),
    });

    const status = await manager.getServiceStatus('qqbot-pmhq.service');

    expect(status.runtimeState).toBe('degraded');
    expect(status.healthDetail).toContain('工作负载健康');
    expect(status.canStart).toBe(true);
    expect(status.canStop).toBe(false);
  });

  it('keeps server service units scoped to production services', () => {
    expect(resolveManagedServiceUnits('/tmp/qqbot/.env.local')).toContain('qqbot-voice-tts.service');
    expect(resolveManagedServiceUnits('/tmp/qqbot/.env.server')).toContain('cloudflared-qqbot-hbu-jw.service');
    expect(resolveManagedServiceUnits('/tmp/qqbot/.env.server')).not.toContain('qqbot-voice-tts.service');
    expect(resolveManagedServiceUnits('/tmp/qqbot/.env.server', true)).toContain('qqbot-voice-tts.service');
  });
});

describe('admin manager / systemd', () => {
  it.each([
    ['qqbot-voice-tts.service', '.env.voice-tts'],
    ['qqbot-voice-asr.service', '.env.voice-asr'],
  ] as const)('manages the provisioned server voice unit %s through system services', async (unit, unitEnvFile) => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.server');
    const ttsEnvFilePath = join(dir, '.env.voice-tts');
    writeFileSync(envFilePath, '', 'utf8');
    writeFileSync(join(dir, unitEnvFile), 'PROVISIONED=1\n', 'utf8');
    const execFile = vi.fn().mockResolvedValue({ stdout: 'LoadState=loaded\nActiveState=active\nSubState=running\n', stderr: '' });
    const manager = new AdminRuntimeManager({ rootDir: dir, envFilePath, ttsEnvFilePath, execFile });

    await manager.runServiceAction(unit, 'start');
    const statuses = await manager.getServiceStatuses();

    expect(execFile).toHaveBeenCalledWith('sudo', ['-n', '/usr/bin/systemctl', 'start', unit], expect.any(Object));
    expect(statuses.map((status) => status.unit)).toContain(unit);
    expect(manager.managedServiceUnits).not.toContain('qqbot-voice-tts-tailnet.service');
  });

  it('filters local-only TTS units from server-mode service status queries', async () => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.server');
    writeFileSync(envFilePath, 'UNMANAGED_FLAG=keep\n', 'utf8');
    const execFile = vi.fn().mockResolvedValue({
      stdout: [
        'Description=QQBot Service',
        'LoadState=loaded',
        'ActiveState=active',
        'SubState=running',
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
    const statuses = await manager.getServiceStatuses();

    expect(statuses.map((status) => status.unit)).toEqual([
      'qqbot.target',
      'qqbot-pmhq.service',
      'qqbot-llbot.service',
      'qqbot-koishi.service',
      'qqbot-hbu-webvpn.service',
      'qqbot-sms-hub.service',
      'cloudflared-qqbot-sms.service',
      'cloudflared-qqbot-hbu-jw.service',
      'cloudflared-qqbot-genshin.service',
      'cloudflared-qqbot-nte.service',
      'qqbot-embedding.service',
    ]);
    expect(execFile).toHaveBeenCalledTimes(11);
  });

  it('rejects local-only TTS service actions in server mode', async () => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.server');
    writeFileSync(envFilePath, 'UNMANAGED_FLAG=keep\n', 'utf8');
    const execFile = vi.fn();

    const manager = new AdminRuntimeManager({ rootDir: dir, envFilePath, execFile });

    await expect(manager.runServiceAction('qqbot-voice-tts.service', 'start')).rejects.toThrow(
      '当前运行角色不支持这个服务',
    );
    expect(execFile).not.toHaveBeenCalled();
  });

  it('reads managed-service journal records for runtime issue collection', async () => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.server');
    writeFileSync(envFilePath, 'UNMANAGED_FLAG=keep\n', 'utf8');
    const readProcessLines = vi.fn().mockResolvedValue({
      lines: [
        JSON.stringify({
          __CURSOR: 'runtime-cursor-2',
          __REALTIME_TIMESTAMP: '1800000000000000',
          _SYSTEMD_UNIT: 'qqbot-koishi.service',
          _SYSTEMD_INVOCATION_ID: 'a030b1fd7f4c49d2b54c3e7c339eb284',
          PRIORITY: '6',
          SYSLOG_IDENTIFIER: 'env',
          MESSAGE: '2026-07-27 11:29:49 [E] chatluna Error: Call Embedding Error',
        }),
        JSON.stringify({
          __CURSOR: 'runtime-cursor-3',
          __REALTIME_TIMESTAMP: '1800000000001000',
          _SYSTEMD_UNIT: 'qqbot-pmhq.service',
          PRIORITY: '3',
          SYSLOG_IDENTIFIER: 'pmhq',
          CONTAINER_NAME: 'pmhq',
          MESSAGE: '[PMHQ-INIT] Step 0: Checking main process',
        }),
        '-- cursor: runtime-cursor-3',
      ],
      stderr: '',
    });
    const manager = new AdminRuntimeManager({ rootDir: dir, envFilePath, readProcessLines });

    await expect(manager.readRuntimeIssueJournal('runtime-cursor-1')).resolves.toEqual({
      entries: [{
        cursor: 'runtime-cursor-2',
        unit: 'qqbot-koishi.service',
        invocationId: 'a030b1fd7f4c49d2b54c3e7c339eb284',
        priority: 6,
        syslogIdentifier: 'env',
        containerName: null,
        messageId: null,
        message: '2026-07-27 11:29:49 [E] chatluna Error: Call Embedding Error',
        occurredAt: 1_800_000_000_000,
      }, {
        cursor: 'runtime-cursor-3',
        unit: 'qqbot-pmhq.service',
        invocationId: null,
        priority: 3,
        syslogIdentifier: 'pmhq',
        containerName: 'pmhq',
        messageId: null,
        message: '[PMHQ-INIT] Step 0: Checking main process',
        occurredAt: 1_800_000_000_001,
      }],
      cursor: 'runtime-cursor-3',
    });
    const [, args] = readProcessLines.mock.calls[0];
    expect(args).toContain('--after-cursor=runtime-cursor-1');
    expect(args).toContain('qqbot-koishi.service');
    expect(args).not.toContain('qqbot-voice-tts.service');
    expect(args.some((arg: unknown) => (
      typeof arg === 'string' && arg.startsWith('--output-fields=MESSAGE') && arg.includes('CONTAINER_NAME')
    ))).toBe(true);
  });

  it('reads the latest persisted runtime logs in chronological order', async () => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.server');
    writeFileSync(envFilePath, 'UNMANAGED_FLAG=keep\n', 'utf8');
    const record = (sequence: number, cursor: string, message: string) => JSON.stringify({
      __SEQNUM: String(sequence),
      __CURSOR: cursor,
      __REALTIME_TIMESTAMP: String(1_800_000_000_000_000 + sequence * 1_000),
      _SYSTEMD_UNIT: 'qqbot-koishi.service',
      PRIORITY: '6',
      MESSAGE: message,
    });
    const readProcessLines = vi.fn().mockResolvedValue({
      lines: [
        record(102, 'cursor-102', '2026-07-27 11:29:51 [E] chatluna failed'),
        record(101, 'cursor-101', '2026-07-27 11:29:50 [I] koishi ready'),
        record(100, 'cursor-100', 'continuation'),
      ],
      stderr: '',
    });
    const execFile = vi.fn().mockResolvedValue({
      stdout: 'Archived and active journals take up 1.4G in the file system.\n',
      stderr: '',
    });
    const manager = new AdminRuntimeManager({ rootDir: dir, envFilePath, readProcessLines, execFile });

    const result = await manager.readRuntimeLogs({ direction: 'newer', limit: 2 });

    expect(result.entries.map((entry) => ({
      id: entry.id,
      cursor: entry.cursor,
      level: entry.level,
      namespace: entry.namespace,
      content: entry.content,
    }))).toEqual([
      { id: 101, cursor: 'cursor-101', level: 'info', namespace: 'koishi', content: 'ready' },
      { id: 102, cursor: 'cursor-102', level: 'error', namespace: 'chatluna', content: 'failed' },
    ]);
    expect(result).toMatchObject({
      oldestCursor: 'cursor-101',
      newestCursor: 'cursor-102',
      hasOlder: true,
      hasNewer: false,
      retentionLimitBytes: 4 * 1024 ** 3,
    });
    expect(readProcessLines.mock.calls[0]?.[1]).toContain('--reverse');
  });
});
