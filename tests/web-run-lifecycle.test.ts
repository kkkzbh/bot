import './web-run-fixture.js';
import { describe, expect, it } from 'vitest';
import { ChatLunaWebService } from '../src/plugins/web-run/service.js';
import { config, createApp } from './web-run-fixture.js';

describe('web.run capability lifecycle', () => {
  it('registers only available optional capabilities', async () => {
    const app = await createApp()
    const registered: string[] = []
    const service = new ChatLunaWebService(app, {
      config: config({
        tavilyApiKey: '',
        requiredCapabilities: []
      }),
      plugin: {
        registerTool(name: string) {
          registered.push(name)
        }
      } as never
    })

    await app.start()

    expect([...service.availableCapabilities]).to.deep.equal([
      'screenshot',
      'weather'
    ])

    expect(registered).to.deep.equal(['web_run'])
  })

  it('fails when a required provider is unavailable', async () => {
    const app = await createApp()
    const service = new ChatLunaWebService(app, {
      config: config({
        tavilyApiKey: '',
        requiredCapabilities: ['search_query']
      }),
      plugin: { registerTool() { } } as never
    })

    let failure: unknown

    try {
      await service.start()
    } catch (err) {
      failure = err
    }

    expect(failure).to.be.instanceOf(Error)

    expect((failure as Error).message).to.include('search_query')
  })

  it('keeps web_run unregistered in disabled mode', async () => {
    const app = await createApp()
    const registered: string[] = []
    const service = new ChatLunaWebService(app, {
      config: config({
        mode: 'disabled',
        requiredCapabilities: []
      }),
      plugin: {
        registerTool(name: string) {
          registered.push(name)
        }
      } as never
    })

    await app.start()

    expect([...service.availableCapabilities]).to.deep.equal([])

    expect(registered).to.deep.equal([])
  })
})
