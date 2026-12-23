# newsman 内容审核与来源提示

## 本机运行

在 Service 目录使用 Node.js 24、macOS、Xcode 和已安装的中文、英文句向量资源。启动器在开启服务前准备审核组件。手动复测可以执行下列命令。

```sh
npm ci
node safety/setup.mjs
node --test test/safety.test.mjs
```

初始化会在 `data/safety` 下编译 [Swift 助手](safety/review.swift)，获取约 4.2 MB 的固定版本依赖，校验 SHA-256，并用测试目录中的图片和测试词预热。首次准备可能需要数十秒。源码包不含本机模型、新闻缓存或用户数据。已下载且校验成功后，审核无需外部 API 密钥，无需把用户文字、语音或照片发给模型供应商。公开媒体封面仍需从来源站点下载。

## 三种不同的问题

| 读者关心的问题 | 处理方法 |
| --- | --- |
| 内容适合展示吗 | 检查正文、标题、图注、图片内文字、原帖摘要、相关报道的标题、个人头像、评论和语音转写。安全筛查通过才允许新提交的内容入库 |
| 谁发布的 | 核对固定媒体清单的名称、域名和平台。对指定的 Bluesky 公开账号还核对账号、媒体名称和原帖路径。个人投稿要求已由人工审核的创作者账号。普通读者提交的链接和不能匹配的来源标明未核实 |
| 事实成立吗 | 用本机句向量检查同一事件相关标题的语义是否一致。不同媒体都提到相似事件，仍然不能证明报道属实。没有足够证据或来源身份不明时保留未确定提示，供普通读者和监督者判断 |

审核结果中的 `safety=passed` 只表示内容通过筛查。`sourceStatus` 的 matched 表示名称与允许的来源匹配，account 表示创作者账号，unverified 表示未能核实。`status` 仅可能为 uncertain 或 flagged。后者提示已匹配的其他来源标题可能谈论不同事件，需重读原文。模型不自动裁决事实，也不会根据与模型意见不一致而扣分或取消监督者资格。

## 筛查方法与失败处理

- [审核流程](safety.mjs)先规范化字符，检查儿童暴力、色情、恐怖图片、血腥画面等中英文风险线索。文本按重叠窗口送入 [Apple Natural Language 句向量](https://developer.apple.com/documentation/naturallanguage/nlembedding/sentenceembedding(for:))，与风险及普通新闻短语比较。不同来源的标题相似度单独计算。
- 图像经过解码和重新编码。[Apple Vision](https://developer.apple.com/documentation/vision/vnclassifyimagerequest)识别场景、人物和画面文字。OCR 结果接受相同文字筛查。场景标签、人物与异常颜色比例组合用于拦截疑似恐怖或暴力图片。另用本机 [MobileNetV2](https://github.com/infinitered/nsfwjs/tree/2286f17b7efee1558356dc8736391e63c6959a6e/models/mobilenet_v2)检查色情及不当插画。筛查覆盖每张个人稿件图片。
- 个人投稿、头像、分享、评论一旦命中风险就拒绝本次提交。模型不可用、超时、图片解码或扫描失败也拒绝提交。审核失败不会改成默认通过。
- 自动采集的文字命中风险时整条跳过。公开封面只从列明的 HTTPS 站点读取，禁止重定向，限制字节数和像素数量。客户端只展示经审核、按内容摘要定位的本机 JPEG 副本。若图片无法读取或未通过，就只保留报道文字。批次审核无法完成时保留此前成功的版本。
- 目前文字重点覆盖中文、英文。其他语言、遮挡或变形文字、图片拼接、转载误归属、冒名及语境反转都可能导致漏判或误判。语音评论的文字筛查以提交的转写为准，未单独核验录音与转写一致性。暴力图片筛查结合通用视觉模型和规则，未用真实违规图片做准确率评估。上线前需另行验证各语种和图片类别的效果，完善人工复审、举报和申诉。

## 模型与依赖来源

| 组件 | 来源与许可记录 |
| --- | --- |
| NSFWJS 模型文件 | 固定版本 [Infinite Red NSFWJS](https://github.com/infinitered/nsfwjs/blob/2286f17b7efee1558356dc8736391e63c6959a6e/LICENSE) 采用 MIT。上游 [nsfw_model 许可说明](https://github.com/GantMan/nsfw_model/blob/master/LICENSE.md)另列出第三方材料 |
| TensorFlow.js | 4.22.0 的 [Apache 2.0 许可](https://github.com/tensorflow/tfjs/blob/tfjs-v4.22.0/LICENSE)。通过 jsDelivr 取得已固定摘要的公开 npm 构建 |
| Natural Language、Vision、Accelerate | 使用 macOS 系统框架和可用的语言资源，未在应用包内分发 Apple 模型 |

测试使用测试目录中的独立图片、只含风险词的文字海报和损坏的图片字节，验证真实推理、拒绝流程、原始归属核查与封面替换。没有使用真实有害图像。
