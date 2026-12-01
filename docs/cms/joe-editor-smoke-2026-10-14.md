# Joe 编辑器完整冒烟测试（2026-10-14）

> 文档定位（2026-10-15）：本页保留各轮冒烟与部署的原始镜像、源码覆盖树和 release，不将后续成功倒填为早期测试证据。累计实现已本地提交 95f7245；最近运行版本及关于/友链后续部署见当前状态。 [当前状态与版本](status.md)。

本地 Joe 移植版已通过完整冒烟：主流程 35 组、补充路径 7 组，另有认证恢复专项 8 组及 1 项 TOTP/CSRF 标准向量。主流程与专项存在重叠，不累加为独立用例数。

## 测试环境与结论范围

- Chromium 无头浏览器，桌面 1600/1280px、手机 390/320px；CMS 编译产物通过真实 HTTP API 连接唯一隔离 MySQL 8.4.11 测试库。没有替换内容/认证 API 响应。
- 初始化和认证使用隔离库中的虚拟 WebAuthn 设备，真实验证注册、签名计数、会话、TOTP 与一次性恢复码。未验证 Windows Hello 或其他实体设备。
- 图片使用真实 sharp 编码、CMS 媒体接口与 SQL 去重，外部 Lsky 由本地协议适配器代替。图片显示使用受控 HTTPS .invalid 地址返回实际 WebP 字节；未联系真实图床，也未降低 CSP。
- 整页预览实际复制构建基线、导出 CMS 快照并完整构建 Astro，使用独立私有工作目录。不是模拟 ready 响应。SQL 与正式路由表没有因预览而变更。
- 无生产写入、发布队列消费、正式 release 切换或 CDN 操作；本轮未提交、推送或部署。

## 覆盖结果

| 路径 | 结果与证据 |
| --- | --- |
| 登录与访问控制 | 匿名跳转/401，bootstrap、passkey 登录退出，CSRF/Origin/HTTP 方法拒写；均通过真实 API |
| 账户与恢复 | 最后凭据拒删、另一虚拟设备注册备用凭据及撤销、TOTP、10 个恢复码、受限 rebind 权限、旧会话撤销/重绑、一次性恢复码重放拒绝、新凭据再登录 |
| 文章 | 新建、3 秒草稿自动保存；已发布及私密稿手动保存；private/waiting/hidden 状态持久化；旧 HTML 正文/历史子草稿只读，HTML 元信息可保存 |
| 保真与失败处理 | 无改动和仅改标题保留 CRLF 原文、硬换行两空格与尾换行，浏览器→API→SQL→下载核对；混合换行无改动保留、显式规范化；CAS 拒写、维护和会话过期暂停自动保存且保留输入 |
| Joe 工具 | 原格式插入、撤销/重做、标题/表格/代码/链接/字符/表情弹窗、清空可撤销、HTML/折叠/消息/提示/网盘/B站/网易单曲、公式/图表、下载、Esc/全屏/分栏；不支持的组件禁用 |
| 图片 | 本机文件与剪贴板图片走真实媒体 API、48×32 PNG 编码 WebP、图片实际显示、同图只上传一次且只存一条媒体记录，SVG 拒绝 |
| 分类/标签 | 创建分类后立即可见并选择保存；未登记标签输入在创建后立即有效；改名/删除同步可见列表 |
| 修订/发布 | 恢复较旧内容创建新修订；发布与公开修改仅写隔离 outbox；公开删除保留修订历史、入队移除；未宣称访客站已更新 |
| 闲话 | 与文章列表分离；独立编辑、草稿自动保存、公开稿手动保存、话题去重、评论、图片、九图上限、查找、撤回与删除；失败事件重试重置 pending；不生成翻译任务 |
| 独立页 | 保存草稿取得 CID；未登记路由拒绝发布；在私有测试路由表登记后可发布；源码模式与 Ctrl+S 保存 |
| 译文 | 草稿自动保存与实时 h2 预览；没有误批准或发布译文 |
| 实时预览 | 表格、KaTeX、Mermaid 实际渲染；SVG 两个标签均处于节点框内；h1 降为 h2；脚本、事件属性及 javascript 链接清洗，opaque iframe 无父页面访问权，无服务端交互预览调用 |
| 整页预览 | 真实 Astro HTML、CSS/KaTeX/Mermaid 资源；令牌错误 403、noindex/nofollow、无页面脚本；构建和展示通过 |
| 响应式 | 390/320px 文章/闲话无页面横向溢出，手机弹窗插入和编辑/预览切换正常；原库仍 31 内容、1 passkey，凭据身份及 TOTP key 摘要相同 |

