//! Windows-only, no-capability AppContainer. The original project and its ACLs
//! are never modified by the runner. A fresh copy is discarded after each command.
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    io::{self, Read},
    mem::{size_of, size_of_val},
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    ptr::{null, null_mut},
    thread,
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;
use windows_sys::Win32::{
    Foundation::{SetHandleInformation, HANDLE_FLAG_INHERIT, WAIT_OBJECT_0, WAIT_TIMEOUT},
    Security::{
        FreeSid,
        Isolation::{CreateAppContainerProfile, DeleteAppContainerProfile},
        PSID, SECURITY_CAPABILITIES,
    },
    System::{JobObjects::*, SystemInformation::GetSystemDirectoryW, Threading::*},
};

fn wide(s: impl AsRef<OsStr>) -> Vec<u16> {
    s.as_ref().encode_wide().chain([0]).collect()
}
fn checked(ok: i32) -> io::Result<()> {
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

struct Profile {
    name: Vec<u16>,
    sid: PSID,
}
impl Drop for Profile {
    fn drop(&mut self) {
        unsafe {
            FreeSid(self.sid);
            DeleteAppContainerProfile(self.name.as_ptr());
        }
    }
}
impl Profile {
    fn create() -> Result<Self> {
        let name = wide(format!("dh.{}", uuid::Uuid::new_v4().simple()));
        let mut sid = null_mut();
        let hr = unsafe {
            CreateAppContainerProfile(
                name.as_ptr(),
                name.as_ptr(),
                name.as_ptr(),
                null(),
                0,
                &mut sid,
            )
        };
        ensure!(
            hr == 0 && !sid.is_null(),
            "无法创建 AppContainer (0x{hr:08x})"
        );
        Ok(Self { name, sid })
    }
    // Windows redirects the child's LocalAppData and TEMP to this profile's
    // AC folder. Only this disposable profile inherits the required permissions.
    fn scratch(&self) -> Result<tempfile::TempDir> {
        let name = String::from_utf16(&self.name[..self.name.len() - 1])?;
        let packages =
            PathBuf::from(std::env::var_os("LOCALAPPDATA").context("找不到应用数据目录")?)
                .join("Packages");
        let folder = packages.join(&name).join("AC").join("Temp");
        ensure!(
            folder.parent().unwrap().canonicalize()?
                == packages.canonicalize()?.join(&name).join("AC"),
            "容器专用目录不可用"
        );
        if !folder.try_exists()? {
            fs::create_dir(&folder)?;
        }
        ensure!(
            folder.is_dir() && fs::symlink_metadata(&folder)?.file_attributes() & 0x400 == 0,
            "容器专用目录不可用"
        );
        Ok(tempfile::Builder::new()
            .prefix("dh-box-")
            .tempdir_in(folder)?)
    }
}

fn snapshot(source: &Path, dest: &Path, cancel: &CancellationToken) -> Result<()> {
    const LIMIT: u64 = 64 * 1024 * 1024;
    let mut remaining = LIMIT;
    let mut entries = 0;
    let mut pending = vec![(source.to_owned(), dest.to_owned())];
    let root = source.canonicalize()?;
    ensure!(
        root == source && root.is_dir() && !dest.canonicalize()?.starts_with(&root),
        "沙箱需要有效的独立项目目录"
    );
    while let Some((from, to)) = pending.pop() {
        ensure!(from.canonicalize()? == from, "复制时目录已变更");
        for entry in fs::read_dir(from)? {
            ensure!(!cancel.is_cancelled(), "已取消");
            let entry = entry?;
            let name = entry.file_name();
            let lower = name.to_string_lossy().to_lowercase();
            if matches!(
                lower.as_str(),
                ".git"
                    | ".svn"
                    | "node_modules"
                    | "target"
                    | ".venv"
                    | ".ssh"
                    | ".aws"
                    | ".gnupg"
                    | ".npmrc"
                    | ".cargo"
                    | ".tools"
            ) || lower.starts_with(".env")
            {
                continue;
            }
            entries += 1;
            ensure!(
                entries <= 8192,
                "沙箱项目副本超过 8192 项，请选用较小的工作区"
            );
            let path = entry.path();
            let out = to.join(name);
            let meta = entry.metadata()?;
            if meta.file_attributes() & 0x400 != 0 {
                continue;
            } // reparse points
            if meta.is_dir() {
                fs::create_dir(&out)?;
                pending.push((path, out));
            } else if meta.is_file() {
                ensure!(meta.len() <= remaining, "沙箱项目副本超过 64 MiB");
                let file = OpenOptions::new()
                    .read(true)
                    .custom_flags(0x00200000)
                    .open(&path)?; // OPEN_REPARSE_POINT
                if !file.metadata()?.is_file()
                    || winapi_util::file::information(&file)?.number_of_links() != 1
                {
                    continue;
                }
                ensure!(path.canonicalize()? == path, "文件位置已变化");
                let bytes = io::copy(&mut file.take(remaining + 1), &mut File::create_new(out)?)?;
                remaining = remaining
                    .checked_sub(bytes)
                    .context("沙箱项目副本超过 64 MiB")?;
            }
        }
    }
    Ok(())
}

struct Attributes(Vec<usize>);
impl Attributes {
    fn new() -> Result<Self> {
        let mut bytes = 0;
        unsafe {
            InitializeProcThreadAttributeList(null_mut(), 3, 0, &mut bytes);
        }
        ensure!(bytes > 0, "系统不支持进程隔离属性");
        let mut buf = vec![0usize; bytes.div_ceil(size_of::<usize>())];
        unsafe {
            checked(InitializeProcThreadAttributeList(
                buf.as_mut_ptr().cast(),
                3,
                0,
                &mut bytes,
            ))?;
        }
        Ok(Self(buf))
    }
    fn ptr(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.0.as_mut_ptr().cast()
    }
    // The attribute values must remain alive until CreateProcessW returns.
    unsafe fn set<T>(&mut self, key: u32, value: &T) -> Result<()> {
        checked(UpdateProcThreadAttribute(
            self.ptr(),
            0,
            key as usize,
            std::ptr::from_ref(value).cast(),
            size_of_val(value),
            null_mut(),
            null(),
        ))?;
        Ok(())
    }
}
impl Drop for Attributes {
    fn drop(&mut self) {
        unsafe { DeleteProcThreadAttributeList(self.ptr()) }
    }
}

fn job() -> Result<OwnedHandle> {
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        | JOB_OBJECT_LIMIT_ACTIVE_PROCESS
        | JOB_OBJECT_LIMIT_JOB_MEMORY;
    limits.BasicLimitInformation.ActiveProcessLimit = 12;
    limits.JobMemoryLimit = 512 * 1024 * 1024;
    unsafe {
        let raw = CreateJobObjectW(null(), null());
        if raw.is_null() {
            return Err(io::Error::last_os_error().into());
        }
        let job = OwnedHandle::from_raw_handle(raw);
        checked(SetInformationJobObject(
            raw,
            JobObjectExtendedLimitInformation,
            std::ptr::from_ref(&limits).cast(),
            size_of_val(&limits) as u32,
        ))?;
        Ok(job)
    }
}

fn execute(project: &Path, cmd: &str, cancel: &CancellationToken) -> Result<String> {
    ensure!(
        !cmd.contains('\0') && !cmd.trim().is_empty() && cmd.len() <= 12000,
        "沙箱命令为空或过长"
    );
    let mut buf = [0u16; 32768];
    let n = unsafe { GetSystemDirectoryW(buf.as_mut_ptr(), buf.len() as u32) } as usize;
    ensure!(n > 0 && n < buf.len(), "无法确定 Windows 系统目录");
    let system = PathBuf::from(String::from_utf16(&buf[..n])?);
    let windows = system.parent().context("系统目录无效")?;
    let profile = Profile::create()?;
    let temp = profile.scratch()?;
    let scratch = temp.path();
    let cwd = scratch.join("project");
    fs::create_dir(&cwd)?;
    snapshot(project, &cwd, cancel)?;
    let ps = system.join("WindowsPowerShell\\v1.0");
    let exe = ps.join("powershell.exe");
    // Give the file provider a drive rooted at the copy, not a host drive
    // whose parent directories the container cannot enumerate.
    let script = format!(
        r#"$ErrorActionPreference='Stop'
trap {{ Write-Output $_.Exception.Message; exit 1 }}
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$OutputEncoding=[Console]::OutputEncoding
$ProgressPreference='SilentlyContinue'
[Environment]::CurrentDirectory=$env:DH_BOX_CWD
New-PSDrive -Name DH -PSProvider FileSystem -Root $env:DH_BOX_CWD -Scope Global | Out-Null
Set-Location -LiteralPath 'DH:\'
{cmd}
if ($LASTEXITCODE) {{ exit $LASTEXITCODE }}"#
    );
    let encoded = STANDARD.encode(
        script
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect::<Vec<_>>(),
    );
    let mut line = wide(format!(
        "\"{}\" -NoProfile -NonInteractive -NoLogo -OutputFormat Text -EncodedCommand {encoded}",
        exe.display()
    ));
    ensure!(line.len() < 32767, "沙箱命令过长");
    let mut env = Vec::new();
    for item in [
        format!("APPDATA={}", scratch.display()),
        format!("ComSpec={}\\cmd.exe", system.display()),
        format!("DH_BOX_CWD={}", cwd.display()),
        format!("LOCALAPPDATA={}", std::env::var("LOCALAPPDATA")?),
        "OS=Windows_NT".into(),
        format!(
            "Path={};{};{}",
            system.display(),
            windows.display(),
            ps.display()
        ),
        "PATHEXT=.COM;.EXE;.BAT;.CMD".into(),
        format!("PSModulePath={}\\Modules", ps.display()),
        format!("SystemRoot={}", windows.display()),
        format!("TEMP={}", scratch.display()),
        format!("TMP={}", scratch.display()),
        format!("USERPROFILE={}", scratch.display()),
        format!("windir={}", windows.display()),
    ] {
        env.extend(wide(item));
    }
    env.push(0);
    let input = File::open("NUL")?;
    let (reader, writer) = io::pipe()?;
    let job = job()?;
    let handles = [input.as_raw_handle(), writer.as_raw_handle()];
    let caps = SECURITY_CAPABILITIES {
        AppContainerSid: profile.sid,
        ..Default::default()
    };
    let jobs = [job.as_raw_handle()];
    let mut attrs = Attributes::new()?;
    let mut info = STARTUPINFOEXW::default();
    info.StartupInfo.cb = size_of_val(&info) as u32;
    info.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    info.StartupInfo.hStdInput = handles[0];
    info.StartupInfo.hStdOutput = handles[1];
    info.StartupInfo.hStdError = handles[1];
    let mut process = PROCESS_INFORMATION::default();
    ensure!(!cancel.is_cancelled(), "已取消");
    // Install both restrictions atomically at creation. No unconfined execution
    // window, no inherited application handles and no fallback process path.
    let child = unsafe {
        for h in handles {
            checked(SetHandleInformation(
                h,
                HANDLE_FLAG_INHERIT,
                HANDLE_FLAG_INHERIT,
            ))?;
        }
        attrs.set(PROC_THREAD_ATTRIBUTE_HANDLE_LIST, &handles)?;
        attrs.set(PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, &caps)?;
        attrs.set(PROC_THREAD_ATTRIBUTE_JOB_LIST, &jobs)?;
        info.lpAttributeList = attrs.ptr();
        checked(CreateProcessW(
            wide(exe).as_ptr(),
            line.as_mut_ptr(),
            null(),
            null(),
            1,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW,
            env.as_ptr().cast(),
            wide(cwd).as_ptr(),
            &info.StartupInfo,
            &mut process,
        ))
        .context("Windows 拒绝启动隔离进程")?;
        drop(OwnedHandle::from_raw_handle(process.hThread));
        OwnedHandle::from_raw_handle(process.hProcess)
    };
    drop(attrs);
    drop(input);
    drop(writer);
    let output = thread::Builder::new().spawn(move || {
        let mut bytes = Vec::new();
        reader
            .take(2 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
    })?;
    let now = Instant::now();
    let result = loop {
        if cancel.is_cancelled() {
            break Err(anyhow::anyhow!("已取消"));
        }
        if now.elapsed() > Duration::from_secs(120) {
            break Err(anyhow::anyhow!("沙箱命令超过 120 秒"));
        }
        match unsafe { WaitForSingleObject(child.as_raw_handle(), 50) } {
            WAIT_OBJECT_0 => break Ok(()),
            WAIT_TIMEOUT => {}
            _ => break Err(io::Error::last_os_error().into()),
        }
    };
    drop(job); // close descendants before waiting for pipe EOF on every exit
    unsafe {
        WaitForSingleObject(child.as_raw_handle(), 2000);
    }
    let bytes = output
        .join()
        .map_err(|_| anyhow::anyhow!("读取沙箱输出失败"))??;
    result?;
    ensure!(bytes.len() <= 2 * 1024 * 1024, "沙箱输出超过 2 MiB");
    let mut code = 0;
    unsafe {
        checked(GetExitCodeProcess(child.as_raw_handle(), &mut code))?;
    }
    let text = String::from_utf8_lossy(&bytes);
    ensure!(
        code == 0,
        "沙箱退出码 {code}：{}",
        super::desktop::failure_output("", &text)
    );
    Ok(text.into_owned())
}

pub async fn run(project: &str, cmd: &str) -> Result<String> {
    // Keep the slot until the blocking worker has disposed of the whole job,
    // even if the async task was cancelled while PowerShell was running.
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let slot = SLOTS.acquire().await?;
    let cancel = CancellationToken::new();
    let _guard = cancel.clone().drop_guard();
    let root = PathBuf::from(project);
    let cmd = cmd.to_owned();
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        execute(&root, &cmd, &cancel)
    })
    .await?
    .context("Windows 系统沙箱执行失败，未降级为普通进程")
}

