import './fixtures.js';
import { describe, expect, it } from 'vitest';
import { WebRunError } from '../../../src/plugins/web-run/error.js';
import { PdfRenderer } from '../../../src/plugins/web-run/pdf.js';
import { WebRunTool } from '../../../src/plugins/web-run/tool.js';
import type {
  WebArtifact,
  WebArtifactDraft,
  WebRunResponse
} from '../../../src/plugins/web-run/types.js';
import { createPdf, createRuntime, fakeFetch, jsonResponse, request, settings } from './fixtures.js';

describe('PDF, multimodal output, and citations', () => {
  it('renders a zero-indexed PDF page and rejects an invalid page', async () => {
    const renderer = new PdfRenderer()
    const rendered = await renderer.render(createPdf(), 0, {
      title: 'PDF',
      url: 'https://8.8.8.8/file.pdf',
      canonicalUrl: 'https://8.8.8.8/file.pdf'
    })
    expect(rendered.artifact.type).to.equal('screenshot')
    expect(rendered.file?.data.subarray(1, 4).toString()).to.equal('PNG')

    try {
      await renderer.render(createPdf(), 1, {
        title: 'PDF',
        url: 'https://8.8.8.8/file.pdf',
        canonicalUrl: 'https://8.8.8.8/file.pdf'
      })
      expect.fail('Expected invalid PDF page failure')
    } catch (err) {
      expect(err).to.be.instanceOf(WebRunError)
      expect((err as WebRunError).failure.code).to.equal(
        'invalid_page_number'
      )
    }
  })

  it('opens, persists, and renders a PDF through its refId', async () => {
    const runtime = await createRuntime(
      fakeFetch(() => {
        return new Response(createPdf(), {
          headers: { 'Content-Type': 'application/pdf' }
        })
      }),
      ['open', 'screenshot']
    )

    const opened = await runtime.orchestrator.execute(
      request('pdf-open', 'pdf-session', {
        open: [{ ref_id: 'https://8.8.8.8/file.pdf' }]
      })
    )

    expect(opened.results[0]).to.include({
      refId: 'turn0view0',
      type: 'page',
      mediaType: 'pdf'
    })


    const rendered = await runtime.orchestrator.execute(
      request('pdf-render', 'pdf-session', {
        screenshot: [{ ref_id: 'turn0view0', pageno: 0 }]
      })
    )

    expect(rendered.results[0]).to.include({
      refId: 'turn1screenshot0',
      type: 'screenshot',
      sourceRefId: 'turn0view0'
    })

    expect(
      (await runtime.store.readArtifactFile(rendered.results[0]))?.subarray(
        1,
        4
      ).toString()
    ).to.equal('PNG')
  })

  it('returns screenshot text and image content from web_run', async () => {
    const artifact = {
      type: 'screenshot',
      refId: 'turn0screenshot0',
      requestId: 'request',
      sessionId: 'session',
      createdAt: '2026-07-27T00:00:00.000Z',
      title: 'PDF',
      url: 'https://8.8.8.8/file.pdf',
      canonicalUrl: 'https://8.8.8.8/file.pdf',
      pageno: 0,
      width: 100,
      height: 100,
      mimeType: 'image/png',
      filePath: '/unused'
    } satisfies WebArtifact
    const response: WebRunResponse = {
      execution: {
        requestId: 'request',
        sessionId: 'session',
        turn: 0,
        status: 'completed',
        startedAt: '2026-07-27T00:00:00.000Z',
        commands: []
      },
      output: '[turn0screenshot0]\nPDF page: 0',
      results: [artifact]
    }
    const service = {
      settings,
      execute: async () => response,
      readArtifactFile: async () => Buffer.from('png')
    }
    const tool = new WebRunTool(service as never, new Set(['screenshot']))
    const content = await tool._call(
      {
        screenshot: [
          {
            ref_id: 'turn0view0',
            pageno: 0
          }
        ]
      },
      { runId: 'request' } as never,
      {
        configurable: {
          conversationId: 'session',
          session: { locales: ['zh-CN'] }
        }
      } as never
    )
    expect(content).to.be.an('array').with.length(2)
    expect(
      Array.isArray(content) &&
        content[1].type === 'image_url' &&
        typeof content[1].image_url === 'object'
        ? content[1].image_url.url
        : ''
    ).to.equal('data:image/png;base64,cG5n')
  })

  it('resolves current-session citations and records invalid refs', async () => {
    const runtime = await createRuntime(
      fakeFetch(() => jsonResponse({ results: [] })),
      []
    )

    const draft: WebArtifactDraft = {
      type: 'search',
      query: 'query',
      title: 'Verified source',
      url: 'https://8.8.8.8/source?utm_source=test',
      canonicalUrl: 'https://8.8.8.8/source',
      snippet: 'snippet',
      source: 'tavily'
    }

    const execution = {
      requestId: 'citation-request',
      sessionId: 'citation-session',
      turn: 0,
      status: 'started' as const,
      startedAt: '2026-07-27T00:00:00.000Z',
      commands: []
    }

    const webRequest = request('citation-request', 'citation-session', {
      search_query: [{ q: 'query' }]
    })

    await runtime.store.begin(webRequest, execution)

    await runtime.store.complete(webRequest, execution, [
      { artifact: draft }
    ])


    const assembled = await runtime.store.assembleCitations(
      'citation-session',
      'Answer [turn0search0] [Named](turn0search0) citeturn0search0turn99search0'
    )

    expect(assembled.text).to.include(
      '[Verified source](https://8.8.8.8/source)'
    )

    expect(assembled.text).to.not.include('turn99search0')

    expect(assembled.text).to.include('部分引用无法核验')

    expect(assembled.invalidRefs).to.deep.equal(['turn99search0'])
  })

  it('does not duplicate an adjacent verified markdown source', async () => {
    const runtime = await createRuntime(
      fakeFetch(() => jsonResponse({ results: [] })),
      []
    )

    const draft: WebArtifactDraft = {
      type: 'search',
      query: 'query',
      title: 'Verified source',
      url: 'https://8.8.8.8/source?utm_source=test',
      canonicalUrl: 'https://8.8.8.8/source',
      snippet: 'snippet',
      source: 'tavily'
    }

    const execution = {
      requestId: 'deduplicated-citation-request',
      sessionId: 'deduplicated-citation-session',
      turn: 0,
      status: 'started' as const,
      startedAt: '2026-07-28T00:00:00.000Z',
      commands: []
    }

    const webRequest = request(
      'deduplicated-citation-request',
      'deduplicated-citation-session',
      {
        search_query: [{ q: 'query' }]
      }
    )

    await runtime.store.begin(webRequest, execution)

    await runtime.store.complete(webRequest, execution, [
      { artifact: draft }
    ])


    const assembled = await runtime.store.assembleCitations(
      'deduplicated-citation-session',
      'Source: [Model label](https://8.8.8.8/source) [turn0search0]'
    )


    expect(assembled.text).to.equal(
      'Source: [Model label](https://8.8.8.8/source)'
    )

    expect(
      assembled.text.match(/https:\/\/8\.8\.8\.8\/source/g)
    ).to.have.length(1)

    expect(assembled.invalidRefs).to.deep.equal([])


    const reversed = await runtime.store.assembleCitations(
      'deduplicated-citation-session',
      'Source: [turn0search0] [Model label](https://8.8.8.8/source)'
    )

    expect(reversed.text).to.equal(
      'Source: [Model label](https://8.8.8.8/source)'
    )
  })

  it('removes persisted artifacts and files when a session is cleared', async () => {
    const runtime = await createRuntime(
      fakeFetch(() => jsonResponse({ results: [] })),
      []
    )

    const execution = {
      requestId: 'cleanup-request',
      sessionId: 'cleanup-session',
      turn: 0,
      status: 'started' as const,
      startedAt: '2026-07-27T00:00:00.000Z',
      commands: []
    }

    const webRequest = request(
      'cleanup-request',
      'cleanup-session',
      {
        open: [{ ref_id: 'https://8.8.8.8/file.pdf' }]
      }
    )

    await runtime.store.begin(webRequest, execution)

    const [artifact] = await runtime.store.complete(
      webRequest,
      execution,
      [
        {
          artifact: {
            type: 'page',
            title: 'PDF',
            url: 'https://8.8.8.8/file.pdf',
            canonicalUrl: 'https://8.8.8.8/file.pdf',
            mediaType: 'pdf',
            text: '',
            lines: [],
            links: []
          },
          file: { extension: 'pdf', data: createPdf() }
        }
      ]
    )

    expect(await runtime.store.readArtifactFile(artifact)).to.exist


    await runtime.store.clear('cleanup-session')


    expect(
      await runtime.store.listArtifacts('cleanup-session')
    ).to.deep.equal([])

    expect(
      await runtime.store.getExecution('cleanup-request')
    ).to.equal(undefined)

    let readFailure: unknown

    try {
      await runtime.store.readArtifactFile(artifact)
    } catch (err) {
      readFailure = err
    }

    expect(readFailure).to.be.instanceOf(Error)
  })
})
