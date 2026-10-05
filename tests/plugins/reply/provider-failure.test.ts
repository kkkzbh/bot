import { describe, expect, it } from 'vitest';
import { readReplyProviderHttpFailure } from '../../../src/plugins/reply/provider-failure.js';

describe('native provider error diagnostics', () => {
  it.each([402, 502])('retains HTTP %i and provider details through nested native errors', status => {
    const origin = new Error(`Error when calling responses, Status: ${status} Gateway, Response: {"error":{"code":"quota_exceeded","message":"quota exhausted"}}`);
    const native = Object.assign(new Error('ChatLuna request failed'), { errorCode: 103, originError: origin });
    expect(readReplyProviderHttpFailure(new Error('outer', { cause: native }))).toEqual({
      chatlunaCode: 103, operation: 'responses', httpStatus: status,
      providerCode: 'quota_exceeded', providerMessage: 'quota exhausted',
    });
  });
  it('retains non-JSON upstream failure status without inventing a provider code', () => {
    const error = Object.assign(new Error('request failed'), { originError: new Error('Error when calling completion, Status: 502 Bad Gateway, Response: <html>gateway failure</html>') });
    expect(readReplyProviderHttpFailure(error)).toMatchObject({ httpStatus: 502, providerCode: null });
  });
});
