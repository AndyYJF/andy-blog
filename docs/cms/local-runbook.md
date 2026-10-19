# CMS 本地运行与接口

更新 2026-10-19，对齐实现提交 `30ecaf2`，本次兼容增量已部署，生产证据见[上线记录](deployment-2026-10-19.md)。最近核验的生产版本及边界见[当前状态](status.md)。当前生产明确使用 CMS 来源；旧 Typecho 停止并保留回迁数据。CMS 在独立 `cms/` 中运行；迁移、写作和发布配置都需要明确选择目标，默认不会向生产发送构建请求。

## 兼容增量（2026-10-19已上线）

新增修改草稿、筛选分页、批量状态/删除、标签合并、媒体复用、闲话图序及译文任务视图，完整对照和验证见[Typecho 流程补齐](typecho-parity-2026-10-19.md)。最近生产记录仍按原核验日期阅读。

已发布 Markdown 原稿可另存修改副本；副本停止输入3秒自动保存，明确发布才以同 CID 替换线上。原稿直接保存仍可用；它更新原稿后，旧副本必须先保留导出再对照，不能覆盖新版。副本正式预览显式携带 draftRevision，公开快照不含副本；完整私有迁移包包含 cms_working_drafts。上新应用前先用独立 DDL 角色迁移新表，应用/exporter/备份权限要覆盖相应新表，并同步正式预览和内容构建源。该部署本次未执行。

新增 GET content/working-draft、content/legacy-drafts、media/list；POST content/working-draft/save、publish、discard、import-legacy，content/bulk、metas/merge。历史载入还需 childCid/expectedChildRevision；原档不可直接更改。修改副本同时使用原稿 expectedRevision 和 expectedDraftRevision。content/list 保留数组响应/默认200，支持 q、status、category、limit 及游标；UI每批40条。独立页 sort=order 使用 afterOrder/afterCid，文章使用 beforeModified/beforeCid。批量每次最多100条同入口内容，任一冲突整批回滚、标记状态保留密码。

旧无父 post_draft/page_draft 均可按草稿编辑，第一次保存保留 CID 转为 post/page + draft。HTML 正文开放源码编辑并保留格式，图片生成 img 标签、导出 .html；普通编辑不能静默转换格式，预览继续经过 sanitize。关联子草稿原档仍不可直接修改/删除，可从父稿或子稿入口载入私有修改副本；可信导入可保留子稿原格式，明确发布时替换父稿，父稿 slug/CID/路由不变，未知字段和历史额外列保留。媒体库从 CMS 上传记录及旧附件检索复用，文件维护沿用 Lsky；旧本地文件保持原路径，不自动迁移或删改。

## 环境与启动

Node >=22.12；本次实测 Node24.16.0、MySQL8.4.11、CMS Astro7.3.8。访客站 Astro7.1.6 的锁文件未升级。使用 Git Bash，把命令保存成脚本再运行。

安装根目录、`astro/`、`cms/` 三份锁文件对应依赖。CMS interactive 渲染直接使用仓库内主站管线，因此 `CMS_REPOSITORY_ROOT` 必须指向包含 scripts/data/astro 的完整代码树，不能只复制 cms/dist。离线构建用 `npm --prefix cms run build`，启动用 `npm --prefix cms start`。CMS 开发入口是 `npm --prefix cms run dev`，localhost4317。

| 配置 | 含义 |
| --- | --- |
| `CMS_DB_HOST/PORT/USER/PASSWORD/NAME` | 应用 DML 账号；不授予 DDL |
| `CMS_ORIGIN` | 独立 HTTPS origin；本机允许 http://localhost:4317 |
| `CMS_RP_ID` | 与 origin 的 hostname 完全一致 |
| `CMS_REPOSITORY_ROOT` | 完整源码绝对目录 |
| `CMS_COMPAT_AUTHOR_ID` | 新文章对应的原 Typecho 作者 UID；必须先确认该 UID 在回迁目标可用，旧行不改作者 |
| `CMS_TOTP_KEY` | 独立随机32字节的 base64 加密密钥，单独私有备份 |
| `CMS_BUILD_STATUS_URL` | 现有构建状态 UI；202 只表示入队 |

DDL 使用独立临时账号运行 `cms/bin/migrate.mjs`，要求 `CMS_MIGRATION_ALLOW_DB` 与配置数据库名称精确相同。应用默认处于 maintenance。`cms/bin/set-mode.mjs --target-db NAME --mode authoring` 只接受已完成的冻结包导入，且先提升 CID/MID 保留身份下界；首次空库 localhost 原型可额外指定 `--empty-local-library`。`--mode maintenance` 会等待当前内容事务的 runtime 锁释放再冻结写入，不自动停止独立 worker。

