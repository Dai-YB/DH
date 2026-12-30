<h1 align="center">
  <img src="public/dh.svg" alt="" width="56" height="56" valign="middle"> DH
</h1>

<p align="center">
  <a href="https://github.com/Dai-YB/DH/releases/latest"><img src="https://img.shields.io/github/v/release/Dai-YB/DH?label=DH&amp;color=3478c7" alt="Latest release"></a>
  <a href="https://github.com/Dai-YB/DH/releases/latest"><img src="https://img.shields.io/badge/Windows-x64-1676bc" alt="Windows x64"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/Non--commercial-a66730" alt="Non-commercial license"></a>
</p>

<p align="center"><strong>简体中文</strong> &nbsp;·&nbsp; <a href="README.en.md">English</a></p>

<h2 align="center">多智能体编程工作台</h2>

<p align="center">
  接入自己的模型，让智能体改代码、跑测试。<br>
  在同一窗口跟进任务、审查改动、预览结果。
</p>

<p align="center">
  <a href="https://github.com/Dai-YB/DH/releases/latest"><strong>下载 Windows 版</strong></a> ·
  <a href="docs/guide.md">使用指南</a> ·
  <a href="CHANGELOG.md">更新记录</a>
</p>

<a href="docs/images/home.png"><img src="docs/images/home.png" alt="DH 深色首页，左侧管理项目与会话，中间选择项目、模型和工具权限" width="100%"></a>

## 从一个问题开始

> 翻到第二页时，列表里又出现了第一页的记录。请分别检查前端状态和后端查询，找到原因后补一个能复现问题的测试，再修复它。

<table>
<tr>
<td width="50%" valign="top">

### 只读规划

用 <code>/plan</code> 让 DH 只读检查项目。想先把复现条件问清楚，可以从 <code>/grill-me</code> 开始。

</td>
<td width="50%" valign="top">

### 并行排查

开启自动组队后，前端和后端可以同时排查。需要先改接口再改页面时，直接说明顺序即可。[查看调度规则 →](docs/guide.md#按会话调度与协作)

</td>
</tr>
<tr>
<td valign="top">

### 执行记录

展开执行记录，查看读过的文件、运行的命令和测试输出。任务还在跑时，可以把下一条要求放入队列，随时编辑或调整顺序。

</td>
<td valign="top">

### 独立工作树

用 <code>/worktree</code> 打开 Git 面板，从当前提交创建独立的分支和工作目录。让两个会话分别尝试不同修法，再到 Git 面板查看差异。

</td>
</tr>
<tr>
<td valign="top">

### 侧栏预览

点击生成的 HTML、SVG 或图片，在右侧查看效果。文件已保存在电脑上，右键即可复制路径或打开所在文件夹。[文件与预览 →](docs/guide.md#让智能体交付文件)

</td>
<td valign="top">

### 复用工作流

将复现、修复和回归测试存成工作流。用 <code>/check</code> 预览步骤和依赖，确认后用 <code>/run</code> 执行。[工作流示例 →](docs/guide.md#按会话调度与协作)

</td>
</tr>
</table>

## 快速开始

**OpenAI Responses**　·　**Chat Completions**　·　**Anthropic Messages**　·　**Gemini**

1. **安装 DH**　下载并运行 [Windows x64 安装程序](https://github.com/Dai-YB/DH/releases/latest)（`setup.exe`）。
2. **接入模型**　在「设置 → 模型设置」中填写服务地址和 API Key。选择支持工具调用的模型，测试连接后保存。[模型配置指南 →](docs/guide.md#模型与会话)
3. **打开项目**　选择本地目录或已配置的 SSH 工作区。第一次可以先问「这个项目怎么启动？测试入口在哪里？」

<a href="docs/images/settings.png"><img src="docs/images/settings.png" alt="DH 浅色常规设置，可调整消息队列、提醒和本地存储位置" width="100%"></a>

从 **v0.1.2 及更早版本** 升级时，请先从系统托盘退出 DH，手动安装一次新版。后续可在「帮助 → 检查更新」中升级。

## 数据与访问权限

- **本机执行**　会话和设置保存在本机。模型请求会把相关上下文发送到你配置的服务。可在「工具权限」中调整操作范围。[数据与权限](docs/guide.md#数据与权限)
- **分享对话**　可将完整对话保存为本地 Markdown。创建只读链接时，DH 在本机加密快照并上传至 PrivateBin.net，持有链接的人可在 24 小时内查看。
- **手机控制（实验性）**　通过 Agents Anywhere 官方云连接，授权范围包括本机所有未归档会话。当前云连接不支持端到端加密，请勿用于敏感项目。[连接与撤销授权](docs/guide.md#手机连接)

## 开发与反馈

DH 使用 **Rust、Tauri 2 和 SolidJS** 构建。

[本地构建与测试](docs/guide.md#windows-开发与验证) · [架构对照](docs/agent-comparison.md) · [智能体测试](docs/daily-agent.md) · [反馈问题](https://github.com/Dai-YB/DH/issues)

## 许可

源码公开。**未经授权，不允许商用。** 详见[使用条款](LICENSE)。

DH 使用 HarmonyOS Sans 字体。[第三方许可与版权声明](public/THIRD-PARTY-NOTICES.txt)

## 致谢

感谢 [ZCode](https://github.com/zai-org/ZCode)、[DeepSeek Harness（DSH）](https://github.com/deepseek-ai/deepseek-harness)、[Agents Anywhere](https://github.com/anywhere-labs/Agents-Anywhere) 和 [Orca Flow](https://github.com/Paul-Jeo/orca-flow) 为 DH 的设计与开发提供参考。
