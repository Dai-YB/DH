//! A managed checkout is a separate project. Never accept a checkout path or
//! branch from the webview. Git owns both creation and non-forced removal.
use super::desktop::{capture, process, shell_dir};
use crate::{
    runtime::Core,
    store::{self, Project},
};
use anyhow::{ensure, Context, Result};
use rusqlite::params;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tokio::fs;

async fn git(p: &Project, args: &[&str]) -> Result<String> {
    let mut c = process("git");
    c.current_dir(shell_dir(p));
    for (key, _) in std::env::vars_os() {
        if key
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("GIT_")
        {
            c.env_remove(key);
        }
    }
    c.env("GIT_TERMINAL_PROMPT", "0")
        .args([
            "--no-pager",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.hooksPath=",
            "-c",
            "submodule.recurse=false",
        ])
        .args(args);
    capture(c, vec![], 1024 * 1024)
        .await
        .map(|s| s.trim_end_matches(['\r', '\n']).to_owned())
}

async fn root(p: &Project) -> Result<()> {
    ensure!(
        !p.id.is_empty() && p.host.is_empty(),
        "仅支持已授权的本地 Git 项目"
    );
    super::local(p, "").await?;
    let top = git(p, &["rev-parse", "--show-toplevel"])
        .await
        .context("请选择已提交过的 Git 仓库根目录")?;
    ensure!(
        fs::canonicalize(top).await? == Path::new(&p.path),
        "请先打开仓库根目录，不能从子目录扩大授权"
    );
    Ok(())
}

fn destination(data: &Path, id: &str) -> Result<PathBuf> {
    ensure!(
        uuid::Uuid::parse_str(id)?.to_string() == id,
        "工作树标识无效"
    );
    Ok(data.join("worktrees").join(id))
}

pub async fn create(core: &Core, source: &str) -> Result<Value> {
    Ok(json!(checkout(core, source, None).await?))
}

// Each writer owns a checkout. A resumed writer must never silently switch
// to a new checkout (or to the source) if the old one was removed.
pub async fn for_step(core: &Core, job: &store::Job, idx: usize) -> Result<Project> {
    let _use_project = core.projects_gate.read().await;
    let (tree,source):(Option<String>,String)=core.conn().query_row("SELECT tree,project FROM child_runs WHERE sid=? AND attempt=? AND idx=? AND isolated=1 AND state='running'",params![job.sid,job.id,idx],|r|Ok((r.get(0)?,r.get(1)?)))?;
    ensure!(source == job.project.id, "工作区授权已变化");
    if let Some(id) = tree {
        let branch: String = core
            .conn()
            .query_row(
                "SELECT branch FROM worktrees WHERE project=? AND source=?",
                params![id, source],
                |r| r.get(0),
            )
            .context("原工作树已移除，不能在原项目中继续写入")?;
        let p = store::project(&core.conn(), &id)?;
        root(&p).await?;
        ensure!(
            git(&p, &["symbolic-ref", "--short", "HEAD"]).await? == branch,
            "工作树已切换分支"
        );
        return Ok(p);
    }
    ensure!(job.permission != "read", "只读恢复不能创建新工作树");
    let project = checkout(core, &source, Some((&job.sid, &job.id, idx))).await?;
    core.update("");
    Ok(project)
}

