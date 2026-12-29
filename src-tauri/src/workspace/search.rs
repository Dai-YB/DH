//! Bounded project search. Traverse on a blocking worker, never in a model or UI thread.
use super::{local, valid_relative, Project, MAX_FILE};
use anyhow::{ensure, Context, Result};
use ignore::WalkBuilder;
use regex::RegexBuilder;
use serde_json::{json, Value};
use std::{
    fs::File,
    io::Read,
    time::{Duration, Instant},
};
use tokio::sync::Semaphore;

static SCANS: Semaphore = Semaphore::const_new(2);

pub async fn search(p: &Project, path: &str, query: &str, regex: bool) -> Result<Value> {
    ensure!(!p.id.is_empty() && p.host.is_empty(), "仅支持本地项目搜索");
    ensure!(
        !query.trim().is_empty() && query.len() <= 512,
        "查询应为 1 至 512 字节"
    );
    let dir = local(p, path).await?;
    ensure!(
        tokio::fs::metadata(&dir).await?.is_dir(),
        "搜索范围必须是项目内目录"
    );
    let root = std::path::PathBuf::from(&p.path);
    let pattern = if regex {
        query.to_owned()
    } else {
        regex::escape(query)
    };
    let slot = SCANS.acquire().await?;
    let cancel = tokio_util::sync::CancellationToken::new();
    let _guard = cancel.clone().drop_guard();
    tokio::task::spawn_blocking(move || {
        let _slot=slot;
        let re=RegexBuilder::new(&pattern).size_limit(1024*1024).dfa_size_limit(2*1024*1024).build().context("正则表达式无效或过大")?;
        let start=Instant::now();
        let mut bytes=0;
        let mut files=0;
        let mut hits=Vec::new();
        let mut truncated=false;
        let mut text=String::new();
        // Start at the root even for a subdirectory so that parent .gitignore rules
        // apply, without reading user/global or out-of-project ignore files.
        let scope=dir.clone();
        let walker=WalkBuilder::new(&root).parents(false).git_global(false).git_exclude(false).require_git(false)
            .follow_links(false).max_depth(Some(48)).max_filesize(Some(MAX_FILE)).filter_entry(move |e| {
                if e.depth()==0 {return true;}
                if !(scope.starts_with(e.path()) || e.path().starts_with(&scope)) {return false;}
                let Some(name)=e.file_name().to_str() else {return false};
                if name.starts_with('.') || matches!(name,"node_modules"|"vendor"|"dist"|"target"|"build"|"out"|"coverage"|"DH-Windows"|"__pycache__") {return false;}
                #[cfg(windows)] {use std::os::windows::fs::MetadataExt;
                    if e.metadata().map_or(true,|m|m.file_attributes()&0x400 != 0){return false;}}
                !e.path_is_symlink()
            }).build();
        'scan: for (seen,entry) in walker.enumerate() {
            if seen>=30000 || files>=8000 || bytes>=64*1024*1024 || start.elapsed()>Duration::from_secs(6) || cancel.is_cancelled(){truncated=true;break;}
            let Ok(entry)=entry else {continue};
            if !entry.file_type().is_some_and(|t|t.is_file()){continue;}
            let file=entry.path();
            let Some(relative)=file.strip_prefix(&root).ok().and_then(|v|v.to_str()) else {continue};
            if valid_relative(relative).is_err() || !file.canonicalize().is_ok_and(|f|f.starts_with(&root)) {continue;}
            let Ok(handle)=File::open(file) else {continue};
            let Ok(meta)=handle.metadata() else {continue};
            if !meta.is_file() || meta.len()>MAX_FILE {continue;}
            #[cfg(windows)] if !winapi_util::file::information(&handle).is_ok_and(|m|m.number_of_links()==1){continue;}
            #[cfg(unix)] if std::os::unix::fs::MetadataExt::nlink(&meta)!=1 {continue;}
            files+=1;bytes+=meta.len();text.clear();
            if handle.take(MAX_FILE+1).read_to_string(&mut text).is_err() || text.len()>MAX_FILE as usize || text.contains('\0'){continue;}
            for (i,line) in text.lines().enumerate() {
                if i%256==0 && (cancel.is_cancelled()||start.elapsed()>Duration::from_secs(6)){truncated=true;break 'scan;}
                if let Some(m)=re.find(line){
                    let before=&line[..m.start()];
                    let offset=before.char_indices().rev().nth(70).map_or(0,|(n,_)|n);
                    hits.push(json!({"path":relative.replace('\\',"/"),"line":i+1,"column":before.encode_utf16().count()+1,"text":line[offset..].chars().take(220).collect::<String>()}));
                    if hits.len()>=60 {truncated=true;break 'scan;}
                }
            }
        }
        Ok(json!({"hits":hits,"files":files,"truncated":truncated}))
    }).await?
}

#[tokio::test]
async fn search_respects_gitignore_links_utf16_and_limits() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("项目");
    std::fs::create_dir_all(dir.join("src")).unwrap();
    let p = Project {
        id: "p".into(),
        path: dir.canonicalize().unwrap().to_str().unwrap().into(),
        ..Default::default()
    };
    std::fs::write(dir.join(".gitignore"), "*.log\n").unwrap();
    std::fs::write(dir.join("src/a.rs"), "first\n🌿中文 target()\n").unwrap();
    std::fs::write(dir.join("src/b.log"), "target()").unwrap();
    let outside = root.path().join("outside");
    std::fs::write(&outside, "target()").unwrap();
    std::fs::hard_link(outside, dir.join("src/link")).unwrap();
    let r = search(&p, "src", "target()", false).await.unwrap();
    assert_eq!(r["hits"].as_array().unwrap().len(), 1);
    assert_eq!(r["hits"][0]["column"], 6);
    assert!(search(&p, "..", "target", false).await.is_err());
    assert!(search(&p, "", "[", true).await.is_err());
    std::fs::write(dir.join("src/many"), "match\n".repeat(1000)).unwrap();
    let r = search(&p, "", "^mat.*", true).await.unwrap();
    assert_eq!(r["hits"].as_array().unwrap().len(), 60);
    assert_eq!(r["truncated"], true);
}
