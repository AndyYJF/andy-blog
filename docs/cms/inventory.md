# CMS 实施库存

> 文档定位（2026-10-15）：本页为初始本地/脱敏样本库存，「生产未读取/待核实」对应 2026-10-11。后续生产库存与恢复证据见生产准备、切换和观察报告；下列本地数量不代表当前线上库存。 [当前状态与版本](status.md)。

本地基线：`820ea5882460a2ea32c855b91990e32421684c75`，2026-10-11。生产库存未读取；下列是仓库/脱敏测试事实。

| 项 | 已核对 |
| --- | --- |
| Node | 本机 v24.16.0；项目要求 >=22.12 |
| 旧输入 A | snapshot-1785565762：22 contents、38 relations、111 fields、13 metas；post/page/post_draft/attachment |
| 旧输入 B | snapshot-1786673780：15 contents、33 relations、90 fields、13 metas；开关可为字符串 0/1 |
| 旧字段 | 类型列与 str/int/float 均保留；unknown_field 不能作为过滤条件 |
| 已有路由 | route-map 保留 cid 9001–9003 删除墓碑；所有 CID/MID 键参与迁移序列上界 |
| i18n | source_state/head/version/job/outbox/ledger + migrations；删除源文保留历史/任务，旧删除 hook 不保证 visibility 是 deleted，source_hash 也可能为空 |
| 正文 | text + markdown marker；构建转换不作为数据库保存规范化 |
| 本地 DB | 官方 MySQL 8.4.11 portable，回环 33317；数据和凭据在 ignored runtime，非生产 |

生产待核实：完整 SHOW CREATE/列/索引/触发器/引擎；全部 type/status 和 orphan 引用；HTML/附件/未知列；源序列、源 DB identity、路由墓碑上界；i18n 历史指针与任务/outbox 实态；uploads 文件 checksum 与静态映射；图床协议及密钥部署方式；备份恢复、代理/CSP 和容器网络。未知类型/列/触发器不能默默过滤。生产访问和测试证据不得用本地 fixture 替代。


## 2026-10-12 生产只读库存

已经核对基础兼容表列、全部Typecho表的引擎/序列，文章24/独立页4/历史子草稿3/附件3、作者UID1；触发器仅历史评论拒写三条，旧上传三张PNG无软链接。完整新冻结快照、索引/包校验和shadow仍在执行阶段进行；当前只读证据不替代冻结后的最终库存。环境与部署准备详见[生产准备记录](production-preparation-2026-10-12.md)。
