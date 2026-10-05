import memory from '@koishijs/plugin-database-memory'
import { Context } from 'koishi'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'path'
import { afterEach, vi } from 'vitest'
import type { Config } from '../../../src/plugins/web-run/config.js'
import { SearchOrchestrator } from '../../../src/plugins/web-run/orchestrator.js'
import type { WebFetch } from '../../../src/plugins/web-run/request.js'
import { SearchSessionStore } from '../../../src/plugins/web-run/store.js'
import type {
  SearchSettings,
  WebCapability,
  WebRunRequest
} from '../../../src/plugins/web-run/types.js'

vi.mock('koishi-plugin-chatluna/services/chat', async () => { const { createRequire } = await import('node:module'); const r = createRequire(process.cwd() + '/package.json'); r('koishi-plugin-chatluna'); return r('koishi-plugin-chatluna/services/chat'); });

vi.mock('koishi-plugin-chatluna/utils/request', async () => { const { createRequire } = await import('node:module'); const r = createRequire(process.cwd() + '/package.json'); r('koishi-plugin-chatluna'); return r('koishi-plugin-chatluna/utils/request'); });

vi.mock('koishi', async () => { const { createRequire } = await import('node:module'); return createRequire(process.cwd() + '/package.json')('koishi'); })

const settings: SearchSettings = {
  mode: 'live',
  topK: 5,
  perDomainLimit: 2,
  maxOperationsPerCall: 8,
  maxConcurrency: 4
}

function config(overrides: Partial<Config> = {}) {
  return {
    mode: 'live',
    requiredCapabilities: [],
    tavilyApiKey: 'test-key',
    topK: 5,
    perDomainLimit: 2,
    maxOperationsPerCall: 8,
    maxConcurrency: 4,
    fetchTimeout: 30000,
    maxHtmlBytes: 8 * 1024 * 1024,
    maxPdfBytes: 32 * 1024 * 1024,
    maxPageCharacters: 100000,
    artifactDir: 'artifacts',
    proxyMode: 'off',
    proxyAddress: '',
    ...overrides
  } as Config
}

function request(
  requestId: string,
  sessionId: string,
  commands: WebRunRequest['commands'],
  overrideSettings: Partial<SearchSettings> = {}
): WebRunRequest {
  return {
    requestId,
    sessionId,
    commands,
    settings: { ...settings, ...overrideSettings },
    runtime: {
      locale: 'zh-CN',
      timezone: 'Asia/Shanghai',
      currentTime: '2026-07-27T12:00:00.000Z'
    }
  }
}

function jsonResponse(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

function fakeFetch(
  handler: (
    url: string,
    init?: Parameters<WebFetch>[1]
  ) => Response | Promise<Response>
) {
  return (async (input: Parameters<WebFetch>[0], init?: Parameters<WebFetch>[1]) => {
    return await handler(String(input), init)
  }) as unknown as WebFetch
}

function createPdf() {
  const stream = 'BT /F1 18 Tf 72 72 Td (web.run PDF) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ]
  let body = '%PDF-1.4\n'
  const offsets = [0]
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(body))
    body += `${index + 1} 0 obj\n${object}\nendobj\n`
  }
  const xref = Buffer.byteLength(body)
  body += `xref\n0 ${objects.length + 1}\n`
  body += '0000000000 65535 f \n'
  body += offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('')
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`
  body += `startxref\n${xref}\n%%EOF\n`
  return Buffer.from(body)
}

class FakePage {
  private currentUrl = ''
  private readonly pages: Record<
    string,
    {
      title: string
      text: string
      links: { text: string; url: string }[]
    }
  >
  private requestHandler?: (request: {
    url(): string
    continue(): Promise<void>
    abort(): Promise<void>
  }) => Promise<void>

  constructor(
    pages: Record<
      string,
      {
        title: string
        text: string
        links: { text: string; url: string }[]
      }
    >
  ) {
    this.pages = pages
  }

  async setRequestInterception() { }

  on(
    _event: string,
    handler: (request: {
      url(): string
      continue(): Promise<void>
      abort(): Promise<void>
    }) => Promise<void>
  ) {
    this.requestHandler = handler
  }

  off() {
    this.requestHandler = undefined
  }

  async setJavaScriptEnabled() { }

  async setContent(html: string) {
    const href = html.match(/<base href="([^"]+)">/i)?.[1]
    if (!href) throw new Error('Missing base URL in fake page content')
    this.currentUrl = href.replace(/&amp;/g, '&')
  }

  async goto(url: string) {
    this.currentUrl = url
    let aborted = false
    await this.requestHandler?.({
      url: () => url,
      continue: async () => undefined,
      abort: async () => {
        aborted = true
      }
    })
    if (aborted) throw new Error(`Blocked ${url}`)
  }

  async evaluate() {
    const page = this.pages[this.currentUrl]
    if (!page) throw new Error(`Missing fake page: ${this.currentUrl}`)
    return page
  }

  url() {
    return this.currentUrl
  }

  async close() { }
}

const applications: Array<{ app: Context; baseDir: string }> = [];

afterEach(async () => {
  await Promise.all(applications.splice(0).map(async ({ app, baseDir }) => {
    try {
      await app.stop();
    } finally {
      await rm(baseDir, { recursive: true, force: true });
    }
  }));
});

async function createApp() {
  await mkdir('.runtime/tmp', { recursive: true });
  const baseDir = await mkdtemp(join(process.cwd(), '.runtime/tmp/web-run-'));
  const app = new Context();
  applications.push({ app, baseDir });
  app.baseDir = baseDir;
  app.plugin(memory);
  return app;
}

async function createRuntime(
  fetcher: WebFetch,
  capabilities: WebCapability[],
  pages: ConstructorParameters<typeof FakePage>[0] = {}
) {
  const app = await createApp()
  if (capabilities.some((item) => ['open', 'click', 'find'].includes(item))) {
    ; (app as unknown as { puppeteer: unknown }).puppeteer = {
      page: async () => new FakePage(pages)
    }
  }
  const resolvedConfig = config()
  const store = new SearchSessionStore(app, resolvedConfig)
  await app.start()
  const orchestrator = new SearchOrchestrator(
    app,
    resolvedConfig,
    fetcher,
    store,
    new Set(capabilities)
  )
  return {
    app,
    store,
    orchestrator
  }
}

export { config, createApp, createPdf, createRuntime, fakeFetch, jsonResponse, request, settings }
