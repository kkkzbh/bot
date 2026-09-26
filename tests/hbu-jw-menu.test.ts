import './hbu-jw-fixture.js';
import { describe, expect, it } from 'vitest';
import {
  buildHbuJwCapabilityReference,
  parseCourseQueryCommand,
  parseHbuJwCommand,
  shouldExposeHbuJwCapabilityReference
} from '../src/plugins/hbu-jw/index.js';
import {
  HbuJwMenuService,
  buildHbuJwMenuView,
  renderHbuJwMenuImage,
} from '../src/plugins/hbu-jw/menu.js';
import { createPuppeteerHarness, extractAtIds } from './hbu-jw-fixture.js';

describe('hbu-jw menu module', () => {
  it('only exposes command guidance for likely feature usage', () => {
    const session = (content: string) => ({ content, stripped: { content } }) as never;

    expect(shouldExposeHbuJwCapabilityReference(session('在'))).toBe(false);
    expect(shouldExposeHbuJwCapabilityReference(session('我的成绩有点差，安慰一下我'))).toBe(false);
    expect(shouldExposeHbuJwCapabilityReference(session('你觉得 GPA 重要吗？'))).toBe(false);
    expect(shouldExposeHbuJwCapabilityReference(session('我去教务处拿材料'))).toBe(false);
    expect(shouldExposeHbuJwCapabilityReference(session('课程查询模式识别'))).toBe(true);
    expect(shouldExposeHbuJwCapabilityReference(session('课程查询 软件工程 1'))).toBe(true);
    expect(shouldExposeHbuJwCapabilityReference(session('GPA 怎么查'))).toBe(true);
    expect(shouldExposeHbuJwCapabilityReference(session('教务功能怎么用'))).toBe(true);
  });

  it('describes the exact course query contract for Agent corrections', () => {
    const reference = buildHbuJwCapabilityReference({
      isDirect: false,
      guildId: '100',
      channelId: '100',
    } as never, {
      allowedGroups: new Set(['100']),
      naturalTriggerEnabled: false,
      naturalTriggerGroups: new Set<string>(),
    } as never);

    expect(reference).toContain('总入口：“教务”或“教务系统”');
    expect(reference).toContain('“教务自动化”');
    expect(reference).toContain('群聊中需要 @机器人');
    expect(reference).toContain('课程查询 <课程名关键词或课程号> [课序偏移]');
    expect(reference).toContain('命令名后必须有空格');
    expect(reference).toContain('0 查询课序 01');
    expect(reference).toContain('1 查询课序 02');
    expect(reference).toContain('只使用本学期数据');
    expect(reference).toContain('“成绩”省略 index 时查询本学期');
    expect(reference).toContain('“成绩 0”查询入学第一个有成绩的学期');
    expect(reference).toContain('成绩 <课程名关键词或课程号>');
    expect(reference).toContain('从全部及格成绩中查询本人该门课程');
    expect(reference).toContain('课程号精确匹配');
    expect(reference).not.toContain('hbu_jw_course_guidance_context');

    const guidanceReference = buildHbuJwCapabilityReference({
      isDirect: true,
      content: '选课指导',
      stripped: { content: '选课指导' },
    } as never, {
      allowedGroups: new Set<string>(),
      naturalTriggerEnabled: false,
      naturalTriggerGroups: new Set<string>(),
    } as never);
    expect(guidanceReference).toContain('hbu_jw_course_guidance_context');

    const routedGuidanceReference = buildHbuJwCapabilityReference({
      isDirect: false,
      content: 'saki 选课指导',
      stripped: { content: 'saki 选课指导' },
    } as never, {
      allowedGroups: new Set(['100']),
      naturalTriggerEnabled: true,
      naturalTriggerGroups: new Set(['100']),
    } as never, true);
    expect(routedGuidanceReference).toContain('hbu_jw_course_guidance_context');
  });

  it('parses the trailing course query argument as a sequence offset', () => {
    expect(parseHbuJwCommand('教务自动化')).toEqual({ kind: 'automation' });
    expect(parseHbuJwCommand('教务验证码')).toBeNull();
    expect(parseHbuJwCommand('教务验证码 123456')).toBeNull();
    expect(parseCourseQueryCommand('课程查询 软件工程')).toEqual({
      kind: 'course_query',
      courseQuery: '软件工程',
      sequenceOffsetInput: undefined,
    });
    expect(parseCourseQueryCommand('课程查询 软件工程 0')).toEqual({
      kind: 'course_query',
      courseQuery: '软件工程',
      sequenceOffsetInput: '0',
    });
    expect(parseCourseQueryCommand('课程查询 软件工程 1')).toEqual({
      kind: 'course_query',
      courseQuery: '软件工程',
      sequenceOffsetInput: '1',
    });
  });

  it('parses an optional zero-based semester index for score queries', () => {
    expect(parseHbuJwCommand('成绩')).toEqual({
      kind: 'term_scores',
      mode: 'full',
      semesterIndex: undefined,
    });
    expect(parseHbuJwCommand('成绩 0')).toEqual({
      kind: 'term_scores',
      mode: 'full',
      semesterIndex: 0,
    });
    expect(parseHbuJwCommand('成绩 5')).toEqual({
      kind: 'term_scores',
      mode: 'full',
      semesterIndex: 5,
    });
    expect(parseHbuJwCommand('成绩 -1')).toBeNull();
    expect(parseHbuJwCommand('成绩 999999999999999999999999')).toBeNull();
  });

  it('parses a course name or course number as an own score detail query', () => {
    expect(parseHbuJwCommand('成绩 软件工程')).toEqual({
      kind: 'course_score_detail',
      courseQuery: '软件工程',
    });
    expect(parseHbuJwCommand('成绩 模式识别 与 机器学习')).toEqual({
      kind: 'course_score_detail',
      courseQuery: '模式识别 与 机器学习',
    });
    expect(parseHbuJwCommand('成绩 2023S01003')).toEqual({
      kind: 'course_score_detail',
      courseQuery: '2023S01003',
    });
  });

  it('builds the academic affairs menu with all exposed keywords', () => {
    const view = buildHbuJwMenuView();

    expect(view.title).toBe('教务功能菜单');
    expect(view.subtitle).toBe('发送 教务 查看本菜单');
    expect(view.sections.map((section) => [section.title, section.items.map((item) => [item.keyword, item.description])])).toEqual([
      [
        '账号',
        [
          ['教务绑定', '绑定教务账号'],
          ['教务确认 <确认码>', '网页登录成功后确认绑定'],
          ['教务状态', '检查当前绑定状态'],
          ['教务解绑', '解除教务账号与QQ的绑定，相关加密数据也会清除'],
        ],
      ],
      [
        '查询',
        [
          ['GPA', '计算推免相关GPA，排除艺术类等必修课程'],
          ['成绩 [index]', '省略 index 查本学期；0 查入学首学期，依次递增'],
          ['成绩 <课程名>', '从全部及格成绩中查看本人某门课程详情'],
          ['匿名成绩', '查看本学期成绩，但不显示敏感数据，可查是否出分'],
          ['课程查询', '查看指定课程的分项成绩接口返回'],
          ['选课结果', '查看本学期课程、学分与选课状态'],
          ['课表', '查看这周的课表'],
          ['完整课表', '查看本学期动态课表'],
          ['考试安排', '查看本学期的考试安排'],
        ],
      ],
    ]);
  });

  it('renders the menu view as a PNG image with two visual panels', async () => {
    const { page, puppeteer, getNavigatedHtml } = createPuppeteerHarness();
    const image = await renderHbuJwMenuImage(puppeteer, buildHbuJwMenuView());
    const html = getNavigatedHtml();

    expect(String(image)).toContain('image/png');
    expect(html).toContain('教务功能菜单');
    expect(html).toContain('发送 <strong>教务</strong> 查看本菜单');
    expect(html).toContain('class="campus campus-left"');
    expect(html).toContain('class="campus campus-right"');
    expect(html).toContain('class="panel-title">账号');
    expect(html).toContain('class="panel-title">查询');
    expect(html).toContain('教务绑定');
    expect(html).toContain('教务确认 <span class="param">&lt;确认码&gt;</span>');
    expect(html).toContain('网页登录成功后确认绑定');
    expect(html).toContain('解除教务账号与QQ的绑定，相关加密数据也会清除');
    expect(html).toContain('计算推免相关GPA，排除艺术类等必修课程');
    expect(html).toContain('省略 index 查本学期；0 查入学首学期，依次递增');
    expect(html).toContain('成绩 <span class="param">&lt;课程名&gt;</span>');
    expect(html).toContain('从全部及格成绩中查看本人某门课程详情');
    expect(html).toContain('匿名成绩');
    expect(html).toContain('查看本学期成绩，但不显示敏感数据，可查是否出分');
    expect(html).toContain('课程查询');
    expect(html).toContain('选课结果');
    expect(html).toContain('考试安排');
    expect(html).not.toContain('<table>');
    expect(html).not.toContain('提示：');
    expect(page.screenshot).toHaveBeenCalledWith(expect.objectContaining({ type: 'png' }));
  });

  it('returns a mentioned menu image without requiring authentication', async () => {
    const { puppeteer } = createPuppeteerHarness();
    const service = new HbuJwMenuService(puppeteer);

    const reply = await service.queryMenu('1405359129');

    expect(extractAtIds(reply)).toEqual(['1405359129']);
    expect(reply).toContainEqual(expect.objectContaining({
      type: 'img', attrs: expect.objectContaining({ src: expect.stringMatching(/^data:image\/png;base64,/) }),
    }));
  });
});
