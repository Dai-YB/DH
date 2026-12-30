<p align="center"><img src="public/dh.svg" width="84" height="84" alt="DH"></p>
<h1 align="center">DH</h1>
<p align="center">在本机读代码、改文件、跑测试的桌面编程智能体</p>
<p align="center">
  <a href="https://github.com/Dai-YB/DH/releases/latest"><strong>Releases · v0.1.3</strong></a> ·
  <a href="docs/guide.md">使用指南</a> ·
  <a href="docs/agent-comparison.md">架构对照</a> ·
  <a href="CHANGELOG.md">更新记录</a> ·
  <a href="README.en.md">English</a>
</p>

接入你自己的模型，选中一个项目，就可以用自然语言交代任务。DH 在你的电脑上执行操作，边做边显示进度。展开任一步，就能查看命令输出和文件改动。

![DH 首页](docs/images/home.png)

## 开始使用

1. 从 [GitHub Releases](https://github.com/Dai-YB/DH/releases/latest) 下载 Windows x64 安装程序（`setup.exe`），运行后按提示安装。
2. 在 **设置 → 模型设置** 中添加供应商，选择支持工具调用的模型并测试连接。
3. 点击 **选择项目**，授权工作目录。例如，试着让 DH「找出窄窗口下工具栏重叠的原因，修复后运行界面测试」。

![DH 常规设置](docs/images/settings.png)

*截图使用演示数据。v0.1.2 及更早版本请先从托盘退出 DH，手动安装新版一次。之后可在「帮助 → 检查更新」中升级。*

## 从计划到交付

> 先找出分页重复的原因，等我确认方案后再改。修好后补一个回归测试。

- **先看方案**　输入 `/plan` 制定计划。开启自动组队后，DH 可以并行处理独立任务，有依赖的步骤按顺序执行。
- **跟进进度**　回复随生成逐步显示。你可以展开命令查看详情，也可以把下一条要求放进队列，发送前随时修改。
- **检查成果**　文件直接保存到本机。点击 HTML 或 SVG 文件，就能在对话右侧预览，拖动分隔线可调整宽度。
- **分享完整对话**　保存 Markdown 只写入本机。创建只读链接时，DH 会在本机加密快照并上传到 PrivateBin.net。持有链接的人可在 24 小时内查看，请先检查内容。

## 手机控制（实验性）

点击侧栏的 **手机控制**，通过 Agents Anywhere 官方云登录。授权范围包括本机所有未归档会话。当前云连接不支持端到端加密，请勿用于敏感项目。[了解连接和撤销授权的方式](docs/guide.md#手机连接)

## 开发

DH 使用 Rust、Tauri 2 和 SolidJS 构建。[开发环境、构建与测试](docs/guide.md#windows-开发与验证) · [日常编程能力与流式测试](docs/daily-agent.md)

源码公开。**未经授权，不允许商用。** 详见[使用条款](LICENSE)。

DH 使用 HarmonyOS Sans 字体。[查看第三方许可与版权声明](public/THIRD-PARTY-NOTICES.txt)

## 致谢

感谢 [ZCode](https://github.com/zai-org/ZCode)、[DeepSeek Harness（DSH）](https://github.com/deepseek-ai/deepseek-harness)、[Agents Anywhere](https://github.com/anywhere-labs/Agents-Anywhere) 和 [Orca Flow](https://github.com/Paul-Jeo/orca-flow) 为 DH 的设计与开发提供参考。
