<p align="center"><img src="public/dh.svg" width="84" height="84" alt="DH"></p>
<h1 align="center">DH</h1>
<p align="center">A desktop coding agent that reads, edits and tests code in your workspace</p>
<p align="center">
  <a href="https://github.com/Dai-YB/DH/releases/latest"><strong>Releases · v0.1.3</strong></a> ·
  <a href="docs/guide.en.md">Guide</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="README.md">简体中文</a>
</p>

Connect your own model provider, choose a project and give DH a task. Follow the files it reads, the commands it runs and the changes it makes. No DH account required.

![DH home screen](docs/images/home.png)

## Get started

1. Download the Windows x64 installer (`setup.exe`) from [GitHub Releases](https://github.com/Dai-YB/DH/releases/latest) and follow the setup wizard.
2. Add a provider under **Settings → Models**, choose a model with tool support and test the connection.
3. Select a project and grant access to its directory. Try “Find out why the toolbar overlaps in narrow windows, fix it and run the UI tests.”

![DH general settings](docs/images/settings.png)

*Screenshots use sample data. For v0.1.2 and earlier, quit DH from the system tray and run the new installer once. Future updates are available under Help → Check for updates.*

## From task to result

- **Plan the work.** Use `/plan` to break down a task, `/grill-me` to clarify requirements or `/swarm` to divide independent work among agents.
- **Follow a run.** Read the reply as it streams, expand command output and edit queued messages while you wait.
- **Inspect the result.** Files are saved locally. Open HTML or SVG beside the conversation and drag the divider to resize the preview.
- **Share a full conversation.** Save Markdown locally or create a read-only link. DH encrypts the snapshot locally before uploading it to PrivateBin.net. Review the conversation first. Anyone with the link can read it for 24 hours.

## Mobile access (experimental)

Open **Phone control** in the sidebar and sign in through Agents Anywhere. Access covers all unarchived conversations on this computer. The cloud connection does not use end-to-end encryption. Keep sensitive projects off this connection. [Connection and access guide](docs/guide.en.md#mobile-access-on-windows)

## Development

DH is built with Rust, Tauri 2 and SolidJS. [Build and test on Windows](docs/guide.en.md#windows-development-and-verification) · [Agent and streaming tests](docs/daily-agent.md)

The source is available for review. **Commercial use requires prior written permission.** See the [terms of use](LICENSE).

DH uses HarmonyOS Sans fonts. [Third-party licenses and notices](public/THIRD-PARTY-NOTICES.txt)

## Acknowledgments

Thank you to [ZCode](https://github.com/zai-org/ZCode), [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness), [Agents Anywhere](https://github.com/anywhere-labs/Agents-Anywhere) and [Orca Flow](https://github.com/Paul-Jeo/orca-flow) for inspiring the design and development of DH.
