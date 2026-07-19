# Review Intelligence Web

这是 Review Intelligence 的全栈 Web 应用，基于 Next.js、React 和 vinext。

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
