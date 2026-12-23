# onAir services

Start with the [self-hosting guide](SELF_HOSTING.md) for a deployment that works with the mobile clients. The local Node service below is for development. It keeps a separate database. Cloud publishing and the live account service run independently.

## 本机开发环境

在此目录使用 Node.js 24 及以上版本运行。服务默认仅监听 `127.0.0.1:8790`，适合本机 iOS 模拟器联调。

```sh
npm ci
node safety/setup.mjs
npm test
npm start
```

首次启动等待真实新闻，未取得有效版面时不填充示例报道。升级会移除旧静态快照在首页和兴趣流的排名，原报道保留供收藏与转发查阅。测试数据只由测试代码读取。已切换到云端的测试环境会导入 Firebase 版面，核对实时标识、原始链接与媒体来源、新闻编号、时间和审核结果。云端暂时不可达时沿用上次成功同步的版面，停用本机采集。仅在未配置云端独占标记的独立开发环境中，服务仍可回退到本机采集。详见[云端运维手册](edge/README.md)。新榜单至少要有 10 条不同的有效新闻。抓取失败时沿用上次成功结果，旧闻通过稳定编号保留，可从收藏、转发继续查阅。热度算法及各源的转载限制见 [新闻采集说明](feeds/README.md)。首页从当前可见的媒体及自动接入的平台内容中选十条。个人原创、转发和读者提交的原帖链接进入兴趣流。[社交平台授权与导入](feeds/social.md)列出环境配置。

- `FIELDNEWS_OFFLINE=1 npm start` 只读已有榜单，不向订阅源发请求。个人资料、投稿、投票等本机读写仍可用。
- `PORT=8791` 可切换端口。更改后需要同步修改客户端的服务地址。
- 默认数据库为 `data/news.sqlite`，文件夹和数据库已排除版本控制。用 `FIELDNEWS_DB=/绝对路径/news.sqlite` 切换数据库时，运行审核命令也需指定同一个路径。
- `curl http://127.0.0.1:8790/health` 返回最近入库的 UTC 时间及版面来源。首次同步前 updatedAt 为空。成功采集显示 live 并附入口、来源和配图数量。

## 社区与审核

- [本机审核组件](safety.md)需要 macOS 和 Xcode。首次使用先运行上面的初始化命令。个人头像、投稿、图注、图片、原帖摘要、评论和转写在本机审核。内容被拒绝返回 HTTP 422，审核不可用返回 503。客户端传来的审核标志无效。聚合新闻审核不到十条时保留上一版。已筛查的本机媒体副本使用内容摘要作缓存键，不直接展示审核前的远程图片。
- [监督者](supervisors.md)可通过项目目录的审核监督者.command 人工核验后批准。已认证创作者和普通读者均可申请。管理员的更正必须附注说明和 HTTPS 证据，原始报道的标题、署名、原文链接保留。
- 读者和创作者可评论。当前每页 20 条，新评论排在前面。每条最多 1000 个字符，可带一段不超过 30 秒的 WAV 和转写。语音使用 16 kHz、16 位、单声道 PCM，在客户端本地识别。服务端检查格式并重建音频头，只审核转写文字，不能证明音频和文字一致。
- 评论举报对举报人隐藏。用 `npm run review -- comment-reports` 看举报，核实后用 `npm run review -- remove-comment 评论编号` 移除文本和录音。删除评论或账号、下架原新闻会一并清理关联评论和录音。常规读者无法使用后台裁决命令。

## 认证与内容管理

所有用户均可阅读和评论。投票仅对他人的个人原创开放，已有人工更正的稿件停止接收投票。媒体报道、聚合平台内容、外部链接和所有转发均不显示投票或监督者统计。历史投票仍保留在原数据库，媒体和链接的旧票不参与排名、监督者申请或席位计算。

发布原创与转发都需要先提交本人真实姓名、本人照片、邮箱或电话，并确认资料真实。服务检查格式和申明，**是否真实由审核人员核验**。系统不包含证件比对、活体检测或短信服务，审核通过前无法发布或转发。

审核人员在本机操作。用 `list` 查找最新的 `submissionID`，检查资料时将示例编号替换为实际编号，使用新的私有文件路径。审核完成后删除临时照片，勿复制或分享联系方式。

```sh
npm run review -- list
npm run review -- inspect 申请编号 "$HOME/fieldnews-review.jpg"
```

取得申请人同意后，可通过其提供的联系方式核对本人及头像。完成核验再执行通过命令，资料有误或无法核实时执行驳回。重新提交后，旧申请编号立即失效。已认证的同一联系方式不可同时用于两个账号。

```sh
npm run review -- approve 申请编号
npm run review -- reject 申请编号
```

