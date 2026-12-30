# DH、ZCode 与 DeepSeek Harness 的智能体实现对照

本文基于静态源码核对，未运行参考项目。DH、ZCode、DSH 的源码路径分别相对于本仓库、`参考/ZCode/`、`参考/deepseek-harness/`。下文给出默认存储位置，实际配置可覆盖。

## 一次请求如何完成

| 项目 | 从用户输入到工具结果 | 多智能体如何协作 |
| --- | --- | --- |
| DH | `src-tauri/src/store.rs` 的 `enqueue`、`claim` 管理队列。`src-tauri/src/runtime.rs` 的 `Core::agent` 按本轮模式和权限组装工具，调用模型，校验并执行工具，再把结果按调用 ID 回送模型。每次进入这一循环最多 24 步。 | 同文件的 `workflow` 按 `after` 依赖启动就绪任务，`child` 执行子任务。普通工具批次只并发相邻的委派，文件写入和命令保持顺序。`src-tauri/src/tasks.rs` 的 `team`、`inbox` 传递成员消息，`Core::resume_child` 支持恢复指定子任务。 |
| ZCode | `apps/zcode-cli/packages/core/src/runtime/methods/turn-loop.ts` 的 `runRegularTurnLoop` 管理多轮请求、引导消息及后台结果。同目录 `streaming-tool-coordinator.ts` 协调流式工具，`turn-output-token-continuation.ts` 区分输出上限续写。 | `apps/zcode-cli/packages/core/src/subagent/runner.ts` 管理子任务运行与元数据，`apps/zcode-cli/packages/core/src/runtime/methods/dynamic-workflow-run-start.ts` 的 `startSavedWorkflowRun` 启动已保存的工作流。 |
| DSH | `packages/core/agent-loop/src/agent.ts` 的 `ReactLoopAgent.turn` 和 `step` 准备上下文、请求模型、追加会话事件，并通过 `tools.execute` 执行工具。持久化和工具由插件组合提供。 | `packages/subagent/subagent/src/manager.ts` 的 `SubagentManager` 管理子智能体。`packages/team/agent-team/src/index.ts` 的 `TeamService` 单独管理团队任务的创建、查询与更新。 |

DH 已有工具续答、任务依赖和成员通信。判断协作是否完成，应检查子任务回执、最终文件和验证结果。子任务状态为完成，并不保证独立工作树中的改动已经合入主项目。

## 智能调度与 Orca Flow