迁移账号与运行账号不可混用。推荐权限：应用只对 CMS 表 SELECT/INSERT/UPDATE/DELETE；来源 exporter 只 SELECT；通用 outbox 账号 SELECT runtime/contents、UPDATE(id) runtime（仅为独占锁授权，代码不更新该列）、INSERT change_log，对 publication_schedule 与 publish_outbox 做 SELECT/INSERT/UPDATE/DELETE；译文 worker 只读 contents/fields，对既有六张 i18n 表做所需 DML；观察账号仅写 i18n 发布状态/ledger。source/worker/观察/备份切换必须作为一组执行。

## 首次管理员与恢复

匿名空库不能注册。离线运行 `cms/bin/bootstrap-admin.mjs`，要求精确 `CMS_BOOTSTRAP_ALLOW_DB` 和新的私有绝对文件 `CMS_BOOTSTRAP_OUTPUT`。文件内链接15分钟有效，fragment 不进入服务器请求/Referer，浏览器读入后立即清除地址栏 fragment。首个 passkey 验证后清除 bootstrap hash。

添加/撤销凭据及启用 TOTP/重生成恢复码需要5分钟内的 passkey 再认证。最后一个凭据不可删除。TOTP secret 由 AES-256-GCM 加密；恢复码仅存随机材料的 SHA-256，显示一次。恢复必须同时提供 TOTP 和未使用恢复码；只发十分钟 rebind 会话，不能读写内容。重绑完成撤销旧凭据和全部旧会话，再创建新 admin 会话。账户页持续展示恢复/凭据安全记录；外部通知通道尚未配置和验证。

彻底丢失材料只能离线恢复：先私有备份，然后使用 `cms/bin/recover-admin.mjs --target-db NAME --backup-confirmed --revoke-old-materials` 和新的 `CMS_BOOTSTRAP_OUTPUT`。该命令撤销旧凭据、会话、TOTP 与恢复码，重新生成短期初始化链接；没有公开 reset 接口。

cookie 为 HttpOnly、SameSite=Strict，HTTPS 使用 Secure 与 __Host- 前缀。admin 登录会话有效12小时，空闲也不会在30分钟退出；Cookie与后端到期时间一致，最长从登录开始计12小时。passkey凭据本身不设此到期时间；敏感凭据操作仍需5分钟内重新验证，恢复重绑会话仍为10分钟；变更请求检查固定 Origin 和 CSRF。匿名认证与恢复有持久化限速，account 维度不会因伪造代理 IP 绕过；部署代理须覆盖客户端转发头。

## 保存与预览

所有内容/字段/关系/修订操作使用 expectedRevision，过期返回409，当前输入保留。按2026-10-12用户试用反馈，普通草稿停止输入3秒后自动保存；已发布/私密/待审核/隐藏内容仍显式保存，草稿改为公开状态也需明确保存或发布。保存保持同一编辑器、光标和撤销记录，请求期间继续输入会在下一轮保存，不用旧响应重建编辑器。冲突、会话或维护错误会暂停自动保存并保留输入；混合换行先明确规范化。译文只自动保存新草稿版本，不改变批准指针，批准与启用仍由用户操作。无改动路径返回 noop，不重写正文。编辑器保留 marker、UTF-8、硬换行空格与尾空行；混合换行实际修改前需明确选择 LF/CRLF，显示规范化说明。既有 HTML 正文使用源码编辑，历史子草稿原档只读但可载入父稿私有修改副本；闲话使用独立 `/moments/` 面板，普通文章接口禁止修改闲话或互相转换类型。未关联父文章的旧 `post_draft` 按工作草稿显示、可编辑并自动保存；首次保存保留原始修订，再使用 `post/draft`，明确发布时才变为公开。有父文章的历史子草稿原档保留；载入副本时同时校验父稿、子稿与副本版本，允许保留历史子稿格式，普通保存不做格式转换。

文章访问密码是可选的内容保护设置，不是发布确认口令；公开静态站只收录无密码且 publish 的 post/page，保留密码的稿件不会公开。新文章需标题与唯一 slug；正文/摘要不设最低字数。摘要优先提取正文，无法提取时用标题兜底。正式预览同样不设最低字数。历史路由不另造 ID；独立页须先登记真实 CID。已处于 tombstone 的普通文章不能通过 CMS 静默重用，维护者需在权威路由树确认原条目后启用。新文章作者由 `CMS_COMPAT_AUTHOR_ID` 指定；不迁移 Typecho 用户和认证数据。

