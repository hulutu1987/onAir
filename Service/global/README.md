# onAir 私人测试环境的可选区域分发

本方案在单独的 Cloudflare 账号和 Firebase 数据库中使用。与[公开版](../SELF_HOSTING.md)相比，它采用独立预览凭据和数据库。两个采集器构建使用相同脚本名，勿在公开环境执行本页命令。

## 新闻如何更新

主、备采集器共享 Firebase 中的发布租约。主节点通常每两分钟出一版。备用节点在两次主调度之间检查心跳和时间，达到接管条件后可以继续出刊。提交后先回读版本，再通过私有服务绑定通知社区并向六个区域发送新闻及新封面。手机和 Mac 均无需常驻。

每个区域有独立的 SQLite Durable Object。对象名固定为 `live-v1/<区域>`。发布时校验访客版面、时间、摘要、来源、报道编号、首页与正文的一致性以及图片标识，拒绝版本倒退和同时间戳内容冲突。单个区域用事务切换版面、图片清单及已取得的图片。只保留当前版本，缺图时从其他区域读取。未收到回调的区域在后续调度中优先从同版节点补齐，再尝试发布源。每次最多补十二张，首页优先。损坏的正文或封面校验失败后移除，留待重新同步。

| 首选区域 | 主要请求来源 | 两个候选区域 |
| --- | --- | --- |
| enam | 北美东部、南美、未知地区 | wnam、weur |
| wnam | 北美西部及墨西哥 | enam、apac-ne |
| weur | 欧洲、非洲及部分中东国家 | enam、apac-se |
| apac-ne | 东北亚 | apac-se、wnam |
| apac-se | 其余亚洲地区 | apac-ne、oc |
| oc | 大洋洲 | apac-se、apac-ne |

按请求进入 Cloudflare 时提供的国家或地区、洲和部分州省代码选路。设备无需提供 GPS。区域为首次创建对象的[选址偏好](https://developers.cloudflare.com/durable-objects/reference/data-location/)，检查结果中的三字码为当时的网络出口。云服务商可能调整位置。非洲、南美和中东使用邻近区域，封面仍可命中当地的 [Cloudflare 边缘缓存](https://developers.cloudflare.com/workers/runtime-apis/cache/)。

## 手机如何读取

- 审核通过的媒体封面优先走全球入口。校验预览票据后，以内容摘要为键查找 JPEG，边缘缓存有效期 90 秒。缓存命中时也核对摘要。设备上的缓存按同一内容地址复用，变图即换地址。
- 读取区域数据时，首选节点缺失、出错、超过 1.2 秒或版面已达 155 秒则并发咨询两个候选节点。优先选新版，同版选先到的节点。取得新鲜结果后最多再等 40 毫秒比较版本。超过 15 分钟的副本停止分发。只读模式可再向 Firebase 请求新闻。旧版时间和离线状态由 App 提示。
- 经认证的个性化版面和 WebSocket 通过两个入口访问同一套社区数据。账号、个人稿件、评论、草稿和会话不写入区域新闻库。已登录读者的版面支持条件请求，未变时返回 304。客户端保留该账号已知的屏蔽记录。换账号或会话后须重新获取版面。
- 请求超时、连接失败或服务端异常时，手机可以切换入口重试安全的读取。身份拒绝或限流时停止。发布、评论及其他写请求若已发出且结果不明，先刷新核实。资料库有独立的操作编号去重与版本检查。
- 社区使用一套事务状态，避免账号、积分和审核结果分叉。[底层 SQLite 持久化机制](https://blog.cloudflare.com/sqlite-in-durable-objects/)提供多机日志确认。共享社区服务整体不可用时，媒体仍可只读，账号写入和实时同步会暂停。Firebase 中断时新一期可能延迟。各区域仍共用云账号、平台及额度。

## 部署顺序

在项目根目录执行。依赖已安装在 Service 和 Service/edge。首次开通空环境时，先准备 Firebase 权限和趋势服务，再用 `node Service/community/build.mjs .build-live/bootstrap --bootstrap` 构建并部署社区，建立 Community 类。通过 Wrangler 为社区设置独立的 CLIENT_TICKET、OWNER 和 NEWSMAN_ENDPOINT。前两项用独立生成的至少 32 字符随机值。已有环境跳过首次部署步骤。保持应用的云项目、社区命名空间和签名配置一致。

```sh
d=.build-live/onair/global
node Service/global/build.mjs "$d/global"
node Service/community/build.mjs "$d/community"
node Service/edge/build.mjs "$d/build"
Service/edge/node_modules/.bin/wrangler deploy --config "$d/global/wrangler.json"
```

全球服务首次部署需通过 Wrangler 的 secret put 或 secret bulk 设置 CLIENT_TICKET、NEWSMAN_ENDPOINT 和独立的 MONITOR。前两项与现有私人测试票据和新闻只读地址保持一致。监测凭据须独立随机生成，长度最少 32 字符，仅置于受保护的运维环境。全球服务无需管理员口令、Firebase 写入令牌或推送密钥。不要把私有文件打进源码包或通过聊天传递。

```sh
Service/edge/node_modules/.bin/wrangler deploy --config "$d/community/wrangler.json"
Service/edge/node_modules/.bin/wrangler deploy --config "$d/build/wrangler.json"
node Tools/global-status.mjs
node Tools/cloud-status.mjs --operators --require-trends
node Tools/community-status.mjs
```

首次部署或更新后等待版本传播和主备检查。无需手工停止现有服务。核对实际部署版本、采集计划和监测命令返回码。若需回退，用已验证的构建重新发布相应脚本并保留对象命名空间、凭据和调度。勿删除账号库或清除发布租约。

## 监测与限额

`node Tools/global-status.mjs` 读取本机私有配置，也可由环境提供 ONAIR_GATEWAY、ONAIR_PREVIEW、ONAIR_MONITOR、NEWSMAN_ENDPOINT。它以只读方式核对发布源、六个副本、两组绕行检查及图片字节，在发布切换时自动重试。输出不含凭据，检查失败返回非零。该命令用于验收和排障，不参与采集或同步。

- `/_ops/regions` 校验各区域版面和全部在用图片。检查 missing、verifiedPhotos、digest 和时间。
- `/_ops/failover` 在诊断请求中排除每个首选区域，验证候选区域能读取版面和十张首页图片。
- `/_ops/peers` 从每个云端区域发起同样的排除检查。计时包括跨区调用、候选读取和本地完整性校验。只回传结果摘要，耗时不含手机接入网络、整版传输和屏幕渲染。

仅授予独立监测密钥上述权限。不要公开这些接口的凭据。关注 [Durable Objects 额度](https://developers.cloudflare.com/durable-objects/platform/pricing/)、[Workers 限制](https://developers.cloudflare.com/workers/platform/limits/) 和 [Firebase 用量](https://firebase.google.com/pricing)。免费额度由同账号下的业务共享，定时检查、图片修补和读者访问都消耗资源。某一地区落后时先查看下一轮自动修复，持续落后时检查服务绑定、授权、额度、采集心跳及上游时间。
