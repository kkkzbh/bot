import { CasAcademicUnavailableError } from './cas-agent.mjs';
import { AcademicTransactionError } from './academic-coordinator.mjs';
import { createHash } from 'node:crypto';

const CAS = 'https://cas.hbu.edu.cn';
const ENTRY = 'https://zhjw.hbu.cn/login';
const LANDING = 'https://zhjw.hbu.cn/index.jsp';
const IDENTITY = 'https://zhjw.hbu.cn/student/rollManagement/rollInfo/index';
const TRANSIENT_STATUS = new Set([502, 503, 504]);

export class SharedAcademicSession {
  constructor(agent) { this.agent = agent; }

  async resource(target, options = {}) {
    return this.agent.requestWithSession(client => client.requestResource(new URL(target), options),
      response => response.redirect?.kind === 'webvpn_session_expired');
  }

  async identity() {
    let result;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        result = await this.resource(IDENTITY);
      } catch (error) {
        if (!isTransientTransportError(error)) throw error;
        if (attempt === 0) continue;
        throw new AcademicTransactionError(
          'academic_upstream_unavailable',
          '学校 WebVPN 访问教务身份页失败，请稍后重试',
          {
            stage: 'academic_identity_transport', retryable: true,
            detail: `stage=academic_identity_transport cause=${error.name ?? 'Error'}`,
          },
        );
      }
      if (!TRANSIENT_STATUS.has(result.response.status) || attempt === 1) break;
      await result.response.arrayBuffer();
    }
    const status = result.response.status;
    const redirect = result.redirect?.kind ?? 'none';
    if (status !== 200) {
      const transient = status >= 500 && status <= 599;
      throw new AcademicTransactionError(
        transient ? 'academic_upstream_unavailable' : 'academic_session_unavailable',
        transient
          ? `学校 WebVPN 访问教务身份页失败（HTTP ${status}），请稍后重试`
          : `教务登录态检查失败（HTTP ${status}），请重新登录`,
        {
          stage: 'academic_identity', upstreamStatus: status, retryable: transient,
          detail: `stage=academic_identity status=${status} redirect=${redirect}`,
        },
      );
    }
    const html = await result.response.text();
    const studentId = html.match(/profile-info-name[^>]*>\s*学号\s*<\/div>\s*<div[^>]*>\s*(\d+)/)?.[1];
    if (!studentId) {
      throw new AcademicTransactionError(
        'academic_identity_response_invalid',
        '教务身份页格式发生变化，暂时无法安全确认学号',
        { stage: 'academic_identity_parse', upstreamStatus: status, detail: `stage=academic_identity_parse status=${status} redirect=${redirect}` },
      );
    }
    return studentId;
  }

  async verify(studentId) {
    const actual = await this.identity();
    if (actual !== studentId) {
      const tag = value => value ? createHash('sha256').update(value).digest('hex').slice(0, 8) : 'missing';
      const error = new AcademicTransactionError('academic_identity_mismatch',
        '教务返回的学号与查询账号不一致，本次结果已拦截，请重新查询', {
          stage: 'academic_identity_match',
          detail: `stage=academic_identity_match expected=${tag(studentId)} actual=${tag(actual)}`,
        });
      throw error;
    }
  }

  async prepare(studentId, cookies) {
    if (!/^\d{8,20}$/.test(studentId)) throw new Error('Invalid academic student ID');
    // Recovery stays with the primary WebVPN owner and never uses a student's CAS login.
    await this.agent.runExclusive(() => this.agent.ensureSession());
    if (this.agent.phase !== 'connected') throw this.agent.sessionUnavailableError();
    // The landing page owns authentication detection: the protected profile can
    // return HTTP 500 when the academic session has expired.
    const landing = await this.resource(LANDING);
    const landingStatus = landing.response.status;
    const landingHtml = await landing.response.text();
    if (landingStatus === 200) {
      const loginForm = /name=["'](?:password|j_password)["']|action=["'][^"']*(?:\/sigin|j_spring_security_check)/i.test(landingHtml);
      if (!loginForm && await this.identity() === studentId) return;
    } else {
      const destination = landing.redirect?.kind === 'logical_academic_redirect'
        ? new URL(landing.redirect.location) : null;
      const loginRedirect = [301, 302, 303, 307, 308].includes(landingStatus) && destination
        && (destination.origin === CAS && destination.pathname === '/lyuapServer/login'
          || destination.origin === new URL(ENTRY).origin && /^\/(?:login|gotoLogin|logout|enterOut)(?:\/|$)/.test(destination.pathname));
      if (!loginRedirect) {
        throw new AcademicTransactionError('academic_upstream_unavailable',
          `教务登录入口检查失败（HTTP ${landingStatus}），请稍后重试`, {
            stage: 'academic_entry', upstreamStatus: landingStatus,
            retryable: landingStatus >= 500 && landingStatus <= 599,
            detail: `stage=academic_entry status=${landingStatus} redirect=${landing.redirect?.kind ?? 'none'} destination=${destination ? destination.origin + destination.pathname : 'none'}`,
          });
      }
    }
    const tgt = cookies.find(cookie => cookie[0] === 'CASTGC')?.[1];
    if (!tgt) throw new CasAcademicUnavailableError('该学号的 CAS 登录态缺失，请完成统一认证');
    const response = await fetch(`${CAS}/lyuapServer/v1/tickets/${encodeURIComponent(tgt)}`, {
      method: 'POST', headers: {
        'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
        cookie: cookies.map(([name,value])=>`${name}=${value}`).join('; '),
        origin: CAS, referer: `${CAS}/lyuapServer/login`,
      }, body: new URLSearchParams({service:ENTRY,loginToken:'loginToken'}),
      redirect: 'manual', signal: AbortSignal.timeout(15000),
    });
    const text = await response.text();
    let ticket = text.trim();
    if (!/^ST-[^\s<>]+$/.test(ticket)) {
      try { const payload = JSON.parse(text); ticket = payload.ticket ?? payload.data?.ticket ?? ''; } catch { ticket = ''; }
    }
    if (response.status !== 200 || !/^ST-[^\s<>]+$/.test(ticket)) {
      throw new AcademicTransactionError('academic_cas_expired', `统一认证签发教务票据失败（HTTP ${response.status}），请完成 CAS 补充登录`);
    }
    const target = new URL(ENTRY); target.searchParams.set('ticket', ticket);
    const login = await this.resource(target);
    if (![200,301,302,303,307,308].includes(login.response.status)) {
      throw new AcademicTransactionError('academic_login_failed', `建立教务登录态失败（HTTP ${login.response.status}）`);
    }
    await this.verify(studentId);
  }
}

function isTransientTransportError(error) {
  return error instanceof Error && error.message.startsWith('HBU request failed:');
}
