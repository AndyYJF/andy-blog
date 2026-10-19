# CMS 切换与回迁操作手册

更新 2026-10-15。生产已使用 CMS authoring；P4 切换完成，P5 观察尚未完成。最近核验部署见[当前状态](status.md)，2026-10-13 隔离恢复证据见[上线观察记录](observation-2026-10-13.md)。本手册描述未来切换/恢复流程，不自动授予新的生产执行授权。执行前确认当次授权覆盖目标数据库、上传文件、服务配置和内容来源；发布/CDN操作另按项目规则执行。

## 执行前形成可审查记录

记录当前源码 revision、数据库 identity、全部兼容表 SHOW CREATE/引擎/列/索引/触发器、源序列和实际计数、CID/MID 路由保留身份、i18n 指针/任务/租约/outbox、uploads 根目录/hash/访问路径。确认 Typecho 作者 UID，设置 CMS_COMPAT_AUTHOR_ID。不迁移 Typecho 用户、认证、options 或插件密钥。

当前 exporter 支持普通列、BTREE 索引和已登记 SQL 类型；遇到生成列、ON UPDATE、特殊索引或触发器须停止并制定显式迁移。exporter仅识别已核对的历史评论表三条BEFORE INSERT/UPDATE/DELETE固定SIGNAL拒写触发器：评论表在迁移范围之外，留在原Typecho库且不替换；缺少事件、不同语句或其它表的触发器仍拒绝。SELECT-only账号未必能完整看到触发器，冻结后需由DBA独立核对。未知业务表不自动当作兼容数据；附加插件数据逐项决定。非法 orphan、损坏历史引用和超出安全整数的构建 ID 必须修复或给出受审查映射，不能静默裁掉。

私有备份涵盖数据库、uploads、认证材料、CMS TOTP 加密密钥、发布控制文件和源配置。预先验证可读与恢复。原 Typecho 停写保留到回滚窗口结束。临时 DDL 账号、CMS DML 账号、两种来源 SELECT 账号、worker/outbox/观察账号分开；正式运行撤销临时权限。

Compose、systemd及代理部署已在真实Docker/off-box验证，具体安装配置以私有回执为准；仓库示例仍须按目标环境核对。off-box 安装完整只读源码和三份依赖、Playwright Chromium 与其系统依赖；私有预览工作目录归专用用户，0700、文件0600。systemd 的 Node 路径和2GB限额按实际容量核对。将预览服务放独立 origin，不与公共静态根合用；代理不能记录带 capability 的路径。CMS 正确覆盖代理客户端头，TLS/cookie/CSP、passkey RP_ID 和真实设备均需实测。

## 正向切换

1. 暂停 Typecho 管理写入、新的 rebuild-api 入队、自动和手动重建入口、两类 outbox 消费、译文 worker、观察任务、内容备份计划。保留队列与租约，不清空。CMS 维持 mirror/maintenance。阻止人工绕过服务直接启动发布脚本。
2. 运行 `scripts/quiesce-cms-builds.js` 默认 dry-run 检视参数，再用 `--execute --enqueue-paused`。它创建 source-transition 标记，停止并 mask path、mask service，等待完整 service 生命周期退出，包括拉回、切换和上线观察。超时保留冻结状态。既有七类 pending/dirty/current-job/retry/spool 状态和 hash 写入私有 receipt；不直接删除 `.building` 当作排空证明。
3. 检查真实 off-box 子任务也已结束、未留可回传并切换的在途产物；若主机 service 失败但远端仍工作，先受控停止并记录。receipt 不能代替远端检查。
4. 停写状态导出新的 `export-typecho-migration.js` 完整包，私有目录与上传根映射正确。先校验包、执行 importer dry-run，再以精确 `--target-db`、`--execute --frozen-target` 导入新库。已有 uploads 不同 hash 必须有位于公开根之外的 `--uploads-backup-root`；备份排他创建、不覆盖重试时的原始备份。旧表被保留，未完整完成时 runtime 为 importing，禁止写作。
5. 导入后导出 CMS 包，运行 compare-migration-state。逐行兼容数据与 schema 相同，序列提升单列报告。leased→queued 只在显式 `--reset-leases` / `--allow-lease-reset` 时接受；不能忽略业务差异。确认资产 hash、所有权、读取权限及旧 URL 实际可读；本地复制测试没有验证生产文件权限。
6. 以相同 epoch、路由基线和输入状态执行 shadow。冷 Mermaid 若有差异，保留原报告并共享冻结 Map+SVG 作为相同输入重新比较；不以差异白名单掩盖输出。检查 Markdown、路由/lastmod/manifest/英文选择与预渲染报告、完整 dist。只有完全相同或逐项批准的真实原因才可继续。
7. 暂停全部消费者时，将正式导出、内容备份、worker 前缀、两个 outbox、观察账号及 manifest 来源作为一组切换。`CONTENT_SOURCE=cms`，CMS 只读参数为 `CMS_READ_DB_*`；缺失/连错立即失败，无 Typecho fallback。正式 exporter 要求 authoring；shadow 用明确 `CMS_EXPORT_PURPOSE=shadow`，不能拿镜像快照替代正式来源。
8. 用 set-mode 明确开启 authoring，再从已切换来源生成全新快照。运行 resume-cms-builds 默认 dry-run 后，提交原 quiesce receipt、新 snapshot 和 `--source-group-verified`。该工具检查快照时间、来源和 digest，把旧请求对账成一次新来源请求，归档旧控制状态，才解除 mask/恢复 path。保存恢复 receipt；失败按原 receipt 重试，不手删标记。
9. 按授权恢复两个 outbox、worker、观察、备份和 enqueue。执行已批准构建/发布，核对源码、中文页面以及英文 exact-version 上线观察和 CDN。CMS 的 accepted 只说明 API 接收，不能写成中文修订已上线。

