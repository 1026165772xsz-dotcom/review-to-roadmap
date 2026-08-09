# App AI Review Copilot｜AI 驱动的 App Store 评论洞察与产品规划平台

这是 App AI Review Copilot 的全栈 Web 应用，基于 Next.js、React 和 vinext。

当前版本支持评论相关性清洗与审计、动态主题发现、版本更新复盘、PRD 与测试用例生成、
证据链校验及人工审核反馈。确定性规则负责采集、去重、统计和关联验证，模型负责运行时
语义分类与产品方案生成。

## 命令

```powershell
pnpm install
pnpm dev
pnpm build
pnpm test
```

运行前请参考项目根目录的 [`README.md`](../README.md) 配置 `web/.env.local`。
API Key 只从服务端环境变量读取，不应提交到仓库。

## 公开测试保护

公开前请启用 D1，并通过服务端环境变量配置：

- 每个 IP 每小时的分析次数；
- 单次评论数量；
- 模型超时与重试次数；
- 每日预估模型预算；
- IP 哈希盐；
- 可选的邀请码 SHA-256。

默认配置参考 `.env.example`。费用上限使用“每次模型运行预估费用”进行预留，
适用于无法稳定返回 token 费用的兼容模型服务；报告和日志不得将该预估描述为实际账单。
