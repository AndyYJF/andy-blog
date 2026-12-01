# 自研 CMS 文档

2026-10-19 对齐至实现提交 `30ecaf2`（已上线，现保存在 GitHub 实现分支）。自研 CMS 已是生产写作端，Typecho 停止保留；文章、闲话、独立页分开管理，Joe 编辑器、前端实时预览、草稿自动保存、12 小时登录及关于/友链专用编辑已上线。

2026-12-01 的线上对象与源码对应关系见[部署来源与构建入口](deployment-sources.md)。10 月上线时核验的镜像、release、CDN 和 P5 边界见 **[当前状态](status.md)**。日期报告记录对应部署时点，不能用其中旧镜像或 release 作为下一次操作默认值。

| 文档 | 用途 |
| --- | --- |
| [Typecho 流程补齐](typecho-parity-2026-10-19.md) | 2026-10-19上线增量：修改草稿、HTML/历史草稿、定时重建及管理操作；已验证并上线 |
| [本次上线](deployment-2026-10-19.md) | 2026-10-19应用/消费者/私有表/构建源/预览源与公开验证回执 |
| [当前状态](status.md) | 唯一汇总入口：已上线行为、最近核验版本、提交与部署关系、剩余事项 |
| [内容与译文发布管线](publication-pipeline.md) | 英文发布消费者、全站译文入口、固定构建源码与永久路由登记 |
| [本地运行与接口](local-runbook.md) | 配置、认证、Joe/闲话/独立页编辑、两种预览、队列、CLI及测试注意事项 |
| [关于与友链编辑](managed-pages-2026-10-14.md) | 线上初始数据、page_config、四个中英文页面、部署与回滚 |
| [原版 Joe 移植](joe-editor-port-2026-10-14.md) | 原资源复用、支持的工具、访客渲染边界 |
| [Joe 完整冒烟及部署](joe-editor-smoke-2026-10-14.md) | 隔离验证与 Joe/发布/会话/删除等后续部署记录 |
| [独立页入口](standalone-pages-2026-10-14.md) | 分开列表、分类默认值及首次应用部署证据 |
| [阶段历史](progress.md) | 从本地实现到生产切换的阶段记录，最新状态见 status |
| [上线观察与隔离回迁](observation-2026-10-13.md) | 2026-10-13 三处入口/CDN及恢复证据，P5观察要求 |
| [正式切换记录](production-cutover-2026-10-13.md) | 首次切换、状态显示修复及当时回滚点 |
| [生产准备记录](production-preparation-2026-10-12.md) | 切换前只读库存与候选配置历史 |
| [上线准备历史](launch-readiness.md) | 首次上线的准备与验收清单，非当前待部署列表 |
| [切换与回迁手册](cutover-rollback-runbook.md) | 停写、完整排空、来源成组切换与恢复 |
| [数据契约](contracts.md) | 私有构建快照/迁移包、保真、序列与对拍 |
| [初始样本库存](inventory.md) | 本地样本记录；生产库存以准备/切换报告为准 |
| [完整方案 v2](design-v2-2026-10-10.md) | 2026-10-10 设计基线 |
| [Agent 执行计划 v2](agent-plan-v2-2026-10-10.md) | P0–P5 阶段要求，不代表全部阶段完成 |

先读 [根 AGENTS.md](../../AGENTS.md)，再查当前状态与操作手册。两份 v2 及桌面原稿保留历史设计意义；源码和已记录的实际行为决定运行说明。正文、未知字段、迁移材料和认证备份的保留边界不变。通用发布与译文 outbox 分开；构建与内容备份必须明确选择 CMS 来源。snapshot 也可能含草稿，必须私有存放，不提交 Git或暴露给访客。

实现入口：[CMS](../../cms/)、[统一快照导出](../../scripts/export-content-snapshot.js)、[迁移来源](../../scripts/lib/cms-source.js)、[导入/回迁](../../scripts/lib/cms-import.js)、[影子构建](../../scripts/shadow-cms-build.js)、[构建入口](../../host/blog-rebuild-1panel.sh)、[内容备份](../../host/backup-content-github.sh)、[正式预览服务](../../host/cms-preview/server.mjs)。

关联：[项目 README](../../README.md)、[静态站历史规划](../plan.md)、[既有 i18n 方案](../i18n-plan-v2-2026-09-26.md)、[i18n 最终报告](../i18n-final-report-2026-09-27.md)、[译文撤回手册](../i18n-withdrawal-runbook.md)。历史验证保留其原范围，不替代最新 release、真实设备或外部服务的复验。
