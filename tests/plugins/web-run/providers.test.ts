import './fixtures.js';
import { describe, expect, it } from 'vitest';
import { WebRunError } from '../../../src/plugins/web-run/error.js';
import { TavilySearchProvider } from '../../../src/plugins/web-run/providers/tavily.js';
import { canonicalUrl, validatePublicUrl } from '../../../src/plugins/web-run/security.js';
import { config, fakeFetch, jsonResponse } from './fixtures.js';

describe('web boundary and providers', () => {
  it('blocks local, private, link-local, and metadata targets', async () => {
    for (const url of [
      'http://127.0.0.1/',
      'http://10.0.0.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/',
      'http://[::ffff:7f00:1]/',
      'http://[64:ff9b::7f00:1]/',
      'http://metadata.google.internal/'
    ]) {
      try {
        await validatePublicUrl(url, 'open')
        expect.fail(`Expected ${url} to be blocked`)
      } catch (err) {
        expect(err).to.be.instanceOf(WebRunError)
        expect((err as WebRunError).failure.code).to.equal('unsafe_url')
      }
    }
    expect(
      canonicalUrl(
        'HTTPS://Example.COM:443/a?utm_source=x&token=secret&keep=1#fragment'
      )
    ).to.equal('https://example.com/a?keep=1')
    try {
      await validatePublicUrl('https://user:password@8.8.8.8/', 'open')
      expect.fail('Expected URL credentials to be blocked')
    } catch (err) {
      expect((err as WebRunError).failure.code).to.equal('unsafe_url')
    }
  })

  it('preserves Tavily order while deduplicating and limiting domains', async () => {
    const provider = new TavilySearchProvider(
      config({ topK: 5, perDomainLimit: 1 }),
      fakeFetch(() =>
        jsonResponse({
          results: [
            {
              title: 'First',
              url: 'https://one.example/a?utm_source=x',
              content: 'first',
              score: 0.9
            },
            {
              title: 'Duplicate',
              url: 'https://one.example/a',
              content: 'duplicate',
              score: 0.8
            },
            {
              title: 'Same domain',
              url: 'https://one.example/b',
              content: 'same domain',
              score: 0.7
            },
            {
              title: 'Second',
              url: 'https://two.example/c',
              content: 'second',
              score: 0.6
            }
          ],
          images: [
            {
              url: 'https://one.example/image.png',
              description: null
            }
          ]
        })
      )
    )
    const results = await provider.search(
      { q: 'query' },
      '2026-07-27T00:00:00.000Z'
    )
    expect(results.map((item) => item.title)).to.deep.equal([
      'First',
      'Second'
    ])
  })

  it('retains provider HTTP details in typed errors', async () => {
    const provider = new TavilySearchProvider(
      config(),
      fakeFetch(() =>
        jsonResponse(
          { code: 'rate_limit', detail: 'quota exceeded' },
          429
        )
      )
    )
    try {
      await provider.search(
        { q: 'query' },
        '2026-07-27T00:00:00.000Z'
      )
      expect.fail('Expected Tavily failure')
    } catch (err) {
      expect(err).to.be.instanceOf(WebRunError)
      expect((err as WebRunError).failure).to.include({
        operation: 'search_query',
        stage: 'provider',
        provider: 'tavily',
        httpStatus: 429,
        providerCode: 'rate_limit',
        retryable: true
      })
    }
  })
})
