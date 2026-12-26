# How onAir personalizes news

[中文说明](#中文说明) · [Scoring code](../Service/community/recommendations.mjs) · [Tests](../Service/test/recommendations.test.mjs)

An account that saves technology coverage will see more technology stories in **Interests** and can receive a different selection of **important** alerts. Other readers still see the same global and English Top 10 editions, subject to their visibility rules. The two-hour headline schedule and the chronological 24h Live list are independent of personalization. Creator slots keep their positions.

## Which stories make the shared Top 10

The [trend service](../Service/trends/engine.mjs) groups reports by event, takes each search market’s strongest match and limits each social platform to one contribution per event. It rewards attention from multiple regions. Independent newsrooms and a burst of fresh coverage add evidence. A weak match on a generic word alone cannot qualify as a strong signal. The [headline selector](../Service/feeds/rank.mjs) uses recency, publisher diversity and geographic spread. It also checks companion headlines to avoid repeating the same event across languages. Event grouping affects ranking and does not authorize copying text or images from another event.

The collector gives corroborated candidates early [article checks](../Service/edge/coverage.mjs). During the final 20 minutes of the normal two-hour hold, up to two of three cover checks can go to timely, corroborated stories, even if the RSS feed lacks an image. All source, readability, credit, safety and duplicate-image checks still apply. A trend may miss the front page when no eligible cover or readable source is available. A revoked or unavailable item may require an earlier repair.

## What came from X

onAir adapts four parts of the [open-source X ranking code](https://github.com/xai-org/x-algorithm/blob/303c941ad2758d42e51c1224782d25782e9dcdb6/xai-value-model/scoring.rs) in [x-value.mjs](../Service/community/x-value.mjs). The additive score combines action signals. The negative offset maps negative totals into a small positive range. The pool count and diversity multiplier discount repeated publishers in pre-penalty score order. The [upstream license](../licenses/x-algorithm-LICENSE.txt) and [change notice](../THIRD_PARTY.md) accompany the port.

The onAir account service builds its own bounded estimates from recent interactions with reviewed media. It runs without Phoenix, X production weights or requests to X. Reading history, dwell time, private drafts, comment content and report explanations are excluded. X and xAI receive no reader activity through this integration.

## Weights for onair-x-v2

| Feature | Interests | Important alerts | How it works |
| --- | ---: | ---: | --- |
| Bookmark | +1.60 | +1.60 | Active saves use article time because sync stores bookmark order |
| High rating | +1.45 | +1.45 | 7–10 scales from 0.25 to 1 |
| Repost | +1.20 | +1.20 | Active in-app repost of a publisher story |
| Discussion | +0.35 | +0.35 | One contribution per story even after several comments |
| Not interested | −1.10 | −1.10 | Swipe on an ordinary media story. Undo removes this signal |
| Low rating | −1.90 | −1.90 | 4–1 scales from 0.25 to 1. Ratings of 5 and 6 are neutral |
| Report | −2.70 | −2.70 | Hides that item and discounts similar items, mostly by publisher |
| Prior edition position | +0.60 | — | Carries forward the shared ranking of eligible stories |
| Freshness | +0.35 | +0.45 | Half-life of six hours for stories and 15 minutes for alerts |
| Prior qualifying interaction with this item | −1.10 | Exclude | Reduces repeated exposure |

Each action type contributes at most 48 recent rows per reader. Actions older than 30 days expire from ranking. The signal halves every seven days. The service matches 75% by topic and 25% by publisher, with reports weighted 15% by topic and 85% by publisher. Dismissals use 55% topic and 45% publisher. The matching mass `m` is compressed to `m / (1 + m)` before applying each coefficient. This limits the effect of repeated activity. The estimates are heuristic and have no implied probability calibration.

The publisher multiplier is `floor + (1 − floor) × decay^n`, where `n` counts earlier candidates from that publisher. Interests uses a floor of 0.55 and decay of 0.65. Alerts use 0.35 and 0.40. When alternatives are available, up to six of the first ten eligible media slots go to any one topic. Already acted-on or negatively weighted alternatives cannot displace a preferred story just to meet this target. Selecting only one category keeps that selection.

## Controls and delivery

Swipe left on an ordinary media story in **Interests** or **Search**. Tap **Undo** to restore the most recent dismissal. The library syncs up to 1,000 hidden IDs per account. It keeps bookmarks and reports separate. A hidden story stays out of these lists and important alerts, including queued alerts checked before delivery. It can still appear on Home, in Saved, in Live and as breaking news. Orders and actions sync when a device reconnects. Offline support requires a client that understands dismissals.

When dismissals are the only signals, similar stories move down by a small number of places using the bounded dismissal weight. Unrelated stories keep their relative order. With other eligible activity, the normal weighted mix applies. While an item is hidden its bookmark and rating do not act as positive preferences. The server records hides received with personalization off for visibility only. Turning personalization back on cannot turn those hides into learned signals.

**Settings → Reading → Personalize news** defaults to on for a connected account on a compatible server. Switching it off on a linked device restores the shared order and normal topic-based alerts after sync. Original actions remain in the account. New accounts without qualifying activity also use that baseline. Read-only replicas serve the shared edition.

The service considers important news from the last 15 minutes in the intersection of interests and enabled alert categories. For personalized readers it picks up to two positive-scoring candidates per window evaluation. This is a rolling selection, so new stories may enter on a later update. Each event is consumed once, including suppressed items. The server and the iOS foreground fallback use the same selection. The private feed marks suppressed items with `recommendAlert: false` so they stay readable in Live. Breaking alerts retain their own switch and priority. Quiet hours and visibility checks still apply.

To change the coefficients, edit [recommendations.mjs](../Service/community/recommendations.mjs), update the version label and run the following from the repository root before deploying the account API.

```sh
node --test Service/test/recommendations.test.mjs Service/test/push.test.mjs Service/test/edge-delivery.test.mjs
node Service/build-store.mjs
```

## 中文说明

**设置 → Reading → Personalize news** 默认开启。同一账号的设备会同步开关。关闭后恢复公共排序与按所选类别推送的方式，保留已有的收藏和评分。没有有效互动记录的账号也沿用公共排序。

左滑普通新闻只会影响当前账号的兴趣页、搜索结果和重点提醒。撤销后会删除这条偏好记录，原有收藏、评分和个人稿件不受影响。每个账号最多保留最近 1,000 条隐藏记录。个性化关闭期间服务器收到的隐藏操作只用于隐藏该报道。首次使用且只有隐藏记录时，相似稿件小幅后移，其他报道保持相对顺序。

全球榜按事件合并各地搜索及社交平台关注度。同一市场只取最强信号，同一平台重复转发不会反复加分。跨地区关注、新近独立报道和地区分布共同影响排名。换榜前优先检查热点候选的正文和媒体图片，仍须通过来源、正文、图片署名、安全和去重检查。没有合格图文的热点可能无法进入首页。

onAir 移植了 X 开源算法的加权评分、负分处理和重复来源降权逻辑，使用自己的新闻信号和权重。账号服务直接计算推荐，无需接入 X 账号或 Phoenix 模型。推荐过程不会把个人行为发送给 X 或 xAI，也不读取评论正文、语音内容、私密草稿或浏览停留时长。

- 收藏、7–10 分好评、转发和评论的系数分别为 +1.60、+1.45、+1.20、+0.35。不感兴趣为 −1.10，按类别 55%、媒体 45% 计算。1–4 分低评为 −1.90，举报为 −2.70。5–6 分保持中性。同篇反复评论只计一次。
- 每种行为最多读取最近 48 条记录，最长回看 30 天，每七天影响减半。收藏按报道日期计算。大部分行为更影响同类新闻，举报更多影响相同来源。
- 兴趣页会参考原有排名和新闻时效。其他已选类别有足够合适的候选时，前十个可排序的媒体位置中，同一类别最多占六个。只选一个类别时仍按用户的选择展示。
- 对已有有效行为的账号，每次从近 15 分钟且符合兴趣及推送开关的重点快讯中优选最多两条。被过滤的快讯仍可在 24h Live 中阅读。突发新闻保留独立优先通道，免打扰继续生效。
- 全球榜与英文榜保留各自的两小时更新节奏，滚动快讯继续按时间排列。账号的偏好分数只在服务器内使用。
