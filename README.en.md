<h1 align="center">
  <img src="public/dh.svg" alt="" width="56" height="56" valign="middle"> DH
</h1>

<p align="center">
  <a href="https://github.com/Dai-YB/DH/releases/latest"><img src="https://img.shields.io/github/v/release/Dai-YB/DH?label=DH&amp;color=3478c7" alt="Latest release"></a>
  <a href="https://github.com/Dai-YB/DH/releases/latest"><img src="https://img.shields.io/badge/Windows-x64-1676bc" alt="Windows x64"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/Non--commercial-a66730" alt="Non-commercial license"></a>
</p>

<p align="center"><a href="README.md">简体中文</a> &nbsp;·&nbsp; <strong>English</strong></p>

<h2 align="center">Multiple coding agents, one repository</h2>

<p align="center">
  DH is a multi-agent coding workbench powered by Rust.<br>
  Run independent tasks in parallel, pass results to dependent agents and review competing implementations in separate Git worktrees.
</p>

<p align="center">
  <a href="https://github.com/Dai-YB/DH/releases/latest"><strong>Download for Windows</strong></a> ·
  <a href="docs/guide.en.md">User guide</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

## One task, two implementations, one independent review

A user searches for “New York” and then “New York Penn Station.” The first request finishes last and replaces the station results with city results. Which fix holds up?

| Role | Scope | Question |
| --- | --- | --- |
| Coder A | Cancel earlier requests on branch A | Can a stale response still win if cancellation fails? |
| Coder B | Filter by sequence number on branch B | Can the last request repopulate a cleared search box? |
| Read-only reviewer | Inspect both worktrees and test results | Which edge cases do the tests cover, and which remain unverified? |

With **independent worktrees** enabled, both coding agents can edit the same file in parallel from the same commit. The reviewer waits for both results and inspects the code directly. Changes stay in separate worktrees until you decide what to merge. [See the isolation test →](src-tauri/src/behavior_tests/scheduler.rs#L528-L624)

## How agents coordinate

<table>
<tr>
<td width="50%" valign="top">

### Route work by task

With automatic teams enabled, the main agent handles a copy edit alone. Frontend and backend investigations can run in parallel. A change to authorization checks starts with a read-only assessment, followed by implementation and independent review. [Routing rules →](src-tauri/src/crew/dispatch.rs)

</td>
<td width="50%" valign="top">

### Pass results to dependents

Each workflow step declares prerequisites with <code>after</code>. When those steps succeed, their results pass to the next agent. A free slot can take the next ready task while unrelated branches are still running. [Runtime →](src-tauri/src/runtime.rs#L1100-L1200)

</td>
</tr>
<tr>
<td valign="top">

### Scope each role

Choose a model per role. Give a coder write access to <code>src/</code> while allowing it to read interfaces elsewhere. Keep reviewers read-only. The local runtime checks permissions even when a model proposes the assignments. [Write scopes →](src-tauri/src/crew.rs#L446-L475)

</td>
<td valign="top">

### Resume just one step

After a restart, resume a failed task with the results of completed steps. Successful tasks stay complete. If a write was denied, DH records the failure even when the model says “done.” [Recovery and failure tests →](src-tauri/src/behavior_tests/scheduler.rs#L782-L927)

</td>
</tr>
</table>

## Ask DH to audit its own scheduler

**What happens when two agents edit the same file in a shared directory?** This [read-only workflow](docs/examples/concurrency.flow.json) assigns three agents to inspect scheduling, write protection and regression tests. A fourth waits for all three reports and checks the findings against the source.

```mermaid
flowchart LR
    Q("Concurrent edits") --> A["Scheduling · crew.rs"]
    Q --> B["Revision checks · tasks.rs"]
    Q --> C["Tests · scheduler.rs"]
    A --> R("Independent review")
    B --> R
    C --> R
    R --> D["Findings, citations and gaps"]
```

Open this repository in DH, configure a model with tool support and enable subagents. Preview the assignments and dependencies first.

```text
/check docs/examples/concurrency.flow.json
```

Run the audit when ready. This step uses your model quota.

```text
/run docs/examples/concurrency.flow.json
```

<details>
<summary><strong>Run the scheduler tests</strong> · No external model required</summary>

In the [concurrent edit test](src-tauri/src/behavior_tests/scheduler.rs#L343-L390), two agents read the same revision of `shared.txt`. The built-in write tool accepts the first edit and rejects the stale second write. The parent receives the conflict, and the step that depends on both writes is skipped.

From the repository root in a [Windows development environment](docs/guide.en.md#windows-development-and-verification), run the following tests. They use a local mock provider to exercise tool calls and check file contents, task states and handoffs.

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib behavior_tests::scheduler::
```

</details>

## Desktop workbench

**Windows x64** · OpenAI Responses · Chat Completions · Anthropic Messages · Gemini

<a href="docs/images/home.png"><img src="docs/images/home.png" alt="DH dark workbench with projects, conversations and the task composer" width="100%"></a>

[Setup and providers](docs/guide.en.md#getting-started) · [Workflows and roles](docs/guide.en.md#session-scheduling-and-work-checklist) · [Traces and cache](docs/guide.en.md#traces-and-cache)

<details>
<summary>General settings and upgrading older versions</summary>

Upgrading from v0.1.2 or earlier? Quit DH from the system tray and run the [new installer](https://github.com/Dai-YB/DH/releases/latest) once. Future updates are available under **Help → Check for updates**.

![DH general settings in light mode](docs/images/settings.png)

</details>

<details>
<summary>Data, sharing and mobile access</summary>

- Sessions and settings stay on your computer. Model requests send relevant context to your configured provider. [Data and permissions](docs/guide.en.md#data-and-permissions)
- Save full conversations as local Markdown. Creating a read-only link encrypts a snapshot locally and uploads it to PrivateBin.net. Anyone with the link can read it for 24 hours.
- [Mobile control](docs/guide.en.md#mobile-access-on-windows) is experimental. Agents Anywhere cloud access covers all unarchived conversations on this computer. The connection lacks end-to-end encryption. Keep sensitive projects off it.

</details>

## Development and feedback

DH is built with **Rust, Tauri 2 and SolidJS**.

[Build and test](docs/guide.en.md#windows-development-and-verification) · [Architecture comparison](docs/agent-comparison.md) · [Agent tests](docs/daily-agent.md) · [Report an issue](https://github.com/Dai-YB/DH/issues)

## License

Source available. **Commercial use requires prior written permission.** See the [terms of use](LICENSE).

DH uses HarmonyOS Sans fonts. [Third-party licenses and notices](public/THIRD-PARTY-NOTICES.txt)

## Acknowledgments

Thank you to [ZCode](https://github.com/zai-org/ZCode), [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness), [Agents Anywhere](https://github.com/anywhere-labs/Agents-Anywhere) and [Orca Flow](https://github.com/Paul-Jeo/orca-flow) for inspiring the design and development of DH.
