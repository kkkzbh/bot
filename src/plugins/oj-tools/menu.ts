import { renderFeatureMenuImage, type FeatureMenuPuppeteerLike, type FeatureMenuView } from '../../shared/feature-menu.js';

export function buildCodeforcesMenuView(): FeatureMenuView {
  return {
    id: 'codeforces', badge: 'CF', title: 'Codeforces',
    subtitle: '查资料 · 看趋势 · 追比赛', triggerKeyword: 'cf',
    footer: '把“用户名”换成你的 CF 账号，例如 cf tourist', columns: 2,
    theme: { primary: '#3877aa', deep: '#244365', soft: '#f2f7fb', glow: 'rgba(56,119,170,.12)', accent: '#d6a447' },
    sections: [
      { title: '资料与排名', icon: 'user', items: [
        { keyword: 'cf 用户名', description: '个人资料卡', icon: 'id-card', accent: true },
        { keyword: 'rating 用户名', description: 'Rating 历史曲线', icon: 'chart' },
        { keyword: 'rank', description: '已收录用户排名', icon: 'list' },
      ] },
      { title: '提交与赛程', icon: 'clock', items: [
        { keyword: 'sub 用户名', description: '最近提交记录', icon: 'list' },
        { keyword: 'ct', description: '即将开始的比赛', icon: 'radar', accent: true },
      ] },
    ],
  };
}

export function renderCodeforcesMenu(puppeteer: FeatureMenuPuppeteerLike) {
  return renderFeatureMenuImage(puppeteer, buildCodeforcesMenuView());
}
