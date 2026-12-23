# onAir 可选的 Linux 采集服务

[发布程序](../remote.mjs)执行一次联网抓取、审核、排名和发布，结束即退出。使用前先按[自主部署指南](../SELF_HOSTING.md)设置项目和数据库，暂停其他采集程序。自行准备有权使用的[已核准资料图](../safety/portable.md)。本仓库不分发第三方资料图库。

从 Service 目录启动。要求 Node 24 或更高版本。Linux 主机按系统配置提供应用默认凭据，由 Google 官方库申请短期访问令牌，限制项目权限在独立新闻数据库。不要将本机 Firebase CLI 的个人登录信息复制到服务器。

```sh
npm ci --omit=dev --ignore-scripts --no-fund --no-audit
npm --prefix deploy ci --omit=dev --ignore-scripts --no-fund --no-audit
NEWSMAN_CHECK_ONLY=1 node remote.mjs
```

- `NEWSMAN_ENDPOINT` 取私有读取配置中的完整 HTTPS 地址，放在服务器的机密配置中。仅读检查不会写库，无需发布凭据。用于发布的身份须能读取和更新这个 newsman 项目上的 Realtime Database 内容。
- `NEWSMAN_APPROVED_DIR` 为资料图目录，应包含 `approved.json` 和 `covers/`。无清单、署名不匹配或内容散列不匹配时不采用图片。Linux 只对公开媒体进行来源比对和保守的多语言规则筛查，不能提供 Apple 语义模型、事实核实或用户投稿审核。
- 在独立 Linux 主机上，使用操作系统的服务账号 `newsman`，读取 `/etc/newsman/edition.env` 的配置。单元文件假定 Node 位于 `/usr/bin/node`、程序位于 `/opt/newsman/Service`。将 [service](newsman-edition.service) 和 [timer](newsman-edition.timer) 配置为系统服务，定时器每五分钟触发，单轮限时 220 秒。也可在 Service 目录用 `docker build -f deploy/Dockerfile -t newsman-edition .` 构建一次性采集任务，凭据和只读资料图目录通过运行环境挂载。不要把个人凭据构建进镜像。
- 若使用独立的部署工作流，`NEWSMAN_PROVIDER` 应设为专用工作负载身份提供者资源名，并限制到唯一仓库、所有者、分支和工作流。工作流从 GitHub OIDC 申请短时身份，仅在发布阶段可用。该选项需要另行配置工作流身份及运行额度，本次没有创建外部仓库。

## 切换与验收

1. 仅读检查通过后，先暂停现有云端发布并确认 Mac 定时发布已停用，确保只存在一个写入者。运行 `node remote.mjs` 获得一次真实的发布回执。
2. 发布前比对现有版本。控制数据、增量频道、图片和整版按一次数据库更新写入。失败时查看任务退出码和阶段，重新读取云端版本确认是否写入。读回时检查版面文本与本轮生成结果一致。审核后不足 10 个有结果入口、8 家入选来源、40 条报道、两份十条榜单，或最新首页报道已经超过 2 小时，独立发布程序将拒绝替换旧版。
3. 云端控制记录仅供发布身份读取。保留近期新闻编号及原始时间，每期按最近七天、最多两万个编号裁剪。手机不可读取控制记录。每个频道的版本只随所显示的内容及顺序变化。安装中的客户端仍可使用完整的 `edition` 接口。
4. 验收时停止本地发布，至少观察两个独立调度周期，并在实体设备对照采集时间、原文和署名。用 `node Tools/verify-publication.mjs` 在原开发工程核对 18 个频道。没有上述证据时，不能声称独立调度已上线。