async fn checkout(core: &Core, source: &str, step: Option<(&str, &str, usize)>) -> Result<Project> {
    let _guard = core.lock_project(source).await;
    let origin = store::project(&core.conn(), source)?;
    let managed: bool = core.conn().query_row(
        "SELECT EXISTS(SELECT 1 FROM worktrees WHERE project=?)",
        [source],
        |r| r.get(0),
    )?;
    ensure!(!managed, "请从原项目创建同级工作树");
    root(&origin).await?;
    let oid = git(&origin, &["rev-parse", "--verify", "HEAD^{commit}"])
        .await
        .context("仓库尚无提交，无法创建工作树")?;
    let oid = if let Some((sid, attempt, idx)) = step {
        let db = core.conn();
        let (pinned, count):(Option<String>,usize)=db.query_row("SELECT min(w.base),count(*) FROM child_runs c JOIN worktrees w ON c.tree=w.project WHERE c.sid=?1 AND c.origin=(SELECT origin FROM child_runs WHERE sid=?1 AND attempt=?2 AND idx=?3 AND state='running')",params![sid,attempt,idx], |r|Ok((r.get(0)?,r.get(1)?)))?;
        ensure!(count < 12, "本轮工作树已达 12 个上限");
        ensure!(
            db.query_row(
                "SELECT state='running' FROM child_runs WHERE sid=? AND attempt=? AND idx=?",
                params![sid, attempt, idx],
                |r| r.get::<_, bool>(0)
            )?,
            "子任务已停止"
        );
        pinned.unwrap_or(oid)
    } else {
        oid
    };
    ensure!(
        matches!(oid.len(), 40 | 64) && oid.bytes().all(|b| b.is_ascii_hexdigit()),
        "无法确认基准提交"
    );
    let id = store::id();
    let dir = destination(&core.data, &id)?;
    let parent = dir.parent().unwrap();
    fs::create_dir_all(parent).await?;
    let canonical = fs::canonicalize(parent).await?;
    ensure!(
        canonical == fs::canonicalize(&core.data).await?.join("worktrees")
            && !canonical.starts_with(&origin.path)
            && !fs::try_exists(&dir).await?,
        "工作树存储位置无效或位于原仓库内"
    );
    let branch = format!("dh/{}", &id[..12]);
    let path = dir.to_str().context("工作树路径不是 UTF-8")?;
    git(
        &origin,
        &[
            "worktree", "add", "--quiet", "-b", &branch, "--", path, &oid,
        ],
    )
    .await
    .context("创建 Git 工作树失败")?;
    let save = async {
        let project = super::normalize(Project {
            id: id.clone(),
            name: format!("{} · {}", origin.name, branch),
            path: path.into(),
            host: String::new(),
        })
        .await?;
        root(&project).await?;
        let mut db = core.conn();
        let tx = db.transaction()?;
        tx.execute(
            "INSERT INTO projects(id,name,host,path) VALUES(?,?,'',?)",
            params![id, project.name, project.path],
        )?;
        tx.execute(
            "INSERT INTO worktrees(project,source,branch,base) VALUES(?,?,?,?)",
            params![id, source, branch, oid],
        )?;
        if let Some((sid, attempt, idx)) = step {
            tx.execute(
                "UPDATE child_runs SET tree=? WHERE sid=? AND attempt=? AND idx=? AND tree IS NULL",
                params![id, sid, attempt, idx],
            )?;
        }
        tx.commit()?;
        Ok::<_, anyhow::Error>(project)
    }
    .await;
    save.with_context(|| format!("Git 已创建工作树但登记失败，文件和分支均保留：{path} · {branch}"))
}

pub async fn remove(core: &Core, id: &str, confirm: &str) -> Result<Value> {
    let _guard = core.lock_project(id).await;
    let (source, branch): (String, String) = core
        .conn()
        .query_row(
            "SELECT source,branch FROM worktrees WHERE project=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .context("不是 DH 创建的工作树")?;
    ensure!(
        confirm == branch && branch == format!("dh/{}", id.get(..12).unwrap_or("")),
        "工作树已更改，请重新确认"
    );
    let origin = store::project(&core.conn(), &source)?;
    let tree = store::project(&core.conn(), id)?;
    let dir = destination(&core.data, id)?;
    let expected = fs::canonicalize(&core.data)
        .await?
        .join("worktrees")
        .join(id);
    ensure!(
        fs::canonicalize(&dir).await? == expected && Path::new(&tree.path) == expected,
        "工作树位置已变化"
    );
    root(&origin).await?;
    root(&tree).await?;
    let busy:bool=core.conn().query_row("SELECT EXISTS(SELECT 1 FROM queue q JOIN sessions s ON s.id=q.sid WHERE s.project=?1) OR EXISTS(SELECT 1 FROM worktrees WHERE source=?1) OR EXISTS(SELECT 1 FROM child_runs c JOIN queue q ON c.sid=q.sid WHERE c.tree=?1 AND q.status='running')",[id],|r|r.get(0))?;
    ensure!(!busy, "请先结束工作树任务、处理队列及下级工作树");
    ensure!(
        git(&tree, &["symbolic-ref", "--short", "HEAD"]).await? == branch,
        "工作树已切换分支，请先切回原分支"
    );
    let dirty = git(
        &tree,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--ignored",
            "--untracked-files=all",
            "--ignore-submodules=none",
        ],
    )
    .await?;
    ensure!(
        dirty.is_empty(),
        "工作树包含修改、未跟踪或被忽略的文件，已保留，请先自行处理"
    );
    let memory = crate::memory::Removal::prepare(core, id).await?;
    git(
        &origin,
        &[
            "worktree",
            "remove",
            "--",
            dir.to_str().context("路径无效")?,
        ],
    )
    .await
    .context("Git 拒绝移除工作树，未强制清理")?;
    let mut db = core.conn();
    let tx = db.transaction()?;
    tx.execute("DELETE FROM worktrees WHERE project=?", [id])?;
    tx.execute(
        "UPDATE sessions SET project=NULL,file_root=NULL WHERE project=?",
        [id],
    )?;
    tx.execute("DELETE FROM projects WHERE id=?", [id])?;
    memory.commit(tx)?;
    Ok(json!({"source":source,"branch":branch}))
}

