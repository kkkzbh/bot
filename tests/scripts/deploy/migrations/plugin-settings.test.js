import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import YAML from 'yaml';
import { migratePluginSettings } from '../../../../scripts/deploy/migrations/migrate-plugin-settings.mjs';

const source = [
  '# Operator notes',
  'plugins:',
  '  group:custom:',
  '    config:native-config: {}',
  '    "@qqbot/management-console:management-console": {}',
  '    "~@qqbot/reply:custom-voice":',
  '      outputMaxWords: ${{ +env.QQ_VOICE_OUTPUT_MAX_WORDS || 80 }}',
  '      outputMaxSeconds: 25',
  '      ttsApiKey: ${{ env.QQ_VOICE_TTS_API_KEY }}',
  '',
].join('\n');

function voice(text) {
  return YAML.parse(text).plugins['group:custom']['~@qqbot/reply:custom-voice'];
}

const directories = [];
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('plugin settings migration', () => {
  it('migrates switches, allowlists, schedules and language without evaluating expressions', () => {
    const config = {
      plugins: {
        'group:custom': {
          '~@qqbot/genshin:disabled': {
            autoSignEnabled: "${{ env.GENSHIN_AUTO_SIGN_ENABLED !== 'false' }}",
            allowedGroups: "${{ env.GENSHIN_ALLOWED_GROUPS || '' }}",
            autoSignCron: "${{ env.GENSHIN_AUTO_SIGN_CRON || '10 9 * * *' }}",
            bindPagePath: '/operator-route',
          },
          '@qqbot/reply:custom': { voiceOutputLanguage: '${{ env.QQ_VOICE_OUTPUT_LANGUAGE }}' },
          'chatluna-plugin-common:custom': { command: "${{ env.CHATLUNA_COMMON_COMMAND === 'true' }}" },
        },
      },
    };
    const env = {
      GENSHIN_AUTO_SIGN_ENABLED: 'false',
      GENSHIN_ALLOWED_GROUPS: '100,200',
      GENSHIN_AUTO_SIGN_CRON: '0 8 * * *',
      QQ_VOICE_OUTPUT_LANGUAGE: 'ja',
      CHATLUNA_COMMON_COMMAND: 'true',
    };
    const result = migratePluginSettings(YAML.stringify(config), env);
    expect(YAML.parse(result).plugins['group:custom']).toEqual({
      '~@qqbot/genshin:disabled': { autoSignEnabled: false, allowedGroups: '100,200', autoSignCron: '0 8 * * *', bindPagePath: '/operator-route' },
      '@qqbot/reply:custom': { voiceOutputLanguage: 'ja' },
      'chatluna-plugin-common:custom': { command: true },
    });
    expect(migratePluginSettings(result, {})).toBe(result);
    config.plugins['group:custom']['chatluna-plugin-common:custom'].command = '${{ globalThis.process.exit() || env.CHATLUNA_COMMON_COMMAND }}';
    expect(() => migratePluginSettings(YAML.stringify(config), env)).toThrow('unsupported expression');
  });

  it.each([null, {}, { realtimeMessageEnabled: false, replyInterruptEnabled: false }])('initializes policy switches only when absent (%j)', (policy) => {
    const source = YAML.stringify({ plugins: { '~@qqbot/feature-policy:custom': policy } });
    const result = migratePluginSettings(source, { QQBOT_REALTIME_MESSAGE_ENABLED: 'true', QQBOT_REPLY_INTERRUPT_ENABLED: 'true' });
    expect(YAML.parse(result).plugins['~@qqbot/feature-policy:custom']).toEqual(policy && Object.keys(policy).length
      ? policy : { realtimeMessageEnabled: true, replyInterruptEnabled: true });
    expect(migratePluginSettings(result, {})).toBe(result);
  });

  it('rejects invalid policy values before migration can be saved', () => {
    const source = YAML.stringify({ plugins: { '@qqbot/feature-policy:custom': {} } });
    expect(() => migratePluginSettings(source, { QQBOT_REPLY_INTERRUPT_ENABLED: 'maybe' })).toThrow('must be a boolean');
  });

  it('preserves operator values, disabled instances, comments and secret references', () => {
    const result = migratePluginSettings(source, { QQ_VOICE_OUTPUT_MAX_WORDS: '96', QQ_VOICE_TTS_API_KEY: 'secret' });
    expect(voice(result)).toEqual({ outputMaxWords: 96, outputMaxSeconds: 25, ttsApiKey: '${{ env.QQ_VOICE_TTS_API_KEY }}' });
    expect(result).toContain('# Operator notes');
    expect(migratePluginSettings(result, { QQ_VOICE_OUTPUT_MAX_WORDS: '120' })).toBe(result);
  });

  it.each([undefined, '', '0'])('retains the prior default for an unset binding (%s)', (value) => {
    expect(voice(migratePluginSettings(source, { QQ_VOICE_OUTPUT_MAX_WORDS: value })).outputMaxWords).toBe(80);
  });

  it.each(['invalid', '-1', '1.5', 'Infinity'])('rejects invalid numeric settings (%s)', (value) => {
    expect(() => migratePluginSettings(source, { QQ_VOICE_OUTPUT_MAX_WORDS: value })).toThrow('QQ_VOICE_OUTPUT_MAX_WORDS');
  });

  it('refuses to evaluate an operator-authored expression', () => {
    expect(() => migratePluginSettings(source.replace('|| 80', '* 2'), {})).toThrow('unsupported expression');
  });

  it.each(['96', ''])('uses deployment environment layering and writes numbers (%s)', (override) => {
    const dir = mkdtempSync(join(tmpdir(), 'qqbot-plugin-settings-'));
    directories.push(dir);
    const previous = join(dir, 'previous.yml');
    const next = join(dir, 'next.yml');
    const base = join(dir, 'base.env');
    const runtime = join(dir, 'runtime.env');
    writeFileSync(previous, source);
    writeFileSync(next, 'plugins: {}\n');
    writeFileSync(base, 'QQ_VOICE_OUTPUT_MAX_WORDS=90\n');
    writeFileSync(runtime, `QQ_VOICE_OUTPUT_MAX_WORDS=${override}\n`);
    const result = spawnSync(process.execPath, [resolve('scripts/deploy/migrations/prepare-console-config.mjs'), previous, next, base, runtime], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(voice(readFileSync(next, 'utf8')).outputMaxWords).toBe(override ? 96 : 90);
    expect(readFileSync(previous, 'utf8')).toBe(source);
  });
});