完整修订包含内容全部列、字段全部行、关系；恢复是新 CAS 保存。历史额外字段列与未知字段类型只读保留，私有迁移包保留它们。分类/标签删除同时更新关联内容版本/修订，避免旧标签页覆盖。

正文与译文的实时预览在输入后350ms自动刷新，在浏览器Web Worker内执行共享正文转换、remark/rehype、sanitize和数学规则，再交给opaque iframe绘制Mermaid；输入循环不调用服务器预览接口。单次正文256KB、10秒期限，队列只保留最新输入，过期结果不覆盖当前预览。复用已加载的iframe并以就绪消息避免首帧丢失。原服务器preview API保留其256MB/两任务并发限制，用于已有调用和回归，当前编辑器不调用它。整页正式预览仍按按钮执行真实Astro构建。禁止尺寸探测/网易云网络补全/服务器 Playwright/公共 beoe 写入；Mermaid fence 留给本地浏览器 bundle 严格绘制。iframe 只有 allow-scripts，没有 allow-same-origin；消息检查窗口与 opaque origin；渲染完成反馈检查请求 flow，主题操作单独验证有效主题值，允许在新一轮渲染期间切换。代码高亮/工具条和网络歌曲资料以正式构建为准。浏览器Markdown、公式和图表无需等待服务器；原文保存不经过渲染转换。

正式预览是显式按钮：先保存，再通过签名请求送到 `host/cms-preview/server.mjs`。独立私有副本使用真实 Astro/共享渲染、图表与文章模板；不写数据库，不发布。当前查看器禁用页面脚本，用于正文、图表、数学及样式校对，访客交互另验。访问材料十分钟有效，work/job 文件私有；Caddy/反代必须关闭或脱敏包含 cap 路径的访问日志。服务默认回环4328，一次构建、五分钟时限、20条私有工作记录上限；过期工作需维护者按真实绝对目录进行受控归档/清理，不能把私有预览目录放到公共 docroot。

配置 `CMS_FORMAL_PREVIEW_ENDPOINT/ORIGIN/SECRET_FILE`；服务侧配置 `CMS_PREVIEW_REPOSITORY/WORK_ROOT/ORIGIN/SECRET_FILE/HOST/PORT`。生产 off-box 与独立域名已接入，真实签名/构建验证见[切换记录](production-cutover-2026-10-13.md)及[当前状态](status.md)；后续变更仍须核对目标配置。正式预览 snapshot 是私有输入，包含候选草稿；原 password/status 只在临时副本中投影为可渲染候选，不改变源记录。

## Joe 写作布局与已有预览复用

按用户截图：标题居上，Markdown工具栏位于正文上方，源码/实时预览并排，日期/状态/分类/标签/首次公开路径居右，完整字段/修订和发布状态居下。手机默认显示编辑，顶部可切换到实时预览；右侧属性移至正文下方。视图切换保留正文、光标和撤销历史，隐藏窗格仍保留布局尺寸以供图表测量。工具栏支持撤销/重做、选区加粗/斜体/删除线、行内代码、标题/引用/列表/任务、链接/图片语法、表格/代码块/公式、Mermaid及Joe常用短代码模板；当前提供常用功能，不宣称复制Joe全部插件。上传图片仍由CMS后端转传图床。工具栏直接复用 Joe 7.7.1 的工具/SVG 顺序、样式与动作，通过 CodeMirror 6/限定 DOM 适配；不支持的 Joe 访客组件禁用并标注。来源及边界见[移植报告](joe-editor-port-2026-10-14.md)。Ctrl/⌘+B、I、K分别插入加粗、斜体、链接；Ctrl/⌘+S手动保存。标题附近显示等待/保存中/已保存/暂停状态，高级设置与修订历史及发布记录保持在底部。

仓库原有 `typecho/usr/plugins/AstroPreview/Plugin.php`、`scripts/cms-preview/browser.js`、`scripts/lib/cms-preview-render.js` 已提供Joe纯前端预览：HyperDown hook + marked/KaTeX/Mermaid。旧renderer为Astro近似预览，Typecho接线保持。新CMS复用其 `scripts/cms-preview/preview.css`、主题按钮布局与 `astro-preview-theme-v2` 存储键，以及共同短代码/任务/标题转换；主题辅助抽为cms-preview-theme并由旧renderer重导出，旧测试接口不变。新CMS采用共享sanitize规则的浏览器processor，避免复制另一套指令规则。

Mermaid包装使用既有beoe/astro-preview-mermaid-svg类；HTML节点/边标签不继承正文p列表margin，且在最终容器内测量与绘制，防止插入SVG后文字下移或裁切。此项已在亮/暗、桌面/手机与多行标签验证；更新旧Typecho插件还需单独构建并部署其assets，不能以本地CMS验证代替。

