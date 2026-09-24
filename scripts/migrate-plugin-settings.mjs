import YAML from 'yaml';

// Deployment-only conversion of the numeric environment bindings used by earlier releases.
const bindings = [
  ['@qqbot/reply', 'inputMaxSeconds', 'QQ_VOICE_INPUT_MAX_SECONDS', 60],
  ['@qqbot/reply', 'outputMaxWords', 'QQ_VOICE_OUTPUT_MAX_WORDS', 80],
  ['@qqbot/reply', 'outputMaxSeconds', 'QQ_VOICE_OUTPUT_MAX_SECONDS', 45],
  ['@qqbot/reply', 'transcribeTimeoutMs', 'QQ_VOICE_TRANSCRIBE_TIMEOUT_MS', 45000],
  ['@qqbot/reply', 'synthTimeoutMs', 'QQ_VOICE_SYNTH_TIMEOUT_MS', 300000],
  ['@qqbot/reply', 'replyInterruptCollectWindowMs', 'QQBOT_REPLY_COLLECT_WINDOW_MS', 400],
  ['@qqbot/reply', 'replyInterruptMaxPendingInputs', 'QQBOT_REPLY_MAX_PENDING_INPUTS', 8],
  ['@qqbot/realtime-message', 'tokenBudget', 'QQBOT_REALTIME_MESSAGE_TOKEN_BUDGET', 6000],
  ['@qqbot/campus-auth-core', 'bindTokenTtlMs', 'CAMPUS_AUTH_BIND_TOKEN_TTL_MS', 600000],
  ['@qqbot/campus-auth-core', 'actionTokenTtlMs', 'CAMPUS_AUTH_ACTION_TOKEN_TTL_MS', 300000],
  ['@qqbot/campus-auth-core', 'maxBindingAttempts', 'CAMPUS_AUTH_MAX_BINDING_ATTEMPTS', 5],
  ['@qqbot/hbu-jw', 'bindTokenTtlMs', 'HBU_JW_BIND_TOKEN_TTL_MS', 600000],
  ['@qqbot/hbu-jw', 'casSessionTtlMs', 'HBU_JW_CAS_SESSION_TTL_MS', 259200000],
  ['@qqbot/hbu-jw', 'keepAliveIntervalMs', 'HBU_JW_KEEP_ALIVE_INTERVAL_MS', 180000],
  ['@qqbot/hbu-jw', 'keepAliveRecentUseWindowMs', 'HBU_JW_KEEP_ALIVE_RECENT_USE_WINDOW_MS', 86400000],
  ['@qqbot/chaoxing', 'bindTokenTtlMs', 'CHAOXING_BIND_TOKEN_TTL_MS', 600000],
  ['@qqbot/chaoxing', 'signActionTokenTtlMs', 'CHAOXING_SIGN_ACTION_TOKEN_TTL_MS', 600000],
  ['@qqbot/chaoxing', 'sessionValidationTtlMs', 'CHAOXING_SESSION_VALIDATION_TTL_MS', 600000],
  ['@qqbot/chaoxing', 'requestIntervalMs', 'CHAOXING_REQUEST_INTERVAL_MS', 1200],
  ['@qqbot/chaoxing', 'workerPollIntervalMs', 'CHAOXING_WORKER_POLL_INTERVAL_MS', 5000],
  ['@qqbot/chaoxing', 'signWatchIntervalMs', 'CHAOXING_SIGN_WATCH_INTERVAL_MS', 15000],
  ['@qqbot/chaoxing', 'deadlineSyncIntervalMs', 'CHAOXING_DEADLINE_SYNC_INTERVAL_MS', 900000],
  ['@qqbot/chaoxing', 'deadlineReminderLeadMs', 'CHAOXING_DEADLINE_REMINDER_LEAD_MS', 86400000],
  ['@qqbot/chaoxing', 'studyPlaybackRate', 'CHAOXING_STUDY_PLAYBACK_RATE', 1],
  ['@qqbot/chaoxing', 'maximumVideoReportIntervalMs', 'CHAOXING_VIDEO_REPORT_INTERVAL_MS', 60000],
  ['@qqbot/chaoxing', 'answerProviderTimeoutMs', 'CHAOXING_ANSWER_PROVIDER_TIMEOUT_MS', 15000],
  ['@qqbot/genshin', 'bindTokenTtlMs', 'GENSHIN_BIND_TOKEN_TTL_MS', 600000],
  ['@qqbot/oj-tools', 'cacheTtlMs', 'QQBOT_OJ_TOOLS_CACHE_TTL_MS', 300000],
  ['@qqbot/oj-tools', 'requestIntervalMs', 'QQBOT_OJ_TOOLS_REQUEST_INTERVAL_MS', 2100],
  ['@qqbot/oj-tools', 'ratingChartWidth', 'QQBOT_OJ_TOOLS_RATING_CHART_WIDTH', 1789],
  ['@qqbot/oj-tools', 'ratingChartHeight', 'QQBOT_OJ_TOOLS_RATING_CHART_HEIGHT', 838],
  ['chatluna-storage-service', 'tempCacheTime', 'CHATLUNA_STORAGE_TEMP_CACHE_HOURS', 720],
  ['chatluna-storage-service', 'maxStorageSize', 'CHATLUNA_STORAGE_MAX_MB', 2048],
  ['chatluna-storage-service', 'maxStorageCount', 'CHATLUNA_STORAGE_MAX_FILES', 2000],
  ['@qqbot/web-run', 'topK', 'CHATLUNA_SEARCH_SERVICE_TOPK', 5],
  ['@qqbot/web-run', 'perDomainLimit', 'CHATLUNA_SEARCH_SERVICE_PER_DOMAIN_LIMIT', 2],
  ['@qqbot/attachment', 'maxInjectCount', 'QQBOT_ATTACHMENT_MAX_INJECT_COUNT', 5],
  ['@qqbot/attachment', 'maxTextCharsPerFile', 'QQBOT_ATTACHMENT_MAX_TEXT_CHARS_PER_FILE', 24000],
  ['@qqbot/attachment', 'recentCatalogSize', 'QQBOT_ATTACHMENT_RECENT_CATALOG_SIZE', 12],
  ['@qqbot/attachment', 'projectionTextChars', 'QQBOT_ATTACHMENT_PROJECTION_TEXT_CHARS', 1200],
  ['@qqbot/attachment', 'replayTextChars', 'QQBOT_ATTACHMENT_REPLAY_TEXT_CHARS', 4000],
  ['@qqbot/attachment', 'replayMaxRefs', 'QQBOT_ATTACHMENT_REPLAY_MAX_REFS', 5],
  ['@qqbot/attachment', 'voiceTranscribeTimeoutMs', 'QQ_VOICE_TRANSCRIBE_TIMEOUT_MS', 45000],
];

