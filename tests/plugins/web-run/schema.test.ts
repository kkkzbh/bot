import './fixtures.js';
import { describe, expect, it } from 'vitest';
import { formatWebOutput } from '../../../src/plugins/web-run/format.js';
import { createWebRunSchema } from '../../../src/plugins/web-run/tool.js';
import type {
  WebArtifact
} from '../../../src/plugins/web-run/types.js';

describe('web_run schema and formatting', () => {
  it('exposes only configured capabilities and enforces search batch size', () => {
    const schema = createWebRunSchema(new Set(['search_query', 'weather']))
    expect(Object.keys(schema.shape)).to.have.members([
      'search_query',
      'weather',
      'response_length'
    ])
    expect(() =>
      schema.parse({
        open: [{ ref_id: 'https://8.8.8.8' }]
      })
    ).to.throw()
    expect(() =>
      schema.parse({
        search_query: [
          { q: '1' },
          { q: '2' },
          { q: '3' },
          { q: '4' },
          { q: '5' }
        ]
      })
    ).to.throw()
  })

  it('changes only the model-facing page projection', () => {
    const artifact = {
      type: 'page',
      refId: 'turn0view0',
      requestId: 'request',
      sessionId: 'session',
      createdAt: '2026-07-27T00:00:00.000Z',
      title: 'Page',
      url: 'https://example.com/',
      canonicalUrl: 'https://example.com/',
      mediaType: 'html',
      startLine: 2,
      text: 'one\ntwo\nthree',
      lines: ['one', 'two', 'three'],
      links: []
    } satisfies WebArtifact

    expect(formatWebOutput([artifact], 'short')).to.include('2: two')
    expect(formatWebOutput([artifact], 'short')).to.not.include('1: one')
    expect(artifact.lines).to.deep.equal(['one', 'two', 'three'])

    const search = {
      type: 'search',
      refId: 'turn0search0',
      requestId: 'request',
      sessionId: 'session',
      createdAt: '2026-07-27T00:00:00.000Z',
      query: 'query',
      title: 'Result',
      url: 'https://8.8.8.8/result',
      canonicalUrl: 'https://8.8.8.8/result',
      snippet: 'snippet',
      source: 'tavily',
      publishedAt: '2026-07-26T00:00:00.000Z'
    } satisfies WebArtifact
    expect(formatWebOutput([search], 'short')).to.not.include('Published:')
    expect(formatWebOutput([search], 'short')).to.not.include('Source:')
    expect(formatWebOutput([search], 'medium')).to.include(
      'Published: 2026-07-26T00:00:00.000Z'
    )
    expect(formatWebOutput([search], 'medium')).to.include(
      'Source: tavily'
    )
  })
})
