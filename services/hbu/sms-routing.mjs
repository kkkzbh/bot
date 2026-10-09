const WEBVPN_MESSAGE = /^【河北大学】\s*验证码[：:]\s*\d{6}\s*[，,]\s*请勿泄露给他人[。.]?$/;

export function parseHbuSms(message) {
  if (typeof message !== 'string') return null;
  const text = message.trim();
  const codes = text.match(/(?<!\d)\d{6}(?!\d)/g) ?? [];
  if (codes.length !== 1) return null;
  const webvpn = /WEBVPN/i.test(text) || WEBVPN_MESSAGE.test(text);
  const cas = /统一身份认证|智慧校园/.test(text);
  if (webvpn === cas) return null;
  return { destination: webvpn ? 'webvpn' : 'cas', code: codes[0] };
}

export async function routeSms(message, webvpn, cas) {
  const sms = parseHbuSms(message);
  if (!sms) throw new Error('无法识别验证码来源，请转发完整的河北大学验证短信');
  const { destination } = sms;
  const target = destination === 'webvpn' ? webvpn : cas;
  if (!target.canIngestSmsMessage()) throw new Error(`${destination} 当前没有等待中的短信验证`);
  await target.ingestSmsMessage(message);
  return destination;
}
