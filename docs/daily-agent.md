# DH 日常编程能力与流式测试

Windows x64 · DH 0.1.0 · 2026-12-29

**适合日常本地项目开发。** 选中授权项目，使用支持工具调用的模型，DH 可以检索项目、修改代码、执行命令、检查结果并交付文件。打包程序已在临时项目上跑通读写和拒绝授权两条路径。模型由本地测试服务模拟，实际文件和命令在 Windows 上执行。真实模型能否选对工具、网关是否及时转发流式数据，取决于具体服务。

## 按工作流程对照

对照依据是工作区里的 ZCode 与 DeepSeek Harness（DSH）源码、设计说明和组件测试。表格列出与各项工作直接相关的示例，未列出的功能不代表对应产品缺失。

| 日常操作 | ZCode 参考 | DSH 参考 | DH 当前表现 |
|---|---|---|---|
| 跟进生成过程 | [分字词淡入](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/docs/streaming-markdown-reveal.md)、[工具输入预览](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/docs/performance/streaming-tool-input-backpressure.md) | [合并文本增量](https://github.com/deepseek-ai/deepseek-harness/blob/feb0b027014cd3d3c504d49cf7a127e13a7af076/packages/client/ui-trajectory/src/client/trajectory-assistant-definition.ts) | 收到一段就完整加入正文，仅淡入新增内容。文件工具生成期间显示已收到的参数大小，每次调用最多每秒更新两次。未完成的参数不会执行 |
| 给出项目上下文 | [多附件选择](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/docs/chat/native-file-picker-multi-attachments.md) | [文件搜索、读图](https://github.com/deepseek-ai/deepseek-harness/blob/feb0b027014cd3d3c504d49cf7a127e13a7af076/packages/fs/README.zh.md) | 支持项目搜索、编辑器选区和相对路径引用。每批最多 10 个 UTF-8 文本文件，单个 400 KB，草稿合计最多 1 MiB、32,768 行。批次校验失败保留原草稿 |
| 修改已有代码 | [局部编辑](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/apps/zcode-cli/docs/design/v2/tool/03-edit.md)、[补丁设计](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/apps/zcode-cli/docs/design/v2/tool/14-apply-patch.md) | [编辑前读取和补丁工具](https://github.com/deepseek-ai/deepseek-harness/blob/feb0b027014cd3d3c504d49cf7a127e13a7af076/packages/fs/README.zh.md) | 支持整文件写入、按行读取、精确替换、写后核对。局部编辑拒绝过期版本、未读位置和重复匹配。跨文件修改需逐个执行，尚无通用多文件补丁工具 |
| 运行与协作 | [子任务](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/apps/zcode-cli/docs/design/v2/tool/07-subagent.md)、[工作流设计](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/apps/zcode-cli/docs/design/v2/tool/15-workflow.md) | [进程内外子智能体](https://github.com/deepseek-ai/deepseek-harness/blob/feb0b027014cd3d3c504d49cf7a127e13a7af076/packages/subagent/README.zh.md)、[后台任务](https://github.com/deepseek-ai/deepseek-harness/blob/feb0b027014cd3d3c504d49cf7a127e13a7af076/packages/jobs/README.zh.md) | 支持命令执行、退出码、失败输出首尾、任务队列和中断。可从 `/grill-me` 到 `/plan` 再到 `/swarm`，或用 `/team` 限定成员写入范围。尚未覆盖 DSH 的外部智能体后端 |
| 查看和交付 | [HTML 预览](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/docs/desktop-html-preview-open.md)、[Git 逐文件审阅](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/docs/git-review-file-context-menu.md) | [交付物](https://github.com/deepseek-ai/deepseek-harness/blob/feb0b027014cd3d3c504d49cf7a127e13a7af076/packages/deliverables/README.zh.md)、[多格式预览](https://github.com/deepseek-ai/deepseek-harness/blob/feb0b027014cd3d3c504d49cf7a127e13a7af076/packages/client/ui-sidebar-documentpreview/README.zh.md) | 可以点开项目文件、查看源码、进行 Git 和工作树操作。交付 HTML 后默认打开源码。隔离的本地 HTML 实时预览、图片与 PDF 附件、逐文件审阅仍有差距 |

按行工具在项目已授权、模型支持工具且上下文上限扣除输出预算后超过 8,192 Token 时提供。读取从第 1 行开始，单次最多 400 行、24,000 字节。只读权限不会提供编辑工具。局部读取不能用来覆盖整份文件。局部修改后需重新读取下一处目标，以免沿用已偏移的行号。测试用 6,001 行的 CRLF 文件验证了仅第 3,001 行发生变化。

## 输出速度与准确性

### 相同输入下的三个组件

[回放脚本](../scripts/compare-stream.mjs) 在离线 Edge 159.0.4402.78 中，分别运行 [DH 正文淡入](../src/streamReveal.ts)、[ZCode 正文插件](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/packages/ui/src/components/ai-elements/message.tsx)和 DSH 文本合并函数。单个段落持续增长，每次追加后均核对完整正文。中文和英语每 30 毫秒追加一次，混合文本按 16、30、45、100、20、180、25、65 毫秒循环。

| 输入 | 三方正文均一致 | DH 末组淡入延迟 P95 | ZCode 末组淡入延迟 P95 | DH 临时动画元素峰值 |
|---|---:|---:|---:|---:|
| 中文 | 120 / 120 | 26 ms | 80 ms | 56 |
| 英语 | 120 / 120 | 26 ms | 80 ms | 64 |
| 混合文本及表情 | 120 / 120 | 92 ms | 132.8 ms | 42 |

这里的延迟是每批最后一组文本从到达到**计划开始淡入**的时间。两端的分组粒度不同。DSH 只测正文合并。该项没有测绘制帧率、首 Token、网络、模型生成速度或整款应用的吞吐量。DH 临时动画元素上限为 96，三组回放结束后都归零。恢复历史、减少动态效果和大块粘贴等情况直接显示。

### DH 前后两版

| 指标 | 修改前 | 本次 | 测量条件 |
|---|---:|---:|---|
| 收到一批文本到页面可读完整正文，中位数 | 42 ms | 0.5 / 0.4 ms | 每轮 24 批 UTF-8 文本，读取页面 textContent |
| 同上，P95 | 43 ms | 0.8 / 2.5 ms | 两轮新版结果，含动画元素检查 |
| 长会话切换到内容出现后的下一帧，P95 | 35 ms | 62 / 51 ms | 每轮 20 次，浏览器模拟桌面接口 |
| 八会话切换后的私有工作集 | 184.71 MiB | 190.74 MiB | Chat Completions，主程序与 WebView2 合计 |
| 八会话结束并静置后的私有工作集 | 235.14 MiB | 237.70 MiB | 同上，各一轮 |

前端去掉了按帧补齐正文的等待，减少了反复改写文本造成的布局变化。正文进入页面明显提前，淡入仍需时间。长会话切换和内存样本表现较差，后续应优先复查长历史切换时的渲染与内存回收。旧版来自此前本机记录，新版两轮截图及后台负载不同，样本不足以判断差值能否稳定复现。

## 验证与复测

- Rust 共 166 项通过，其中窗口操作和 WebView2 各单独运行一项。界面回归两轮，各 65 项通过。
- 便携包和安装包解出的可执行程序各通过两项集成测试，覆盖流式保存、实际读写 HTML、执行 PowerShell 和拒绝额外写入。未在用户系统安装或覆盖已有安装。
- 桌面端分别以 Chat Completions、Responses 同时运行 8 个会话，每个会话接收 120 个正文片段。逐会话核对正文、公开摘要及用量全部通过，期间可以切换会话。旧版首次运行有一条输入多了全角冒号，按原校验重跑通过，表中采用完成的一轮。
- 本次没有使用个人密钥或真实付费模型，没有对三款完整客户端开展同机端到端竞速。SSH、第三方 MCP 服务和外部模型的实际可用性需要相应环境。

在项目根目录运行以下命令。组件对照需要本地可信的两个参考源码目录，桌面压测需要已构建的 `DH-Windows/DH.exe` 和可交互的 Windows 桌面，测试使用临时配置和本机回环服务。

```powershell
npm run build
node scripts/compare-stream.mjs
node scripts/ui-smoke.mjs
node scripts/windows-load.mjs
node scripts/windows-load.mjs --responses
```