export function migratePluginSettings(source, env) {
  const document = YAML.parseDocument(source);
  if (document.errors.length) throw new Error('Cannot migrate invalid Koishi YAML.');
  let changed = false;
  function visit(group) {
    if (!YAML.isMap(group)) return;
    for (const pair of group.items) {
      const key = String(pair.key.value).replace(/^~/, '');
      if (key.startsWith('group:')) {
        visit(pair.value);
        continue;
      }
      if (key.startsWith('$') || !YAML.isMap(pair.value)) continue;
      const plugin = key.split(':')[0];
      for (const [owner, field, variable, defaultValue] of bindings) {
        if (owner !== plugin) continue;
        const value = pair.value.get(field);
        if (typeof value !== 'string' || !value.includes(variable)) continue;
        const expected = '${{ +env.' + variable + ' || ' + defaultValue + ' }}';
        if (value.replace(/\s+/g, ' ').trim() !== expected) {
          throw new Error(`Cannot migrate ${plugin}.${field}: unsupported expression for ${variable}.`);
        }
        const raw = env[variable];
        const parsed = raw == null || raw.trim() === '' ? defaultValue : Number(raw);
        // The previous expression used ||, so zero selected the documented default.
        const resolved = parsed === 0 ? defaultValue : parsed;
        if (!Number.isFinite(resolved) || resolved <= 0
          || (field !== 'studyPlaybackRate' && !Number.isInteger(resolved))) {
          throw new Error(`Cannot migrate ${plugin}.${field}: ${variable} must be a positive ${field === 'studyPlaybackRate' ? 'number' : 'integer'}.`);
        }
        pair.value.set(field, resolved);
        changed = true;
      }
    }
  }
  visit(document.get('plugins', true));
  return changed ? document.toString({ lineWidth: 0 }) : source;
}
