import './genshin-fixture.js';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  GenshinDeviceProfileStore
} from '../src/plugins/genshin/device-profile.js';
import { createTempDir } from './genshin-fixture.js';

describe('genshin device profile', () => {
  it('persists the device identity and fingerprint with owner-only permissions', async () => {
    const dir = createTempDir();
    const path = join(dir, 'device-profile.json');
    const first = new GenshinDeviceProfileStore(path);
    first.saveDeviceFp('persisted-device-fp');
    const second = new GenshinDeviceProfileStore(path);

    expect(second.profile).toEqual(first.profile);
    expect(second.profile.deviceFp).toBe('persisted-device-fp');
    const { mode } = await stat(path);
    expect(mode & 0o077).toBe(0);
  });
});
