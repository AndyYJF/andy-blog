# CMS 生产准备记录

> 文档定位（2026-10-15）：本页为 2026-10-12 切换前库存与计划，Typecho 运行、图床令牌待创建及生产未切换等描述只对应当时。后续已获授权切换，本文不作为重新执行的授权。 [当前状态与版本](status.md)。

2026-10-12。用户授权“准备上线”，确认后台 cms.andy-y.cn、图床 tc.andy-y.cn、整页预览 preview.andy-y.cn。本轮完成本地修复、生产只读核查、源码候选及配置模板；没有上传生产、创建生产数据库、改服务/反代/DNS/CDN、切换内容源或推送代码。

## 已确认的现状

| 项目 | 本次只读证据与决定 |
| --- | --- |
| 来源与版本 | Typecho 1.2.1 和 MySQL 8.4.5 正在运行；生产源码是实施基线的祖先，远端 main 仍与基线一致 |
| 内容库存 | 精确分组计数：文章24、独立页4、历史子草稿3、附件3；contents 下一ID145、metas下一ID17；新 CMS 作者 UID1 |
| 容量 | VPS磁盘空余约7.8GiB、内存可用约618MiB；离机构建机磁盘约32.5GiB、内存可用约1.6GiB。正式构建不放VPS；镜像构建与单任务正式预览放off-box，CMS运行资源需在候选实测 |
| Node | VPS为18，off-box为26；新CMS镜像固定Node24.16.0。host导出/备份也需提供独立受支持的Node运行时，不能继续默认使用VPS Node18 |
| 发布状态 | 当前301、评论enabled、CDN edge-pending；本次不改变这些状态。重建watcher运行，最近service成功且无在途任务 |
| 内容备份 | timer运行，但service失败203/EXEC；脚本存在、LF换行、模式0664不可执行。授权部署时恢复精确执行位0750，然后单独验证备份产物与恢复 |
| 历史评论 | 仅三条已核对的BEFORE INSERT/UPDATE/DELETE拒写触发器；评论表不在CMS迁移范围，始终原位留在Typecho库 |
| 旧附件 | 三张PNG、合计2,214,827字节、无软链接；OpenResty已挂载宿主/www目录。迁入时复制到专用静态目录，原/usr/uploads地址继续可读 |
| 入口与图床 | CMS现经反代到回环Typecho；图床HTTPS可达，首页302到登录，GET上传端点405。仅证明入口/路由存在，真实Bearer上传与返回地址仍需专用令牌验证 |
| 整页预览 | off-box尚无cms-preview服务；采用独立preview.andy-y.cn。DNS/TLS及服务安装均待授权执行 |

## 本地修复及证据

保留服务端预览过去会为每次请求启动完整Astro/Shiki模块，冷启动成本挤占10秒期限。现与浏览器worker共用轻量交互processor，不加载完整构建/图片尺寸/歌曲网络/Playwright；仍保留独立worker、内存/尺寸/取消/时间限制。真实HTTP预览200、畸形CSRF403，用户凭据保留；对应隔离预览测试及浏览器工具栏/数学/图表/主题/自动保存复验通过。

迁移库存检查仅接受本次核对的三条历史评论拒写规则，必须同表、BEFORE、完整三事件、固定单条SIGNAL语句；缺失事件、改写正文、未知触发器仍拒绝。内容迁移不导入/替换评论表。真实隔离MySQL验证迁入、重复镜像、回迁，并确认原评论及触发器名称/定义完全保留，三类写入继续被1644拒绝。SELECT-only账号可能看不到触发器，生产冻结后仍由DBA重新核对，不能把空查询当无触发器。

生产原表title/slug/name为VARCHAR150、密码VARCHAR32。保存前新增按当前实际CHAR/VARCHAR宽度校验，超限返回422并保留输入，避免迁入后发生SQL500或部分写入；隔离SQL验证边界值、失败事务和修订不变通过。

## 已准备的配置与候选

- [部署环境模板](../../host/cms-v2/deployment.env.example)：正式origin/RPID、作者UID、图床地址、隔离DB角色、禁用发布默认值。
- [1Panel代理与旧附件片段](../../host/cms-v2/locations.conf.example)：在保留现有TLS配置下替换CMS上游，覆盖转发客户端头，保留只读静态旧附件。
- [独立预览Caddy片段](../../host/cms-v2/preview.caddyfile.example)：不记录含capability的访问路径。
- [Compose](../../compose.selfhost-cms.yml)、[镜像](../../docker/cms/Dockerfile)、[预览service](../../host/cms-preview/cms-preview.service)。

本地候选由独立临时Git索引生成LF blob归档，有Git tree标识、归档SHA-256、逐文件SHA-256及执行位清单；明确标记为未提交tree，不冒充Git commit。排除整个secrets/、backups/、planning、依赖、构建与缓存目录，保留原工作区/暂存区。包和清单存放ignored私有运行目录，部署前复验精确hash和文件清单。

## 下一轮执行顺序

1. 准备专用图床令牌、独立DB角色/密钥、CMS与预览域名配置。用户尚未创建图床专用令牌，取得私有文件后才验证真实上传。隔离新库建议andy_cms，创建前重新确认未占用；运行账户仅DML，导出仅SELECT，DDL账户限迁移窗口。
2. 经授权在off-box构建候选镜像，验证容器启动、权限、资源、正式预览及图床协议。CMS保持mirror和发布关闭，不接管写入；正式域名当前由Typecho占用；在批准的切换窗口完成冻结与迁入后，先让CMS保持mirror接收正式域名，登记实体passkey与恢复材料，再开启authoring。localhost凭据不迁过去。
3. 修复并验证备份链，保留原数据库/配置/上传/认证材料及当前、previous和builder恢复材料；冻结前再确认源代码和权威路由。
4. 明确授权后，停止Typecho容器和相关消费者/入队/备份，按[切换手册](cutover-rollback-runbook.md)排空完整发布生命周期和远端任务。数据库仍可只读导出；旧上传通过新静态目录提供，不依赖Typecho继续运行。
5. 冻结状态重新核对schema/触发器，导出完整私有迁移包；导入新库、逐值回读、核对高水位/附件hash/权限，执行真实快照shadow。线上源仍未切换直到对拍通过。
6. 反代切换与来源/worker/outbox/观察/备份参数成组更新；开启authoring、生成全新快照、按receipt恢复，一次实际发布后分别验源站、公开页面和状态。CDN操作需单独明确范围。
7. 失败按当前完整CMS状态回迁兼容表；原Typecho评论/用户/options/插件配置保留，不能复活删除内容或丢掉翻译指针。生产原生Typecho后台恢复仍需实测。

## 当前仍待证据

真实Docker候选、生产备份成功与恢复、真实图床上传、独立预览DNS/TLS及实体认证、真实冻结与shadow、来源切换与上线观察尚未执行。现有snapshot/fixture和本地MySQL成功不替代这些证据。
