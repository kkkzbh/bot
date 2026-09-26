import './hbu-jw-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import {
  toUserMessage
} from '../src/plugins/hbu-jw/index.js';
import {
  HbuJwHttpClient,
  HbuJwLoginError,
  HbuJwQueryError
} from '../src/plugins/hbu-jw/jw-client.js';
import { allPassingScoresPayload, cookieJar, examPlanEvent, scoreRow, thisSemesterSchedulePayload, thisTermScoreRow, thisTermScoresPayload } from './hbu-jw-fixture.js';

describe('hbu-jw http client', () => {
  it('keeps structured query, login, and unexpected error details user-visible', () => {
    expect(toUserMessage(new HbuJwQueryError('分项成绩查询接口返回了非 JSON 内容。')))
      .toBe('分项成绩查询接口返回了非 JSON 内容。');
    expect(toUserMessage(new HbuJwLoginError('共享会话当前不可用（broker HTTP 503）。', {
      code: 'webvpn_unavailable',
      diagnostic: 'broker status=503 code=webvpn_unavailable',
      category: 'upstream',
    }))).toBe('共享会话当前不可用（broker HTTP 503）。（错误码：webvpn_unavailable）');
    expect(toUserMessage(new TypeError('成绩图片节点不存在。')))
      .toBe('教务功能执行失败（TypeError）：成绩图片节点不存在。');
  });

  it('requires broker transport for account-scoped CAS login', async () => {
    const client = new HbuJwHttpClient();

    await expect(client.beginLogin('20231202051', 'secret')).rejects.toMatchObject({
      code: 'cas_broker_missing',
      category: 'protocol',
    });
  });

  it('preserves a query failure when transaction cleanup also fails', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => { });
    const client = new HbuJwHttpClient({
      webVpnBroker: {
        url: 'http://127.0.0.1:8789', token: Buffer.alloc(32, 7),
        fetchImpl: vi.fn(async (url: string | URL | Request) => {
          const pathname = new URL(String(url)).pathname;
          if (pathname === '/v1/academic/transactions') return Response.json({ ok: true, transactionId: 'transaction' });
          return Response.json({ code: pathname.endsWith('/finish') ? 'academic_identity_unavailable' : 'academic_identity_mismatch', message: 'identity check failed' }, { status: 503 });
        }),
      }
    });
    const jar = client.prepareSession({ version: 4, transport: 'broker', origin: 'https://zhjw.hbu.cn', studentId: '20231202051', cookies: [] }, '20231202051', {
      version: 1, cookies: [{ name: 'CASTGC', value: 'TGT-test' }],
    });
    await expect(client.validate(jar)).rejects.toMatchObject({ code: 'academic_identity_mismatch' });
    expect(warning).toHaveBeenCalledWith('[hbu-jw] transaction finish failed code=academic_identity_unavailable');
    warning.mockRestore();
  });

  it('preserves broker failure stage, upstream status, and retryability', async () => {
    const client = new HbuJwHttpClient({
      webVpnBroker: {
        url: 'http://127.0.0.1:8789', token: Buffer.alloc(32, 7),
        fetchImpl: vi.fn(async (url: string | URL | Request) => {
          const pathname = new URL(String(url)).pathname;
          if (pathname === '/v1/academic/transactions') return Response.json({ ok: true, transactionId: 'transaction' });
          if (pathname.endsWith('/finish')) return Response.json({ ok: true });
          return Response.json({
            ok: false,
            code: 'academic_upstream_unavailable',
            message: '学校 WebVPN 访问教务身份页失败（HTTP 502），请稍后重试',
            stage: 'academic_identity',
            upstreamStatus: 502,
            retryable: true,
          }, { status: 503 });
        }),
      }
    });
    const jar = client.prepareSession({
      version: 4, transport: 'broker', origin: 'https://zhjw.hbu.cn', studentId: '20231202051', cookies: [],
    }, '20231202051', { version: 1, cookies: [{ name: 'CASTGC', value: 'TGT-test' }] });

    await expect(client.validate(jar)).rejects.toMatchObject({
      code: 'academic_upstream_unavailable',
      category: 'upstream',
      retryable: true,
      diagnostic: expect.stringContaining('stage=academic_identity upstream_status=502'),
    });
  });

  it('retries one transient academic resource response inside the same transaction', async () => {
    let resourceCalls = 0;
    const identityHtml = '<div class="profile-info-name">学号</div><div class="profile-info-value">20231202051</div>';
    const client = new HbuJwHttpClient({
      webVpnBroker: {
        url: 'http://127.0.0.1:8789', token: Buffer.alloc(32, 7),
        fetchImpl: vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
          const pathname = new URL(String(url)).pathname;
          if (pathname === '/v1/academic/transactions') return Response.json({ ok: true, transactionId: 'transaction' });
          if (pathname.endsWith('/finish')) return Response.json({ ok: true });
          resourceCalls += 1;
          const status = resourceCalls === 1 ? 502 : 200;
          const targetPath = new URL(JSON.parse(String(init?.body)).targetUrl).pathname;
          const body = targetPath === '/index'
            ? '本学期课程表'
            : identityHtml;
          return Response.json({
            ok: true,
            status,
            headers: { 'content-type': 'text/html; charset=UTF-8' },
            setCookies: [],
            bodyBase64: Buffer.from(status === 200 ? body : '').toString('base64'),
          });
        }),
      }
    });
    const jar = client.prepareSession({
      version: 4, transport: 'broker', origin: 'https://zhjw.hbu.cn', studentId: '20231202051', cookies: [],
    }, '20231202051', { version: 1, cookies: [{ name: 'CASTGC', value: 'TGT-test' }] });

    await expect(client.validate(jar)).resolves.toBe(true);
    expect(resourceCalls).toBe(3);
  });

  it('reports the failed WebVPN recovery stage without exposing broker internals', async () => {
    const client = new HbuJwHttpClient({
      fetchImpl: vi.fn(async (url: string | URL | Request) => new Response(
        new URL(String(url)).pathname === '/lyuapServer/kaptcha'
          ? JSON.stringify({ uid: 'captcha', content: 'data:image/png;base64,AA==' })
          : JSON.stringify({ ticket: 'ST-webvpn-ticket' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as never,
      webVpnBroker: {
        url: 'http://127.0.0.1:8789',
        token: Buffer.alloc(32, 7),
        fetchImpl: vi.fn(async (url: string | URL | Request) => String(url).endsWith('/v1/captcha/solve')
          ? Response.json({ ok: true, result: { answer: 1 } })
          : new Response(JSON.stringify({
            ok: false,
            code: 'webvpn_session_expired',
            message: 'HBU WebVPN resource session remained expired after forced login',
          }), {
            status: 503,
            headers: { 'content-type': 'application/json' },
          })),
      },
    });

    await expect(client.login('20231202051', 'secret')).rejects.toMatchObject({
      code: 'webvpn_session_expired',
      message: '学校 WebVPN 的资源会话已失效，自动重新登录后仍未恢复。请稍后重试；如果持续出现，请先完成 WebVPN 验证。',
      diagnostic: 'broker status=503 code=webvpn_session_expired message=HBU WebVPN resource session remained expired after forced login',
    });
  });

  it('reports an unexpected academic redirect without presenting it as session expiry', async () => {
    const client = new HbuJwHttpClient({
      fetchImpl: vi.fn(async (url: string | URL | Request) => new Response(
        new URL(String(url)).pathname === '/lyuapServer/kaptcha'
          ? JSON.stringify({ uid: 'captcha', content: 'data:image/png;base64,AA==' })
          : JSON.stringify({ ticket: 'ST-webvpn-ticket' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as never,
      webVpnBroker: {
        url: 'http://127.0.0.1:8789',
        token: Buffer.alloc(32, 7),
        fetchImpl: vi.fn(async (url: string | URL | Request) => String(url).endsWith('/v1/captcha/solve')
          ? Response.json({ ok: true, result: { answer: 1 } })
          : new Response(JSON.stringify({
            ok: false,
            code: 'unexpected_resource_redirect',
            message: 'HBU WebVPN returned an unexpected resource redirect',
          }), {
            status: 502,
            headers: { 'content-type': 'application/json' },
          })),
      },
    });

    await expect(client.login('20231202051', 'secret')).rejects.toMatchObject({
      code: 'unexpected_resource_redirect',
      message: '教务系统返回了异常跳转，本次查询无法继续，请稍后重试。',
      diagnostic: 'broker status=502 code=unexpected_resource_redirect message=HBU WebVPN returned an unexpected resource redirect',
    });
  });

  it('uses the CAS account response to send and validate SMS without collecting a phone number', async () => {
    const token = Buffer.alloc(32, 11);
    const requests: Array<{
      endpoint: string;
      path?: string;
      body?: string;
      cookies?: unknown;
      headers?: Record<string, string>;
    }> = [];
    let ticketRequests = 0;
    const casRespond = (status: number, value: string, setCookies: string[] = []) => new Response(value, {
      status,
      headers: {
        'content-type': 'application/json; charset=UTF-8',
        ...(setCookies.length > 0 ? { 'set-cookie': setCookies.join(', ') } : {}),
      },
    });
    const casFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = new URL(String(url));
      const body = typeof init?.body === 'string'
        ? init.body
        : init?.body instanceof URLSearchParams ? init.body.toString() : '';
      requests.push({ endpoint: 'cas', path: target.pathname, body, cookies: new Headers(init?.headers).get('cookie') });
      if (target.pathname === '/lyuapServer/kaptcha') {
        return casRespond(200, JSON.stringify({ uid: 'captcha-uid', content: 'data:image/png;base64,AA==' }), ['CASSESSION=cas-one; Path=/']);
      }
      if (target.pathname === '/lyuapServer/v1/tickets') {
        ticketRequests += 1;
        const form = new URLSearchParams(body);
        expect(form.get('username')).toBe('20231202052');
        expect(form.get('password')).toBe(
          'b2f1de6daf4adc8f186d84319cee30a1e34959ea911931e472af646f8dbf9c8b719040fde549ec52d9ef6e2f15b4a47f'
          + 'ea96c6a2a39516ed298bb525cd3bab9ac6393900ca912fae26185ecd462a69093b46c265a119db2bd3b9b77eb06d62f800'
          + 'fb05af78b37fc4a8a45da5c98de89b2c22b898c804219ead1cb0e15060bc90',
        );
        expect(form.get('loginType')).toBe('');
        expect(form.get('otpcode')).toBe('');
        expect(form.get('service')).toBe('https://zhjw.hbu.cn/login');
        if (ticketRequests === 1) {
          expect([...form.keys()].sort()).toEqual([
            'code',
            'id',
            'loginType',
            'otpcode',
            'password',
            'service',
            'username',
          ]);
          expect(form.get('id')).toBe('captcha-uid');
          expect(form.has('uid')).toBe(false);
          expect(form.get('code')).toBe('14');
          return casRespond(200, JSON.stringify({
            meta: { success: true },
            data: {
              code: 'TWOVERIFY',
              uid: 'two-verify-uid',
              data: JSON.stringify({ phone: '13900139000', twoVerifyType: 'REMOTE_LOGIN', isCommonIP: false }),
            },
          }));
        }
        expect(form.has('id')).toBe(false);
        expect(form.has('uid')).toBe(false);
        expect(form.has('code')).toBe(false);
        expect([...form.keys()].sort()).toEqual([
          'loginType',
          'otpcode',
          'password',
          'service',
          'username',
        ]);
        return casRespond(201, JSON.stringify({ ticket: 'ST-webvpn-ticket', tgt: 'TGT-persisted' }));
      }
      if (target.pathname === '/lyuapServer/login/mobile/generateCode') {
        expect(JSON.parse(body)).toEqual({
          mobile: '13900139000',
          username: '20231202052',
          module: '0',
        });
        return casRespond(200, JSON.stringify({ meta: { success: true }, data: true }));
      }
      if (target.pathname === '/lyuapServer/login/twoVertify') {
        const requestHeaders = new Headers(init?.headers);
        expect(requestHeaders.get('accept')).toBe('application/json, text/plain, */*');
        expect(requestHeaders.get('content-type')).toBe('application/json;charset=UTF-8');
        expect(requestHeaders.get('loginToken')).toBe('loginToken');
        expect(requestHeaders.get('loginUserToken')).toMatch(/^[0-9a-f]+$/);
        expect(requestHeaders.get('x-requested-with')).toBe('XMLHttpRequest');
        expect(JSON.parse(body)).toEqual({
          userName: '20231202052',
          credential: '123456',
          principal: '13900139000',
          type: '0',
          service: 'https://zhjw.hbu.cn/login',
          twoVerifyType: 'REMOTE_LOGIN',
          loginType: '',
          isCommonIP: '',
        });
        return casRespond(200, JSON.stringify({ meta: { success: true }, data: { flag: true } }));
      }
      throw new Error(`unexpected CAS request ${target.pathname}`);
    });
    const brokerFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/v1/captcha/solve')) {
        const payload = JSON.parse(String(init?.body));
        expect(payload.content).toBe('data:image/png;base64,AA==');
        return Response.json({ ok: true, result: { answer: 14 } });
      }
      if (String(url).endsWith('/v1/academic/transactions')) {
        const payload = JSON.parse(String(init?.body));
        expect(payload.studentId).toBe('20231202052');
        expect(payload.casCookies).toContainEqual({ name: 'CASTGC', value: 'TGT-persisted' });
        return Response.json({ ok: true, transactionId: 'test-transaction' });
      }
      if (String(url).endsWith('/v1/academic/transactions/finish')) {
        return Response.json({ ok: true });
      }
      const request = JSON.parse(String(init?.body)) as {
        targetUrl: string;
        method: string;
        headers: Record<string, string>;
        bodyBase64?: string;
        cookies: Array<{ name: string; value: string }>;
      };
      const target = new URL(request.targetUrl);
      const body = Buffer.from(request.bodyBase64 ?? '', 'base64').toString();
      requests.push({
        endpoint: 'broker',
        path: target.pathname,
        body,
        cookies: request.cookies,
        headers: request.headers,
      });
      const respond = (
        status: number,
        value: string,
        setCookies: string[] = [],
        headers: Record<string, string> = {},
      ) => Response.json({
        ok: true,
        status,
        headers: { 'content-type': 'text/html; charset=UTF-8', ...headers },
        setCookies,
        bodyBase64: Buffer.from(value).toString('base64'),
      });

      if (target.pathname === '/student/rollManagement/rollInfo/index') {
        return respond(200, '<div class="profile-info-name">学号</div><div class="profile-info-value">20231202052</div>');
      }
      return respond(404, 'missing');
    });
    const client = new HbuJwHttpClient({
      fetchImpl: casFetch as never,
      webVpnBroker: { url: 'http://127.0.0.1:8789', token, fetchImpl: brokerFetch as never },
    });

    const started = await client.beginLogin(' 2023 1202052 ', ' secret-password\t');
    expect(started).toMatchObject({ kind: 'awaiting_sms', maskedPhone: '139****9000' });
    if (started.kind !== 'awaiting_sms') throw new Error('expected CAS SMS challenge');
    expect(started.challenge.username).toBe('20231202052');
    const completed = await client.completeSmsLogin(started.challenge, '\tsecret-password ', '123456');

    expect(completed).toMatchObject({
      kind: 'authenticated',
      cookieJar: {
        transport: 'broker',
        cookies: [],
      },
      casSession: {
        cookies: expect.arrayContaining([
          { name: 'CASTGC', value: 'TGT-persisted' },
          { name: 'session', value: '1' },
        ]),
      },
    });
    expect(requests.find((request) => request.path?.endsWith('/generateCode'))?.cookies)
      .toContain('CASSESSION=cas-one');
  });

  it('matches the CAS legacy RSA wire format for Unicode passwords', async () => {
    const token = Buffer.alloc(32, 12);
    let encryptedPassword = '';
    const casFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = new URL(String(url));
      const body = typeof init?.body === 'string'
        ? init.body
        : init?.body instanceof URLSearchParams ? init.body.toString() : '';
      if (target.pathname === '/lyuapServer/kaptcha') {
        return new Response(JSON.stringify({ uid: 'captcha-unicode', content: 'data:image/png;base64,AA==' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (target.pathname === '/lyuapServer/v1/tickets') {
        const form = new URLSearchParams(body);
        encryptedPassword = form.get('password') ?? '';
        return new Response(JSON.stringify({ meta: { success: true }, data: { code: 'CODEFALSE' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`unexpected CAS request ${target.pathname}`);
    });
    const brokerFetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith('/v1/captcha/solve')) {
        return Response.json({ ok: true, result: { answer: 7 } });
      }
      throw new Error('unexpected broker request');
    });
    const client = new HbuJwHttpClient({
      fetchImpl: casFetch as never,
      webVpnBroker: { url: 'http://127.0.0.1:8789', token, fetchImpl: brokerFetch as never },
    });

    await expect(client.beginLogin('20231202052', ' 密码\t')).rejects.toMatchObject({ code: 'cas_codefalse' });
    expect(encryptedPassword).toBe(
      'b547362bdc320a9f42cd960f6a8dd4b1b32a1c1cdf77b682e15c2008580dc076cbecc2bb29187ff8eb74f31ef80894aa'
      + 'afa2521ef95c8a27dac57c0799fb58de649e1df5eef5e98c0aeb6fa4a4ec5e853ce2cbae6231ebaa44568d8933a0df51'
      + 'e777b538b013149082288ba7c00f478ccca828306f9196fc2590518d6b7ff0a2',
    );
  });

  it('loads all passing scores from the dynamic callback endpoint', async () => {
    const rows = [scoreRow({ id: { courseNumber: '2023D00003' }, courseName: '程序设计' })];
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === 'https://zhjw.hbu.cn/student/integratedQuery/scoreQuery/allPassingScores/index') {
        return new Response('<script>const url = "/student/integratedQuery/scoreQuery/token/allPassingScores/callback";</script>', { status: 200 });
      }
      if (url === 'https://zhjw.hbu.cn/student/integratedQuery/scoreQuery/token/allPassingScores/callback') {
        return new Response(JSON.stringify(allPassingScoresPayload(rows)), { status: 200 });
      }
      return new Response('', { status: 500 });
    });
    const client = new HbuJwHttpClient({ fetchImpl: fetchImpl as never });

    await expect(client.getAllPassingScores(cookieJar())).resolves.toEqual(rows);
    expect(fetchImpl.mock.calls.map((call) => call[0])).toEqual([
      'https://zhjw.hbu.cn/student/integratedQuery/scoreQuery/allPassingScores/index',
      'https://zhjw.hbu.cn/student/integratedQuery/scoreQuery/token/allPassingScores/callback',
    ]);
  });

  it('rejects ambiguous score callback pages and malformed payloads', async () => {
    const ambiguousFetch = vi.fn(async () => new Response([
      '"/student/integratedQuery/scoreQuery/a/allPassingScores/callback"',
      '"/student/integratedQuery/scoreQuery/b/allPassingScores/callback"',
    ].join('\n'), { status: 200 }));
    const ambiguousClient = new HbuJwHttpClient({ fetchImpl: ambiguousFetch as never });
    await expect(ambiguousClient.getAllPassingScores(cookieJar(null))).rejects.toThrow('没有唯一的回调地址');

    const malformedFetch = vi.fn(async (url: string) => {
      if (url.endsWith('/allPassingScores/index')) {
        return new Response('"/student/integratedQuery/scoreQuery/a/allPassingScores/callback"', { status: 200 });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });
    const malformedClient = new HbuJwHttpClient({ fetchImpl: malformedFetch as never });
    await expect(malformedClient.getAllPassingScores(cookieJar(null))).rejects.toThrow('结构异常');
  });

  it('loads this term scores from the dynamic data endpoint', async () => {
    const rows = [thisTermScoreRow({ id: { courseNumber: '2023S01003', executiveEducationPlanNumber: '2025-2026-2-2' } })];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === 'https://zhjw.hbu.cn/student/integratedQuery/scoreQuery/thisTermScores/index') {
        return new Response('<script>var url = "/student/integratedQuery/scoreQuery/token/thisTermScores/data";</script>', { status: 200 });
      }
      if (url === 'https://zhjw.hbu.cn/student/integratedQuery/scoreQuery/token/thisTermScores/data') {
        expect(init?.method ?? 'GET').toBe('GET');
        return new Response(JSON.stringify(thisTermScoresPayload(rows)), {
          status: 200,
          headers: { 'content-type': 'application/json;charset=UTF-8' },
        });
      }
      return new Response('', { status: 500 });
    });
    const client = new HbuJwHttpClient({ fetchImpl: fetchImpl as never });

    await expect(client.getThisTermScores(cookieJar())).resolves.toEqual(rows);
    expect(fetchImpl.mock.calls.map((call) => call[0])).toEqual([
      'https://zhjw.hbu.cn/student/integratedQuery/scoreQuery/thisTermScores/index',
      'https://zhjw.hbu.cn/student/integratedQuery/scoreQuery/token/thisTermScores/data',
    ]);
  });

  it('reports the exact HTTP status when the term score endpoint is rate limited', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/thisTermScores/index')) {
        return new Response('"/student/integratedQuery/scoreQuery/token/thisTermScores/data"', { status: 200 });
      }
      return new Response('Too Many Requests', { status: 429 });
    });
    const client = new HbuJwHttpClient({ fetchImpl: fetchImpl as never });

    await expect(client.getThisTermScores(cookieJar()))
      .rejects.toThrow('本学期成绩接口访问失败（HTTP 429）。');
  });

  it('rejects ambiguous term score data pages and malformed term score payloads', async () => {
    const ambiguousFetch = vi.fn(async () => new Response([
      '"/student/integratedQuery/scoreQuery/a/thisTermScores/data"',
      '"/student/integratedQuery/scoreQuery/b/thisTermScores/data"',
    ].join('\n'), { status: 200 }));
    const ambiguousClient = new HbuJwHttpClient({ fetchImpl: ambiguousFetch as never });
    await expect(ambiguousClient.getThisTermScores(cookieJar(null))).rejects.toThrow('没有唯一的数据地址');

    const malformedFetch = vi.fn(async (url: string) => {
      if (url.endsWith('/thisTermScores/index')) {
        return new Response('"/student/integratedQuery/scoreQuery/a/thisTermScores/data"', { status: 200 });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });
    const malformedClient = new HbuJwHttpClient({ fetchImpl: malformedFetch as never });
    await expect(malformedClient.getThisTermScores(cookieJar(null))).rejects.toThrow('结构异常');
  });

  it('loads subitem score terms and details from the fixed look endpoint', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === 'https://zhjw.hbu.cn/student/integratedQuery/scoreQuery/subitemScore/index') {
        return new Response(`
          <select id="zxjxjhh">
            <option value="2026-2027-1-2">2026-2027学年秋(三学期)</option>
            <option value="2025-2026-2-2" selected>2025-2026学年春(三学期)</option>
          </select>
          <script>url: "/student/integratedQuery/scoreQuery/subitemScore/look"</script>
        `, { status: 200 });
      }
      if (url === 'https://zhjw.hbu.cn/student/integratedQuery/scoreQuery/subitemScore/look') {
        expect(init?.method).toBe('POST');
        expect(String(init?.body ?? '')).toBe('zxjxjhh=2025-2026-2-2&kch=2023S01105&kxh=02&kssj=20260620&kcsxdm=003');
        return new Response(JSON.stringify({
          msg: '',
          scoreDetailList: [
            { id: { studentNumber: '20221202009', scoreTypeCode: '001' }, pscj: 68, qmcj: 0, zcj: 27.2, remark: '2026-04-28' },
          ],
        }), { status: 200, headers: { 'content-type': 'application/json;charset=UTF-8' } });
      }
      return new Response('', { status: 500 });
    });
    const client = new HbuJwHttpClient({ fetchImpl: fetchImpl as never });

    await expect(client.getSubitemScoreTerms(cookieJar())).resolves.toEqual([
      { code: '2026-2027-1-2', label: '2026-2027学年秋(三学期)', selected: false },
      { code: '2025-2026-2-2', label: '2025-2026学年春(三学期)', selected: true },
    ]);
    await expect(client.getSubitemScoreDetails(
      cookieJar(),
      { zxjxjhh: '2025-2026-2-2', kch: '2023S01105', kxh: '02', kssj: '20260620', kcsxdm: '003' },
    )).resolves.toMatchObject({
      rows: [
        { id: { studentNumber: '20221202009', scoreTypeCode: '001' }, zcj: 27.2 },
      ],
    });
  });

  it('rejects ambiguous subitem score look pages and malformed look payloads', async () => {
    const params = { zxjxjhh: '2025-2026-2-2', kch: '2023S01004', kxh: '01', kssj: '20260620', kcsxdm: '001' };
    const ambiguousFetch = vi.fn(async () => new Response([
      '"/student/integratedQuery/scoreQuery/subitemScore/a/look"',
      '"/student/integratedQuery/scoreQuery/subitemScore/b/look"',
    ].join('\n'), { status: 200 }));
    const ambiguousClient = new HbuJwHttpClient({ fetchImpl: ambiguousFetch as never });
    await expect(ambiguousClient.getSubitemScoreDetails(cookieJar(null), params)).rejects.toThrow('没有唯一的查看地址');

    const malformedFetch = vi.fn(async (url: string) => {
      if (url.endsWith('/subitemScore/index')) {
        return new Response('"/student/integratedQuery/scoreQuery/subitemScore/a/look"', { status: 200 });
      }
      return new Response('not-json', { status: 200 });
    });
    const malformedClient = new HbuJwHttpClient({ fetchImpl: malformedFetch as never });
    await expect(malformedClient.getSubitemScoreDetails(cookieJar(null), params)).rejects.toThrow('非 JSON');
  });

  it('loads exam schedule from the fullcalendar detail endpoint', async () => {
    const rows = [
      examPlanEvent({
        title: '软件工程\n09:30-11:00\n七一路校区\n七一路校区A5座\n101\n',
        start: '2026-06-29',
      }),
    ];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === 'https://zhjw.hbu.cn/student/examinationManagement/examPlan/index') {
        return new Response('<script>events: "/student/examinationManagement/examPlan/detail"</script>', { status: 200 });
      }
      if (url === 'https://zhjw.hbu.cn/student/examinationManagement/examPlan/detail') {
        expect(init?.method ?? 'GET').toBe('GET');
        return new Response(JSON.stringify(rows), {
          status: 200,
          headers: { 'content-type': 'application/json;charset=UTF-8' },
        });
      }
      return new Response('', { status: 500 });
    });
    const client = new HbuJwHttpClient({ fetchImpl: fetchImpl as never });

    await expect(client.getExamSchedule(cookieJar())).resolves.toEqual(rows);
    expect(fetchImpl.mock.calls.map((call) => call[0])).toEqual([
      'https://zhjw.hbu.cn/student/examinationManagement/examPlan/index',
      'https://zhjw.hbu.cn/student/examinationManagement/examPlan/detail',
    ]);
  });

  it('rejects ambiguous exam schedule pages and malformed exam payloads', async () => {
    const ambiguousFetch = vi.fn(async () => new Response([
      '"/student/examinationManagement/examPlan/detail"',
      '"/student/examinationManagement/examPlan/detail"',
    ].join('\n'), { status: 200 }));
    const ambiguousClient = new HbuJwHttpClient({ fetchImpl: ambiguousFetch as never });
    await expect(ambiguousClient.getExamSchedule(cookieJar(null))).rejects.toThrow('没有唯一的数据地址');

    const malformedFetch = vi.fn(async (url: string) => {
      if (url.endsWith('/examPlan/index')) {
        return new Response('"/student/examinationManagement/examPlan/detail"', { status: 200 });
      }
      return new Response(JSON.stringify([{ title: '软件工程' }]), { status: 200 });
    });
    const malformedClient = new HbuJwHttpClient({ fetchImpl: malformedFetch as never });
    await expect(malformedClient.getExamSchedule(cookieJar(null))).rejects.toThrow('结构异常');
  });

  it('loads this semester schedule from the dynamic callback endpoint', async () => {
    const payload = thisSemesterSchedulePayload();
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === 'https://zhjw.hbu.cn/student/courseSelect/thisSemesterCurriculum/index') {
        return new Response('<script>const url = "/student/courseSelect/thisSemesterCurriculum/token/ajaxStudentSchedule/curr/callback";</script>', { status: 200 });
      }
      if (url === 'https://zhjw.hbu.cn/student/courseSelect/thisSemesterCurriculum/token/ajaxStudentSchedule/curr/callback') {
        return new Response(JSON.stringify(payload), { status: 200 });
      }
      return new Response('', { status: 500 });
    });
    const client = new HbuJwHttpClient({ fetchImpl: fetchImpl as never });

    const schedule = await client.getThisSemesterSchedule(cookieJar());

    expect(schedule).toMatchObject({
      executiveEducationPlanNumber: '2025-2026-2-2',
      programPlanName: '2023级计算机科学与技术专业人才培养方案',
      totalUnits: 22.3,
    });
    expect(schedule.courses).toHaveLength(3);
    expect(schedule.courses[0]).toMatchObject({
      courseNumber: '2023S01003',
      sequenceNumber: '01',
      courseName: '软件工程',
      teacherName: '罗文劼*',
    });
    expect(schedule.courses[0]?.timeAndPlaceList[0]).toMatchObject({
      classDay: 1,
      classSessions: 1,
      continuingSession: 2,
      classWeek: '110000000000000000000000',
      weekDescription: '1-2周',
      campusName: '七一路校区',
      teachingBuildingName: 'A5座',
      classroomName: '312',
    });
    expect(schedule.courses[2]?.timeAndPlaceList).toEqual([]);
    expect(fetchImpl.mock.calls.map((call) => call[0])).toEqual([
      'https://zhjw.hbu.cn/student/courseSelect/thisSemesterCurriculum/index',
      'https://zhjw.hbu.cn/student/courseSelect/thisSemesterCurriculum/token/ajaxStudentSchedule/curr/callback',
    ]);
  });

  it('rejects ambiguous schedule callback pages and malformed schedule payloads', async () => {
    const ambiguousFetch = vi.fn(async () => new Response([
      '"/student/courseSelect/thisSemesterCurriculum/a/ajaxStudentSchedule/curr/callback"',
      '"/student/courseSelect/thisSemesterCurriculum/b/ajaxStudentSchedule/curr/callback"',
    ].join('\n'), { status: 200 }));
    const ambiguousClient = new HbuJwHttpClient({ fetchImpl: ambiguousFetch as never });
    await expect(ambiguousClient.getThisSemesterSchedule(cookieJar(null))).rejects.toThrow('没有唯一的回调地址');

    const malformedFetch = vi.fn(async (url: string) => {
      if (url.endsWith('/thisSemesterCurriculum/index')) {
        return new Response('"/student/courseSelect/thisSemesterCurriculum/a/ajaxStudentSchedule/curr/callback"', { status: 200 });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });
    const malformedClient = new HbuJwHttpClient({ fetchImpl: malformedFetch as never });
    await expect(malformedClient.getThisSemesterSchedule(cookieJar(null))).rejects.toThrow('结构异常');
  });
});
