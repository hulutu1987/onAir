# onAir 社交来源

## 云端热点人物

云端趋势服务每 10 分钟检查公开线索，每次新闻更新都重新核对话题热度。只从经审核的媒体稿件、订阅源、[Techmeme](https://www.techmeme.com/) 和 [Mediagazer](https://mediagazer.com/) 获取 X 直链。使用 [X Publish](https://help.x.com/en/using-x/how-to-embed-a-post) 检查账号、姓名、帖子编号及时间。[关注名单](x-source.mjs)现有 88 个账号。每轮预留 2 个轮换名额，每次最多核对 8 条。它不会读取私人时间线，也不能发现全部帖子。

特朗普的 Truth Social 原帖经 [Trump’s Truth RSS](https://www.trumpstruth.org/faq) 与 [CNN 公开档案](https://ix.cnn.io/data/truth-social/truth_archive.json) 交叉核对。档案更新可能有延迟。仅接受近 24 小时内两边帖号、归属、时间和文字一致的原创记录，跳过已知撤稿、回复、转帖及纯链接。对 5xx 或连接超时最多提前补查一次。其他来源仍可单独参与。

[筛选逻辑](../trends/voices.mjs)要求帖文与近 6 小时内新闻的具体事件匹配，并符合以下条件之一。

- 至少两家不同媒体有不同标题的对应报道。
- 一篇媒体报道与至少两个搜索市场中的同一主题吻合。
- 近期报道已滚出订阅时，须有 4 小时内的报道和原帖，同时在过去 12 小时的已审核快讯里再找到至少两家不同媒体的高度匹配报道。

每轮每人和每事件至多一次，总计最多 4 条。入选报道获得 3 分趋势加分，趋势总分封顶 45 分。原帖不计为独立媒体，不触发紧急通知，不改变两小时首页换榜周期。公开内容只有署名、原帖时间、入口和媒体标题。来源核验不验证主张真假。原帖不可核对时，该轮会撤下入口。

## 本地独立服务

服务每次刷新榜单时，读取已启用的社交来源。发布时刻取自原平台，导入文件由供稿方提供日期。没有日期、时间在未来或已发布超过 24 小时的社交内容会被跳过。采用链接和简短摘录，不获取原视频、不截取未经许可的封面。平台和账号与媒体名分别保留。

原有的 `NEWSMAKER_` 环境变量仍然有效。两种前缀同时配置时，优先读取 `NEWSMAN_`。

## 来源与实际状态

| 来源 | 默认状态 | 如何启用自动同步 |
| --- | --- | --- |
| Bluesky | 已启用 | 使用[公开作者时间线](https://github.com/bluesky-social/bsky-docs/blob/main/docs/tutorials/viewing-feeds.mdx)中的 Reuters、AP 和 The Guardian 域名账号。每个账号取最近 8 条，图片只接收可核对发帖人标识的原帖预览，跳过转帖、评论和带有内容标签的帖子。设置 `NEWSMAN_BLUESKY=0` 可关闭 |
| X | 云端公开引用已启用，独立搜索另配 | 为[近期帖子搜索](https://docs.x.com/x-api/posts/search/introduction)配置 `NEWSMAN_X_TOKEN` 和 `NEWSMAN_X_QUERY`。仅检索指定查询，最多 10 条，跳过受保护账号、敏感标记和引用类帖子 |
| 新浪微博 | 待配置 | 由运营人员安装并授权[微博官方 CLI](https://open.weibo.com/cli)。将 `NEWSMAN_WEIBO_CLI` 设为已授权的可执行文件绝对路径。服务以只读方式调用当前账号的 `statuses user_timeline/biz`，仅接受公开、原发、可归属作者及发布时间的内容 |
| TikTok | 待配置 | 配置授权创作者的 `NEWSMAN_TIKTOK_TOKEN`，需要 [Display API 的 video.list 权限](https://developers.tiktok.com/docs/en/tiktok-api-v2-video-list)。每轮读取该创作者最近 10 个公开视频的元数据 |
| 抖音 | 待配置 | 经批准使用[视频搜索](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/douyin-search-capability/aweme-dy-video-search/)后，设置 `NEWSMAN_DOUYIN_TOKEN`、合规分配的 `NEWSMAN_DOUYIN_DEVICE_ID` 和 `NEWSMAN_DOUYIN_KEYWORD`。按发布时间降序读取一天内的 10 条视频。按平台批准的场景及额度使用 |
| 小红书 RedNote | 授权导入 | 官方将 [read_notes 和 read_topic_notes](https://openaccount.xiaohongshu.com/docs/scope) 列为内测权限。此版通过已授权的供稿文件或读者提供的原帖链接接入，未接入平台内部笔记检索 |

配置仅通过服务进程的环境变量读取。请使用受控环境管理密钥，在启动服务前设置，过期后更新并重启。不要写入移动端、代码或共享文档。各平台额度、费用、展示和留存要求由运营方按授权范围核实。状态中的 configured 代表已设置必要选项，不能证明凭据有效。请求失败只跳过对应来源。

## 授权导入文件

将 `NEWSMAN_SOCIAL_FILE` 指向仅运营人员可写的本机 UTF-8 JSON 文件。服务每次定时刷新时重新读取，可对接已获许可的内容供应方导出流程。建议写入临时文件后再原子替换。每个文件最大 2 MB，最多 200 条。以下结构示例为虚构占位内容，未作为新闻打包。请更换为有权使用的公开帖子、真实日期及来源。

```json
[
  {
    "platform": "RedNote",
    "handle": "真实作者公开账号",
    "url": "https://www.xiaohongshu.com/explore/0123456789abcdef01234567",
    "publishedAt": "2026-01-01T12:00:00+08:00",
    "title": "已获授权的标题",
    "summary": "已获授权展示的简短导语",
    "public": true,
    "authorized": true
  }
]
```

- platform 取 X、Weibo、TikTok、Douyin、RedNote 或 Bluesky。url 必须为该平台的单条内容直链。服务剥离分享参数和跟踪信息。短链接需先在原平台复制完整地址。个别平台可能要求登录或原分享权限。
- publishedAt 使用带时区的原帖发布时间。不得用同步时间代替。public 和 authorized 由供稿方如实确认，布尔字段不能替代真实授权。
- 文件仅供本机编排。删除输入条目不等于从历史收藏、转发和数据库撤下内容，侵权或撤回场景还需使用[内容审核工具](../README.md)移除相关记录。

## 验证

在 Service 目录运行 `node --test feeds/social.test.mjs`。测试通过模拟响应验证各授权平台的字段解析、日期、失败隔离和接口凭据保护，使用临时文件验证小红书等平台授权导入。仅 Bluesky 使用公开 API 做过实际联网验证，其他平台未使用真实账户或令牌。2026-12-21 的一次独立采样获得三个账号的共 24 条公开帖子，最终展示数还受时效筛选、跨来源聚类和排序影响。
