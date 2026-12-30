# DH guide

[Home](../README.en.md) · [简体中文](guide.md)

## Getting started

The installer is a single download. `DH.exe` embeds the frontend assets and local execution engine. Both editions use the system WebView2 runtime to render the interface. Your configured provider supplies the model, so the download contains no model weights.

1. Download `DH-<version>-windows-x64-setup.exe` from [GitHub Releases](https://github.com/Dai-YB/DH/releases/latest) and run the installation wizard.
2. Open **Settings → Models → Add provider**. Select the actual API format, enter the base URL and supply your own API key. A bare host gets `/v1` or `/v1beta` for Gemini. Include the full API root for gateways with a path prefix, e.g. `https://example.com/proxy/v1`.
3. Fetch and select models, or enter a model ID manually. The default filter starts in April of the catalog year and keeps selected and undated models. Search to find older entries. Connection and tool tests send real requests and may incur charges. Save the provider and select model and reasoning effort together in the composer. A manual effort choice applies across chats, models and restarts on this device. Reset the slider to use each model’s default. Queued tasks retain their original effort.
4. Choose a local project through the system folder picker, or add a trusted SSH workspace under **Settings → Connections → SSH**. Standalone chats have no workspace by default. You can grant a dedicated folder to new standalone chats in General settings.
5. Type `/` to see commands. Use `/compact` for context compaction, `/ref` for a local history reference and `/workflow` for dependent tasks. Queue a follow-up or interrupt the current reply to send it immediately. Interrupted tasks are not replayed automatically on restart.

### Drafts and sessions

- The composer grows as you type and scrolls when it reaches its height limit. Pasting at least 2,000 characters or 20 lines creates a text card. Add instructions below it or restore the text to edit it. The full content is sent with the draft. No separate TXT file is written.
- Hover over a conversation to pin or archive it. Right-click or press Shift+F10 for more actions. You can restore archived conversations in Settings. Active or queued tasks must finish before archiving.
- On Windows the taskbar badge counts unread conversations. Opening one clears its count. You can turn reminders off under Settings → General → Task notifications.
- Hover over blue links to view the destination. Source files open inside the authorized project. Archives and executables open their containing folder in the file pane. You can copy and expand tables and toggle wrapping on individual code blocks.

### Creating files

Project files stay in the project. With write access, standalone sessions save text files of up to 1 MiB each under %USERPROFILE%\.dh\workspace\default, grouped by session and task. These outputs survive chat deletion. Earlier files in the outputs folder remain accessible from the original conversation. Legacy artifacts still follow the original cleanup rule, so export copies of older files before deleting their chats. In Settings → General → Standalone chat folder, you can see and open the active folder, choose a custom folder for new chats or restore the default. Replacing or resetting a custom folder revokes old sessions’ access to it. Existing files stay in place.

On Windows, hover over a local file link or card to see its path. Right-click or press Shift+F10 to reveal the file, open its folder, copy its path or save a copy with a new name and the same extension. Text files also support copying the contents. Project images (PNG, JPEG, GIF, WebP and BMP) up to 12 MiB open in the side pane. EXE links select the file in Explorer without running it.

Open an HTML or SVG card to preview it alongside the conversation. Use Show in folder or Copy path to locate the saved file. CSS and declarative SVG animations can play, but scripts, external requests and redirects are blocked.

Select a project and a model with tool support, then ask DH to build a page with animated SVG and save it as `index.html`. Review and approve the proposed change in Ask mode. After a local `write_file` operation, DH reads the file back and checks its contents. Click a file name in the task result to inspect its current contents in the side panel. The check does not run generated programs.

When a model returns code or claims it saved a file without using a tool, DH may send one corrective request if permissions and the context budget allow. This request can incur additional usage. To see source inline, request “code only, do not save”.

Add up to 10 UTF-8 files at once by dropping or selecting them, or quote a selection or relative path from the editor. Review the draft before sending. With a project and more than 8,192 tokens of input budget, tool-capable models can read a line range and replace an exact, unique match in the observed text. See the [workflow and streaming comparison in Chinese](daily-agent.md).

### Session scheduling and work checklist

- Settings → Subagents controls automatic teams, advanced options and role models. Team size adapts to the project and task, with eight shared slots and provider limits. `/agent off` disables automatic delegation in this session and `/agent auto` restores it for future turns. Explicit workflows and role selection remain separate. A request such as `Use 3 agents to review this project` sets the size for that task.
- Teams work without a project. Try `/team 3 plan a book club | research: compare venues | analyst: estimate costs | summary: deliver the plan`. The first two members work independently. The last receives both reports. Add “in sequence” to the goal for sequential handoffs. In the workspace, `/tell 2 Keep costs below $500` sends an update to a pending or running member. Research, analyst, planner, writer and specialist roles have no file write tools. Research requires approval for web requests.
- In the workspace, use `/commands` to find collaboration tools. Try `/grill-me Improve search`, then `/plan Use the agreed criteria`, then `/swarm Implement the agreed search changes in the project code` in one conversation. Send each step yourself. Interviews and plans only allow project reads, search and questions for that turn. Without tool support, reply with `/grill-me my answer`. Combine the first two steps with `/plan /grill-me goal`.
- `/swarm goal` assigns work locally without a model routing request. Include the specific work and modules in the goal. Members receive recent conversation excerpts, share a board and can work in parallel within concurrency limits. A final member combines their results. Member requests and interview follow-ups still use model quota. Use `/swarm board`, `/swarm tell 2 extra instructions` or `/swarm cancel 2` to inspect, brief or stop a member.
- Shortcuts include `/board` (tasks), `/stats` (usage), `/compress` (confirm compaction), `/models` (model picker), `/sessions` (chat search) and `/run-workflow` (run a workflow). The standalone CLI supports interviews, plans, swarms, the board and workflows. See `/help` there for its command list.
- `/team auto plan a workshop` selects 2–4 members automatically, including the final reviewer. Planning general tasks without assigned roles can use an extra model request. Turn off model planning in Settings → Agents to use local assignments. Development tasks can use project directories.
- Create a global or project workflow template in Settings. For example, save `writer: Draft an invitation for {{input}}` as `invite` and enable it. Use `/check :invite book club` to preview and `/run :invite book club` to submit. Only task text accepts parameters. Use `/flows` to manage templates or list enabled templates in the standalone CLI.
- `/team 3 improve startup | coder[src]: optimize rendering | coder[src-tauri]: optimize initialization | reviewer: verify changes` assigns responsibilities. A `scope` or bracketed path limits built-in writes to that project path and disables shell, hooks, MCP and language servers. Explore, review and summary are read-only. Team prompts share the goal, roster, excerpts of recent conversation and dependency outputs with the assigned providers. `/crew` or Ctrl+G in Agent shows progress. `/cancel 2` stops a member after confirmation. Independent work can continue; downstream steps are skipped.
- Paste a workflow into the editor, preview, edit roles and dependencies and copy a reusable `/run` command. `/check flows` previews; `/run flows` executes trusted `*.flow.md` and `*.flow.json` files in lexical order. You can also name a single project-relative `.md` or `.json` file. The validated definition is pinned before admission. A workflow supports up to 12 steps. Markdown uses one `role: task` per line. JSON accepts an array of `{role,prompt,scope?,after?}` or an object containing `steps`. `/run` defaults to sequential, `after: []` means independent, `[0,1]` waits for the first two steps. Legacy `/workflow` arrays default to parallel. Review untrusted input and use read-only mode first. Model calls may incur charges.
- Choose **串行** to wait for the preceding step or **并行** to clear dependencies and run independent steps within available concurrency. Set dependencies individually to wait for several results. Order steps that edit the same file.
- Steps have no individual character quota. Prompts over 600 characters show a short preview. Expand, copy or edit to see the original. Combined source and serialized JSON are each limited to 16 MiB per workflow. SSH reads retain the 1 MiB per-file limit. Long steps use private temporary Markdown files that are cleaned up automatically. The original remains in local history. The model receives the full text when it fits. Larger assignments use `read_workflow` to fetch pages or search for text. Coverage depends on tool calls and context capacity. Use a model with tools or a larger context if a step exceeds the model window.
- Under **Settings → Agents → Advanced**, enable independent worktrees for coding tasks. Eligible coding agents start on separate branches from the current commit. This requires an authorized local Git repository root and is unavailable in files-only or system sandbox mode. Uncommitted edits stay in the original checkout. DH leaves the branches unmerged for review.
- `/worktree` opens Git. Create an independent local `dh/…` branch and checkout from the repository's current commit. Uncommitted files are not copied. Choose separate projects for parallel chats; agents in a project share its directory by default. Removal requires a clean DH-managed checkout, including no ignored files, and keeps the branch and chats. No automatic merge or push.
- `/recover` lists up to 100 unfinished children for the current chat. After confirmation it requests only one selected step, with its task, dependency excerpts and redacted operation receipts. It does not replay commands or restore approvals. Check pending changes first. Only steps with checkpoints can be retried; this is not a resume of model internals.
- `/tasks` lists background chats and queued work.
- The main model can update a `goal` or `ask` for a decision (10-minute timeout). These and the checklist remain available in the system sandbox, but web search does not. `/web query` stages a request; the main model needs tools to use DuckDuckGo Instant Answers, which has limited coverage.
- The desktop has a single agent workspace. The two task starters fill the composer. Press Enter to submit and Shift+Enter for a new line. View → Background tasks or /tasks opens the queue.
- Configure local access, the Windows sandbox and language services under Settings → Tool permissions. In a project, authorized tools can read, write and verify files and run commands. In 0.1.1, a desktop agent with tool and write access can save HTML, SVG, Markdown and other text documents in local session storage when no workspace or dedicated folder is selected. Click a file card to preview it or save a copy elsewhere. Files with the same name keep separate versions.
- Leaving a connection test discards late results. The provider may still finish the request. New models request streaming and default to 16,384 output tokens, capped by the known model maximum and half the context window. Existing limits are preserved. On an output limit, the main task keeps visible text and skips incomplete tools.
- Hover or focus a tick to the left of the conversation to preview the prompt and public reply. Click the tick or prompt to jump. Use ↑/↓ to move, `B` or the card’s bookmark icon to toggle a bookmark, and `Esc` to dismiss. Open the bookmark list in the preview card to revisit saved turns. Bookmarks are local (up to 100 per chat); previews make no model requests.
- `/skills` imports local Markdown or downloads HTTPS text, including GitHub `blob` file links (128 KiB maximum). Review, save and enable the prompt, then start a message with `/skill-name task`. Scripts, dependencies and entire skill repositories are not installed.
- Use `/help` or `/help agent`, `/model provider/model`, `/effort high`, `/permissions ask`, `/review task`, `/workflow task`, `/pause`, `/resume`, `/stop`, `/resume session-ID`, `/copy` and `/log`. Review and workflow text is staged for confirmation. Enabled `/skill-name task` prompts use the model.

### Native console, memory and extension scopes

- After setting up a provider and projects, close the desktop app and run `Start-Process .\DH.exe -ArgumentList '--cli' -NoNewWindow -Wait` in Windows Terminal (PowerShell). This Rust entry point uses the actual console without a WebView. Both use the same profile and exclusive instance lock. Use the in-app switch for live tasks. Commands: `/projects`, `/project ID`, `/sessions`, `/resume ID`, `/history` (12 recent records), `/output ID` (full text), `/models`, `/model ID`, `/effort`, `/skills`, `/memory`, `/team`, `/crew`, `/agent off`, `/agent auto`, `/help`, `/quit`. `/resume` retains the effort chosen for that conversation on desktop. `/effort` lists supported levels; `/effort high` selects one and `/effort default` omits the parameter. Use `/run path` directly, or enter `/run` or `/check` alone, paste multiple steps, then type `/end` on its own line to submit or `/cancel` to discard. Start read-only; `/ask` enables individual approvals, `/read` restores read-only. Ctrl+C stops the current turn.
- In the workbench use **Settings → Memory** or `/memory` to edit Markdown, Ctrl+S to save. Files are `memory/global.md` and `memory/project-<id>.md` under local DH application data (16 KiB each). The model does not write them automatically. Notes are sampled once at task start, excerpted to fit the model budget and sent to the selected and delegated providers. Never store secrets. Standalone chats only use global notes. Clearing and saving deletes the file; removing a project, SSH entry or managed checkout deletes its own note, not previously transmitted content.
- Skills, MCP servers and hooks can be global or restricted to a project. Removing that project never promotes its extensions to global ones. No extra permissions are granted.
- Switching views does not alter model inputs. Actual cache hits depend on routing and provider behavior.
- Headers have a 420 s timeout. Streams time out after 90 s without a packet or 420 s without an event, not simply because they have been running for seven minutes.

### Magpie connector

Start Magpie and use **Settings → Models → Detect local Magpie** (`检测本机 Magpie`). DH uses the configured port or `127.0.0.1:3425`, checks `/api/hello` and requests the catalog once. No polling or gateway launch. Use **Connect Magpie** (`接入 Magpie`) for a manual address. Use a gateway key if required locally; remote gateways require HTTPS and a dedicated gateway key. Do not enter upstream provider credentials. DH uses its own client identity and skips proxies on loopback.

Fetch the catalog and select `provider/model` entries, one `group/id`, or both. Configure group strategy (such as Speed first) in Magpie. Test and save, then select **DH 路由** in chat. DH preserves the exact model ID and uses a separate affinity token for each tool loop. DH retries failed connection attempts until it reaches the gateway, subject to your retry limit. Magpie handles routing and failover after connection. For HTTP 401 or 403, check credentials and permissions before retrying manually. There is no background model discovery.

### Providers and sessions

- Supports OpenAI Responses, Chat Completions, Anthropic Messages and Gemini. Model availability, tool support, reasoning levels and streaming depend on the gateway. For a 403, check the URL, credentials, model permissions and provider access rules. A request profile does not grant access.
- Proxy environment variables and system proxy settings are read at startup. Choose **Advanced** in **Settings → Model settings** to manage request profiles. The global default saves automatically. Save the provider to apply overrides. Model-specific request profiles override provider and global defaults. Model discovery uses the provider profile. Tool-enabled tasks include brief execution and verification instructions. Custom instructions, explicit reply language, selected skills and compaction can affect requests.
- Provider-reported context limits take precedence over bundled defaults. Saved limits can be synced in the model editor. Maintainers can refresh `src/catalog.json` from the public [models.dev](https://models.dev/) catalog with `node scripts/sync-models.mjs` before rebuilding. The command does not upload configured models.
- The main model can delegate scoped subtasks. Children cannot delegate or increase their permissions. Assigning a role to a different provider sends that subtask's prompt and relevant tool results to that provider. Transient failures default to ten retries; authentication failures are not retried.
- Click the model name in the composer to switch providers or search models. Drag the slider or press `Ctrl+T` to cycle through five reasoning levels from low to Max. Medium is the default. Max maps to `xhigh` on OpenAI-compatible protocols. Gemini maps both extra high and Max to `HIGH`. Actual support varies by provider.
- DH accepts SSE, streams labeled NDJSON/JSONL, and complete JSON. Non-streaming replies appear once the response finishes. Responses completion events can supply missing text without duplicating deltas. Supported content includes text, common structured JSON, refusals, function calls and transcripts from selected audio responses. Recognized media-only replies prompt for text. DH does not play native audio or video, open binary attachments, or render unknown vendor fields as text.
- Live previews show the latest 24 KiB. Completed replies scroll continuously. Oversized replies render nearby sections on demand. Complex tables, huge paragraphs and unsplittable fences fall back to literal text. **Copy message** and `/copy` fetch the full response up to 8 MiB. Expand activity totals to inspect files, commands, public reasoning summaries and request metadata.
- Code blocks, tables and common TeX expressions are supported. Use `\(…\)` or `$…$` inline and `\[…\]` or `$$…$$` for display math. Prefer backslash delimiters around currency. Local KaTeX loads on demand and produces MathML. Unsupported expressions remain readable as source; copying a message returns the original Markdown.
- Bulk paste supports selection replacement and undo/redo. Pasting or attaching text that would take the draft above 1 MiB or 32,768 lines leaves the draft unchanged. If local draft storage fills up, copy or shorten the draft before switching chats.
- History is paged in both directions with a bounded display window. Compaction estimates token usage, keeps the original messages and may summarize just the beginning and end of an exceptionally long old turn. Limits: 1 MiB per prompt, 8 MiB per JSON response or stream event, 64 MiB per stream, and an 8 MiB combined budget for output including tool arguments. Model limits, gateway settings and available memory still apply.
- On Windows, − minimizes to the taskbar and × hides DH in the system tray. Tasks keep running. Click the tray icon to restore the window. To quit, use the tray menu, File → Exit DH or Alt+F4.
- Progress notes remain visible after a task finishes. Expand the activity summary to see tool groups in chronological order alongside those notes. Expand each group to inspect individual tool outputs. Reasoning summaries appear only when the provider supplies a public summary, never inferred from wait time or private reasoning.
- Usage is based on reported counts, not a bill. Missing token counts are not estimated.
- Closing the main window on Windows saves the current composer draft and waits for pending settings writes. Stop active tasks under Background tasks or wait for them to finish before quitting.

### Data and permissions

- DH uses per-user application data, normally `%LOCALAPPDATA%\dev.dh.workbench` on Windows. Sessions, activity and settings are stored in SQLite. API keys use the operating system credential manager. Open the program and data folders from **Settings → General → Local storage**. The chat database is not an encrypted vault.
- Choose **Read only**, **Ask first** or **Full access**. **Files only** removes shell, Git, MCP, hooks and window actions from the agent, not from manual workbench controls. This switch alone is not an OS sandbox. Ordinarily, authorized shell commands, MCP servers and hooks may access external files or the network.
- The optional **Windows system sandbox** runs agent PowerShell in an AppContainer without network capabilities, inside a limited job object. Each command gets a disposable project copy (8,192 entries, 64 MiB; skips links, `.git`, `.env*`, `node_modules`, `target`, etc.). Changes do not persist. Use the built-in file tools for persistent edits. There is no unrestricted fallback. Agent Git, MCP, hooks, window actions and SSH commands are disabled. Manual Git actions and model traffic are outside this boundary. It is not a VM; resources visible to Windows app packages may remain readable.
- On Windows, use `/browser localhost:5173` or an HTTP(S) URL to open the side panel. Up to ten tabs can stay alive across chats. Tabs are grouped by project and session and may share sign-ins in a dedicated browser profile. Screenshots stay in the local preview. The text reader and CLI `/fetch URL` request public content without browser cookies. Use `/open [system|edge|chrome] URL` to open a link externally. DH has no control over those external tabs.
- The embedded browser starts in manual mode. With per-action approval enabled, the main model can request page text and control labels, click a unique control, fill a plain text field or scroll. Approved page text goes to the model and the tool history. Hiding or reloading the page invalidates pending approvals.
- The Windows window tool is off by default. Choose a window and approve each request to list button or field names, press a button, fill a plain text field or scroll a named area. This tool does not read input values, capture the desktop or provide unrestricted mouse and keyboard control. Both interactive tools require a local main task outside read-only, files-only and sandbox modes. Separately authorized commands have their own permissions.
- Direct SSH uses the system OpenSSH client, existing keys and trusted hosts. The remote Linux/macOS host needs `sh` and Python 3.8+. File operations, Git and commands run remotely. Conversation storage and provider connections stay local. SSH itself does not pair mobile devices.
- Import accepts a single user-selected JSON or JSONL conversation up to 4 MiB and 1,000 visible messages. It does not execute commands or import account state or permissions.
- **Share chat** includes every saved question, progress message and reply as of opening the dialog. It excludes tool logs, credentials from settings and attachment files. Creating a read-only link encrypts that snapshot locally and uploads it to PrivateBin.net. Anyone with the full link (including its key) can read the snapshot for 24 hours. Later changes are not shared. Oversized chats are never clipped. You can still save the full Markdown file locally. Review sensitive text before sharing or continuing an imported conversation.

### Mobile access on Windows

Click **Phone control** just above **Settings** in the sidebar to authorize this computer. Dismissing the dialog leaves the connection active. Click **Phone control** again to manage or disconnect it. All unarchived chats, including newly created ones, are shared for the duration of the connection. Archive sensitive chats before pairing. Sign in to Agents Anywhere using the QR code or your browser, then verify your own account on the computer. In the [official workspace](https://v3.agents-anywhere.com/), open **DH · Windows**. To start a chat, choose DH and select **Home** or **No project**. Both use the standalone workspace configured in DH and do not expose your Windows home directory. Agent access lets you switch conversations, start new standalone chats, and submit and stop tasks. Read-only access allows viewing shared chats without sending or stopping tasks. Desktop approvals stay on the computer. Pairing codes expire, but paired connections have no fixed hourly limit. By default sharing ends when DH exits. Opt in to automatic reconnect before signing in to remember the confirmed device and its access level in Windows Credential Manager. Restarting DH restores that cloud connection. Disconnecting removes the local binding. Remove any remaining offline device from your cloud account. The cloud integration is experimental and relays selected chat data through a third party. Phone control requires the official Agents Anywhere cloud. If the system browser fails to open, copy the link into it.

Phone tasks respect read-only defaults and require desktop approval for web searches. Remote access pauses during reconnects. New shared files are checked against the saved digest. Older receipts cannot detect same-size edits. Only text files up to 1 MiB can be read.

**Files & Git** opens a read-only virtual `/DH` directory with recent shared messages. To show documents generated by standalone chats, enable the file sharing option on the paired desktop and refresh the output folder. The official cloud relays shared contents. The directory lists up to 256 recent documents from unarchived chats in the default DH workspace. Turning sharing off blocks new reads. Copies already saved on the phone remain there. The switch resets on app restart. Local repositories, custom output folders, interactive terminals and forwarded ports remain private. **Logs** shows up to 256 recent bridge events for the current connection.


## Windows development and verification

Install Node.js 24, stable Rust, Windows C++ build tools, WebView2 and Edge. The first bundle requires Tauri's NSIS tools. Git and OpenSSH are optional for their respective features.

```powershell
npm ci
npm run desktop
```

Release checks use 7-Zip to extract the installer payload and use a local mock provider to verify streaming, file access, a PowerShell readback and a denied write. The `--test cli` command below targets the build directory by default. Set `DH_CHECK_PACKAGE_DIR` to the absolute path of an extracted package to test that copy.

Close the development window, then run from the project root:

```powershell
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo test --release --locked --lib --manifest-path src-tauri/Cargo.toml
npm run windows
$env:DH_CHECK_PACKAGED_CLI = '1'
cargo test --locked --manifest-path src-tauri/Cargo.toml --test cli
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib agent_tty::tests -- --include-ignored
Remove-Item Env:DH_CHECK_PACKAGED_CLI
npm run test:ui
node scripts/windows-load.mjs
node scripts/windows-load.mjs --responses
node scripts/windows-load.mjs --long
node scripts/windows-load.mjs --long --responses
node scripts/windows-load.mjs --magpie --long
node scripts/windows-load.mjs --magpie --long --responses
powershell.exe -NoProfile -File scripts/windows-smoke.ps1 -Install
```

Artifacts are written to `DH-Windows/release/`. UI and load tests use local fixtures. The load test checks the inputs, 120 streamed chunks per conversation and usage records across eight chats. `--long` seeds 10,000 turns and an existing checkpoint per conversation, checks the checkpoint and last 50 turns on each outbound request, and compares each simulated ~1 MiB answer verbatim. Replace `--long` with `--soak` to switch among those eight completed chats another 40 times. Memory readings sample DH and its WebView2 descendants at specific stages, not continuous peaks. The smoke script uses a temporary profile. Use `-Install` only on a machine without an existing DH installation. Close DH normally before testing; do not uninstall a user's copy for a test.

`--magpie` uses a random loopback port and a temporary profile. It tests model discovery, a streaming group probe, session isolation and returned member IDs in the packaged client. It does not start Magpie or use an existing gateway or account.

If DH is installed, replace the last command above with the following, using the actual path to 7-Zip. `-IsolatedInstall` builds a temporary installer with a unique product identity, compares the installed files against the release payload using SHA-256, checks in-place reinstallation and data preservation, then removes the temporary instance. This does not test the original product registration or online updates. The release workflow uses `-Install` to test the actual installer.

```powershell
powershell.exe -NoProfile -File scripts/windows-smoke.ps1 -IsolatedInstall -SevenZip "C:\Program Files\7-Zip\7z.exe"
```

## Releases and updates

For v0.1.2 and earlier, save your work, quit DH from the tray and run the installer from [GitHub Releases](https://github.com/Dai-YB/DH/releases/latest) once. Older updaters require both packages. Keep the existing installation directory if you have one. Sessions and settings stay in your user profile.

Updates require a publicly readable GitHub repository and an Ed25519 public key at build time. Replace unconfigured local previews with the first configured build manually. Look for an update in the upper-left corner or under **Help → Check for updates**. Only newer stable versions qualify. Rebuilding the same version does not distribute an update.

Starting with the official v0.1.3 build, choose **Update and restart** to download the matching package, verify it and recheck the signed release online. Closing the panel during download cancels the restart. An offline check, a withdrawn release, a changed package or a failed integrity check blocks installation. Save your edits, finish tasks, clear pending messages first. The installer targets the existing directory.

The [Windows release workflow](../.github/workflows/windows-release.yml) expects repository variable `DH_UPDATE_PUBLIC_KEY` (Base64 of the raw 32-byte key), secret `DH_UPDATE_PRIVATE_KEY` (Base64 of PKCS#8 DER), and optionally `DH_RELEASE_NOTES`. Never commit the private key or ship it with a client. Versions 0.1.0 through 0.1.3 used locally verified packages. For subsequent releases, keep the same signing key. A matching `vX.Y.Z` tag triggers tests, compilation, packaging, Windows installation checks, metadata signing and draft upload. Before publishing that draft, the workflow verifies the signature again and checks the name, state, size and GitHub SHA-256 digest of the sole installer against the local build. Signed update metadata is separate from Windows Authenticode publisher signing.

### Traces and cache

On Windows, open **Settings → General → Local storage** and expand the management panel. Select an unarchived chat to regenerate its JSONL and copy its path. A copied path grants no additional file access. For a model without access to that folder, preview the excerpt and append it to the current draft. Review it before sending.

Under `%USERPROFILE%\.dh\cli`, `rollout` holds the 16 most recent session snapshots (4 MiB each), `log` holds up to 14 daily request metrics files (2 MiB each), and `cache` holds up to 32 on-demand excerpts (48 KiB each). Clearing excerpts leaves chats and generated documents intact. Removing a chat removes its snapshot and excerpt. Daily metrics rotate separately. Snapshots include visible messages and tool metadata in plain text. Common secrets are masked on a best-effort basis. Raw provider traffic, private reasoning and raw tool results are excluded.
