import { describe, expect, it } from 'vitest';
import { readConfiguredPlugins } from './koishi-config.js';

describe('search service configuration', () => {
  it('wires live web_run capabilities and credentials to the upstream service', () => {
    const plugins = readConfiguredPlugins();
    expect(plugins['@qqbot/web-run:web']).toMatchObject({
      enabled: "${{ env.CHATLUNA_SEARCH_SERVICE_ENABLED !== 'false' }}",
      mode: "${{ env.CHATLUNA_SEARCH_SERVICE_MODE || 'live' }}",
      requiredCapabilities: ['search_query', 'open', 'click', 'find'],
      tavilyApiKey: "${{ env.CHATLUNA_SEARCH_SERVICE_TAVILY_API_KEY || '' }}",
    });
  });
});
