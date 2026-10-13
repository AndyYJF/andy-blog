# CMS 数据契约与工具

实现入口：`scripts/lib/cms-contract-definitions.js`；checked-in JSON Schema 由 `node scripts/generate-cms-contract-schemas.js` 生成。当前版本：build snapshot `schemaVersion:2`，private migration manifest `migrationPackageVersion:1`。

构建快照严格定义顶层、SQL 标量类型和真实主键；保留 nullable、原文与开关原类型。头中的 draft 指针允许不在 approved-only versions；approved 指针必须匹配同 cid/locale 的 version，额外历史/未批准正文拒绝。源草稿依旧由 sync 的既有公开筛选规则过滤。快照本身包含草稿/私有原文，整体必须按私有构建输入保护，不能发布或提交 Git。

私有包目录含最后写入的 `manifest.json`、`tables/<logical-table>.json` 和可选 `assets/`。manifest 指定 source kind/identity/readMode/epoch、表列/主键、完整文件 hash/行数/主键范围、源序列及读取时点、保留身份和 uploads 清单。包不能覆盖重用；失败重跑导出至新目录。校验包含路径 realpath（拒绝越界）、完整性、重复键、列一致、序列和引用；已删除源文的 i18n 历史要求 source_state 和显式保留 CID，旧 hook 的 visibility 未必是 deleted，不能据此丢弃历史或假造 contents 行。manifest 完成不代替数据库事务/冻结保证。

序列按精确十进制保存。导入 next ID 下界是源 next、目标旧 next、最终主键 max+1、保留身份 max+1 的最大值；包不得把 max(行)+1 当源计数。CID/MID 的保留身份包含 route/meta 全部键，其他身份域由库存映射定义。镜像/回迁不能下调。比较默认无忽略；显式 lease reset 仅允许 leased→queued 和清 owner/until，序列提升另报告，业务字段不忽略。

| 工具 | 使用 |
| --- | --- |
| normalize-legacy-snapshot.js | `node scripts/normalize-legacy-snapshot.js snapshot-EPOCH.json new.json`；只接受旧 snapshot 命名，另写 report，不改原文件；附件等过滤只是构建契约升级 |
| validate-snapshot.js | `node scripts/validate-snapshot.js file.json` |
| validate-migration-package.js | `node scripts/validate-migration-package.js package-dir` |
| compare-snapshots.js | `node scripts/compare-snapshots.js a.json b.json --report private-report.json` |
| compare-migration-state.js | `node scripts/compare-migration-state.js a-dir b-dir --report private-report.json`；可明确使用 `--allow-lease-reset` |
| compare-dist.js | `node scripts/compare-dist.js a-dir b-dir --report private-report.json`；逐文件 sha256/缺失、拒绝 symlink，当前不支持归一化，不默认忽略任何文件 |

校验通过退出0；差异/无效退出1。报告可能包含私有正文差异，须放受限目录，不提交 Git，不放静态站。正常 stdout 仅给计数，不输出正文/密码。当前工具不连接或修改生产数据库。
