# 异环功能与数据来源调研

日期：2026-10-07。面向本仓库的 Koishi QQBot，首期按国服塔吉多账号设计。国际服、港澳台服和渠道账号的登录及角色可见性需要分别验证。

当前功能契约见[异环使用说明](../features/nte.md)，实现与实测范围见[验证记录](../validation/nte-implementation-2026-10-07.md)。本文保留调研时的来源判断与实施建议。

建议先完成“绑定 → 状态卡 → 账号卡 → 签到”的使用闭环，同时提供无需登录的公告、兑换码和官方配队资料。随后增加角色面板、抽卡统计、探索、成就、载具与房产。塔吉多已有这些功能对应的接口实现线索；公开公告、配队接口和部分官方图片已在调研当日实测可读，账号接口仍需用用户授权的测试账号完成验收。[官方社区](https://www.tajiduo.com/)、[NTEUID 接口实现](https://github.com/tyql688/NTEUID/blob/a4ca7e2cf94e73400d7d160d671b19922fddbbe7/NTEUID/utils/sdk/tajiduo.py)

## 原神功能可以提供的基础

本仓库已有原神菜单、网页绑定与 QQ 确认、状态卡、手动及自动签到、兑换码查询、抽卡记录和解绑；凭据使用共享的加密封装，命令回复有公开展示内容与模型上下文的分离机制。[原神入口](../../src/plugins/genshin/index.ts)、[凭据封装](../../src/plugins/genshin/credential.ts)、[命令上下文契约](../architecture/native-feature-context.md)

异环可以沿用这些交互约定、凭据加密、群功能开关、图片渲染与脱敏机制。接入实现放在独立的 `src/plugins/nte/` 中，塔吉多认证、账号模型、错误码和数据映射由该插件负责。原神的 Cookie 字段、米游社签名、抽卡池类型及“固定三个前瞻码”属于各自提供方的契约。[原神认证类型](../../src/plugins/genshin/types.ts)、[原神兑换码实现](../../src/plugins/genshin/preview-codes.ts)

## 可参考实现

| 项目 | 值得参考的内容 | 采用方式与边界 |
| --- | --- | --- |
| [tyql688/NTEUID](https://github.com/tyql688/NTEUID) | 塔吉多登录与续期、角色档案、双体力、签到、角色详情、探索、成就、房产、载具、抽卡统计、公告及素材映射 | 最主要的接口与字段参考。它是 Python 3.11+ 的 gsuid_core 扩展，需要额外核心运行环境；本项目自行实现 TypeScript 接入。README 标注 GPL-3.0，并单独限制 UI 模板及渲染资源的复制、修改和分发。卡片布局自行制作。 |
| [Candy-QAQ/NTE-Auto-Sign](https://github.com/Candy-QAQ/NTE-Auto-Sign) | 老虎账号登录、塔吉多令牌交换与刷新、社区和游戏签到、云异环时长领取 | 适合交叉核对认证与签到请求；仓库标注 MIT。其 `TOKEN.txt` 账号保存方式、尝试多个 gameId 的逻辑不适合本项目的凭据与确定性数据契约。 |
| [Loping151/TGDSign](https://github.com/Loping151/TGDSign) | 网页登录、多角色、签到订阅、公告、兑换码 | 适合参考交互拆分。README 表示因已有 NTEUID，预计不再继续维护。 |
| [wzyboy/nte-dice-analysis](https://github.com/wzyboy/nte-dice-analysis) | 本地抽卡截图识别、校验去重、PNG 与 XLSX 导出 | 可作为后期截图导入的技术参考；目前仅支持简体中文截图，需处理 OCR 错字、截图完整性和重复记录。 |
| [Golumpa/nte-exporter](https://github.com/Golumpa/nte-exporter) | 从玩家本机游戏流量生成抽卡历史与成就 JSON | 作者仍标记为 prototype，需要客户端抓包环境。可研究其导入格式，首期采用塔吉多查询链路。 |

源码检查基准：NTEUID 为 `a4ca7e2cf94e73400d7d160d671b19922fddbbe7`，提交日期 2026-09-30；NTE-Auto-Sign 为 `38d77e1f7dc784f2baeb49c41cd4352deadf2b24`，提交日期 2026-08-27。搜索摘要可能保留较早版本的功能与素材信息，以上判断以实际读取的代码为准。

## 官方接口与功能范围

塔吉多接口主机为 `bbs-api.tajiduo.com`。调研日的公开社区列表返回异环 `gameId=1289`、`communityId=2`、官方资讯栏目 `id=4`。部分栏目记录仍携带其他历史 gameId，因此游戏身份应取社区与账号角色契约，不能从任意栏目字段推导。[官方社区列表](https://bbs-api.tajiduo.com/apihub/wapi/getAllCommunity)

下表的账号接口来自 NTEUID 当前实现。官方战绩网页的公开 JS 同时包含 `roleHome`、`characters`、探索、成就、房产和载具路径；这说明官方前端也在使用这些接口，但账号查询的成功率、权限和限流仍需实测。[官方战绩页](https://webstatic.tajiduo.com/bbs/yh-game-record/index.html)、[接口实现](https://github.com/tyql688/NTEUID/blob/a4ca7e2cf94e73400d7d160d671b19922fddbbe7/NTEUID/utils/sdk/tajiduo.py)

| 能力 | 接口路径 | 本项目可呈现的内容 |
| --- | --- | --- |
| 登录及续期 | `/usercenter/api/login`、`/usercenter/api/refreshToken` | 绑定、登录状态、重新授权 |
| 账号下的游戏角色 | `/usercenter/api/v2/getGameRoles`、`/apihub/api/getGameRecordCard` | 游戏 UID、角色昵称、区服与默认选择 |
| 账号主页与日常 | `/apihub/awapi/yh/roleHome` | 等级、本性像素、都市活力、今日活跃度、周本剩余次数及收藏总览 |
| 角色详情 | `/apihub/awapi/yh/characters` | 等级、觉醒、属性、技能、弧盘、空幕及驱动块等接口实际返回字段 |
| 探索与成就 | `/apihub/awapi/yh/areaProgress`、`/apihub/awapi/yh/achieveProgress` | 区域进度、分类统计 |
| 房产与载具 | `/apihub/awapi/yh/realestate`、`/apihub/awapi/yh/vehicles` | 已有房产、家具、车辆和改装信息 |
| 抽卡统计 | `/apihub/awapi/yh/gacha` | 分池总抽数、S 级数量、平均值和已出 S 级明细 |
| 社区与游戏签到 | `/apihub/api/signin`、`/apihub/awapi/sign` | 两类签到各自的结果与奖励 |
| 签到状态与奖励 | `/apihub/awapi/signin/state`、`/apihub/awapi/sign/rewards` | 签到日历、连续或累计情况以接口字段为准 |
| 官方配队资料 | `/apihub/awapi/yh/team` | 角色介绍、配队和养成图片；调研日匿名 GET 成功 |
| 官方公告 | `/bbs/wapi/getOfficialPostList`、`/bbs/wapi/getPostFull` | 公告列表、正文、图片、活动时间；调研日匿名 GET 成功 |

### 绑定与会话设计

已检查的实现采用网页登录短信验证，经 `user.laohu.com` 登录后交换塔吉多 `accessToken` 和 `refreshToken`。参考插件发出的二维码可以承载绑定网页链接；首期交互应明确为“打开绑定页完成验证”，官方 App 扫码授权能力另行验证。[登录路由](https://github.com/tyql688/NTEUID/blob/a4ca7e2cf94e73400d7d160d671b19922fddbbe7/NTEUID/nte_login/login_router.py)、[老虎账号接口](https://github.com/tyql688/NTEUID/blob/a4ca7e2cf94e73400d7d160d671b19922fddbbe7/NTEUID/utils/sdk/laohu.py)

推荐流程：

1. 用户发送“异环绑定”，机器人生成一次性网页链接。
2. 用户在网页完成验证，服务端读取该账号的游戏角色列表。
3. 用户选择角色，网页显示一次性确认码。
4. 用户回到原 QQ 会话确认，建立 QQ 身份、塔吉多账号及默认游戏角色之间的关联。
5. “异环账号”显示绑定信息；“异环切换”选择该账号已验证的角色；“异环解绑”撤销关联并按引用关系清理凭据及任务。

只填写 UID 可以保存一个查询目标，账号拥有权需要通过登录与上游角色列表确认。手机号、短信码、令牌和一次性链接应停留在授权链路中；模型上下文只接收绑定结果与公开展示视图。

塔吉多账号、游戏 UID 与可培养角色 ID 应分别建模。账号拥有凭据和设备标识，游戏角色拥有区服及日常数据，人物 ID 用于技能与素材映射。同一账号下的令牌刷新需要合并并发请求，并原子保存轮换后的令牌。NTEUID 已实现按社区账号合并刷新；它将其他位置登录导致的会话失效作为需重新登录的情况处理。[会话实现](https://github.com/tyql688/NTEUID/blob/a4ca7e2cf94e73400d7d160d671b19922fddbbe7/NTEUID/utils/session.py)

应用版本、DS 请求头和设备标识需要用当前登录流程验证。NTEUID 与签到脚本使用的应用版本不同，不能单凭某个仓库中的常量认定线上唯一正确值。[NTEUID 客户端](https://github.com/tyql688/NTEUID/blob/a4ca7e2cf94e73400d7d160d671b19922fddbbe7/NTEUID/utils/sdk/tajiduo.py)、[签到脚本](https://github.com/Candy-QAQ/NTE-Auto-Sign/blob/38d77e1f7dc784f2baeb49c41cd4352deadf2b24/nte.py)

### 抽卡统计的边界

NTEUID 的塔吉多适配模型描述的是各卡池统计与已出 S 级明细，未提供完整逐抽流水，也未保证当前垫抽可用。首期命令建议命名“异环抽卡统计”，展示接口实际提供的数据；记录窗口、平均值定义和抽数口径需要在登录验收时确认。[抽卡数据模型](https://github.com/tyql688/NTEUID/blob/a4ca7e2cf94e73400d7d160d671b19922fddbbe7/NTEUID/utils/sdk/tajiduo_model.py#L536)

该请求没有传入 `roleId`，响应中包含 `roleid`。展示前必须核对响应 UID 与当前所选角色，防止把社区默认角色的统计标到另一个 UID 上。获取时间与上游更新时间也应分别记录。参考适配器使用本机当前时间作为更新时间并将平均值转成整数，这两处不宜直接沿用。[请求实现](https://github.com/tyql688/NTEUID/blob/a4ca7e2cf94e73400d7d160d671b19922fddbbe7/NTEUID/utils/sdk/tajiduo.py#L413)、[统计适配器](https://github.com/tyql688/NTEUID/blob/a4ca7e2cf94e73400d7d160d671b19922fddbbe7/NTEUID/nte_gacha/adapters.py)

TapTap 与小黑盒也有参考适配器，但会增加账号、刷新时机及凭据来源。后期若需要完整历史，可单独设计用户主动导入 JSON 或截图的功能。[NTEUID 抽卡帮助](https://github.com/tyql688/NTEUID/blob/a4ca7e2cf94e73400d7d160d671b19922fddbbe7/NTEUID/nte_gacha/gacha_help.py)

## 建议的实现顺序

下表是本项目的实施建议，账号功能的发布前提为完成真实授权验收。

| 批次 | 用户功能与命令示例 | 验收重点 |
| --- | --- | --- |
| 首批公共功能 | `异环`、`异环公告`、`异环兑换码`，可加 `异环配队 娜娜莉` | 无需绑定；公告有官方来源；兑换码区分已过期、待核实与官方公布且未到期；图片素材可追溯 |
| 首批账号闭环 | `异环绑定`、`异环确认`、`异环账号`、`异环切换`、`异环解绑`、`异环状态`、`异环卡片`、`异环签到` | 绑定属于当前 QQ 用户；双体力、活跃度和周本数据正确；凭据加密；过期会话有明确重新授权入口；两类签到独立报告 |
| 第二批查询 | `异环角色`、`异环面板 娜娜莉`、`异环抽卡统计`、`异环探索`、`异环成就`、`异环载具`、`异环房产` | 角色数据与素材 ID 一致；展示时间可解释；缺失字段显示未提供；抽卡响应 UID 与选择匹配 |
| 第三批便利功能 | 自动签到开关、体力提醒、公告与兑换码订阅、活动日历、养成材料计算 | 用户主动开启；轮询频率有界；提醒去重；日历有官方时区与截止时间；计算使用对应版本的材料表 |
| 进一步扩展 | 截图或 JSON 抽卡导入、云异环时长领取、驱动评分及配装计算 | 分别验证客户端数据格式、独立凭据和评分规则；使用方能理解数据覆盖范围 |

如果只做一个小版本，优先交付“绑定、状态卡、账号卡、签到、公告、兑换码”。角色面板和抽卡统计紧随其后。这样既有日常用途，也能先验证账号会话是否稳定。

## 图片素材与展示设计

### 官方战绩素材

官方战绩前端引用资源根路径：

```text
https://webstatic.tajiduo.com/bbs/yh-game-records-web-source
```

以下映射可从 NTEUID 资源层及官方战绩前端核对。路径区分大小写，载具目录实际拼作 `verhicle`。[资源映射](https://github.com/tyql688/NTEUID/blob/a4ca7e2cf94e73400d7d160d671b19922fddbbe7/NTEUID/utils/resource/cdn.py)、[官方前端](https://webstatic.tajiduo.com/bbs/yh-game-record/index.html)

| 素材 | 相对路径 | 用途 |
| --- | --- | --- |
| 方形头像 | `avatar/square/{avatarId}.PNG` | 账号卡、角色列表 |
| 角色详情图 | `character/detail/{characterId}.png` | 人物面板主图 |
| 属性和阵营 | `character/element/{elementId}.PNG`、`character/group/{groupId}.PNG` | 人物标签 |
| 战技与觉醒 | `character/skill/{skillId}.png`、`character/awaken/{characterId}_{effect}.png` | 技能区、觉醒区 |
| 弧盘 | `character/fork/{forkId}.png` | 装备区 |
| 属性数值图标 | `character/property/{propertyId}.png` | 攻击、生命、暴击等 |
| 探索区域 | `area/wide/{areaId}.png`、`area/small/{areaId}.png` | 区域进度卡 |
| 成就 | `achievement/{categoryId}.png` | 成就分类 |
| 房产 | `realestate/detail/{showId}.png` | 房产收藏卡 |
| 载具 | `verhicle/wide/{showId}.png` | 车辆收藏卡 |

调研日以下四个样例均返回 HTTP 200 且为 PNG：[头像](https://webstatic.tajiduo.com/bbs/yh-game-records-web-source/avatar/square/1.PNG)、[攻击属性](https://webstatic.tajiduo.com/bbs/yh-game-records-web-source/character/property/atk.png)、[战斗成就](https://webstatic.tajiduo.com/bbs/yh-game-records-web-source/achievement/battle.png)、[载具](https://webstatic.tajiduo.com/bbs/yh-game-records-web-source/verhicle/wide/vehicle007.png)。其余路径是已发现的映射规则，需要按真实返回 ID 校验。

### 数据仓库与宣传素材

- [Waifus-Grace/NTE_Assets](https://github.com/Waifus-Grace/NTE_Assets) 包含 `DataTable`、`Localization`、`Text`、`UI`、`UI_Icon`。读取时 README 标注 `1.4.5 (Global)`，适合研究物品 ID、名称与图标关系。国服接入需确认版本匹配；仓库根目录未列出 LICENSE，素材分发条件需要单独确认。
- [tyql688/NteMeta](https://cnb.cool/tyql688/NteMeta) 是 NTEUID 使用的整理后资源仓，适合参考角色、弧盘、物品、攻略和版本日历的组织方式。游戏原始素材、攻略作者图片与插件自制 UI 需要分别记录来源和使用条件。[资源仓接入代码](https://github.com/tyql688/NTEUID/blob/a4ca7e2cf94e73400d7d160d671b19922fddbbe7/NTEUID/utils/resource/git_resource.py)
- [异环官网](https://yh.wanmei.com/main.html) 和官方公告包含角色宣传图、区域图、版本海报，可用于设计横幅与主视觉。此次未确认一个独立、长期稳定且有清晰使用条款的官方创作素材下载包；首期图片以已验证的官方战绩资源为主。
- [官方配队接口](https://bbs-api.tajiduo.com/apihub/awapi/yh/team) 调研日直接返回角色名、头像、说明和多张配队、弧盘、空幕图片，可提供“官方配队参考”入口，并标注抓取时间。

### 适合 QQ 的卡片形式

建议采用都市档案、街区标识和角色身份卡的视觉语言。首屏突出用户最常看的数字，详细收藏和装备拆到对应命令。

| 卡片 | 主要画面 |
| --- | --- |
| 状态卡 | 角色头像，两条独立的本性像素与都市活力进度条，今日活跃度，周本次数，数据获取时间 |
| 账号卡 | 昵称、等级和区服，角色与成就总览，探索进度缩略图 |
| 角色面板 | 立绘、等级和觉醒、重点属性、弧盘与空幕，技能图标 |
| 抽卡统计 | 分池摘要与 S 级获取时间轴，保留小数精度与统计范围 |
| 兑换码卡 | 可复制的独立文字消息，搭配奖励图标、截止时间和来源链接 |

建立按游戏对象 ID 索引的素材清单，保存来源 URL、地区、版本、文件类型、尺寸和内容哈希。下载校验后进入本地缓存，渲染只读取本地受控文件；图片缺失应保留正确名称与明确状态。API 缺失数值使用“未提供”，避免被默认值解释为体力已满或进度为零。

## 兑换码如何获取和维护

### 官方发布作为首要来源

塔吉多官方资讯栏目可以匿名读取，列表与帖子详情提供正文、结构化文本及图片。可按官方账号身份筛选文章，抽取兑换码、奖励、服务器范围和有效期。只有图片的文章需要图片识别并复核后入库。[官方资讯接口](https://bbs-api.tajiduo.com/bbs/wapi/getOfficialPostList?columnId=4&count=20&version=0&officialType=0)、[官方社区](https://www.tajiduo.com/bbs/index.html#/home?id=2)

调研中找到官方 2026-09-24 发布的“黑羽的特别馈赠”：`BLACKBIRDINNTE`，奖励为方斯 × 10000、甲硬币 × 30000、异构单元 × 20，官方标注截止时间为 **2026-10-15 05:59**。截至本报告日期仍处于公告给定期限内，尚未实际兑换验证。这个例子证明可以直接从官方文章获取结构化的兑换码信息。[官方文章](https://www.tajiduo.com/bbs/index.html#/post?postId=495743&id=2)、[官方文章接口](https://bbs-api.tajiduo.com/bbs/wapi/getPostFull?postId=495743)

### 第三方聚合作为发现线索

NTEUID 的兑换码查询读取 `newsimg.5054399.com/comm/mlcxqcommon/static/wap/js/data_173.js`，并按 `is_fail` 字段过滤。它与塔吉多账号接口属于不同来源。[聚合源客户端](https://github.com/tyql688/NTEUID/blob/a4ca7e2cf94e73400d7d160d671b19922fddbbe7/NTEUID/utils/sdk/htnews.py)、[查询逻辑](https://github.com/tyql688/NTEUID/blob/a4ca7e2cf94e73400d7d160d671b19922fddbbe7/NTEUID/nte_code/code_service.py)

调研日该源返回 23 条记录，其中 `PUKALANDGOGO`、`WITCHHOUSE`、`THEWHOOTS` 的文字标签为“9 月 20 日 24 点到期”，`is_fail` 仍为 `0`；同时列表中没有上述官方发布的 `BLACKBIRDINNTE`。直接使用其未失效标志会展示过期码，并遗漏仍处于官方期限内的码。[聚合数据](https://newsimg.5054399.com/comm/mlcxqcommon/static/wap/js/data_173.js)

建议维护独立记录：兑换码、区服、奖励、官方发布时间、生效与失效时间、来源链接、来源发布时间、抓取时间、核实状态。按区服与原始码去重，保留大小写；期限未知的记录进入待核实列表，已知期限按明确时区计算。若官方公告已修改或撤回，保存对应证据并更新状态。

首期可以用官方来源加管理员审核入库，随后补充自动发现和增量更新。第三方 JS 数据按固定格式解析，解析结构变化时报告来源错误。网络失败显示本次获取失败；使用快照时标注快照时间。兑换码查询数量随当前内容变化。

“查看兑换码”可先完整实现。自动代兑需要另行确认官方网页或接口能力、账号权限及响应语义，本次没有取得可作为发布依据的稳定代兑链路。

## 上线前需要验证的事项

1. 用真实授权账号完成网页登录、角色枚举、绑定确认、主动解绑及重新绑定；确认官服与所需渠道角色是否都可见。
2. 验证令牌刷新、并发查询、进程重启和用户在 App 再次登录后的状态，确认会话互相影响的具体行为。
3. 对照官方 App 核对双体力、活跃度、周本次数、人物装备与数据更新延迟；字段缺失必须能区分于真实零值。
4. 签到保留社区、游戏两条独立结果及奖励；明确上游已签到、登录失效、风控、限流和服务故障的不同原因。
5. 对照抽卡统计确认账号身份、窗口范围、S 级明细与平均值；响应 UID 不匹配时停止生成该角色的统计卡。
6. 用真实 QQ 图片显示检查卡片文字、透明立绘、不同昵称长度和多角色数据；将仅用于展示的视图传给模型上下文。
7. 验证兑换码时区、期限未知、明确过期、官方撤回和来源不可用；不以第三方状态字段单独决定有效性。

本次完成源码检查及公开数据、素材请求，未进行账号登录、签到或代兑，也未修改运行时代码。后续实现按仓库要求运行构建和真实界面验证。

## 调研证据

公开请求与搜索快照保存在工作区 `.runtime/research/nte/`，该目录被 Git 忽略。关键文件：

- `public-checks.json`：官网、社区、兑换码源及四种 PNG 素材的响应状态。
- `communities.txt`、`official-posts-window.json`、`team.txt`：官方公开数据。
- `game-record.html`、`game-record.js`：官方战绩前端及引用的资源规则。
- `code-feed.txt`：调研时第三方兑换码状态，用于复核过期标记冲突。
- `assets-tree.json`：素材仓树及对应提交标识。
- `nte-research-*.json`、`nte-extract-*.json`：搜索与页面读取结果。

这些快照用于说明 2026-10-07 的调研依据，实际功能仍应读取当前上游数据。
