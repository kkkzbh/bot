import './web-run-fixture.js';
import { describe, expect, it } from 'vitest';
import { SearchOrchestrator } from '../src/plugins/web-run/orchestrator.js';
import { SearchSessionStore } from '../src/plugins/web-run/store.js';
import { config, createRuntime, fakeFetch, jsonResponse, request } from './web-run-fixture.js';

describe('web.run orchestration', () => {
  it('persists search, open, click, and find refs across tool instances', async () => {
    const pages = {
      'https://8.8.8.8/start': {
        title: 'Start page',
        text: 'start body',
        links: [
          {
            text: 'Next',
            url: 'https://8.8.4.4/next'
          }
        ]
      },
      'https://8.8.4.4/next': {
        title: 'Next page',
        text: 'Alpha\nNeedle value\nOmega',
        links: []
      }
    }
    const fetcher = fakeFetch((url, init) => {
      if (url === 'https://api.tavily.com/search') {
        return jsonResponse({
          results: [
            {
              title: 'Start page',
              url: 'https://8.8.8.8/start',
              content: 'start'
            }
          ]
        })
      }
      expect(init?.dispatcher).to.exist
      return new Response('<html></html>', {
        headers: { 'Content-Type': 'text/html' }
      })
    })
    const runtime = await createRuntime(
      fetcher,
      ['search_query', 'open', 'click', 'find'],
      pages
    )

    const searched = await runtime.orchestrator.execute(
      request('request-0', 'session-a', {
        search_query: [{ q: 'start' }]
      })
    )

    expect(searched.results[0].refId).to.equal('turn0search0')


    const otherSession = await runtime.orchestrator.execute(
      request('request-other', 'session-b', {
        search_query: [{ q: 'start' }]
      })
    )

    expect(otherSession.results[0].refId).to.equal('turn0search0')

    expect(
      await runtime.store.getArtifact('session-a', 'turn0search0')
    ).to.include({ sessionId: 'session-a' })

    expect(
      await runtime.store.getArtifact('session-b', 'turn0search0')
    ).to.include({ sessionId: 'session-b' })


    const reopened = new SearchOrchestrator(
      runtime.app,
      config(),
      fetcher,
      new SearchSessionStore(runtime.app, config()),
      new Set(['search_query', 'open', 'click', 'find'])
    )

    const opened = await reopened.execute(
      request('request-1', 'session-a', {
        open: [{ ref_id: 'turn0search0' }]
      })
    )

    expect(opened.results[0].refId).to.equal('turn1view0')


    const clicked = await reopened.execute(
      request('request-2', 'session-a', {
        click: [{ ref_id: 'turn1view0', id: 0 }]
      })
    )

    expect(clicked.results[0].refId).to.equal('turn2view0')


    const found = await reopened.execute(
      request('request-3', 'session-a', {
        find: [
          {
            ref_id: 'turn2view0',
            pattern: 'needle'
          }
        ]
      })
    )

    expect(found.results[0]).to.include({
      refId: 'turn3find0',
      type: 'find'
    })

    expect(
      found.results[0].type === 'find'
        ? found.results[0].matches[0].line
        : undefined
    ).to.equal(2)
  })

  it('rolls back every artifact when one mixed command fails', async () => {
    const fetcher = fakeFetch((_url, init) => {
      const query = JSON.parse(String(init?.body)).query
      if (query === 'fail') {
        return jsonResponse({ code: 'upstream', detail: 'failed' }, 503)
      }
      return jsonResponse({
        results: [
          {
            title: 'Success',
            url: 'https://8.8.8.8/result',
            content: 'success'
          }
        ]
      })
    })
    const runtime = await createRuntime(fetcher, ['search_query'])

    const response = await runtime.orchestrator.execute(
      request('atomic-request', 'atomic-session', {
        search_query: [{ q: 'success' }, { q: 'fail' }]
      })
    )

    expect(response.execution.status).to.equal('failed')

    expect(response.execution.commands).to.have.length(2)

    expect(
      response.execution.commands.every(
        (command) => command.status === 'failed'
      )
    ).to.equal(true)

    expect(response.results).to.deep.equal([])

    expect(
      await runtime.store.listArtifacts('atomic-session')
    ).to.deep.equal([])
  })

  it('supports image and weather commands without an embedding service', async () => {
    const fetcher = fakeFetch((url) => {
      if (url === 'https://api.tavily.com/search') {
        return jsonResponse({
          results: [],
          images: [
            {
              url: 'https://8.8.8.8/image.png',
              description: null
            }
          ]
        })
      }
      if (url.startsWith('https://geocoding-api.open-meteo.com')) {
        return jsonResponse({
          results: [
            {
              name: 'Beijing',
              country: 'China',
              latitude: 39.9,
              longitude: 116.4,
              timezone: 'Asia/Shanghai'
            }
          ]
        })
      }
      return jsonResponse({
        timezone: 'Asia/Shanghai',
        current: {
          time: '2026-07-27T12:00',
          temperature_2m: 30,
          apparent_temperature: 32,
          precipitation: 0,
          weather_code: 1,
          wind_speed_10m: 5
        },
        daily: {
          time: ['2026-07-27'],
          weather_code: [1],
          temperature_2m_max: [32],
          temperature_2m_min: [24],
          precipitation_probability_max: [10]
        }
      })
    })
    const runtime = await createRuntime(fetcher, ['image_query', 'weather'])
    Object.defineProperty(runtime.app, 'chatluna_rag', {
      get() {
        throw new Error('Embedding service must not be accessed')
      }
    })

    const response = await runtime.orchestrator.execute(
      request('media-request', 'media-session', {
        image_query: [{ q: 'image' }],
        weather: [{ location: 'Beijing', duration: 1 }]
      })
    )

    expect(response.results.map((item) => item.type)).to.deep.equal([
      'image',
      'weather'
    ])

    expect(response.results[0]).to.include({
      title: 'Image result for image'
    })

    expect(response.results[0]).not.to.have.property('description')
  })

  it('returns deterministic disabled and invalid-ref failures', async () => {
    const runtime = await createRuntime(
      fakeFetch(() => jsonResponse({ results: [] })),
      ['open']
    )

    const disabled = await runtime.orchestrator.execute(
      request(
        'disabled-request',
        'disabled-session',
        { search_query: [{ q: 'query' }] },
        { mode: 'disabled' }
      )
    )

    expect(disabled.execution.failure?.code).to.equal('search_disabled')

    expect(disabled.results).to.deep.equal([])


    const invalid = await runtime.orchestrator.execute(
      request('invalid-request', 'invalid-session', {
        open: [{ ref_id: 'turn99search0' }]
      })
    )

    expect(invalid.execution.failure?.code).to.equal('invalid_ref')
  })

  it('preserves empty results and page HTTP failures as typed outcomes', async () => {
    const runtime = await createRuntime(
      fakeFetch((url) => {
        if (url === 'https://api.tavily.com/search') {
          return jsonResponse({ results: [] })
        }
        return new Response('unavailable', { status: 503 })
      }),
      ['search_query', 'open']
    )

    const empty = await runtime.orchestrator.execute(
      request('empty-request', 'outcome-session', {
        search_query: [{ q: 'nothing' }]
      })
    )

    expect(empty.execution.status).to.equal('completed')

    expect(empty.results).to.deep.equal([])

    expect(empty.output).to.equal('web.run completed with no results.')


    const failed = await runtime.orchestrator.execute(
      request('page-failure', 'outcome-session', {
        open: [{ ref_id: 'https://8.8.8.8/unavailable' }]
      })
    )

    expect(failed.execution.failure).to.include({
      operation: 'open',
      stage: 'fetch',
      code: 'page_http_error',
      httpStatus: 503,
      retryable: true
    })

    expect(failed.results).to.deep.equal([])
  })
})