#[cfg(test)]
#[test]
fn windows_appcontainer_uses_disposable_copy_and_denies_external_write() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("工作区 test");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("sample.txt"), "fixture").unwrap();
    fs::write(root.join(".env"), "ignored").unwrap();
    let outside = fixture.path().join("external.txt");
    fs::write(&outside, "unchanged").unwrap();
    let cmd = format!(
        r#"if ((Get-Content sample.txt) -ne 'fixture' -or (Test-Path .env)) {{exit 2}}
Set-Content sample.txt 'scratch'
try {{[IO.File]::WriteAllText('{}','not allowed'); exit 3}} catch {{Write-Output '阻止外部修改'}}
Write-Output '沙箱完成'"#,
        outside.display().to_string().replace('\'', "''")
    );
    let result = execute(
        &root.canonicalize().unwrap(),
        &cmd,
        &CancellationToken::new(),
    )
    .unwrap();
    assert!(
        result.contains("阻止外部修改") && result.contains("沙箱完成"),
        "{result}"
    );
    assert_eq!(fs::read_to_string(outside).unwrap(), "unchanged");
    assert_eq!(
        fs::read_to_string(root.join("sample.txt")).unwrap(),
        "fixture"
    );
}

#[cfg(test)]
#[test]
fn snapshot_excludes_hard_links_and_stops_on_cancellation() {
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("input");
    let dst = dir.path().join("output");
    fs::create_dir(&src).unwrap();
    fs::create_dir(&dst).unwrap();
    let external = dir.path().join("outside");
    fs::write(&external, "not part of project").unwrap();
    fs::hard_link(external, src.join("linked")).unwrap();
    fs::write(src.join("test"), "ok").unwrap();
    let cancel = CancellationToken::new();
    let root = src.canonicalize().unwrap();
    snapshot(&root, &dst, &cancel).unwrap();
    assert!(!dst.join("linked").exists());
    assert_eq!(fs::read_to_string(dst.join("test")).unwrap(), "ok");
    cancel.cancel();
    assert!(snapshot(&root, &dst, &cancel)
        .unwrap_err()
        .to_string()
        .contains("已取消"));
}
