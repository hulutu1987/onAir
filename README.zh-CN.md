# onAir 全球新闻聚合

[English](README.md) · [免费下载完整源码](https://github.com/hulutu1987/onAir/archive/refs/heads/main.zip) · [自部署指南](Service/SELF_HOSTING.md) · [MIT 许可证](LICENSE)

**已融入 [X 开源推荐算法](https://github.com/xai-org/x-algorithm)的多行为评分和来源多样性机制。** onAir 根据收藏、评分、转发、评论和举报调整兴趣页排序与重点快讯推送。可在设置中关闭个性化。[查看权重和隐私说明](docs/recommendations.md#中文说明)。

![onAir 全球十大头条](docs/onair.png)

onAir 包含原生 iOS 和 Android 客户端、新闻采集与排名、账号与社区服务、新闻分享网站。可以下载后自行修改和部署。默认界面为英文，支持在设备能力允许时切换翻译与原文。

- 首页展示十条头条。点开后可阅读完整正文、查看图片和视频，翻译后点 **Show original** 可切回原文。原站无法读取时，应用会尝试同一事件的其他媒体报道，分别标明头条来源和实际正文来源。若仍无法取得完整报道，保留摘要和原站入口。
- 24h Live 提供可按类别筛选的文字快讯。用户可设置兴趣、推送和免打扰时间。
- 创作者有短、中、长三种稿件模板，可以编辑图片、上传视频和同步草稿。读者可评论、评分、举报或导出带署名的图片和 PDF。
- 通过设备配对同步账号、兴趣、收藏和草稿。运营者自行管理审核、客服和数据。

## 功能截图

以下画面均截自 Pixel 9a 真机，点击任意截图可查看原图。

<table>
  <tr>
    <td align="center" width="33%">
      <a href="docs/screenshots/top-ten.png"><img src="docs/screenshots/top-ten.png" width="100%" alt="带媒体署名和封面的热门报道"></a><br>
      <strong>十大头条</strong>
    </td>
    <td align="center" width="33%">
      <a href="docs/screenshots/live.png"><img src="docs/screenshots/live.png" width="100%" alt="可按类别筛选的滚动新闻时间线"></a><br>
      <strong>滚动快讯</strong>
    </td>
    <td align="center" width="33%">
      <a href="docs/screenshots/topics.png"><img src="docs/screenshots/topics.png" width="100%" alt="勾选想要关注的新闻类别"></a><br>
      <strong>兴趣选择</strong>
    </td>
  </tr>
  <tr>
    <td align="center" width="33%">
      <a href="docs/screenshots/translation.png"><img src="docs/screenshots/translation.png" width="100%" alt="中文译文和切回原文的按钮"></a><br>
      <strong>AI 翻译</strong>
    </td>
    <td align="center" width="33%">
      <a href="docs/screenshots/ratings.png"><img src="docs/screenshots/ratings.png" width="100%" alt="语音评论和 1 到 10 分的报道评分"></a><br>
      <strong>评论评分</strong>
    </td>
    <td align="center" width="33%">
      <a href="docs/screenshots/editor.png"><img src="docs/screenshots/editor.png" width="100%" alt="稿件模板、分类菜单和写作工具"></a><br>
      <strong>投稿编辑</strong>
    </td>
  </tr>
</table>

## 先在本机试用

下载 ZIP 并解压后，在项目根目录打开终端。也可以用 Git 克隆。以下命令使用 Node.js 24 和 npm。

```sh
git clone https://github.com/hulutu1987/onAir.git
cd onAir
npm ci --prefix Service
node Tools/smoke.mjs
```

已解压 ZIP 时跳过前两行。最后一条命令使用内存数据库检查本地服务、创建阅读会话并验证空白首页，结束后自动退出。无需登录云账号。

启动独立采集服务可运行 `NEWSMAN_PORTABLE_MEDIA=1 npm start --prefix Service`。在浏览器打开[健康检查](http://127.0.0.1:8790/health)，等待 updatedAt 出现时间。首次采集需要满足来源、时效和稿件数量要求，程序不会用测试稿填满首页。此模式主要审核媒体文字，只显示已核准的图片。Mac 用户可先运行 `node Service/safety/setup.mjs` 安装本地审核引擎，再运行 `npm start --prefix Service`。本地开发服务只监听回环地址。

## 编译与配置

| 目标 | 方式 |
| --- | --- |
| Android | 按 [Android 说明](Android/README.md) 安装 JDK 和 SDK。在 Android 目录运行 `./gradlew :app:assemblePreview` 可编译本地预览版，通过 USB 和 adb reverse 访问本机 8790 端口 |
| iPhone 或 iPad | 用 Xcode 打开 [FieldNews.xcodeproj](iOS/FieldNews.xcodeproj)，按 [iOS 说明](iOS/README.md) 配置自己的团队和签名。最低 iOS 18 |
| Mac | 安装 Xcode 和 Node.js 后运行 `./启动onAir.command` |
| 跨设备公网服务 | 按[完整部署步骤](Service/SELF_HOSTING.md) 配置自己的 Cloudflare 和 Firebase，包含采集、排名、社区 API 及网页四个服务 |

公开版默认使用不可访问的示例域名，避免连接作者的生产服务。复制下方命令，把四个参数换成你自己的 Workers 子域名前缀、Firebase 项目 ID、应用标识和公开客服邮箱。首次保留 `--dry-run` 检查参数，确认后删除该选项再运行一次，自动改写两端和服务的对应配置。请在全新副本中执行。

```sh
node Tools/configure.mjs --tenant my-tenant --project my-project-id \
  --app-id org.example.reader --contact desk@example.org --dry-run
```

配置命令只修改本地源码。接着按[云端指南](Service/SELF_HOSTING.md)准备独立数据库、私密凭据和审核后台，再依次部署排名、API、网页及采集器。启用采集后运行 `node Tools/store-status.mjs` 检查站点并查看实际出刊时间。托管、模型和图片处理等第三方服务如有费用，由各服务商按实际使用计费。私钥、个人资料、数据库、会话和签名文件请勿上传到 GitHub。

新闻源见[媒体清单](Service/feeds/sources.mjs)，另有[社交来源](Service/feeds/social.md)、[正文提取](Reader/README.md)、[积分规则](Service/points.md)和[社区管理](Service/community/README.md)。使用 `npm test --prefix Service` 运行后端测试，部署所需依赖与本地构建命令见[开发说明](README.md#development)。

## 版权

Copyright (c) 2026 hulutu1987。onAir 原创软件使用 [MIT 许可证](LICENSE)。允许免费使用、修改、部署、分发和商用。分发副本或软件的实质部分时，请保留版权声明及许可声明。第三方依赖、外部新闻、照片、视频和用户作品按[各自的权利和许可](THIRD_PARTY.md)处理。
