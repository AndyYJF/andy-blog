# CMS 数据契约与工具

实现入口：`scripts/lib/cms-contract-definitions.js`；checked-in JSON Schema 由 `node scripts/generate-cms-contract-schemas.js` 生成。当前版本：build snapshot `schemaVersion:2`，private migration manifest `migrationPackageVersion:1`。

构建快照严格定义顶层、SQL 标量类型和真实主键；保留 nullable、原文与开关原类型。头中的 draft 指针允许不在 approved-only versions；approved 指针必须匹配同 cid/locale 的 version，额外历史/未批准正文拒绝。源草稿依旧由 sync 的既有公开筛选规则过滤。快照本身包含草稿/私有原文，整体必须按私有构建输入保护，不能发布或提交 Git。

私有包目录含最后写入的 `manifest.json`、`tables/<logical-table>.json` 和可选 `assets/`。manifest 指定 source kind/identity/readMode/epoch、表列/主键、完整文件 hash/行数/主键范围、源序列及读取时点、保留身份和 uploads 清单。包不能覆盖重用；失败重跑导出至新目录。校验包含路径 realpath（拒绝越界）、完整性、重复键、列一致、序列和引用；已删除源文的 i18n 历史要求 source_state 和显式保留 CID，旧 hook 的 visibility 未必是 deleted，不能据此丢弃历史或假造 contents 行。manifest 完成不代替数据库事务/冻结保证。

序列按精确十进制保存。导入 next ID 下界是源 next、目标旧 next、最终主键 max+1、保留身份 max+1 的最大值；包不得把 max(行)+1 当源计数。CID/MID 的保留身份包含 route/meta 全部键，其他身份域由库存映射定义。镜像/回迁不能下调。比较默认无忽略；显式 lease reset 仅允许 leased→queued 和清 owner/until，序列提升另报告，业务字段不忽略。

## 修改草稿兼容增量（2026-10-19已上线）

2026-10-19增加私有 working_drafts 表：原稿 CID、base_revision、副本 revision（使用既有变更日志的持久化序列，丢弃重建不复用）、完整 row/fields/metaIds JSON 和 modified。普通构建快照不包含该表；完整 CMS 私有迁移包包含它并保留其 CID。保存副本不改公开状态，明确发布使用双版本校验及正常内容发布事务。根 page_draft 与可选 parent 列进入两种来源的快照适配，公开输出仍仅收录符合条件的 post/page。版本号保持 snapshot v2 / private manifest v1。具体流程与恢复证据见[补齐报告](typecho-parity-2026-10-19.md)。

私有副本可携带可信 legacySource，载入时校验原父稿/子稿/副本版本，保护父稿路由字段；原子稿不更改。历史未知字段与额外列以服务端基线保留并只读校验。publication_schedule 私有表保存 CID/due_at，完整迁移包及保留CID包含它，公开snapshot不包含该计划表；到期只写发布变更/队列，不改公开正文修订。

## 关于与友链配置

2026-10-15 对齐实现 `95f7245`。构建快照/私有迁移包版本不因这项功能改变；关于和友链配置保存在既有 fields 表的一行：`name=page_config`、字符串 JSON。JSON 有 `version:1` 和 `kind:about|friends`，结构、长度与链接协议由[共享校验器](../../scripts/lib/managed-pages.js)验证。该字段仅适用于路由匹配的 page，已初始化后不能通过省略字段直接移除。

通用迁移/修订保留此字段原值和旧页面正文。同步时校验并投影为 pages 的 `frontmatter.pageConfig`，四个中英文关于/友链页面读取相同配置；未初始化才使用已核对的线上兜底，不用旧正文或 friends.json 覆盖用户保存。整页预览采集比较配置原值，配置单独变化也返回冲突，不能只比较标题和正文。完整包与数据库恢复保留认证/历史，公开静态输出仅使用所需页面配置，私有快照仍不可公开。

使用、初始化验证及回滚见[关于与友链编辑](managed-pages-2026-10-14.md)，最近核验部署见[当前状态](status.md)。

| 工具 | 使用 |
| --- | --- |
| normalize-legacy-snapshot.js | `node scripts/normalize-legacy-snapshot.js snapshot-EPOCH.json new.json`；只接受旧 snapshot 命名，另写 report，不改原文件；附件等过滤只是构建契约升级 |
| validate-snapshot.js | `node scripts/validate-snapshot.js file.json` |
| validate-migration-package.js | `node scripts/validate-migration-package.js package-dir` |
| compare-snapshots.js | `node scripts/compare-snapshots.js a.json b.json --report private-report.json` |
| compare-migration-state.js | `node scripts/compare-migration-state.js a-dir b-dir --report private-report.json`；可明确使用 `--allow-lease-reset` |
| compare-dist.js | `node scripts/compare-dist.js a-dir b-dir --report private-report.json`；逐文件 sha256/缺失、拒绝 symlink，当前不支持归一化，不默认忽略任何文件 |

校验通过退出0；差异/无效退出1。报告可能包含私有正文差异，须放受限目录，不提交 Git，不放静态站。正常 stdout 仅给计数，不输出正文/密码。当前工具不连接或修改生产数据库。
