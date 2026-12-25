# my-project

基于 **React 19 + TypeScript + Vite + Vitest** 初始化的现代前端项目脚手架，已配置可运行的构建与单元测试脚本，配合每日上午 9:00（`Asia/Taipei`，UTC+8）自动化构建与测试巡检。

## 技术栈

- **框架**：React + TypeScript
- **构建工具**：Vite
- **测试框架**：Vitest + Testing Library (`jsdom`)
- **代码检查**：Oxlint

## 快速开始

```bash
# 安装依赖
npm install

# 启动本地开发服务器
npm run dev
```

## 常用脚本

| 命令 | 说明 |
| --- | --- |
| `npm run dev` | 启动本地热更新开发服务器 |
| `npm run build` | 执行 TypeScript 类型检查（`tsc -b`）并构建生产产物 |
| `npm test` | 单次运行 Vitest 单元测试（适用于 CI 与定时巡检） |
| `npm run test:watch` | 以监听模式运行 Vitest 测试 |
| `npm run typecheck` | 仅运行 TypeScript 类型检查 |
| `npm run lint` | 运行 Oxlint 代码质量检查 |
| `npm run preview` | 本地预览 `dist/` 生产构建结果 |

## 目录结构

```text
├── index.html
├── package.json
├── vite.config.ts
├── vitest.config.ts
└── src/
    ├── App.tsx
    ├── App.css
    ├── App.test.tsx
    ├── index.css
    ├── main.tsx
    ├── components/
    │   └── ChecklistCard.tsx
    ├── test/
    │   └── setup.ts
    └── utils/
        ├── projectHealth.ts
        └── projectHealth.test.ts
```
