<p align="center"><img src="public/dh.svg" width="84" height="84" alt="DH"></p>
<h1 align="center">DH</h1>
<p align="center">A desktop coding agent that reads, edits and tests code in your workspace</p>
<p align="center">
  <a href="https://github.com/Dai-YB/DH/releases"><strong>Releases</strong></a> ·
  <a href="docs/guide.en.md">Guide</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="README.md">简体中文</a>
</p>

Connect your own model provider, choose a project and give DH a task. Follow the files it reads, the commands it runs and the changes it makes. No DH account required.

![DH home screen](docs/images/home.png)

## Get started

1. Get the Windows x64 installer or portable ZIP from [GitHub Releases](https://github.com/Dai-YB/DH/releases). Extract the entire ZIP before running `DH.exe`.
2. Add a provider under **Settings → Models**, choose a model with tool support and test the connection.
3. Select a project and grant access to its directory. Try “Find out why the toolbar overlaps in narrow windows, fix it and run the UI tests.”

![DH general settings](docs/images/settings.png)

*Screenshots use sample data. Upgrade from 0.1.0 manually via Releases once to enable in-app updates.*

## From task to result

- **Plan the work.** Use `/plan` to break down a task, `/grill-me` to clarify requirements or `/swarm` to divide independent work among agents.
- **Follow a run.** Expand the activity log to inspect command output and file changes. Queue a follow-up and edit it while you wait.
- **Inspect the result.** Open an HTML or SVG file alongside the conversation and switch between preview and source.

## Development

DH is built with Rust, Tauri 2 and SolidJS. [Build and test on Windows](docs/guide.en.md#windows-development-and-verification) · [Agent and streaming tests](docs/daily-agent.md)

The source is available for review. **Commercial use requires prior written permission.** See the [terms of use](LICENSE).

## Acknowledgments

Thank you to [ZCode](https://github.com/zai-org/ZCode) and [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) for inspiring the design and development of DH.