## 本次修复

1. 表情弹窗快速 Esc 可能早于焦点移入：增加所属弹窗的 document Escape 处理；已关闭弹窗的延后聚焦不再执行。原 Joe vendor 代码保持原样。
2. 新建分类/标签只更新隐藏 select，侧栏保留旧数据：提取共享刷新函数，同步分类选项、标签 datalist 与校验，并保留未保存的标签输入。

3. 320px 顶部导航文字竖排：小屏下品牌与导航分行，导航文字不换行。最新构建针对文章/闲话/账户三页的 1600/390/320px 共 9 个视觉场景复验通过；该补测只模拟身份/列表数据，不替代上面的真实功能测试。

三项已通过实际浏览器复验和 CMS 构建。测试脚本另外修正了方法状态码、只读行为、签名计数、中文模板、DOM 展示换行和隐藏面板等夹具假设；这些不计为应用缺陷。

## 证据与尚未覆盖

私有证据留在本机 .planning/2026-10-14-joe-cms-smoke/runtime/final-evidence.json，并关联各轮浏览器截图、完整 Astro 构建目录与 SQL 测试库。未提交凭据、链接令牌或运行配置。预期负向用例有 401/403/405/409/415/422/503，安全策略与非法内容也会产生预期控制台拦截消息；最终各套浏览器未捕获 JavaScript 异常为 0。

真实 Lsky 令牌/存储链路、实体 passkey、Firefox/Safari、生产部署和 CDN 均未被本轮结果覆盖。上述测试完成时正式 CMS 为上一版；后续授权部署结果见下文。本地试用地址 http://localhost:4317/ 将运行本次修复版，沿用原账户和 TOTP 配置。

## 后续：默认分类与用户发布检查

2026-10-14：新建普通文章按分类名称“所有文章”匹配默认项（不固定 mid），独立页不默认选择；已保存稿件沿用保存的分类，允许手动取消。新稿首次保存始终传递选中的 metaIds，避免只在界面勾选而未写入 SQL。新建时重新读取分类，避免管理分类后仍使用旧列表。目标分类不存在时不自动创建。

定向真实浏览器/API/隔离 SQL 12 组通过（包含公共认证/保留检查）：默认 category 而非同名 tag，首次草稿自动保存和首次直接发布持久化，用户取消、已有稿件保留以及独立页例外。CMS 构建通过。该定向测试完成时只更新本地实现；后续已获授权部署，结果见下文。

用户本次发布只读检查：CID9004“测试测试”已从 draft 保存为 publish，但访问密码非空，因此 isPublic=false；说明提取长度为4，没有公开发布 outbox，生产 current 仍为20261013T114104Z-4df7482c。该文已有关联“所有文章”。未改隐私设置、正文或正式队列。若用户意图公开，须先明确去除访问保护并补足至少24字说明，再通过正常发布路径；本次没有自动公开测试内容。

## 获授权的正式 CMS 部署

2026-10-14 用户明确授权只更新 CMS 应用。

- 镜像：`andy-blog-cms:cms-joe-d68c9e9d716d`，镜像 ID：`sha256:ab3de593e2f33d8e3b53b664f7198b3372e3d771f0e4dc879512f3831a3c936c`。CMS 归档源码树：`d68c9e9d716d4aee03454d59f1666dc22e0da435`；这是未提交工作区的独立索引快照，未创建 Git 提交，未推送。归档明确关闭 CRLF 转换，45个文件逐一验证为 LF blob 的 SHA-256。
- CONFIRMED_LOCAL：35组真实功能主流程、7组额外路径、认证专项及9个小屏视觉场景；默认分类后续12组定向真实 API/SQL测试。
- CONFIRMED_CANDIDATE：离机构建使用已有镜像依赖，六个包/lockfile哈希匹配；Linux构建、node用户读取、候选登录及资源请求通过。新增层15992907字节。
- CONFIRMED_ORIGIN：只重建cms容器，未更改配置中的认证/图床/预览变量；应用环境哈希相同，数据目录继续只读。全部文章/字段/关系/分类摘要、凭据身份与账户TOTP摘要相同。publish-outbox、i18n-worker、Waline和OpenResty容器未重建，发布watcher已恢复active/waiting。
- CONFIRMED_PUBLIC_CANONICAL（CMS）：https://cms.andy-y.cn/login/ 及2个入口JS/CSS字节匹配新容器；真实公网编译产物的桌面/390/320px界面检查通过，Joe56个工具项（原54+公式/图表）、文章默认分类、独立页不默认分类、密码保护列表文案通过。此项身份和读API使用只读界面夹具，不代表实体passkey登录验证；没有正式API写入。
- 内容保护：CID9004保持publish+密码保护（publicEligible=false），未清密码、未补正文、未主动加入公开队列。静态current保持`releases/20261013T114104Z-4df7482c`；控制树修订保持`1564af9d686b600ee0fd115d774506bcebbb4afe`。未执行CDN、DNS或访客站重建。
- 回滚：保留`andy-blog-cms:cms-fde5350ff066`和私有应用配置/部署收据/源码归档；切换失败自动恢复旧应用配置并恢复watcher。生产根盘最后核对剩余2.001GiB，空间仍紧；镜像通过带SHA-256校验的流式导入，没有落地完整大镜像包。未删除任何镜像、备份或release。