姓名与头像在通过后才公开，联系方式只在本人接口和本机审核中可见。更改身份资料需重审，已有投稿保留最近一次通过审核的署名，重审期间不可新增投稿。图片限制为静态 JPEG 或 PNG，每张最多 4 MiB、2400 万像素，服务会重新解码、缩放、转存 JPEG 并剥离 EXIF。

举报内容对举报人立即隐藏，其他读者仍能看到，直至审核人员决定是否撤下。下架原创或媒体报道时，同步撤下关联转发，并撤销该新闻及其转发的积分。下架单个转发不影响原报道。可使用下列命令查看举报、按新闻编号撤下违规或侵权内容。

```sh
npm run review -- reports
npm run review -- remove 新闻编号
```

## 接口与计分

除会话、健康状态和公开图片外，所有接口均需 `Authorization: Bearer <token>`。请求体采用 UTF-8 JSON，错误包含中文 `error` 字段。

| 方法及路径 | 行为 |
| --- | --- |
| `POST /session` | 新建独立访客账号，返回一次性展示的 token |
| `GET /feed` | 返回 `top`、`stories`、`wire`、`platforms`、`me`、`updatedAt`。top 为全球榜，stories 中 englishRank 为 1 到 10 的媒体条目组成默认英文优先榜。wire 按最新优先返回当前用户可见的 24 小时英文文字快讯，旧版存档可能没有此字段 |
| `GET /read/:id` | 公开只读的已审核个人稿或带证据的更正页面，无联系方式与评论 |
| `GET /supervisor` 与 `POST /supervisor` | 查询名额、资格进度与复核期，或传 country 和 confirmed=true 提交居住国申请 |
| `POST /stories/:id/verdict` | 监督者对他人的个人原创作出正式判断，vote 为 yes 或 no，受所在国、名额和有效期约束 |
| `GET /stories/:id/comments` | 原稿共用评论流，后续页追加 /older/上一页末条评论编号 |
| `POST /stories/:id/comments` | text，或同时提供 Base64 WAV 的 voice 和 transcript |
| `GET /stories/:id/comments/:commentID/voice` | 读取可见评论的音频 |
| `DELETE /stories/:id/comments/:commentID` | 删除自己的评论及语音 |
| `POST /stories/:id/comments/:commentID/report` | 举报并隐藏他人的评论 |
| `GET /stories/:id` | 阅读仍可见的新闻，包括历史报道 |
| `PUT /profile` | 传入 name、contact、avatar（Base64）、declaration（true） |
| `POST /stories` | 传入 title、body、topic、format、可选两位国家代码 country、pictures（最多 6 项，每项含 Base64 的 data 和 caption） |
| `POST /links` | 认证创作者提供 url、handle、带时区的 ISO 8601 原始时间 publishedAt、topic、title 和 summary，分享完整平台原帖链接。若已聚合该帖则直接转发 |
| `POST /stories/:id/repost` | 保留原媒体链接或作者和当前转发者，重复转发返回同一条 |
| `POST /stories/:id/vote` | vote 为 yes 或 no。仅接受他人原创的原稿编号，同一账号可改投。所有转发、媒体、链接及已有人工更正的稿件均返回 403 |
| `POST /stories/:id/report` | 提交 1 至 500 字的 reason |
| `DELETE /stories/:id` | 撤下本人投稿或转发 |
| `POST /users/:id/block` 和 `DELETE /users/:id/block` | 屏蔽或取消屏蔽该作者和其作品的转发 |
| `GET /blocks` | 返回屏蔽名单 users |
| `DELETE /account` | 删除本人账号、资料、照片、互动和投稿，登录凭据即时失效 |
| `GET /media/:id` | 获取经处理的公开 JPEG 图像 |

短、中、长模板的 `format` 分别为 `short`、`medium`、`long`。正文上限 300、1000、2000 个 Unicode 字素，包含中间的空格和换行，忽略首尾空白。标题上限 120 字，图注上限 150 字。每篇有效原创计 50 分，每次有效转发计 5 分。同账号相同正文去除空白并规范化后不能重复提交，不能转发自己的原文。原文和它的转发共享一次转发额度。撤下的稿件保留防重复标记，删除账号时一并移除。

## 范围及限制

这是本地开发服务。访客 token 对应一个安装会话，丢失后目前不能跨设备找回。投票反映各账号的判断，不能证明新闻真假，也不代表已做到一人一票。数据库含联系方式和媒体文件，使用本地目录权限保护，未做单独的字段加密。请勿将开发端口直接暴露到公网。正式对外运营前应配置 HTTPS、账号恢复与限流、审核人员权限、资料留存策略并核对各来源的许可范围。采集和更新依赖服务运行，退出服务后不再后台抓取。
