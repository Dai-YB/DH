<p align="center"><img src="public/dh.svg" width="84" height="84" alt="DH"></p>
<h1 align="center">DH</h1>
<p align="center">在你的项目里读代码、改文件、跑测试的桌面编程智能体</p>
<p align="center">
  <a href="https://github.com/Dai-YB/DH/releases"><strong>Releases</strong></a> ·
  <a href="docs/guide.md">使用指南</a> ·
  <a href="CHANGELOG.md">更新记录</a> ·
  <a href="README.en.md">English</a>
</p>

连接自己的模型服务，选择项目，交给 DH 一项具体任务。你可以随时查看它读过哪些文件、执行了哪些命令，以及最后改了什么。无需注册 DH 账号。

![DH 首页](docs/images/home.png)

## 开始使用

1. 从 [GitHub Releases](https://github.com/Dai-YB/DH/releases) 获取 Windows x64 安装版或便携版。便携版请完整解压后运行 `DH.exe`。
2. 在 **设置 → 模型设置** 中添加供应商，选择支持工具调用的模型并测试连接。
3. 点击 **选择项目**，授权工作目录。例如，试着让 DH「找出窄窗口下工具栏重叠的原因，修复后运行界面测试」。

![DH 常规设置](docs/images/settings.png)

*截图使用演示数据。0.1.0 用户请先从 Releases 手动升级一次，后续可在应用内更新。*

## 在同一会话里完成工作

- **先规划，再动手。** 用 `/plan` 拆解任务，用 `/grill-me` 澄清需求，或用 `/swarm` 分配并行工作。
- **跟进执行过程。** 展开工作记录查看命令输出和文件变更。下一条任务可以先排队，发送前仍可编辑。
- **直接查看成品。** 点击回复中的 HTML 或 SVG 文件，在右侧预览，随时切换源码。

## 开发

DH 使用 Rust、Tauri 2 和 SolidJS 构建。[开发环境、构建与测试](docs/guide.md#windows-开发与验证) · [日常编程能力与流式测试](docs/daily-agent.md)

源码公开。**未经授权，不允许商用。** 详见[使用条款](LICENSE)。

## 致谢

感谢 [ZCode](https://github.com/zai-org/ZCode) 和 [DeepSeek Harness（DSH）](https://github.com/deepseek-ai/deepseek-harness) 为 DH 的设计与开发提供参考。