两次候选打包校验失败均发生在Docker构建/正式切换之前：顶层cms目录规则过严，以及Git归档的CRLF转换。修正后本机45文件哈希全匹配，第三轮候选及正式部署单元Result=success/ExecMainStatus=0。部署没有把旧归档或仅本地编译产物直接当作Linux候选。

## 2026-10-14 后续：移除文章摘要最低长度

按用户要求取消公开文章发布、正式预览及 Astro 中英文文章 schema 的 24 字最低长度。同步仍提取真实正文摘要；没有可提取文字时用标题兜底，保留摘要长度上限。stage4/stage6 只检查摘要存在。此前 CID9004 的至少24字要求属于历史检查结果，现已取消；访问密码的公开范围规则不变。代码验证及部署状态以本节后续记录为准。

验证完成：新增隔离回归2/2、既有摘要回归8/8通过。实际 MySQL 保存/出队事件生成与正式预览请求成功；真实 Astro 构建输出4字短文、2字草稿预览，图片/代码文章用标题兜底，并排除密码保护文章。CMS应用构建与差异格式检查通过。测试不消费发布队列，不改正式数据。本次修复尚未部署；正式生效需同时更新CMS应用、生产构建源与正式预览构建源，不应只更新CMS镜像。

### 本次修复正式部署完成（2026-10-14）

获用户明确授权后，CMS、网站构建源和正式预览构建源均完成更新。CMS镜像 `andy-blog-cms:cms-short-c89a1e797d4f`，镜像ID `sha256:7bf842e37c51fd1a7a77cc221e84bf20a5e2390070e5cdc5519face74e4cbb32`；源码归档树/控制源修订 `c89a1e797d4fcb8808b0cb56ad11a98924a7fb68`（未提交的七文件覆盖，kind=uncommitted-short-summary-overlay，baseCommit65ab66f）。归档SHA256 `376a1cccdd11900d215b47f47b3bc65104d5601f57702ccebab027c806d49c73`，流式镜像归档SHA256 `2dc297a72dead4b82194eda4f60c618e4bc75240f6db85b541beb11ef67b24d0`。六份依赖文件哈希与基础镜像一致；候选构建、node用户读取、启动/资源探测通过。后台部署单元Result=success/ExecMainStatus=0。

生产控制树七文件哈希、新镜像七文件哈希、独立预览树五文件哈希一致；下次公开发布沿用既有CMS快照同步和自动重建链路。正式 `preview.andy-y.cn` 通过签名请求实际构建并返回4字摘要的合成文章页面（HTTP200、noindex/nofollow）；未使用或发布正式文章。公网CMS登录页200，入口JS/CSS与新容器一致。内容/字段/关系/分类及认证身份/TOTP哈希不变，仍1个passkey；CID9004密码保护/非公开、正文和状态不变。outbox/译文/Waline/OpenResty容器未更换；监听器与预览服务已恢复。

访客站current仍 `releases/20261013T114104Z-4df7482c`，previous仍 `releases/20261013T074102Z-c53bf3d9`，公网release标记复验；本次没有触发访客站重建、release切换、CDN或DNS修改。未进行真实所有者CRUD或实体passkey登录，短文公开保存/outbox路径的证据来自前述隔离MySQL回归。