## 文章、闲话与独立页入口

后台 `/` 仅管理文章，`/moments/` 管理闲话，`/pages/` 管理独立页；账户设置为 `/settings/`。新文章默认勾选现有「所有文章」分类，新独立页不默认勾选；已有内容的分类关系不迁移，用户仍可调整。

关于 CID 2 与友链 CID 5 从独立页入口打开专用表单，不用旧 Typecho 正文初始化编辑区。保存 `page_config` 时校验结构/安全链接，走同一 CAS、完整修订与发布 outbox；中英文说明分别编辑，友链卡片共用。已发布页面手动保存，整页预览需先保存；关于/友链初始化后的配置不可直接移除。旧正文和 `data/friends.json` 保留历史，不能代替后台编辑；CMS 配置经同步写入 frontmatter 后被四个中英文页面读取。详见[关于与友链](managed-pages-2026-10-14.md)。

## 图片与发布

Lsky adapter 的当前协议是 Bearer + multipart file，响应 status=true/data.links.url。生产已接通 tc.andy-y.cn，初次切换时真实协议与上传/返回地址已验证；单次本地冒烟的 mock 不替代真实服务验证，也不表示每轮都重复图床写入。配置 `CMS_MEDIA_API_URL/PUBLIC_ORIGIN/TOKEN` 后允许 JPEG/PNG/WebP，拒绝 SVG/GIF/APNG/动画WebP；8MB、20MP、单边12000、编码5秒、传输10秒，两请求并发。sharp 去除元数据并编码 WebP，再按最终 SHA-256 串行去重。旧 /usr/uploads 文件独立保留。

普通公开变更写 `cms_publish_outbox`，译文审批写原 `cms_i18n_publish_outbox`。`cms/bin/publish-outbox.mjs [--watch]` 要求 `CONTENT_SOURCE=cms`、`CMS_PUBLICATION_ENABLED=1` 和私有 `CMS_REBUILD_URL/SECRET_FILE`；默认禁用。状态 pending/sending/accepted/failed，稳定变更ID、租约、退避、10次上限；每次网络重试生成新的 ts/nonce/HMAC。202 不标上线；精确中文修订上线确认不属于本 MVP，继续链接状态 UI。

## 到期自动重建（2026-10-19已上线）

未来日期 publish 且无密码的 post/page 会登记 cms_publication_schedule；已进入公开状态的旧稿改到未来日期时，普通保存先重建撤下正文，再等到期重建。改期覆盖原期限，密码保护/撤回/删除取消计划。私有副本的保存与丢弃不改变原稿计划，明确发布后才应用新日期。私有计划表和修改副本都要纳入完整备份。

现有 publish-outbox --watch 每5秒处理，受 CONTENT_SOURCE=cms、CMS_PUBLICATION_ENABLED=1 与 authoring 模式保护；无新服务。到期事务记录 scheduled-publish、加入通用outbox并删除计划，随后使用原 HMAC、租约、重试机制；仅入队失败会重试，不重新生成相同计划事件。消费者会发现已有未来导入行，停机期间的已登记任务恢复后处理。到期是排队时间，实际公开需等待静态构建与边缘更新。维护模式不处理计划。

新增部署需先运行迁移，补齐应用/备份/exporter对两张新私有表的权限；升级应用、现有通用消费者镜像、内容构建与正式预览源。通用消费者最小权限如下，MySQL8.4.11隔离账号已实测；不授予认证读取或正文写权限：

| 表 | 权限 |
| --- | --- |
| cms_runtime_state | SELECT，UPDATE(id)；仅为 FOR UPDATE 锁授权，不允许更新 mode |
| cms_contents | SELECT |
| cms_publication_schedule | SELECT/INSERT/UPDATE/DELETE |
| cms_change_log | INSERT |
| cms_publish_outbox | SELECT/INSERT/UPDATE/DELETE |

旧消费者权限只覆盖队列时不足以运行新计划流程。正式变更仍需单独授权，本轮未改生产角色或消费者。

## 接口与命令

GET：auth/session、auth/credentials、auth/security-events、content/list/get/revisions、metas/list、translation/get、publish/status、preview/formal/status。

