import { expect, it } from 'vitest';
import { dialogueFailure } from '../src/plugins/reply/dialogue/failure.js';

it('retains provider operation, status and code through a wrapper without persisting credentials', () => {
  const upstream = Object.assign(new Error('upstream rejected authorization: Bearer abcdefghijklmnopqrstuvwxyz'), {
    operation: 'responses', status: 400, providerCode: 'invalid_reasoning_effort',
    headers: { authorization: 'secret' },
  });
  const wrapped = Object.assign(new Error('model failed'), { errorCode: 303, originError: upstream, retryable: false });
  const result = dialogueFailure(wrapped);
  expect(result.causes[0]).toMatchObject({ errorCode: 303, retryable: false });
  expect(result.causes[1]).toMatchObject({ operation: 'responses', status: 400, providerCode: 'invalid_reasoning_effort' });
  expect(JSON.stringify(result)).not.toContain('abcdefghijklmnopqrstuvwxyz');
  expect(result.causes[1]).not.toHaveProperty('headers');
});
