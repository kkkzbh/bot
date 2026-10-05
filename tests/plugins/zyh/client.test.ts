import '../../support/koishi-runtime-fixture.js';
import { describe, expect, it } from 'vitest';
import { ZyhHttpClient } from '../../../src/plugins/zyh/client.js';
import { fixture } from './fixtures/protocol.js';

describe('志愿汇 protocol client', () => {
  it('parses login headers, profile hours, and read-only activity fixtures', async () => {
    const requests: Array<{ url: string; body: string; headers: Record<string, string> }> = [];
    const client = new ZyhHttpClient(async (request) => {
      requests.push(request);
      if (request.url.includes('userCenter/login')) {
        return { status: 200, headers: new Headers({ at: 'fixture-at', 'user-id': 'fixture-user-id', 'platform-id': '3' }), text: fixture('zyh-login-success.json') };
      }
      if (request.url.includes('volunteerinfo/getvolunteerbyId')) {
        return { status: 200, headers: new Headers(), text: fixture('zyh-profile-success.json') };
      }
      return { status: 200, headers: new Headers(), text: fixture('zyh-activity-success.json') };
    });
    const session = await client.login('fixture-id-card', 'fixture-password');
    expect(session).toEqual({ authorization: 'fixture-at', userId: 'fixture-user-id', platformId: '3' });
    const profile = await client.getProfile(session);
    expect(profile).toMatchObject({ hoursSystem: 12.5, hoursHistory: 3, hoursTotal: 15.5, points: 88 });
    const activities = await client.listActivities(session, profile, { page: 1, rows: 10 });
    expect(activities).toEqual([expect.objectContaining({ id: 'fixture-activity-id', title: '校园志愿服务', isFinished: true })]);
    expect(requests[1]?.headers.Authorization).toBe('fixture-at');
    expect(requests.every((request) => request.url.endsWith('.do'))).toBe(true);
  });

  it('uses the official location sign-in and sign-out H5 contracts', async () => {
    const requests: Array<{ url: string; body: string }> = [];
    let state: 'in' | 'out' = 'in';
    const client = new ZyhHttpClient(async (request) => {
      requests.push(request);
      const body = new URLSearchParams(request.body);
      if (body.get('api') === 'activity/isSignForApp') {
        return {
          status: 200,
          headers: new Headers(),
          text: JSON.stringify(state === 'in'
            ? { errCode: '0000', data: { status: 1 } }
            : { errCode: '0000', data: { status: 2, card_activityid: 'card-1', sign_time: '08:00' } }),
        };
      }
      if (body.get('api') === 'activity/detailRevampedForApp') {
        return {
          status: 200,
          headers: new Headers(),
          text: JSON.stringify({ errCode: '0000', data: {
            card_activityid: 'activity-1', title: '测试志愿活动', status: 2, isface: 0,
            position: [{ earth_lat: '38.8', earth_lng: '115.5', range: '100', address: '河北大学' }],
          } }),
        };
      }
      return { status: 200, headers: new Headers(), text: JSON.stringify({ errCode: '0000' }) };
    });
    const session = { authorization: 'at', userId: 'user-1', platformId: '3' };
    const signInState = await client.getSignState(session);
    const activity = await client.getSignActivity(session, signInState, '123456', { latitude: 38.8, longitude: 115.5 });
    await client.submitSign(session, 'sign_in', activity, '123456', { latitude: 38.8, longitude: 115.5 });
    state = 'out';
    const signOutState = await client.getSignState(session);
    await client.getSignActivity(session, signOutState, '', { latitude: 38.8, longitude: 115.5 });
    await client.submitSign(session, 'sign_out', activity, '123456', { latitude: 38.8, longitude: 115.5 });

    expect(requests.every((request) => request.url === 'https://appapi.zyh365.com/common/api-public?app_id=h5')).toBe(true);
    const bodies = requests.map((request) => new URLSearchParams(request.body));
    expect(bodies[1]?.get('activity_code')).toBe('123456');
    expect(bodies[4]?.get('card_activityid')).toBe('card-1');
    expect(bodies[2]?.get('api')).toBe('activity/signIn');
    expect(bodies[2]?.get('type')).toBe('1');
    expect(bodies[5]?.get('api')).toBe('activity/sign');
    expect(bodies[5]?.get('type')).toBe('2');
    expect(bodies[5]?.get('activityCode')).toBe('123456');
  });
});