[Orca Flow](https://github.com/Paul-Jeo/orca-flow) 按任务规模和风险分级，并把独立工作树、代码审查和 Git 平台的交付流程串联起来。DH 参考了其中的任务分流与独立复核。DH 在本机用规则判断常见请求，无需为判断是否分工先请求一次模型。下面的例子适用于已开启自动调度的项目会话。

| 输入示例 | DH 的处理方式 |
| --- | --- |
| 修复按钮文字中的错别字 | 主智能体处理 |
| 并行检查前端和后端，不要修改 | 两个只读任务并行，最后由复核者汇总 |
| 修改前端和后端，前端依赖后端协议 | 先处理后端，前端接到结果后再开始，最后统一复核 |
| 修复权限校验 | 先只读定位影响范围，实施后再独立复核 |

具体分派还受项目、会话开关、模型并发额度和权限限制。用 `/agent auto` 恢复自动调度，`/agent off` 关闭本会话自动分工。可以在运行过程中展开协作记录查看真实分派。DH 没有完整复刻 Orca Flow 的 T0–T4 分级、自动创建草稿 PR、并行云端 CI 和合并后的工作树定时回收。

## 去哪里查轨迹

| 想查什么 | 数据来源与限制 |
| --- | --- |
| DH 实际保存了什么 | `src-tauri/src/lib.rs` 选择应用本地数据目录，`runtime.rs` 的 `Core::new` 打开 `dh.sqlite`。Windows 通常位于 `%LOCALAPPDATA%\dev.dh.workbench\dh.sqlite`。`store.rs` 的 `insert_record` 将正文和活动元数据写入 `messages.body`、`messages.activity`，以 `sid` 和 `job` 关联。子任务、成员消息、用量分别见 `child_runs`、`team_messages`、`model_usage`。 |
| DH 轨迹窗口读了什么 | `src-tauri/src/store.rs` 的 `trajectory` 按消息 ID 倒序分页，每页最多 50 条，每条正文取前 600 个字符。流式预览另走 `runtime.rs` 的 `preview` 和 `delta`。这个查询无法还原每次供应商请求的完整报文。`artifacts.rs` 的 `save` 将独立会话产物默认保存在 `%USERPROFILE%\.dh\workspace\default\<sid>\<版本 ID>\<文件名>`。 |
| DH 文件轨迹（Windows） | `src-tauri/src/traces.rs` 在模型请求结束后异步记录调用指标，任务结束后从 SQLite 的只读快照生成 `~/.dh/cli/rollout/session-<标识>.jsonl`。`trace_rows.rs` 只选可见消息和白名单活动字段。设置里可以按会话重新生成、复制路径、预览和引用。仅保留近期快照，无法复原供应商原始请求。详见[轨迹与缓存](guide.md#轨迹与缓存)。 |
| ZCode 会话和日常日志 | `apps/zcode-cli/packages/contracts/src/config/index.ts` 的 `storage.sessionDbPath` 默认指向 `~/.zcode/cli/db/db.sqlite`。`packages/services/src/paths.ts` 的 `getTasksIndexDatabasePath` 指向桌面索引 `~/.zcode/v2/tasks-index.sqlite`。`apps/zcode-cli/packages/adapters/src/logging/index.ts` 的 `getLogFileName` 生成 `~/.zcode/cli/log/zcode-日期.jsonl`，用于按天诊断运行情况。 |
| ZCode 模型调用轨迹 | `apps/zcode-cli/packages/adapters/src/model/runner-debug.ts` 的 `writeModelIODebugRecord` 按会话写 `~/.zcode/cli/rollout/model-io-<会话标识>.jsonl`，开发态目录为 `debug`。`packages/services/src/zcode-agent/modelTrajectory.ts` 的 `readModelTrajectory` 从文件尾部限量读取，并按会话核对。轮转、裁剪和增量记录都会影响可恢复范围。 |
| DSH 会话事件 | `packages/bundle/base/cordis.patch.yml` 选择 JSONL。依据 `packages/util/home-paths/src/index.ts`、`packages/session/session-persistence-jsonl/src/format.ts` 的 `logPath`、同目录 `index.ts` 的 `DEFAULT_COMPRESSION` 及 `packages/core/session/src/types.ts` 的版本号，此快照默认写 `~/.dsh/sessions/<项目键或 _no-cwd>/<编码后的会话 ID>/session.v4.jsonl.zstd`。无压缩及 SQLite 是其他配置。`packages/client/ui-trajectory/src/client/trajectory-snapshot-builder.ts` 的 `TrajectorySnapshotBuilder` 将事件按轮次和步骤组织成可检查的记录。 |

排查一次“交付失败”时，先核对工具记录是否成功、当前会话是否持有对应回执以及文件是否存在。排查耗时则要区分模型等待、工具执行、审批等待和界面绘制。DH 当前的消息摘要只能回答其中一部分问题。

## 手机连接、会话分享和消息渠道

### DH 的两条连接路径

Windows 版从侧栏「设置」上方的「手机控制」打开弹窗，在 `src-tauri/src/lib.rs` 的 `phone` 命令中接入 `phone::Sharing`。`src-tauri/src/phone/mod.rs` 的 `Link::call` 提供全局未归档会话目录，项目名仅供显示，每次读写按会话 ID 核验归档状态和有效期，执行时从本机读取项目、模型和权限。提供「仅查看」和「登录并使用智能体」两个入口，后者可新建独立会话、发送和停止任务。手机追问按需确认并排队，敏感审批留在电脑。状态最多返回最近 24 条可见消息，每条限 4,000 字符。工具只返回标签。扫码链接限时有效，已配对连接持续到断开、撤销或退出。Windows 用户可单独选择在启动时恢复官方云连接。

- **Agents Anywhere 官方云接入**是 DH 手机控制的唯一连接方式，当前为测试功能。`src-tauri/src/phone/cloud.rs` 的 `run` 启动随 Windows 组件打包的独立进程。`scripts/anywhere/cloud.mjs` 的 `authorize`、`connect` 负责设备授权、等待电脑确认账号、注册设备，再以 MeshCall 连接路由服务。勾选自动重连后，设备密钥与账号、权限由 `src-tauri/src/phone/binding.rs` 通过 Windows 凭据管理器保存，SQLite 仅保留随机凭据索引。恢复时使用设备凭据重新换取路由令牌，不保存账号登录令牌。`scripts/anywhere/services.ts` 实现 `aap.v1.Agents` 与 `aap.v1.Sessions` 的部分能力，并为工作台提供 `aa.v3.Device`、`aa.v3.Agents` 的只读接口。工作区统一显示为 `/DH`，不共享本机文件目录。设备摘要上报最近 50 条，完整列表由会话接口提供。这里描述代码设计，尚未通过真实账号和手机验证跨网互通。

### 参考项目的连接方式

- **ZCode 的手机远控**采用同账号 Relay V2。桌面注册设备，桌面和手机分别获取 `device`、`terminal` 角色票据，经 `/api/v1/remote/ws2` 建立 WebSocket，配对成功后通过桥接访问桌面业务。手机可重连并重新获取状态，任务执行留在桌面及 Host。参见 `docs/web-remote-control/relay-v2-pairing.md`、`packages/desktop/src/main/web-remote-relay/webRemoteControlTransport.ts` 的 `WebRemoteControlDeviceTransport` 和 `packages/web/src/web-remote-control/adapters/webRemoteControlTransport.ts` 的 `WebRemoteControlTerminalTransport`。
- **DSH 的浏览器扫码**由 `packages/bundle/web-app/cordis.patch.yml` 挂载 `remote-connection` 和 `device-hub`。`packages/client/remote-connection/src/login-tickets.ts` 的 `LoginTickets.create` 生成带一次性票据的访问地址，默认有效期 120 秒。浏览器提交票据换取登录 Cookie，另支持由所有者审批的配对申请。`packages/api/gateway/src/index.ts` 的 `TypertGatewayService` 处理 `/api` RPC 和需认证的 `/api/remote.mux` WebSocket 流。手机需能访问运行中的 Host，扫码本身不提供公网隧道。
- **[Agents Anywhere](https://github.com/anywhere-labs/Agents-Anywhere)** 在工作机执行任务，手机等客户端可查看进度、接续对话和处理审批。同一 Wi-Fi 或 Tailscale 内网可扫码或用安全码直连，另可按设备启用单跳中转。AAP 用于跨客户端同步历史、流式事件和审批。
- **[dsh-agent-bridge](https://github.com/anywhere-labs/dsh-agent-bridge)** 作为插件运行在 DSH 进程内，向外部客户端共享 DSH Desktop 会话、工具事件和审批。默认启动仅监听 `127.0.0.1` 的认证 MeshCall Router，由连接器发现。独立启动时还可通过标准输入输出使用 ACP JSON-RPC 或 AAP NDJSON。桥接解决本机会话访问，跨网传输由 Agents Anywhere 的连接器处理。DH 直接实现受限会话接口，不依赖该 DSH 插件。
- **第三方插件 [OrderG-X/dsh-mobile](https://github.com/OrderG-X/dsh-mobile)** 另行提供扫码访问、手机回复和审批。其 [`lib/tunnel.js` 的 `createTunnel`](https://github.com/OrderG-X/dsh-mobile/blob/main/lib/tunnel.js) 处理临时公网通道，与 DSH 标准浏览器登录分开。
- **DSH 的中继分享**是可选实验包 `packages/experimental/liveshare`。`src/owner-gateway/worker.ts` 主动连接另行部署的 Relay，通过进程间通信转交所有者 Host。`packages/experimental/liveshare-protocol/src/tunnel-protocol.ts` 定义帧。授权范围按分享的会话区分，可限制为只读或受限写入，分叉另行控制。
- **DSH 的消息机器人**由可选 `packages/experimental/im-bundle/cordis.patch.yml` 装配。飞书或 Lark 的 `packages/experimental/im-connector-lark/src/registration.ts` 与 QQ 的 `packages/experimental/im-connector-qq/src/binding.ts` 负责扫码注册或绑定机器人。消息经过接纳规则及 `im/message` 事件进入托管会话。`packages/connector/` 下的飞书、钉钉、企业微信等应用插件则为智能体提供第三方工具，安装它们不会自动开通聊天机器人。

### DH 的其他远程入口

见 `src/Projects.tsx` 的 `RemoteSettings`、`src-tauri/src/lib.rs` 的 `desktop_settings` 以及 `src-tauri/src/workspace/desktop.rs` 的 `remote`。Windows 远程桌面入口调用系统程序，SSH 项目在远端工作区执行操作。这些入口与手机会话配对相互独立。

## 桌面和网页操作

DH 在 Windows 上将窗口与内置网页分开授权。`src-tauri/src/runtime.rs` 的 `Core::tool` 对每次请求确认并复核设置。`src-tauri/src/workspace/desktop.rs` 的 `window_action` 支持列出按钮或普通输入框、按名称点击、填入和滚动。`browser.rs` 的 `describe` 定义网页读取、点击、填写和滚动。当前能力围绕可识别的控件，不能据此声称支持任意坐标、全桌面视觉操作。

ZCode 的 `apps/zcode-cli/packages/zcode-cua-plugin/docs/computer-use.md` 描述截图、点击和按键接口，但当前参考树中 `packages/zcode-cua/broker.js` 的 `callBrokerMethod` 明确返回不可用。DSH 的 `packages/computer-use/computer-use/src/index.ts` 通过 `ComputerUseRegistry` 注册可选提供方，`packages/computer-use/cua/src/api.ts` 的 `createCuaApi` 暴露截图和按键等操作。实际可用性取决于提供方、平台和授权，本次未做真机验证。