#[cfg(test)]
#[tokio::test]
async fn linked_checkout_is_independent_and_only_clean_managed_trees_can_be_removed() {
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().join("项目 main");
    fs::create_dir(&repo).await.unwrap();
    let core = Core::new(None, dir.path().join("app data")).unwrap();
    let p = super::normalize(Project {
        id: "p".into(),
        path: repo.to_string_lossy().into_owned(),
        ..Default::default()
    })
    .await
    .unwrap();
    core.conn()
        .execute("INSERT INTO projects VALUES('p','Test','',?)", [&p.path])
        .unwrap();
    assert!(create(&core, "p").await.is_err());
    git(&p, &["init", "-q"]).await.unwrap();
    assert!(create(&core, "p").await.is_err());
    fs::write(repo.join("shared.txt"), "base").await.unwrap();
    fs::write(repo.join(".gitignore"), "ignored.txt")
        .await
        .unwrap();
    git(&p, &["add", "shared.txt", ".gitignore"]).await.unwrap();
    let tree = git(&p, &["write-tree"]).await.unwrap();
    let oid = git(
        &p,
        &[
            "-c",
            "user.name=DH Test",
            "-c",
            "user.email=fixture@example.invalid",
            "commit-tree",
            &tree,
            "-m",
            "fixture",
        ],
    )
    .await
    .unwrap();
    git(&p, &["update-ref", "HEAD", &oid]).await.unwrap();
    fs::write(repo.join("shared.txt"), "uncommitted")
        .await
        .unwrap();
    let app = |cmd: &'static str, p: Value| crate::handle(core.clone(), cmd, p);
    let item = app("worktree_add", json!({"project":"p"})).await.unwrap();
    let id = item["id"].as_str().unwrap();
    let wt = store::project(&core.conn(), id).unwrap();
    let branch = format!("dh/{}", &id[..12]);
    let args = json!({"project":id,"branch":branch});
    let note = app(
        "memory",
        json!({"scope":"project","project":id,"old":null,"text":"checkout"}),
    )
    .await
    .unwrap();
    let memory = Path::new(note["path"].as_str().unwrap());
    assert_eq!(
        super::read(&wt, "shared.txt").await.unwrap().unwrap(),
        "base"
    );
    assert!(app("unpin", json!({"project":"p"})).await.is_err());
    assert!(
        app("worktree_remove", json!({"project":"p","branch":branch}))
            .await
            .is_err()
    );
    super::write(&wt, "shared.txt", Some("base"), "edited")
        .await
        .unwrap();
    assert_eq!(
        super::read(&p, "shared.txt").await.unwrap().unwrap(),
        "uncommitted"
    );
    assert!(app("worktree_remove", args.clone()).await.is_err());
    super::write(&wt, "shared.txt", Some("edited"), "base")
        .await
        .unwrap();
    let ignored = Path::new(&wt.path).join("ignored.txt");
    fs::write(&ignored, "keep").await.unwrap();
    assert!(app("worktree_remove", args.clone()).await.is_err());
    assert_eq!(fs::read_to_string(&ignored).await.unwrap(), "keep");
    fs::remove_file(ignored).await.unwrap();
    assert!(memory.exists());
    app("worktree_remove", args).await.unwrap();
    assert!(!memory.exists());
    assert!(!Path::new(&wt.path).exists());
    assert_eq!(git(&p, &["rev-parse", &branch]).await.unwrap(), oid);
}
