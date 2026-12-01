# 生产部署来源与构建入口

生产 CMS 实现为 [30ecaf2](https://github.com/AndyYJF/andy-blog/commit/30ecaf2fee92a973f1647df09a65a8269da54e5f)。GitHub 分支 `codex/cms-v2-implementation` 同时保存了 10 月上线记录。重建 CMS 镜像时从对应提交取得源码。网站控制树包含分批覆盖的文件，部分 CMS 编辑器文件仍对应较早的版本。

## 构建入口

| 用途 | 入口 | 输入和产物 |
|---|---|---|
| 本地前端预览 | `npm --prefix astro run dev`，生成静态产物用 `npm --prefix astro run build` | 使用已有 Markdown，构建输出为 `astro/dist`，包含 Mermaid 和中英文 Pagefind |
| 仓库综合检查 | 根目录 `npm run build` | 在隔离工作树提供私有 `FIXTURE_PATH` 和与快照一致的十位 `SNAPSHOT_EPOCH`。会重写内容、路由、Nginx 302 配置，并运行 Stage6/7/8 等检查 |
| 正式发布 | CMS 公开内容变化 → 发布 outbox → rebuild-api → systemd → [网站编排](../../host/blog-rebuild-1panel.sh) | VPS 按 `CONTENT_SOURCE=cms` 导出快照。[离机入口](../../host/offbox-remote-build.sh)调用[制品构建脚本](../../scripts/build-release.sh)，使用生产重定向与评论状态，通过 render、RSS、Stage4 后回传制品。网站校验并切换、更新遗留映射、记录成功版本和 CDN 队列 |

译文审批另有 outbox；正式整页预览使用独立服务和临时目录。旧 Typecho 的数据恢复见[回迁手册](cutover-rollback-runbook.md)。

## 2026-12-01 线上核对

以下入口摘要均为 SHA-256，只标识所列文件。每个对象按自己的部署周期更新。

| 对象 | 实测来源与身份 |
|---|---|
| CMS 应用与通用发布消费者 | 两个运行容器的镜像 ID 均为 `sha256:a356a08564cc4eb9d963e5ffb3af6d81234a7b4cbb93a50ebc24de27f7d65dee`，标签 `cms-parity-30ecaf2fee92`。旧镜像的提交归属来自[部署回执](deployment-2026-10-19.md) |
| 网站控制树 | 标记为 `30ecaf2` / `committed-cms-parity-overlay`；`host/blog-rebuild-1panel.sh` 为 `0f7cecea46182dc51fb4602326f01528a42f346349385dfd82a40bf1b8f6e87c` |
| 离机构建树 | 同一来源标记；`host/offbox-remote-build.sh` 为 `f5ee8d9e1a1953550225ce5f748e5cb539d84ea2c37e8e89eacf270aa0cc330d`。输出的 release ID 与网站 current 一致 |
| 访客静态站 | current 为 `20261019T132345Z-59794905`，previous 为 `20261014T155322Z-01fe4c5b`。两端 `checksums.sha256` 同为 `ed2c781311dd42d404120c29b2d5ed6ae4a0c625c209bd8b0bc32768aead01bd`，网站 2,236 条校验通过 |
| 正式预览 | `cms-preview.service` 对应独立安装树，标记为 `30ecaf2`；`host/cms-preview/server.mjs` 为 `aa446b78cf386b9a32a7421c9a9d691bab5dd64ae831845a5f86b87da7233317` |
| 状态页 | `offbox-status-ui.service` 实际入口 `server.js` 为 `16b87dc799b905cabd41f2c3d0f27c4c12e555254adc0c37d9dc71eda17d58cb`；构建工作树对应文件为 `d167f2a6266cb05c75d928feea1929365fe2f20ddfda619fdf0dd1cecf2c306c`。运行文件的 Git 来源尚未确定 |

按下文版本 1 算法回测，两台主机当前的构建文件摘要同为 `33d154c71081bf705acab4e3a24be1de9711baa40b96c7db7372b005445d9e5d`。对 `git archive 30ecaf2` 的原始字节计算则为 `eb6678b8ea7ed2a7bbe700d5eb7476c11bfe33985c338e1ab15fbd707933cab0`。这两个值记录 12 月核对结果；10 月发布的 manifest 本身没有这个字段。

## 下一次构建和部署

**CMS 镜像。** 新 Dockerfile 接受 `SOURCE_REVISION`，Compose 从 `CMS_SOURCE_REVISION` 传入；开发构建缺省标为 `unknown`。用 Git Bash 从确切提交生成镜像可执行以下脚本。使用覆盖 Dockerfile 时，在最终镜像也设置同一 OCI 标签。

```bash
set -euo pipefail
rev=$(git rev-parse --verify 'HEAD^{commit}')
git archive --format=tar "$rev" |
  docker build -f docker/cms/Dockerfile --build-arg "SOURCE_REVISION=$rev" --tag "andy-blog-cms:cms-${rev:0:12}" -
```

安装后从应用和消费者各自的运行容器读取 `.Image`，用这个 ID 查看 `org.opencontainers.image.revision`。记录两者可区分同一提交的不同次镜像构建。

**静态 release。** 本版正式构建脚本将 `source` 写入 release 根目录的 `manifest.json`。离机使用 `.deploy-source-revision` 和 `.deploy-source-kind`；备用构建镜像可使用镜像内的修订。缺失的标记记为 `null`，历史 release 可能无此字段。

`source.buildFilesSha256` 按构建机实际字节计算。版本 1 覆盖根目录和 Astro 的依赖清单及锁文件、`scripts/`、Astro 配置、`astro/src/`、`astro/public/`，跳过同步内容、生成的 release 状态和 Mermaid 输出。运行时路由数据、数据库与已安装依赖不在此摘要范围。精确路径及顺序见[实现](../../scripts/lib/release-source.js)。在含本算法的源码树运行 `node --input-type=module -e "import { releaseSource } from './scripts/lib/release-source.js'; console.log(releaseSource(process.cwd()))"` 可复算。比较 Windows 与 Linux 时使用 Git archive 的字节。结合 `snapshotEpoch`、`rendererFingerprint` 及制品清单可区分构建代码、内容截止时间、渲染器和最终产物。

**控制树覆盖。** 源码更新从对应 Git 提交安装。单次有意覆盖应记录路径、基线和改后摘要。离机端回写网站控制树的运行数据为 `data/route-map.json` 和 `data/meta-route-map.json`；下一次构建继续使用已分配的路由。离机生成的 Markdown、lastmod、遗留映射、Nginx 配置与 release 状态可随快照变化。CMS 镜像、预览和状态页分别记录其实际安装对象。