命令的精确选项以各 CLI dry-run 返回为准；使用 Git Bash，把选定的绝对路径和目标名称写入脚本再执行。所有 receipt/package/report 私有存放，不提交 Git或暴露给访客。

## 静态/应用回退与完整回迁

访客 previous 仅是静态产物回退点，CMS 镜像回退也不等于数据回退；两者都不会自动还原 page_config、文章修订、账号或来源配置。关于/友链已接通配置编辑，应保留初始化前字段与完整修订，必要时通过正常修订/保存恢复；不要用旧正文替代新配置或重置修订号。实际目标取自操作前核验的私有回执及当前指针，不硬编码历史报告里的 release。

## 回滚含 CMS 写入的新状态

不能直接启动旧 Typecho 库：它缺少切换后的新增、编辑、删除与翻译审批。

2026-10-13隔离原生HTTP演练另发现I18n回调参数兼容问题。[已验证源码补丁](../../typecho/usr/plugins/I18n/Plugin.php)须在停写窗口安装到回迁目标，PHP语法/插件hash与原生草稿保存、删除及审批复验通过后再开放写入。原停止Typecho未安装此补丁；私有验证副本及hash见[观察记录](observation-2026-10-13.md)。隔离HTTP成功不替代目标浏览器视觉与实体认证恢复验证。

先将 CMS mode 设置 maintenance，冻结全部管理员和消费者、入队、备份与观察；按同一 quiesce 流程排空完整发布生命周期和远端任务。导出当前 CMS 完整迁移包和独立私有数据库/认证备份。用 `restore-cms-to-typecho.js` dry-run 检查目标，明确 `--backup-confirmed --execute --frozen-target --target-db` 后恢复兼容表与上传文件。CMS 专属修订、认证和通用 outbox 留在私有 CMS 备份，不塞入 Typecho。

回迁再次比较兼容行/schema/hash，目标 next ID 不得低于源 next、目标旧 next、最大现存/保留身份+1。确认删除行没有复活，批准/禁用译文与 publication ledger 没回退。原 Typecho 用户/作者与插件配置由原环境保持；用原生 Typecho 后台验证新增、保存、附件访问和审批，本地 SQL 往返不能替代这一项。

全部来源/worker/outbox/观察/备份配置切回 Typecho，导出当前 Typecho 新快照，再通过原 receipt resume 对账。CMS 保持 maintenance，关闭通用 outbox consumer。恢复 Typecho 管理写入及所需消费者，观察一次全新构建；保留 CMS 私有备份和 Typecho 原表备份到窗口结束。回滚失败留在冻结状态并从 receipt/保留表恢复，不同时开放两个写入端。


## 历史：2026-10-13 首次正式部署与收尾

- CMS：https://cms.andy-y.cn/ ，文章/闲话独立入口；整页私有预览：https://preview.andy-y.cn/ ，图床 https://tc.andy-y.cn/ 。正式 passkey 保留1份，没有重新初始化；原 Typecho 写入端停止且 restart=no。
- 不可变 CMS 运行镜像来源 tree `1925c8b934d30810823c953201e8656155e70f6f`；LF 包 SHA256 `6ddd95dc7304bee88e15ff1869cb9e8f0209e13292372c8fc9126deeacba76df`。运行镜像 `andy-blog-cms:cms-1925c8b934d3`；后续宿主备份脚本及文档改动不改变 CMS 应用代码。源为未提交 tree，不是 Git commit。
- 静态 release `20261013T074102Z-c53bf3d9`，previous/立即回滚目标 `20261009T132111Z-83fd9af8`。完整 checksum、同一 nginx policy、真实 off-box 构建/render/RSS/Stage4 检查通过；保留原301和评论启用状态。源站/公网30项200/301/404语义检查通过，包含两类列表/文章/闲话详情、搜索、sitemap/RSS、评论读取和遗留重定向；这不是完整双 CDN 三地证明。
- 冻结导入全量回读零差异；真实 shadow：48内容、6data、322dist与4份译文清单全字节相等。恢复回执保留218个历史/控制条目，改用新 CMS 只读快照协调，不重用旧 Typecho 快照。
- 职业规划 CID141仍是 `post_draft/status=publish/parent=0` 的工作草稿；前端按type显示草稿，公开路由/文章列表没有它。正式预览仅修改私有构建副本，HTML/CSS/两张 Mermaid SVG与禁脚本 CSP已验证，SQL未改。
- 备份明确导出 CMS 快照，Markdown生成阶段清空旧 DB_* 输入并使用专用0700可写同步缓存，避免重新查默认 Typecho 表或写只读镜像目录。真实备份成功：已发布 posts/pages/moments 推送 AndyYJF/andy-blog-content，提交 `8396ac1`；私有快照、数据库转储及认证材料不进入该仓库。备份定时器恢复。
- 用户单独授权阿里云当前及后续 CMS 自动刷新/预热：388刷新、30预热；task `33587480760` / `33587480781`，查询418对象均 Complete/100%。ENQUEUE_CDN恢复1；未调用Cloudflare清理，整体edge不标成已完成多地验证。
- rebuild path/API、通用 outbox、既有译文 worker、预览服务/隧道与备份timer已恢复；Node24供宿主新CLI使用，i18n原提供商/模型保持。宿主可执行清单还需包括 `host/aliyun-cdn-release.sh`（0750）。
- 回滚材料、原数据库、完整冻结dump、含正式认证的私有 CMS dump和旧 builder image保留。切换期间 retention临时1000/8760h，实际删除0；后续整理须按明确范围进行。原生 Typecho生产回迁演练和过期私有预览工作区归档仍需单独处理，不能把这次上线写成整个P5全部完成。
