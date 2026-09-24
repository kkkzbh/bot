import { describe, expect, it } from 'vitest';
import {
  generalFeatureSettingKeys,
  runtimeFeatureSettingKeys,
} from '../src/admin/contracts/index.js';

describe('admin settings ownership', () => {
  it('assigns general and runtime settings to distinct domain contracts', () => {
    expect(generalFeatureSettingKeys).toEqual([
      'QQBOT_ANTI_RECALL_ENABLED',
      'QQBOT_ANTI_RECALL_ALLOWED_GROUPS',
    ]);
    expect(runtimeFeatureSettingKeys).toEqual([
      'QQBOT_REALTIME_MESSAGE_ENABLED',
      'QQBOT_REALTIME_MESSAGE_TOKEN_BUDGET',
      'QQBOT_REPLY_INTERRUPT_ENABLED',
    ]);
  });
});
