# Nestor 前端

Nestor 的 Web 前端，交互、布局与样式与既有设计保持一致。

## 技术栈

- React 19 + TypeScript + Vite
- Zustand + immer：客户端状态
- lucide-react：图标
- 复用 `src/styles/` 的 CSS 设计系统与类名，无 Tailwind、无组件库

## 运行

开发服务固定监听 `http://127.0.0.1:37458/`。

```bash
npm install
npm run dev
npm run build
npm run typecheck
```

## 目录

```text
src/
├── App.tsx                应用外壳、主题与全局快捷键
├── store/appStore.ts      全部客户端状态与业务动作
├── data/seed.ts           初始数据（后续接后端替换）
├── lib/                   继承/覆盖同步、文件与格式化工具
├── components/            图标、头像、下拉选择、弹层、ProfileEditor、Toast
├── features/
│   ├── sidebar/           Bot 列表、服务器分组、右键/长按菜单
│   ├── chat/              消息、流式回复、附件、拖拽与选择提问
│   ├── viewer/            图片/视频/音频/PDF 预览器
│   ├── panels/            Bot 资料、定义、模型、挡位、记忆、Skill、MCP、Routine、心跳、运行记录、继承、导入导出、用量统计
│   └── settings/          设置弹窗
└── styles/                样式文件
```

## 当前状态

- 数据仍为页面内初始数据，在内存中操作；尚未接入 HTTP API / watch 流。
- 后端接口与 watch 流的接入点在 `src/store/appStore.ts` 与 `src/data/seed.ts`。