旧CMS镜像 `andy-blog-cms:cms-joe-d68c9e9d716d` 和更早状态修复镜像保留；VPS与离机构建机各自私有 `/var/backups/andy-cms-short-20261014-c89a1e797d4f` 保留旧源码/配置及结果，应用失败会回滚源与镜像。用户另行授权后只删除旧任务冗余上传归档 `/var/tmp/andy-cms-status-fix-20261013-8995f57/delta-received/cms-image.tar`（1282511872B），其对应镜像仍在Docker，未清镜像/缓存/数据库/备份。收尾可用空间3412316160B（约3.18GiB）。无新Git提交/推送。

## 用户首次真实公开发布与 outbox 内网回调修复

用户自行清空CID9004“测试测试”的文章访问密码后成功保存为公开内容，触发原事件1。读取发现该事件在发送之前被HTTPS/loopback限定拦截：部署使用既有Docker内网rebuild-api端点。这是单独的后续链路缺陷，不能把保存成功或此前合成预览等同于公开上线。

增加 `CMS_REBUILD_INTERNAL_ORIGIN` 的明确白名单：只允许显式配置的单标签Docker主机、9000端口与精确 `/hooks/rebuild` 路径，拒绝URL凭据/其他源/其他路径/查询/片段/公共HTTP，仍使用HMAC签名；HTTPS和loopback行为保留。传输回归3/3通过，Linux候选同样验证限定端点与公共HTTP拒绝。Compose支持 `CMS_OUTBOX_IMAGE_TAG`，独立部署发布消费者，CMS应用继续用 `cms-short-c89a1e797d4f`。

消费者镜像 `andy-blog-cms:cms-outbox-e2e98fc049eb`，ID `sha256:19d45bfc7767ea5076025cca8dd57282f0bf5d2913723ac118baf5fee859caeb`；源码树/控制源修订 `e2e98fc049eb01e9f6fd6aaa7438ff5682138e14`（两文件覆盖、无Git提交），归档SHA256 `80b05a0c214b18b30000493904511f0acb95d9980d7804bc64db467215a686a3`。镜像新增5701B，流式镜像SHA256 `d358219b3665fb95801aa62040c3ee75bd583f3283db363ac19d13153ad53009`。部署单元Result=success/ExecMainStatus=0；旧消费者镜像、Compose、私有应用配置和控制源码保存在 `/var/backups/andy-cms-outbox-20261014-e2e98fc049eb`。只更换发布消费者；内容/认证哈希与部署前相同、CMS/译文/Waline/OpenResty容器身份保留。没有替用户清密码或再改文章正文。

