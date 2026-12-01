## 构建源码、路由与英文发布

CMS 的英文译文入口是 `/translations/`。列表区分待校对、翻译失败、已批准待上线和已上线但原文已改。进入单篇校对后，批准只选定版本。发布服务收到 rebuild API 的 202 后记录 `accepted`，静态版本切换后由 `i18n-observe-live.js` 记录 `live` 和 release ID。

### 发布进程升级

1. 对现有 CMS 发布账号补充 `cms_i18n_translation_head` 的 SELECT，以及 `cms_i18n_publish_outbox` 的 SELECT、INSERT、UPDATE。保留已有中文发布和定时任务的权限。
2. 暂停旧的 CMS 翻译消费者，保留两张 outbox 表和现有重试记录。更新 `publish-outbox` 的镜像标签并启动。它分别消费中文内容事件和已批准译文事件，并定期补齐缺失的英文事件。确认该容器能访问两张表及已配置的签名重建端点。
3. 更新实际运行的 `i18n-worker` 镜像，再恢复生成。生产若使用 1Panel Compose 启动翻译服务，更新该实例；`DB_PREFIX=cms_` 由 CMS 发布服务接管批准事件。旧 Typecho 表前缀保留独立的发布轮询。CMS 容器和发布容器使用各自的镜像标签。
4. 隔离复验使用一台仅运行测试数据的本机 MySQL，设置 `CMS_TIMEOUT_TEST_DB_CONFIG` 指向连接 JSON，执行 `node --test cms/test/translation-publication-timeout.test.js`。测试在单独的临时 schema 中运行真实 worker，等待默认的 120 秒超时。

### 离机构建源码

在已提交的源码上生成 `git -c core.autocrlf=false archive --format=tar -o source.tar HEAD`，记录 `git rev-parse HEAD` 和 `sha256sum source.tar`。把归档和 `host/stage-offbox-source.py` 送到离机构建机，执行：

```sh
python3 stage-offbox-source.py <完整提交SHA> <归档SHA256> source.tar
```

构建机将该版本放在 `$OFFBOX_ROOT/sources/<SHA>/`。在 VPS 的 off-box 环境文件设置 `OFFBOX_SOURCE_REVISION=<完整提交SHA>`。每次内容发布传送含路由种子的内容快照；构建机在本机工作副本准备指定版本，保留依赖和渲染缓存。旧配置可继续从控制树同步源码。更换版本时先装齐对应的宿主脚本、构建脚本及镜像，再改 pin。要回退代码可指定先前已安装且支持同一路由协议的版本。

### 永久路由

VPS 的 `data` 是权威入口。首次升级使用原有 `route-map.json` 和 `meta-route-map.json`。发布后这两个路径经同一个 `.route-state/current` 指向一份完整登记；CMS 的只读目录挂载和备份任务继续使用原路径。保留整个 `data/.route-state`，文件级备份应同时保留符号链接和其目标。构建机返回的 `route-state.json` 在发布包站点目录之外，受发布校验和保护。

候选只记录它的父代，试构建不会更新 VPS 登记。正式切换和 nginx 映射更新成功后才推进登记。同一代可重试；过期候选被拒绝。下次正式构建可从已上线的直属后继恢复中断的登记操作。回退静态页面保留已经分配的 CID、分类和标签标识。若需降级到旧式分别覆盖两个 JSON 的宿主脚本，应在停队列期间将当前两张映射导出为普通文件，连同登记目录一起备份；再升级时从回退期间实际使用的两张映射重新初始化。
