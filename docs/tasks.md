# Sbot 实现任务

## 原型（已完成）

- [x] 聊天主界面与 Grok Bot 深色视觉
- [x] 多服务器 Bot 分组、筛选与切换
- [x] 新建/复制/继承选择项、Bot 导入导出、继承关系和删除
- [x] 独立设置窗与常用客户端偏好
- [x] 自定义选择菜单、键盘及外部点击行为
- [x] 桌面/移动端浏览器交互和截图验收（1440×900、390×844；新建、继承、设置、主题和选择菜单）
- [x] 迁移为 React + TypeScript + Vite 工程（`packages/web`），保留原有视觉与交互

## 正式产品

- [x] 工作区与依赖（npm workspaces、pi-durable/pi-ai/pi-coding-agent 1.10.0、fastify、ws、tsx）
- [x] 接口契约 `docs/接口契约.md` 与 `packages/protocol` 类型
- [x] 运行时契约 `packages/runtime/src/types.ts`
- [x] 服务契约 `packages/bot-core/src/service.ts`
- [x] `packages/runtime`：Harness 生命周期、provider/model 接线、用量采集、消息投影与流式、Worker anchor 与删除
- [x] `packages/backend`：HTTP 路由、watch、上传与文件、静态资源
- [x] `packages/bot-core`：Bot 定义/文件/继承/工具/Routine/心跳/服务
- [x] `packages/web`：接入真实 API + watch、清除原型数据
- [x] 端到端联调：真实模型 Bot 对话、流式、Worker、提问、重启恢复、删除、继承、Routine、附件、用量
- [x] 视觉验收：桌面 1440×900 与移动 390×844 截图（结论见 `docs/验收记录.md`）
- [x] `packages/desktop`：Electron 客户端壳（启动/复用本地后端、预加载文件路径桥、自检截图）
- [x] 文档同步（README、技术方案、接口契约、运行验证记录、验收记录、未确认业务规则）

## 代码整洁整改（第二轮）

- [x] 移除自动化测试代码与 test 脚本，项目规则改为实际运行验证（`AGENTS.md`）
- [x] 第一轮：后果性缺陷修复与重复实现合并（提交 `5bfacb0`）
- [x] 本机 `serverId` 修复：`initIdentity()` 在 `createApp` 之前确定身份
- [x] UI 讲解文案清理（`TransferPanels.tsx` 4 条）
- [x] 头像任务动效死代码清理（`Avatar.tsx`、`avatar.css`、`docs/UI设计.md`）
- [x] backend：路由按域拆分、请求体边界校验、watch 聚合拆分、desktop 自检模式分离
- [x] runtime：`runtime.ts` 拆分、Worker meta 边界解析、SDK kind 常量、路径越界统一、`computeClosure` 重写
- [x] web store：`botActions`/`serverActions`/`handleWatchEvent` 拆分、`active` 不变量统一、watch 帧边界校验
- [x] web UI：`ChatView`/`ProviderPanel`/`SettingsModal`/`Viewer` 拆分、面板 key/标题清单统一
- [x] bot-core：`BotCoreService` 按域拆分、工具名与路径校验派生、预览与日志统一
- [x] 整合验证：`npm run typecheck`、`npm run build`、实跑后端接口与页面
- [x] 提交

## 桌面打包与自动更新

- [x] esbuild 打包主进程与后端（含 knowledge 资源）
- [x] electron-builder Windows NSIS 安装包与 latest.yml
- [x] electron-updater 启动静默检查、下载进度、更新并重启
- [x] GitHub Actions v* tag 发布公开 Release
- [x] 发版脚本与版本号校验
- [x] 本地实际安装包验证与跨版本自动更新验证
- [x] 文档同步（README、desktop README、客户端自动更新方案、验证记录）

## Bot 间静默协作（2026-12-22）

- [x] runtime：`RunSourceTracker`/peer 来源标记与整轮 assistant 抑制（历史投影 + 流式占位）、`peer`/`peerOrigin` entry 字段、回信记录幂等、Worker anchor 来源传递
- [x] bot-core：Bot 主会话新增 `send_to_bot`、`notify_user`，Worker 共享 `send_to_bot` 投递与幂等键；提示词与工具描述同步
- [x] web/backend 摘要：Bot 间收发记录单行展示，不计未读、不通知/响铃、不更新 `lastMessage`
- [x] 文档同步（产品规则、技术方案、接口契约、UI 设计、未确认业务规则、运行验证记录、验收记录）
- [x] 实跑验证：真实后端 + mock SSE 两 Bot 往返、显式通知、peer Worker 汇报、用户 Worker 不变、流式抑制、重启、幂等；桌面与移动截图验收
- [x] `npm run typecheck`、`npm run build`

## 结构化提问超时（2026-12-22）

- [x] protocol/runtime：`questionTimeout` 配置、`sbot.question_timeout` 持久化超时任务、过期 entry 与 `message.expired` 事件、超时后向 Bot 提交隐藏内部输入通知、重启恢复开放提问的超时
- [x] runtime：只有显式回答才标记已回答（用户发文字不推断为回答，交由 Bot 判断）；默认超时 10 分钟
- [x] bot-core/backend：`bot.json` 保存 `questionTimeout`，`GET/PUT /api/bots/:id/question-timeout`，Bot 摘要与 `bot_config_read/update` 同步
- [x] web：Bot 主页「提问超时」面板、过期提问禁用选项与「已超时未回答」标注、过期不再计入待交互
- [x] 文档同步（产品规则、接口契约、未确认业务规则）
- [x] 实跑验证：真实后端 + mock SSE 超时过期与通知、文字回复仍过期、显式回答不过期、重启保持；桌面截图验收

## 发现信息与 Worker 同行协作

- [x] Bot 发现：复用标签（role），其他 Bot 清单补状态与活跃 Worker 数；`sbot-env` 与 Worker `list(bots:true)` 同源；`bot_config_update` 可改标签
- [x] Worker 同行：`worker_list`/`worker_status`/`message_worker`/`worker_note`；`sendPeerWorkerMessage` 来源标记与不当作 `ask_bot` 回复；`WorkerInfo.note` 持久化
- [x] 提示词与文档同步（产品规则、技术方案、未确认业务规则）
- [x] 实跑验证：真实后端 + mock SSE 两 Bot 四 Worker 的发现、标签修改、备注、互发与回复、停在 `ask_bot`
- [x] `npm run typecheck`、`npm run build`
