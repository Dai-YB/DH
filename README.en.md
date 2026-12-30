<h1 align="center">
  <img src="public/dh.svg" alt="" width="56" height="56" valign="middle"> DH
</h1>

<p align="center">
  <a href="https://github.com/Dai-YB/DH/releases/latest"><img src="https://img.shields.io/github/v/release/Dai-YB/DH?label=DH&amp;color=3478c7" alt="Latest release"></a>
  <a href="https://github.com/Dai-YB/DH/releases/latest"><img src="https://img.shields.io/badge/Windows-x64-1676bc" alt="Windows x64"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/Non--commercial-a66730" alt="Non-commercial license"></a>
</p>

<p align="center"><a href="README.md">简体中文</a> &nbsp;·&nbsp; <strong>English</strong></p>

<h2 align="center">Run coding agents side by side on Windows</h2>

<p align="center">
  Connect your own model and let agents read code, edit files and run tests in your project.<br>
  Follow each task, review changes and preview the result in one window.
</p>

<p align="center">
  <a href="https://github.com/Dai-YB/DH/releases/latest"><strong>Download for Windows</strong></a> ·
  <a href="docs/guide.en.md">User guide</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<a href="docs/images/home.png"><img src="docs/images/home.png" alt="DH home in dark mode with the project sidebar, model selector and permission controls" width="100%"></a>

## Start with a bug

> Page two repeats rows from page one. Check the UI state and the backend query separately. Once you find the cause, write a failing test and fix the bug.

<table>
<tr>
<td width="50%" valign="top">

### Plan first

Use <code>/plan</code> for a read-only inspection of the project. Start with <code>/grill-me</code> if you want DH to ask about the steps to reproduce the bug first.

</td>
<td width="50%" valign="top">

### Split tasks

With automatic teams enabled, agents can check the UI and backend in parallel. If the API needs to change first, say so in the prompt. [How scheduling works →](docs/guide.en.md#session-scheduling-and-work-checklist)

</td>
</tr>
<tr>
<td valign="top">

### Follow a run

Expand an activity to inspect file reads, commands and test output. Queue a follow-up while the current task runs, then edit or reorder it before it starts.

</td>
<td valign="top">

### Worktrees

Open Git with <code>/worktree</code> and create a separate branch and working directory from the current commit. Try a different fix in each conversation and inspect the diffs in the Git panel.

</td>
</tr>
<tr>
<td valign="top">

### File previews

Click an HTML file, SVG or image to open it next to the chat. Right-click to copy its local path or open the containing folder. [Files and previews →](docs/guide.en.md#creating-files)

</td>
<td valign="top">

### Workflows

Save the reproduction, fix and regression test as a workflow. Inspect steps and dependencies with <code>/check</code>, then execute them with <code>/run</code>. [Workflow examples →](docs/guide.en.md#session-scheduling-and-work-checklist)

</td>
</tr>
</table>

## Get started

**OpenAI Responses** · **Chat Completions** · **Anthropic Messages** · **Gemini**

1. **Install DH.** Run the Windows x64 installer from [Releases](https://github.com/Dai-YB/DH/releases/latest).
2. **Connect a model.** Under **Settings → Models**, add your service URL and API key. Choose a model with tool support, test the connection and save. [Model setup guide →](docs/guide.en.md#providers-and-sessions)
3. **Open a project.** Choose a local folder or a configured SSH workspace. Try asking “How do I start this project and where do the tests live?”

<a href="docs/images/settings.png"><img src="docs/images/settings.png" alt="DH general settings in light mode with queue, notification and storage preferences" width="100%"></a>

Upgrading from **v0.1.2 or earlier**? Quit DH from the system tray and run the installer once. Future updates are available under **Help → Check for updates**.

## Data and access

- **Local storage.** Sessions and settings stay on your computer. Model requests send relevant context to your configured provider. Control what agents can do under Tool permissions. [Data and permissions](docs/guide.en.md#data-and-permissions)
- **Conversation sharing.** Save the full conversation locally as Markdown. Creating a read-only link encrypts the snapshot locally and uploads it to PrivateBin.net. Anyone with the link can read it for 24 hours.
- **Mobile control (experimental).** Agents Anywhere cloud access covers all unarchived conversations on this computer. The connection lacks end-to-end encryption. Keep sensitive projects off it. [Connect or revoke access](docs/guide.en.md#mobile-access-on-windows)

## Development and feedback

DH is built with **Rust, Tauri 2 and SolidJS**.

[Build and test](docs/guide.en.md#windows-development-and-verification) · [Architecture comparison](docs/agent-comparison.md) · [Agent tests](docs/daily-agent.md) · [Report an issue](https://github.com/Dai-YB/DH/issues)

## License

Source available. **Commercial use requires prior written permission.** See the [terms of use](LICENSE).

DH uses HarmonyOS Sans fonts. [Third-party licenses and notices](public/THIRD-PARTY-NOTICES.txt)

## Acknowledgments

Thank you to [ZCode](https://github.com/zai-org/ZCode), [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness), [Agents Anywhere](https://github.com/anywhere-labs/Agents-Anywhere) and [Orca Flow](https://github.com/Paul-Jeo/orca-flow) for inspiring the design and development of DH.
