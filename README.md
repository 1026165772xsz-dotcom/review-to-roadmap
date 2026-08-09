# App AI Review Copilot｜AI 驱动的 App Store 评论洞察与产品规划平台

面向产品团队的 App Store 评论分析平台。系统可以收集美国区或中国区评论，或导入
JSON/CSV 数据，完成清洗去重、动态主题发现、问题分析、版本规划、PRD
和测试用例设计，并验证评论、发现、需求和测试之间的关联。

当前版本在去重和字段规范化之外增加了评论相关性筛选：模型判断评论是否与应用体验
相关，只有高置信度的无关或刷屏内容会被排除，不确定评论会保留并在“清洗审计”中
单独展示。产品交付区还会结合评论携带的版本号与可获得的官方版本信息，生成版本更新
复盘；人工审核区支持对发现、需求和测试用例记录接受、驳回或修改意见。

## 本地运行

项目位于 `web/`，需要 Node.js 22.13 或更高版本。

```powershell
cd web
Copy-Item .env.example .env.local
# 在 .env.local 中配置 AI_API_KEY 等模型参数
pnpm install
pnpm dev
```

打开 `http://localhost:3000`。

首页只用于输入 App Store 链接、导入评论数据和填写分析约束。商店区域会根据
链接中的 `/us/` 或 `/cn/` 自动识别；应用搜索结果链接会先返回候选应用供用户确认，
无需手动选择区域。美国区仍是面试指定示例必须使用的区域，中国区作为额外适配能力。
“目标与限制”会作为本次运行的 `analysisGoal` 传给语言模型。模型分析完成且
关联校验通过的运行会进入右上角的“已验证样例”，其中记录应用名称、数据量、
目标与限制和完整报告。本地历史保存在浏览器 `localStorage` 中。

分析范围默认最多 50 条评论、最近 7 天。用户可以在日期区间日历中同时设置
开始日期、结束日期和采集数量，单次最多 1000 条。采集器会继续读取分页，
直到取得足够的区间内评论、越过开始日期，或达到保守的 20 页上限；模型只会
接收清洗、日期筛选和数量截断后的评论。

未配置 API Key 时，系统仍可完成评论收集、清洗、去重和确定性统计，但不会
伪造动态主题、PRD 或测试用例。

## 数据收集方法

第三方公开应用的评论通过 Apple iTunes Customer Reviews RSS JSON Feed 获取：

```text
https://itunes.apple.com/{storefront}/rss/customerreviews/page={page}/id={appId}/sortby=mostrecent/json
```

`storefront` 由链接中的 `/us/` 或 `/cn/` 确定。采集器保存评论 ID、评分、标题、
正文、版本、作者、日期、区域和来源链接，并执行保守分页、重复页终止、瞬时错误重试、
日期范围过滤和 1000 条硬上限。公共 RSS 可能出现区域不可用、历史深度有限或临时失败，
界面会如实显示限制并允许改用 JSON/CSV 导入。

在线部署环境可能被 Apple 拒绝访问该旧 RSS 域名。网页因此会优先让用户当前浏览器
直接请求同一个允许跨域访问的 Apple RSS JSON Feed，再把原始评论提交给本站服务端
完成清洗、模型分析和关联校验；报告会把这种运行标记为“Apple RSS（浏览器直连）”。
该通道不读取或传输浏览器账号、Cookie 或 API Key，并继续保留服务端采集和
JSON/CSV 导入作为故障处理路径。如果用户所在网络也无法访问 Apple，系统会明确返回
收集错误，不会生成或补造评论。

Apple 官方 App Store Connect Customer Reviews API 需要授权，适用于 API 用户
拥有的应用，因此不是本项目分析第三方示例应用的默认数据源。详细决策见
[`docs/PROJECT_PLAN.md`](docs/PROJECT_PLAN.md)。

## 模型配置

模型密钥必须写入 Git 忽略的 `web/.env.local`，不要粘贴到提示词、源码、
截图、Issue 或提交记录。

也可以使用本地遮罩输入脚本：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\configure-openai-key.ps1
```

模型适配器支持官方 OpenAI Responses API 和兼容 OpenAI Chat Completions
协议的服务。兼容服务会先尝试严格 JSON Schema，服务不支持时再回退到
JSON Object。模型提示不包含应用专属分类，要求所有面向用户的分析内容使用
简体中文，并保留评论原文。

每项产品需求都包含：

- 用户问题
- 需求分析
- 解决方案
- 范围内与范围外
- 优先级和交付版本
- 验收标准
- 来源评论和覆盖测试

## 离线样例

[`web/samples/cached-analysis-workout-women-us.json`](web/samples/cached-analysis-workout-women-us.json)
和
[`web/samples/cached-analysis-naruto-cn.json`](web/samples/cached-analysis-naruto-cn.json)
是两次真实模型运行生成的已验证缓存：前者包含 50 条来自美国区 App Store 的评论，
后者包含 200 条来自中国区 App Store 的评论。两个样例都保留动态分类、问题发现、
PRD、测试用例、模型元数据和验证结果，并会在全新浏览器中自动出现在“已验证样例”。

样例只用于外部网络不可用时查看产品能力；当网络和模型配置可用时，应用仍可
处理未见过的 App Store 链接、兼容导入数据和新的分析目标。

## 导入格式

JSON 可以是数组，也可以是 `{ "reviews": [...] }`；CSV 使用相同字段名。

必填字段：

- `review_id`
- `rating`（1–5 的整数）
- `title` 或 `body`
- `date`（ISO 兼容日期）

可选字段：

- `version`
- `author`
- `territory`
- `source_url`

JSON 示例：

```json
{
  "reviews": [
    {
      "review_id": "review-001",
      "rating": 2,
      "title": "订阅说明不清楚",
      "body": "希望付款前明确显示试用期和续费价格。",
      "date": "2026-07-15T08:30:00Z",
      "version": "3.4.0",
      "author": "sample-user",
      "territory": "US",
      "source_url": "https://example.invalid/reviews/review-001"
    }
  ]
}
```

CSV 示例：

```csv
review_id,rating,title,body,date,version,author,territory,source_url
review-001,2,订阅说明不清楚,希望付款前明确显示试用期和续费价格。,2026-07-15T08:30:00Z,3.4.0,sample-user,US,https://example.invalid/reviews/review-001
```

`review_id` 缺失时导入器会生成本地 ID；无效评分、缺少标题和正文，或无效日期会
返回带行号的错误并拒绝本次导入，不会静默丢弃数据。

更多架构、流程和限制见 [`docs/PROJECT_PLAN.md`](docs/PROJECT_PLAN.md)。