POST：auth/{bootstrap,login,reauth,add,rebind}/{options,verify}、auth/recover/logout/totp/{options,verify}/recovery-codes/credential/delete；content/save/delete/restore、metas/save/delete、translation/save/approve/state/retry、preview、preview/formal/request、media/upload、publish/retry。`content/list?kind=post|page|all` 在 LIMIT 200 之前按类型筛选，省略 kind 保留兼容混合列表；文章和独立页入口分别请求 post/page。可通过已知 CID 的 get 读取历史记录。草稿已支持自动保存；闲话已有独立手机适配面板；未来日期公开稿已支持由现有消费者到期入队重建（已上线）。GET `moment/list` 支持搜索和游标分页、`moment/get` 读取单条；POST `moment/save`、`moment/delete` 使用相同认证、CSRF、CAS 与修订机制。闲话沿用 `content_kind=moment`、`moment_images` / `moment_topics` JSON、Markdown 标记、最多九张图片和正文首行标题；支持图片链接、现有图床上传、评论开关、草稿自动保存、公开手动保存、撤回和删除入队。新稿 clientToken 防重复创建，未知字段保留。

仓库提供完整脚本：normalize-legacy-snapshot、validate-snapshot、validate-migration-package、compare-snapshots、compare-migration-state、compare-dist、export-content-snapshot、export-typecho-migration、import-typecho-to-cms、export-cms-migration、restore-cms-to-typecho、shadow-cms-build、quiesce-cms-builds、resume-cms-builds。

不要把 `npm --prefix cms test` 直接用于现有试用实例。当前测试命令会执行整个 `test/*.test.js`；部分 SQL 测试虽然要求回环地址/端口，却会 DROP/CREATE 固定库：`authoring.test.js` 包括 `cms_local`，另有认证、媒体、发布等固定测试库。回环并不代表数据可丢弃，配置也不会自动改写这些库名。

SQL 验证仅在与真实试用数据物理隔离、可丢弃的 MySQL 实例运行，先核对测试源码、实际目标和 `CMS_TEST_DB_CONFIG`；不要复用拥有真实库 DDL 权限的连接。无需 SQL 的定向用例可单独选取，例如 `node --test cms/test/session-lifetime.test.js cms/test/outbox-url.test.js scripts/managed-pages.test.js`。CLI/契约测试同样逐项确认是否连接或修改数据库，不把文件名视作安全承诺。根 `npm run build` 没有快照时仍不得空跑。


上线准备更新：浏览器worker与保留的服务端隔离预览共用cms/src/lib/interactive-render.js；服务端不再为每次交互请求初始化完整Astro/Shiki。实际CHAR/VARCHAR宽度在写入前校验；超限422保留当前输入。完整Astro代码高亮和图表校对仍属于正式构建预览。

正式 Docker CMS 必须设置 `CMS_DATA_DIR` 为安装后控制树的 `data/`，只读挂载到 `/app/data`；不能长期读取镜像构建时的旧 route-map。重建回写两份路由表后保持0644，CMS随请求读取当前映射，确保新文章发布后的路径身份与新增独立页登记也能被识别。配置目录不含认证材料；CLI迁移使用独立角色和明确目标。

闲话面板已补回原插件的更新状态与失败重试入口：折叠区显示最近十次全站发送状态，失败事件可通过现有 CAS/认证发布接口重试，发送成功不冒充网站已完成构建；构建进度链接沿用现有私有状态页。

### Docker 内网发布回调

生产既有 rebuild-api 是 Docker 内网 HTTP 服务。需要在私有配置显式设置 `CMS_REBUILD_INTERNAL_ORIGIN`，仅接受一个单标签 Docker 主机的9000端口，并与 `CMS_REBUILD_URL` 的源和 `/hooks/rebuild` 路径精确匹配；公共 HTTP 不开放，HMAC 签名继续校验。HTTPS/loopback不需要此选项。`CMS_OUTBOX_IMAGE_TAG` 可独立指定消费者不可变镜像，避免只更新CMS应用时消费者仍运行旧代码。发布队列accepted仅证明构建请求接收；还需看到新release、文章公网正文以及CDN状态。

### 公开文章删除与撤回

删除/撤回后的canonical静态正文移除，列表、RSS、sitemap与搜索跟随公开快照更新。旧archives/query链接保留原跳转目标和配置状态，终点返回404；route-map墓碑不是公开正文。旧canonical继续列入精确CDN刷新，404不预热。不要通过移除旧映射或放宽compare-nginx-policy来处理下线，accepted也不代表公网已完成下线。

## 正式预览资源（2026-10-19）

真实全量快照构建曾触及旧1800M上限。现有构建机的 cms-preview.service 通过持久化 drop-in 使用 MemoryMax=2560M、NODE_OPTIONS=--max-old-space-size=1024，真实签名预览复验成功。原单元和资源配置回滚依据保留在本次私有备份中；运行源与资源配置是两个独立变更。
