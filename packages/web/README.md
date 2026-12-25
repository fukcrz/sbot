# Sbot 前端

Sbot 的 Web 前端，交互、布局与样式与既有设计保持一致。数据来自后端 HTTP API 与 `/api/watch` 实时流（协议类型见 `@sbot/protocol`，接口见 `docs/接口契约.md`）。

## 技术栈

- React 19 + TypeScript + Vite
- Zustand + immer：客户端状态
- lucide-react：图标
- 复用 `src/styles/` 的 CSS 设计系统与类名，无 Tailwind、无组件库

## 运行

开发服务固定监听 `http://127.0.0.1:7269/`，`/api`（含 `/api/watch` WebSocket）代理到本机后端 `http://127.0.0.1:7268`，需同时运行 `npm run dev:backend`。

```bash
npm install --include=dev
npm run dev       # 需要后端同时运行
npm run build
npm run typecheck
```

生产构建由后端同源托管，客户端只与自己直连的后端（当前页面 origin）通信；远程后端由直连后端通过 `/api/remote/:serverId` 代理并在同一条 watch 上汇聚事件。

## 目录

```text
src/
├── App.tsx                应用外壳、主题、全局快捷键与启动引导
├── api/                   HTTP 客户端（client.ts）与 watch WebSocket（watch.ts）
├── store/
│   ├── appStore.ts        zustand store 装配、UI 与导航动作
│   ├── serverActions.ts   启动引导、服务器连接与重连、watch 事件处理、本地偏好持久化
│   ├── botActions.ts      Bot/定义/供应商/模型/记忆/Skill/Routine/继承/导出/用量
│   ├── chatActions.ts     消息分页、发送、附件、提问作答、流式合并
│   ├── helpers.ts         状态查询与消息规范化辅助
│   └── types.ts           AppState / ModalState / 面板键 / 默认偏好
├── data/providers.ts      供应商预设目录与协议枚举（客户端内置）
├── lib/                   工具、继承项构造、localStorage 持久化
├── components/            图标、头像、下拉选择、弹层、ProfileEditor、Toast
├── features/
│   ├── sidebar/           Bot 列表、服务器分组、右键/长按菜单
│   ├── chat/              消息、流式回复、附件、拖拽与选择提问
│   ├── viewer/            图片/视频/音频/PDF 预览器
│   ├── panels/            Bot 资料、定义、模型、记忆、Skill、Routine、继承、导入导出、用量统计
│   └── settings/          设置弹窗
└── styles/                样式文件
```

## 本地存储

`localStorage["sbot.ui.v1"]` 只存纯前端 UI 状态：`currentServerId`、各服务器选中的 Bot（`active`）、折叠分组（`collapsed`）。服务器列表与远程凭据来自 `/api/servers`，`theme` 与 `settings` 偏好来自 `/api/prefs`；Bot、消息与面板数据全部来自后端，不落地到浏览器。

## 当前状态

- Bot、消息、流式事件、定义文件、记忆、Skill、Routine、供应商与模型、继承、导入导出、附件、用量统计均对接后端接口。
- 原型的页面内假数据、定时器流式回复与写死的用量图表已全部移除。
- 多后端（服务器列表、远程代理、watch 汇聚、直连后端保存的偏好）已接入；客户端不存服务器信息与远程凭据。
- Electron 桌面壳可注入 `window.sbotDesktop.getPathForFile(file)` 提供本机绝对路径；存在时附件以 `local-path` 提交，并结合设置项 `copyFiles` 决定是否复制。页面也提供 `window.sbotDesktop.inspectPath(path)` 校验拖入路径是否目录，目录以 `local-dir` 只提交原路径引用、始终不复制。
