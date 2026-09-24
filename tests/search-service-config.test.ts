import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';

describe('search service configuration', () => {
  it('wires live web_run capabilities and credentials to the upstream service', () => {
    const config = YAML.parse(readFileSync(resolve('koishi.yml'), 'utf8'));
    const plugins = config.plugins['group:qqbot'];
    expect(plugins['./dist/plugins/web-run:web']).toMatchObject({
      enabled: "${{ env.CHATLUNA_SEARCH_SERVICE_ENABLED !== 'false' }}",
      mode: "${{ env.CHATLUNA_SEARCH_SERVICE_MODE || 'live' }}",
      requiredCapabilities: ['search_query', 'open', 'click', 'find'],
      tavilyApiKey: "${{ env.CHATLUNA_SEARCH_SERVICE_TAVILY_API_KEY || '' }}",
    });
  });
});
