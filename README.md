# andy-blog

[www.andy-y.cn](https://www.andy-y.cn) — Self-hosted CMS → **Astro 7** static site / 自研 CMS（Typecho 兼容数据）→ **Astro 7** 全静态站. Bilingual: 中文站 + English mirror at [`/en/`](https://www.andy-y.cn/en/)（AI 翻译 + 人工审批）.

Editors write in the self-hosted CMS; visitors read Astro. Builds run off-box; publish is blue-green immutable releases. Comments: Waline (proxied via www).
2026-10-13 起编辑在自研 CMS，访客读 Astro；构建在 off-box，发布走蓝绿不可变 release。评论走 Waline（经 www 反代）。英文站由 i18n 管道自动翻译、人工审批后随构建发布。

## Screenshots / 截图

Production captures from [www.andy-y.cn](https://www.andy-y.cn) (desktop). Assets live in [`docs/readme-assets/`](./docs/readme-assets/).

| Home (dark) | Posts (dark) |
|:---:|:---:|
| ![Homepage dark](./docs/readme-assets/home-dark.png) | ![Posts dark](./docs/readme-assets/posts-dark.png) |

| DN42 + Mermaid (dark) | Home (light) |
|:---:|:---:|
| ![DN42 dark](./docs/readme-assets/dn42-dark.png) | ![Homepage light](./docs/readme-assets/home-light.png) |

---

## English

Personal tech ledger: VPS, BGP/DN42, self-hosted ops. Content is authored in the self-hosted CMS using Typecho-compatible data, synced into Astro, and served as a fully static frontend with Pagefind search and Waline comments. Bilingual since 2026-09-27: posts/pages are machine-translated (Kimi relay) into English, human-approved in the CMS translation panel, and shipped to `/en/` as an independent content collection with its own RSS, sitemap entries, hreflang pairs, and Pagefind index.

### i18n pipeline

```
post saved ──► CMS transaction (source_state + job)
  ──► i18n-worker (lease + translate + CAS write-back draft)
  ──► human approve (CMS translation panel; sole writer of approved pointer)
  ──► publish_outbox ──► rebuild-api debounce ──► rebuild
  ──► sync selects approved versions into en-posts/en-pages collections
  ──► observe-live backfills outbox=live + ledger.first_published_at
```

Design / verification docs: `docs/i18n-plan-v2-2026-09-26.md` (P0–P5), `docs/i18n-p1-design-2026-09-26.md`, `docs/i18n-p2-design-2026-09-26.md`, `docs/i18n-final-report-2026-09-27.md`, withdrawal runbook `docs/i18n-withdrawal-runbook.md`.

### Self-hosted CMS

CMS is the production authoring system since 2026-10-13; the stopped Typecho installation is retained for recovery. The CMS has separate post, moment and standalone-page editors, a port of the Joe toolbar, browser live preview, draft autosave and 12-hour admin sessions. About/Friends use dedicated forms backed by CMS fields, with shared zh/en page data initialized from the live site.

Implementation commit `30ecaf2` is deployed and available on the GitHub branch `codex/cms-v2-implementation`, including private modification drafts, HTML/history editing, media reuse, and scheduled publication. See [current status](./docs/cms/status.md) for the dated deployment versions and remaining P5 observation/recovery checks, [CMS documentation](./docs/cms/README.md) for usage and operations, and the [v2 design](./docs/cms/design-v2-2026-10-10.md) for the original design baseline. Build snapshots and full private migration packages remain distinct.

### Architecture

```
CMS save ──publish outbox / HMAC──► rebuild-api ──► blog-rebuild-1panel.sh
                                            │
              SSH (+ optional jump) ──► off-box builder (Astro + Playwright)
                                            │
              rsync release.tar.gz + checksums ──► VPS releases/
                                            │
                     mv -T atomic switch current ←→ previous (rollback)
                                            │
                     OpenResty www + Aliyun / Cloudflare CDN
```

Separate status plane: `build2.fei.cx` → Caddy → loopback off-box status UI (password session, fail-closed).

Off-box SSH is configured only on the VPS (`/etc/andy-blog/offbox-builder.env`, mode `0600`) from [`host/offbox-builder.env.example`](./host/offbox-builder.env.example): target host, optional non-default `OFFBOX_SSH_PORT`, and optional jump/relay when the direct path is slow. Do not commit real hosts, ports used in production, or private keys.

### Layout

| Path | Role |
|------|------|
| `astro/` | Site source (content, components, styles, build; en collections + `src/i18n/ui.ts` dictionary) |
| `cms/` | Production authoring application, Joe editor, moments, managed pages, auth and outbox |
| `typecho/` | Retained Typecho plugins / config scaffolding for compatibility and recovery |
| `scripts/` | Sync, gates, nginx generation, comment migration, CDN, i18n migration/store/prerender |
| `host/` | VPS / off-box publish scripts, systemd, status UI |
| `docker/` | rebuild-api, i18n-worker, Waline |
| `nginx/` | Generated `release-http.conf` (do not hand-edit; use `generate-nginx.js`) |
| `data/` | Route graph, legacy URL map, lastmod |
| `docs/` | Phase baselines, plans, authorized runbooks; README screenshots in `docs/readme-assets/` |
| [`docs/cms/`](./docs/cms/README.md) | Current CMS status, usage, deployment evidence, design and recovery runbooks |
| `audit/` | 2026-08-26 security / frontend audit reports |

### Local development

Requires **Node ≥ 22.12** and Playwright Chromium. On Windows use Git Bash; save the following as a script (for example, `dev-frontend.sh`) and then run `bash dev-frontend.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail
npm install
npm --prefix astro install
export PLAYWRIGHT_BROWSERS_PATH="$(cygpath -m "$LOCALAPPDATA")/ms-playwright"
npm --prefix astro run dev
```

Frontend-only iteration uses the existing generated Markdown. The full root `npm run build` also synchronizes content and requires an explicit private snapshot/database source plus a 10-digit `SNAPSHOT_EPOCH`; do not run it with no source. Production export and backup explicitly set `CONTENT_SOURCE=cms`. For CMS startup, SQL-test isolation and preview dependencies see the [local runbook](./docs/cms/local-runbook.md).

Run checks relevant to the changed behavior. SQL tests are not a safe blanket check against an existing local library: some rebuild fixed database names.

### Frontend notes

- Markdown / HTML via `rehype-raw` → **`rehype-sanitize`**; `:::cloud` allows only `http(s)` or same-origin paths
- Body `#` headings demoted to `h2` at build time (TOC / reading progress depend on `h2`)
- Mermaid: build-time BEOE dual-theme SVG; visitors can open lightbox
- Listening: `/listening/` curated NetEase Cloud songs via CMS page Markdown `{netease id="…" note="…"}` (id required; title/artist/cover optional — filled at build); homepage has a short entry; CSP `frame-src` allows `music.163.com`
- i18n: English mirror at `/en/` — independent `enPosts`/`enPages` collections, UI dictionary `astro/src/i18n/ui.ts`, hreflang zh-CN/en/x-default, `/en/rss.xml` (guid = zh guid + `#en`, pubDate = approval time), language switcher with crossfade transition; About/Friends read the same CMS page configuration with separately editable zh/en copy, outside the article translation approval flow
- LinuxDo invite: `/linuxdo/` page on the site; Turnstile + PoW challenge/claim on off-box `build2.fei.cx` (invite URL is not in static HTML)
- Post header: publish date, estimated reading time (400 Chinese characters / minute, at least 1 minute), character count; shows「更新于」when `updatedDate` is a different UTC day
- Search: dual Pagefind indexes — zh excludes `/en/`, en is built from `dist/en` with `--force-language en` into `/en/pagefind/` (`scripts/build-pagefind.mjs`)
- Theme: light / dark + View Transitions; `prefers-reduced-motion` globally respected
- Lazy load: KaTeX / Pagefind UI / Waline

### Release & ops

See the [deployment inventory and build entry points](./docs/cms/deployment-sources.md) for the CMS image, production build, static release, preview and independently installed status UI.

- Trigger: authenticated CMS save → durable publish outbox → signed request → rebuild-api queue; translation approvals retain their separate outbox
- Build: VPS exports an explicitly selected CMS snapshot → rsync control tree to off-box → Astro / Playwright build → pull `release.tar.gz` back with rsync (scp progress mirror is best-effort + timed out so it cannot stall publish)
- Off-box speed: keep `astro/.cache/img-dims.json` and `beoe-cache.json` across builds (only wipe `astro/node_modules/.astro`); Mermaid uses a durable Beoe Map cache so unchanged fences skip Playwright; `render-gate` / `rss-gate` / `stage4-gate` run in parallel; phase logs include `PROGRESS_TIMING <phase> <Ns>`
- Switch: full `checksums.sha256` verify → blue-green `current` / `previous`
- Rollback / roll-forward: `host/rollback-release.sh` · `host/roll-forward-release.sh`
- Nginx redirect mode: `npm run nginx:302` / `nginx:301` (regenerate after editing `data/legacy-url-map.json`)
- i18n ops: approve translations in the CMS translation panel; worker env `KIMI_BASE_URL` / `KIMI_MODEL` / `KIMI_API_KEY_FILE`; CDN purge plan covers `/en/` (union with previous live site for withdrawals); preheat plan capped at 30 critical URLs (Aliyun daily quota)

Production credentials stay in host env / secret files — **never** commit them here. Do not commit `secrets/`, `.env`, private keys, or `.planning/` (local ops packets; gitignored).

### Security

2026-08-26 audit: [`audit/2026-08-26/`](./audit/2026-08-26/) (frontend re-review [`audit/2026-08-26-2/`](./audit/2026-08-26-2/)). Landed items include:

- www HSTS / CSP / nosniff / frame deny and related response headers
- status UI fail-closed authentication and login rate limiting in the repository implementation (see the deployment inventory for the installed version)
- tar path validation, Markdown sanitization, shortcode protocol limits, SSH without hardcoded defaults

Remaining Medium / Low findings and remediations follow the audit reports.

### Rules

- Production SSH / MySQL: read-only by default; writes need separate authorization and a runbook
- Do not commit `secrets/`, `backups/`, `.env`, or private keys
- Local planning packets live under `.planning/` (gitignored)

---

## 中文

个人技术账本：VPS、BGP/DN42、自托管运维。内容在自研 CMS 撰写，同步进 Astro，对外全静态站点（Pagefind 搜索 + Waline 评论）。2026-09-27 起双语：文章/普通页面经 AI 翻译（Kimi 中转）+ 人工在 CMS 译文面板批准后，以独立内容集发布到 `/en/`（独立 RSS、sitemap、hreflang、Pagefind 索引）。关于/友链使用专用配置维护中英文文案。

### i18n 管道

```
文章保存 ──► CMS 事务（记 source_state + 建 job）
  ──► i18n-worker（租约领取 + 翻译 + CAS 写回草稿）
  ──► 人工审批（唯一 approved 指针写入点）
  ──► publish_outbox ──► rebuild-api 去重 ──► 重建
  ──► sync 选取已批准版本进 en-posts/en-pages 内容集
  ──► observe-live 回填 outbox=live + ledger.first_published_at
```

设计与验证文档：`docs/i18n-plan-v2-2026-09-26.md`（P0–P5）、`docs/i18n-p1-design-2026-09-26.md`、`docs/i18n-p2-design-2026-09-26.md`、最终报告 `docs/i18n-final-report-2026-09-27.md`、撤回手册 `docs/i18n-withdrawal-runbook.md`。

### 自研 CMS

2026-10-13 起生产写作与审批已切到自研 CMS，旧 Typecho 停止保留。文章、闲话、独立页分别管理；Joe 工具栏与插入弹窗、浏览器实时预览、草稿自动保存、已发布手动保存、12 小时登录及关于/友链专用编辑已上线。公开文章不要求访问密码，正文与摘要不设最低字数。

生产实现 `30ecaf2` 已保存在 GitHub 的 `codex/cms-v2-implementation` 分支；包括私有修改草稿、HTML/历史草稿编辑、媒体复用和到期自动发布。最近核验的镜像、release、CDN及尚未完成的观察/恢复事项集中见[当前状态](./docs/cms/status.md)，使用方式见[CMS 文档](./docs/cms/README.md)。[方案 v2](./docs/cms/design-v2-2026-10-10.md)与[执行计划](./docs/cms/agent-plan-v2-2026-10-10.md)保留为设计基线，不能把 P4 切换完成等同于 P5 观察结束。

### 架构

与上方 English 小节中的 ASCII 图相同：CMS 保存 → 持久化发布队列 → HMAC 签名 → rebuild-api →（可选跳板）off-box Astro 构建 → rsync 拉回 `release.tar.gz` + checksums → VPS 蓝绿 `current`/`previous` → OpenResty + CDN 刷新。状态面独立：`build2.fei.cx` → Caddy → 环回 off-box status UI（密码会话，fail-closed）。离机构建 SSH 只写在 VPS 的 `/etc/andy-blog/offbox-builder.env`（见 `host/offbox-builder.env.example`），勿把真实主机、生产端口或私钥写进仓库。

### 目录

见上方表格。`docs/readme-assets/` 存放本 README 的生产截图；`audit/` 为 2026-08-26 安全 / 前端审计报告。

### 本地开发

需要 **Node ≥ 22.12** 与 Playwright Chromium。Windows 使用 Git Bash，先把 English 小节的命令保存为脚本，再执行。仅改前端时使用现有 Markdown 运行开发服务；全量构建必须提供明确的私有快照/数据库及 10 位 `SNAPSHOT_EPOCH`，不得无来源空跑。

CMS 启动、认证、数据库角色和测试注意事项见[本地运行手册](./docs/cms/local-runbook.md)。仅运行改动所需的验证；已有部分 SQL 测试会重建固定名称的本地库，不能直接对真实试用库运行整个测试集。

### 内容与前端要点

- Markdown / HTML 经 `rehype-raw` → **`rehype-sanitize`**；`:::cloud` 仅 `http(s)` 或同源路径
- 正文 `#` 标题构建期降为 `h2`（目录 / 阅读进度依赖 `h2`）
- Mermaid：构建期 BEOE 双主题 SVG，访客可点 lightbox
- 最近在听：`/listening/`，CMS 独立页正文写 `{netease id="歌曲id"/}`（可选 `note`；歌名/歌手/封面构建期补全；`data/route-map.json` 须预置该页 cid）；首页有短入口；CSP `frame-src` 含 `music.163.com`
- i18n：英文镜像站 `/en/`——独立 `enPosts`/`enPages` 内容集、UI 词典 `astro/src/i18n/ui.ts`、hreflang zh-CN/en/x-default、`/en/rss.xml`（guid=中文 guid+`#en`，pubDate=批准时间）、语言切换器（交叉淡入淡出）；关于/友链从同一份 CMS 配置读取中英文文案，独立于文章译文审批流程
- LinuxDo 邀请：站点 `/linuxdo/` 静态页；验证/发码在构建机 `https://build2.fei.cx/linuxdo/*`（Turnstile + 自建 PoW，不写进静态 HTML）
- 文头：发布日期、预计阅读时间（约 400 字/分钟，至少 1 分钟）、字数；`updatedDate` 与发布日不是同一 UTC 日时再显示「更新于」
- 搜索：Pagefind 双索引——中文索引排除 `/en/`，英文索引用 `--force-language en` 从 `dist/en` 单独构建到 `/en/pagefind/`（`scripts/build-pagefind.mjs`）
- 主题：亮 / 暗 + View Transitions；`prefers-reduced-motion` 全局降级
- 按需加载：KaTeX / Pagefind UI / Waline

### 发布与运维

[部署来源与构建入口](./docs/cms/deployment-sources.md)列出本地预览、仓库综合检查、正式发布的区别，以及各部署对象核验的版本和摘要。

- 触发：CMS 认证保存 → 持久化通用发布队列 → 签名 → rebuild-api 入队；译文审批保留独立发布队列
- 构建：VPS 按 `CONTENT_SOURCE=cms` 导出私有 CMS 快照 → rsync 控制树到 off-box → Astro / Playwright → rsync 拉回 `release.tar.gz`（进度镜像推送为 best-effort，带超时，避免拖死发布）
- Off-box 加速：跨构建保留 `astro/.cache/img-dims.json` 与 `beoe-cache.json`（只清 `astro/node_modules/.astro`）；Mermaid 用持久 Beoe Map 缓存，未改 fence 跳过 Playwright；`render-gate` / `rss-gate` / `stage4-gate` 并行；阶段日志带 `PROGRESS_TIMING <phase> <Ns>`
- 切换：`checksums.sha256` 全量校验 → `current` / `previous` 蓝绿
- 回滚 / 前进：`host/rollback-release.sh` · `host/roll-forward-release.sh`
- Nginx 重定向状态：`npm run nginx:302` / `nginx:301`（改 `data/legacy-url-map.json` 后再生）
- i18n 运维：译文在 CMS 译文面板审批；worker 环境变量 `KIMI_BASE_URL` / `KIMI_MODEL` / `KIMI_API_KEY_FILE`；CDN 刷新计划覆盖 `/en/`（并集上一 live 站点以支持撤回刷新）；预热计划封顶 30 个关键 URL（阿里云日配额）

生产凭据只放主机 env / secret 文件，**不要**写入本仓库；亦不提交 `secrets/`、`.env`、私钥、`.planning/`。

### 安全

审计见 [`audit/2026-08-26/`](./audit/2026-08-26/)（前端复审 [`audit/2026-08-26-2/`](./audit/2026-08-26-2/)）。已落地包括 www 安全响应头、仓库状态页实现的 fail-closed 认证与登录限速（运行版本见部署来源记录）、tar 路径校验、Markdown 消毒、短代码协议限制、SSH 去硬编码默认。剩余 Medium / Low 与革新项仍以审计报告为准。

### 规则

- 生产 SSH / MySQL：默认可读；写操作须单独授权与 runbook
- 不提交 `secrets/`、`backups/`、`.env`、私钥
- 本地规划包在 `.planning/`（已 gitignore）
