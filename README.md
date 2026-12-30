<h1 align="center">
  <img src="public/dh.svg" alt="" width="56" height="56" valign="middle"> DH
</h1>

<p align="center">
  <a href="https://github.com/Dai-YB/DH/releases/latest"><img src="https://img.shields.io/github/v/release/Dai-YB/DH?label=DH&amp;color=3478c7" alt="Latest release"></a>
  <a href="https://github.com/Dai-YB/DH/releases/latest"><img src="https://img.shields.io/badge/Windows-x64-1676bc" alt="Windows x64"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/Non--commercial-a66730" alt="Non-commercial license"></a>
</p>

<p align="center"><strong>简体中文</strong> &nbsp;·&nbsp; <a href="README.en.md">English</a></p>

<h2 align="center">让多个智能体在同一个仓库里协作</h2>

<p align="center">
  DH 是一个由 Rust 驱动的多智能体编程工作台。<br>
  按依赖调度任务，在独立的 Git 工作树中并行开发，再由只读审查者核对改动。
</p>

<p align="center">
  <a href="https://github.com/Dai-YB/DH/releases/latest"><strong>下载 Windows 版</strong></a> ·
  <a href="docs/guide.md">使用指南</a> ·
  <a href="CHANGELOG.md">更新记录</a>
</p>

## 一个任务，两种实现，一次独立复核

用户输入「北京」后又输入「北京南站」，先发出的请求却最后返回，把页面刷回了「北京」。哪种修法更可靠？

| 角色 | 工作范围 | 要回答的问题 |
| --- | --- | --- |
| 实现 A | 独立分支 A，取消旧请求 | 取消失败时，旧响应还能覆盖页面吗？ |
| 实现 B | 独立分支 B，按序号过滤响应 | 清空搜索框后，最后一次请求还会生效吗？ |
| 只读审查者 | 读取两个工作树的代码与测试结果 | 哪些边界条件已有测试覆盖，哪些还需要验证？ |

开启**独立工作树**后，两个编程智能体可以从同一提交出发，并行修改同名文件。审查者等两边完成后直接读代码，改动保留在各自的工作树里，由你决定合并哪一版。[查看隔离测试 →](src-tauri/src/behavior_tests/scheduler.rs#L528-L624)

## 智能体如何协作

<table>
<tr>
<td width="50%" valign="top">

### 按任务决定分工

开启自动组队后，改一处文案由主智能体处理，前后端只读排查可以并行。遇到权限校验改动，先检查影响范围，再交给实现者，最后独立复核。[调度规则 →](src-tauri/src/crew/dispatch.rs)

</td>
<td width="50%" valign="top">

### 按依赖交接结果

用 <code>after</code> 指定每一步需要的上游结果。前置任务成功后，下游就可以开始，无需等其他分支全部结束。[执行引擎 →](src-tauri/src/runtime.rs#L1100-L1200)

</td>
</tr>
<tr>
<td valign="top">

### 限定每个角色的权限

给实现者和审查者分配不同模型。用 <code>coder[src]</code> 限定写入目录，保留跨模块读取能力。审查者只读，主模型提出的分工也要经过本机权限检查。[角色与写入范围 →](src-tauri/src/crew.rs#L446-L475)

</td>
<td valign="top">

### 从失败的步骤恢复

即使模型回复“完成”，被拒绝的写入仍会记为失败。重启后可以单独恢复失败的子任务，沿用已完成步骤的结果。[恢复与失败判定 →](src-tauri/src/behavior_tests/scheduler.rs#L782-L927)

</td>
</tr>
</table>

## 让 DH 审查自己的调度器

**如果两个智能体共享目录，又同时修改同一个文件，会发生什么？** 这份[只读工作流](docs/examples/concurrency.flow.json)让三个智能体分别查调度规则、写入保护和回归测试。第四个智能体等三份结果都到齐，再对照源码复核。

```mermaid
flowchart LR
    Q("并发写入审查") --> A["任务调度 · crew.rs"]
    Q --> B["版本校验 · tasks.rs"]
    Q --> C["回归测试 · scheduler.rs"]
    A --> R("独立复核")
    B --> R
    C --> R
    R --> D["结论、代码位置与未验证项"]
```

在 DH 中打开本仓库，配置支持工具调用的模型并启用子智能体。先预览分工和依赖。

```text
/check docs/examples/concurrency.flow.json
```

确认后启动审查。此步骤会消耗模型额度。

```text
/run docs/examples/concurrency.flow.json
```

<details>
<summary><strong>直接运行调度器回归测试</strong> · 无需调用外部模型</summary>

在[并发写入测试](src-tauri/src/behavior_tests/scheduler.rs#L343-L390)中，两个智能体读到同一版 `shared.txt`。第一次写入成功后，内置写入工具拒绝了第二次基于旧内容的修改。文件保留第一次修改，主智能体收到冲突信息，依赖两次写入成功的步骤被跳过。

在 [Windows 开发环境](docs/guide.md#windows-开发与验证)中，从仓库根目录执行以下命令。测试用本机模拟服务驱动工具调用，检查最终文件内容、任务状态和交接结果。

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib behavior_tests::scheduler::
```

</details>

## 桌面工作台

**Windows x64**　·　OpenAI Responses　·　Chat Completions　·　Anthropic Messages　·　Gemini

<a href="docs/images/home.png"><img src="docs/images/home.png" alt="DH 深色工作台，左侧是项目和会话，中间是任务输入区" width="100%"></a>

[安装与模型接入](docs/guide.md#使用) · [工作流与角色配置](docs/guide.md#按会话调度与协作) · [执行轨迹与缓存](docs/guide.md#轨迹与缓存)

<details>
<summary>查看常规设置与旧版升级说明</summary>

从 v0.1.2 及更早版本升级时，请先从系统托盘退出 DH，手动运行一次[新版安装程序](https://github.com/Dai-YB/DH/releases/latest)。后续可在「帮助 → 检查更新」中升级。

![DH 浅色常规设置](docs/images/settings.png)

</details>

<details>
<summary>数据、会话分享与手机控制</summary>

- 会话和设置保存在本机。模型请求会把相关上下文发送到你配置的服务。[数据与权限](docs/guide.md#数据与权限)
- 完整对话可保存为本地 Markdown。创建只读链接时，DH 会在本机加密快照并上传至 PrivateBin.net，持有链接的人可在 24 小时内查看。
- [手机控制](docs/guide.md#手机连接)处于实验阶段。通过 Agents Anywhere 官方云授权后，范围包括本机所有未归档会话。当前云连接不支持端到端加密，请勿用于敏感项目。

</details>

## 开发与反馈

DH 使用 **Rust、Tauri 2 和 SolidJS** 构建。

[本地构建与测试](docs/guide.md#windows-开发与验证) · [架构对照](docs/agent-comparison.md) · [智能体测试](docs/daily-agent.md) · [反馈问题](https://github.com/Dai-YB/DH/issues)

## 许可

源码公开。**未经授权，不允许商用。** 详见[使用条款](LICENSE)。

DH 使用 HarmonyOS Sans 字体。[第三方许可与版权声明](public/THIRD-PARTY-NOTICES.txt)

## 致谢

感谢 [ZCode](https://github.com/zai-org/ZCode)、[DeepSeek Harness（DSH）](https://github.com/deepseek-ai/deepseek-harness)、[Agents Anywhere](https://github.com/anywhere-labs/Agents-Anywhere) 和 [Orca Flow](https://github.com/Paul-Jeo/orca-flow) 为 DH 的设计与开发提供参考。
