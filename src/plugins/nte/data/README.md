# 异环养成数据

`character-growth.ts` 是供计算使用的固定版本数据：每级经验、经验书经验值、角色名称/别名与突破材料。未包含图片、作者模板或完整游戏数据表。

来源与每个输入文件的提交、SHA-256 保存在生成数据的 `sources` 中。主体使用 [NTE_Assets](https://github.com/Waifus-Grace/NTE_Assets) 的 1.4.5 Global 提交 `cef09a29d4d92c7b1e0b950d89ba8c75b1c529e7`；25 个角色的突破材料与 [NteMeta](https://cnb.cool/tyql688/NteMeta) 提交 `1e845660f3c29ffba25dfd97cd46ab2314cdfc2b` 逐项交叉核对。

升级表第 N 行表示升到 N 级所需经验；经验消耗计算使用 `(当前等级, 目标等级]` 的行。突破表按跨越的等级上限选择，区间为 `[当前等级, 目标等级)`。材料币仅包含突破表列出的消耗。

刷新数据：

```bash
node src/plugins/nte/data/generate-character-growth.mjs
pnpm test tests/plugins/nte/materials.test.ts
pnpm build
```

版本升级时先明确修改生成器中的提交与版本，审阅上游字段和经验/突破含义，再生成数据。生成器验证关键输入哈希、等级完整性及独立来源的一致性；输出总校验和由运行时再次验证。新角色若缺少任一必要资料，生成直接失败。生成需要访问上述公开来源与官方配队名称接口。

Global 与国服资料可能有差异，计算结果始终显示资料版本与范围。
