import './genshin-fixture.js';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildGenshinCapabilityReference,
  shouldExposeGenshinCapabilityReference
} from '../src/plugins/genshin/index.js';
import {
  buildGenshinMenuView,
  GenshinMenuService,
  renderGenshinMenuImage,
} from '../src/plugins/genshin/menu.js';
import { apply, createDatabase, createPuppeteerHarness, createTempDir, extractAtIds } from './genshin-fixture.js';
import { commandContext } from './koishi-command-fixture.js';

describe('genshin menu module', () => {
  it('only exposes command guidance for likely feature usage', () => {
    const session = (content: string) => ({ content, stripped: { content } }) as never;

    expect(shouldExposeGenshinCapabilityReference(session('你玩原神吗？'))).toBe(false);
    expect(shouldExposeGenshinCapabilityReference(session('原神最近的剧情怎么样？'))).toBe(false);
    expect(shouldExposeGenshinCapabilityReference(session('抽卡记录看起来挺有意思'))).toBe(false);
    expect(shouldExposeGenshinCapabilityReference(session('原神兑换ABCDEF12'))).toBe(false);
    expect(shouldExposeGenshinCapabilityReference(session('原神确认123456'))).toBe(true);
    expect(shouldExposeGenshinCapabilityReference(session('抽卡记录怎么查'))).toBe(true);
    expect(shouldExposeGenshinCapabilityReference(session('原神签到失败了'))).toBe(true);
  });

  it('treats any registered command name as relevant, including malformed uses', () => {
    const dir = createTempDir();
    const registerCapability = vi.fn((_capability: { isRelevant: (session: unknown) => boolean }) => () => undefined);
    const ctx = commandContext({
      baseDir: dir, database: createDatabase(), model: { extend: vi.fn() },
      server: { get: vi.fn(), post: vi.fn() }, on: vi.fn(), puppeteer: createPuppeteerHarness().puppeteer,
      nativeFeatureChat: { registerCapability, sendReply: vi.fn() },
    });
    apply(ctx as never, { publicBaseUrl: 'https://genshin.example', credentialKekPath: join(dir, 'kek.key'), autoSignEnabled: false });
    const { isRelevant } = registerCapability.mock.calls[0]![0];
    const relevant = (content: string) => isRelevant({ content, stripped: { content } });

    expect(relevant('原神状态')).toBe(true);
    expect(relevant('原神兑换码')).toBe(true);
    expect(relevant('原神确认 12')).toBe(true);
    expect(relevant('原神最近的剧情怎么样？')).toBe(false);
  });

  it('describes the exact keyword contract for Agent corrections', () => {
    const reference = buildGenshinCapabilityReference(true);

    expect(reference).toContain('总入口：“原神”');
    expect(reference).toContain('原神确认 <6位数字确认码>');
    expect(reference).not.toContain('原神兑换 <兑换码>');
    expect(reference).toContain('前瞻：“原神兑换码”');
    expect(reference).toContain('无需绑定 UID');
    expect(reference).toContain('原神状态');
    expect(reference).toContain('“抽卡记录”或“原神抽卡记录”');
    expect(reference).toContain('米游社国服原神 UID');
  });

  it('builds the genshin menu with currently exposed keywords', () => {
    const view = buildGenshinMenuView();

    expect(view.title).toBe('原神功能菜单');
    expect(view.subtitle).toBe('发送 原神 查看本菜单');
    expect(view.sections.map((section) => [section.title, section.items.map((item) => [item.keyword, item.description])])).toEqual([
      [
        '账号',
        [
          ['原神绑定', '绑定米游社国服原神 UID'],
          ['原神确认 <确认码>', '绑定页验证通过后确认绑定'],
          ['原神解绑', '解除当前 QQ 与原神 UID 的绑定'],
        ],
      ],
      [
        '日常',
        [
          ['原神状态', '查看树脂、委托、派遣与洞天宝钱'],
          ['原神签到', '为已绑定 UID 执行每日签到'],
          ['原神兑换码', '查看最新国服前瞻版本与三个兑换码'],
        ],
      ],
      [
        '记录',
        [
          ['抽卡记录', '同步并查看当前 UID 抽卡统计'],
        ],
      ],
    ]);
  });

  it('renders the menu view as a PNG image', async () => {
    const { page, puppeteer, getNavigatedHtml } = createPuppeteerHarness();
    const image = await renderGenshinMenuImage(puppeteer, buildGenshinMenuView());
    const html = getNavigatedHtml();

    expect(String(image)).toContain('image/png');
    expect(html).toContain('原神功能菜单');
    expect(html).toContain('发送 <strong>原神</strong> 查看本菜单');
    expect(html).toContain('class="panel-title">账号');
    expect(html).toContain('class="panel-title">日常');
    expect(html).toContain('class="panel-title">记录');
    expect(html).toContain('原神绑定');
    expect(html).toContain('原神确认 <span class="param">&lt;确认码&gt;</span>');
    expect(html).not.toContain('原神兑换 <span class="param">&lt;兑换码&gt;</span>');
    expect(html).toContain('原神兑换码');
    expect(html).toContain('原神状态');
    expect(html).toContain('抽卡记录');
    expect(html).not.toContain('原神资料');
    expect(page.screenshot).toHaveBeenCalledWith(expect.objectContaining({ type: 'png' }));
  });

  it('returns a mentioned menu image without requiring authentication', async () => {
    const { puppeteer } = createPuppeteerHarness();
    const service = new GenshinMenuService(puppeteer);

    const reply = await service.queryMenu('1405359129');

    expect(extractAtIds(reply)).toEqual(['1405359129']);
    expect(reply).toContainEqual(expect.objectContaining({
      type: 'img', attrs: expect.objectContaining({ src: expect.stringMatching(/^data:image\/png;base64,/) }),
    }));
  });
});
