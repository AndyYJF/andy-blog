# 自研 CMS 文档

方案 v2（2026-10-10），实施更新2026-10-13。**生产 CMS authoring；当前静态release `20261013T114104Z-4df7482c`，previous `20261013T074102Z-c53bf3d9`。** 文章/闲话独立编辑，草稿自动保存、公开手动保存，正式passkey保留。生产切换、图床、私有正式预览、72条遗留映射及自动同步、三处855次请求、421个阿里云刷新/预热对象和隔离恢复验证已完成。P5的14天真实使用观察仍在进行，最早2026-10-27；原生后台视觉及实体认证恢复未验证。实现提交8995f57已本地保留，未推送；状态标签误判已修复并部署，详情见观察记录。

| 文档 | 用途 |
| --- | --- |
| [原版Joe编辑器移植](joe-editor-port-2026-10-14.md) | 本地原资源复用、功能边界及试用证据 |
| [实施进度](progress.md) | 当前实现、测试证据、限制与未完成事项 |
| [上线观察与隔离回迁](observation-2026-10-13.md) | 当前release、遗留映射、CDN与恢复证据及观察边界 |
| [正式切换记录](production-cutover-2026-10-13.md) | 实际上线、验证、服务恢复与剩余边界 |
| [生产准备记录](production-preparation-2026-10-12.md) | 已核查的真实环境、候选配置与执行顺序 |
| [上线准备](launch-readiness.md) | 当前可试用版本、验收点与生产执行顺序 |
| [本地运行与接口](local-runbook.md) | 配置、认证、编辑、预览、队列和 CLI |
| [切换与回迁手册](cutover-rollback-runbook.md) | 生产准备、完整排空、来源成组切换与回滚 |
| [数据契约](contracts.md) | 私有构建快照/迁移包、完整保真、序列与对拍 |
| [库存](inventory.md) | 已核对的本地样本及生产待核对项 |
| [完整方案 v2](design-v2-2026-10-10.md) | 保留的目标与设计选择 |
| [Agent 执行计划 v2](agent-plan-v2-2026-10-10.md) | P0–P5 阶段要求与实施边界 |

先读 [根 AGENTS.md](../../AGENTS.md)，再查实施进度和对应手册。两份 v2 是设计基线；桌面原稿仅作历史资料。实现保留 Typecho 兼容列名、原文、未知字段和完整迁移包；通用发布与译文 outbox 分开；正式构建与内容备份共用明确来源。构建 snapshot 也可能含源草稿，必须私有存放。

核心入口：[cms](../../cms/)、[统一快照导出](../../scripts/export-content-snapshot.js)、[迁移来源](../../scripts/lib/cms-source.js)、[导入/回迁](../../scripts/lib/cms-import.js)、[影子构建](../../scripts/shadow-cms-build.js)、[构建入口](../../host/blog-rebuild-1panel.sh)、[内容备份](../../host/backup-content-github.sh)、[正式预览服务](../../host/cms-preview/server.mjs)。

关联：[项目 README](../../README.md)、[静态站历史规划](../plan.md)、[既有 i18n 方案](../i18n-plan-v2-2026-09-26.md)、[i18n 最终报告](../i18n-final-report-2026-09-27.md)、[译文撤回手册](../i18n-withdrawal-runbook.md)。历史完成项保留原范围，不当作新 CMS 的生产证明。

- [Joe 编辑器完整冒烟测试（2026-10-14）](joe-editor-smoke-2026-10-14.md)：真实 API/隔离 SQL、完整 Astro 预览与两项修复证据。

- [独立页管理入口与验证](standalone-pages-2026-10-14.md)

- [关于与友链 CMS 编辑及线上基线](managed-pages-2026-10-14.md)