恢复原事件1的待执行时间，保留事件身份与尝试记录，第7次发送获202接收并标记accepted、last_error=null；既有监听器自动重建成功并切换 `20261014T101709Z-71a6f096`，回滚release `releases/20261013T114104Z-4df7482c`。新release校验和全过，源站与公网 [文章](https://www.andy-y.cn/posts/test/) 返回200且正文SHA256一致 `1df52c58e19d02b801db7a6cc8983bbfc50f7f3a8875a3ca53cec99ad92a62f8`，公网release标记一致；实际阿里云链路HTTP200/MISS，不等同于全部CDN已传播。自动任务已提交398个精确刷新URL、30个预热URL，未另作全站清空、Cloudflare或DNS操作；未独立查询供应商Complete状态或海外Cloudflare矩阵。监听器active/waiting，收尾空间3350097920B。

## 普通登录会话统一12小时（2026-10-14）

按用户“passkey有效期至少半天”的要求，修正登录会话的空闲30分钟与Cookie/绝对12小时不一致：`ADMIN_SESSION_SECONDS=43200`统一用于新admin会话expires/absolute、会话刷新上界和登录Cookie。从登录开始算12小时，空闲不再30分钟退出；现有有效会话仍遵守原绝对截止时间，过期/注销会话不恢复。passkey凭据无新增期限，不重登/重绑材料；5分钟敏感操作重新验证和10分钟恢复重绑会话不变。

时间模拟回归4/4在Windows和Linux候选均通过：新会话/Cookie12小时、闲置1小时和12小时前一秒仍有效、12小时边界过期、敏感操作5分钟与恢复10分钟、已过期/注销不恢复。CMS本地及Linux构建成功，候选node用户测试、登录与资源探测通过；没有实际等待12小时或代用户实体passkey登录。

正式应用镜像 `andy-blog-cms:cms-session-9a69c4cc2861`，ID `sha256:5b1a51fa900fc599aed10c7f5b9db11746d396357d21c44ae0ed011cda5d35b6`；CMS应用/控制源树 `9a69c4cc28616ce3d47a44452fe4db4ba024f260`，单文件覆盖 `cms/src/lib/security.js`，源码归档SHA256 `93f5254d540e374ca29fee6f27246f2a4022d7a360418c20756c7abaddc34eff`，镜像流式SHA256 `84b0277a074cf2e4c2d0fa62b14ceacfc119d813e9598a3e1f190b0ab982b902`，新增15518697B。部署单元Result=success/ExecMainStatus=0，运行镜像用假连接实际验证session与Cookie43200秒，未写真实会话或更改账号。公网登录/资源与新容器一致，内容/分类/凭据身份/TOTP哈希保持，仍1个passkey。发布消费者/译文/Waline/OpenResty容器不变，访客current仍 `releases/20261014T101709Z-71a6f096`，监听器已恢复；未触发重建、CDN、DNS或Git提交/推送。

回滚镜像 `andy-blog-cms:cms-short-c89a1e797d4f`、旧security源码/应用私有配置/receipt与源修订保存在 `/var/backups/andy-cms-session-20261014-9a69c4cc2861`；失败自动恢复。收尾可用空间3172208640B。

### 并发出现的独立删除构建问题（尚未修复）

会话部署期间，CMS真实变更9/事件2对CID9004执行delete：当前CMS已无该内容，outbox accepted，但访客构建因候选移除旧 `$legacy_target ~^/archives/9004$` 映射，被既有禁止无人值守移除映射保护拦住（exit69，三轮重试）。current仍20261014T101709Z-71a6f096，测试页暂仍存在于旧静态release；事件accepted不代表下线完成。该构建已结束为failed，监听器active/waiting；没有为部署会话中断/绕过该检查，也未补写/复活CMS内容。登录12小时设置已单独成功；删除与遗留链接兼容需要后续修复，并在修复后验证原站/CDN下线。

## 删除后构建问题修复完成（2026-10-14）

用户报告删除文章后构建失败。根因是sync已保留CID9004 tombstone与原canonical/legacyPaths，但旧链接生成器仅保留active文章与闲话tombstone，普通文章/独立页删除或撤回后旧aliases被移除。修复单一 `scripts/build-legacy-url-map.js`：tombstone保留原路径/查询链接和目标，expectedTerminalStatus记录404；正文仍由公开快照筛选移除。原 `compare-nginx-policy` 没有更改，不允许删除/改目标/改变跳转状态的保护仍生效。

隔离实际CLI sync→legacy→nginx回归通过：删除文章、撤回独立页的Markdown消失，存活文章保留，6条旧aliases各自保持目标，生成nginx字节一致；旧canonical继续进入精确CDN刷新，404不预热。6项原Nginx比较器回归与1项闲话tombstone检查通过，共8项相关检查。最初测试fixture误写关联字段，修正为snapshot.relations；另两项与修复无关的旧moments静态导航/渲染源码正则断言失败，未改变这些组件，不将它们报为整套通过。生产完整离机构建及其门禁实际成功。

控制源树 `b97a92a398a3eaa11eb48c3a012e44254599144e`（uncommitted-cms-delete-alias-overlay，单生成器文件），归档SHA256 `9ab155f3cb859ba9ec10d36be814504e660d932a989d9120fc40e4c8f777f0e8`。部署前用真实生产route/meta表生成候选，原保护比较ok/addedEntries=0；CID9004原6条aliases均保留并记录终点404。旧源码、修订/receipt及静态release记录在私有 `/var/backups/andy-cms-delete-20261014-b97a92a398a3`；失败恢复旧生成器。没有更换CMS/消费者/译文/Waline/OpenResty容器，没有改文章/账号/passkey，也没有手改nginx配置。

重试既有删除意图后完整构建成功，新release `20261014T124431Z-bb937fec`，previous `releases/20261014T101709Z-71a6f096`；新旧完整生成nginx配置字节相同，host自动同步报告legacy maps already current。全校验和通过；被删文章HTML不存在，文章列表/归档/RSS/sitemap/llms没有该URL。源站和中国大陆公网 `https://www.andy-y.cn/posts/test/` 均404且无旧正文；海外构建节点公网也返回404。旧archives/index.php/query入口原301及Location保持，终点404。

自动阿里云任务提交398个精确刷新URL、30个预热URL，刷新包含被删canonical且预热排除该404；没有全站清空、Cloudflare操作或DNS修改。未额外查询提供商Complete或固定海外Cloudflare IP，只报告所测公网404。监听器active、构建service成功，空间3119165440B。此前待修复删除条目已关闭；CMS登录12小时设置仍在，未Git提交/推送。
