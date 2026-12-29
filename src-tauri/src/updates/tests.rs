use super::*;
use ring::signature::{Ed25519KeyPair, KeyPair};
use zip::{write::SimpleFileOptions, ZipWriter};

#[test]
fn signed_release_requires_both_assets_and_a_new_stable_version() {
    let pair = Ed25519KeyPair::from_seed_unchecked(&[42; 32]).unwrap();
    let key = pair.public_key().as_ref();
    let repo = "demo/project";
    let hash = B64.encode(digest::digest(&digest::SHA256, b"setup"));
    let payload = json!({"repo":repo,"version":"0.2.0","notes":"更新测试","setup":hash,"portable":B64.encode([2;32])}).to_string();
    let marker = format!(
        "<!-- dh-update-v1:{}:{} -->",
        B64.encode(&payload),
        B64.encode(pair.sign(payload.as_bytes()))
    );
    let mut info = json!({"published_at":"2026-12-25","draft":false,"prerelease":false,"tag_name":"v0.2.0","body":format!("notes\r\n{marker}\r\n"),"assets":[
      {"id":10,"name":"DH-0.2.0-windows-x64-setup.exe","state":"uploaded","size":5},
      {"id":11,"name":"DH-0.2.0-windows-x64-portable.zip","state":"uploaded","size":5}]});
    let check = |v: &Value| release(v, repo, key, "0.1.0", true);
    let setup = check(&info).unwrap().unwrap();
    assert_eq!(setup.asset, 10);
    assert_eq!(
        release(&info, repo, key, "0.1.0", false)
            .unwrap()
            .unwrap()
            .asset,
        11
    );
    let t = tempfile::tempdir().unwrap();
    let path = t.path().join("package");
    fs::write(&path, b"setup").unwrap();
    setup.verify(&path).unwrap();
    fs::write(&path, b"other").unwrap();
    assert!(setup.verify(&path).is_err());
    assert!(release(&info, repo, key, "0.2.0", false).unwrap().is_none());
    assert!(release(&info, repo, key, "1.0.0", true).unwrap().is_none());
    assert!(release(&info, "other/project", key, "0.1.0", true).is_err());
    assert!(release(&info, repo, &[0; 32], "0.1.0", true).is_err());
    for name in ["draft", "prerelease"] {
        info[name] = json!(true);
        assert!(check(&info).is_err());
        info[name] = json!(false);
    }
    info["assets"][1]["state"] = json!("new");
    assert!(check(&info).is_err());
    info["assets"][1]["state"] = json!("uploaded");
    info["assets"][1]["id"] = json!(10);
    assert!(check(&info).is_err());
    info["assets"][1]["id"] = json!(11);
    let duplicate = info["assets"][0].clone();
    info["assets"].as_array_mut().unwrap().push(duplicate);
    assert!(check(&info).is_err());
    info["assets"].as_array_mut().unwrap().pop();
    info["tag_name"] = json!("v0.3.0");
    assert!(check(&info).is_err());
}

fn candidate(asset: u64) -> Pending {
    Pending {
        version: "0.2.0".into(),
        notes: "notes".into(),
        asset,
        size: 5,
        hash: digest::digest(&digest::SHA256, b"setup").as_ref().to_vec(),
        ready: None,
        rechecked: None,
    }
}

fn staged() -> Option<Pending> {
    let mut old = candidate(10);
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("package"), b"setup").unwrap();
    old.ready = Some(dir);
    Some(old)
}

#[test]
fn withdrawn_or_changed_release_cannot_reuse_an_old_download() {
    let mut state = staged();
    let path = state
        .as_ref()
        .unwrap()
        .ready
        .as_ref()
        .unwrap()
        .path()
        .to_owned();
    assert!(reconcile(&mut state, None, true).is_null());
    assert!(state.is_none() && !path.exists());
    for field in ["asset", "version", "size", "hash", "notes"] {
        let mut new = candidate(10);
        match field {
            "asset" => new.asset += 1,
            "version" => new.version = "0.3.0".to_owned(),
            "size" => new.size += 1,
            "hash" => new.hash[0] ^= 1,
            _ => new.notes.push('!'),
        }
        let mut state = staged();
        assert_eq!(reconcile(&mut state, Some(new), true)["ready"], false);
        assert!(state.unwrap().rechecked.is_none());
    }
}

#[test]
fn install_needs_fresh_confirmation_and_reverifies_local_bytes() {
    let mut state = staged();
    let version = "0.2.0";
    assert_eq!(
        reconcile(&mut state, Some(candidate(10)), false)["ready"],
        true
    );
    let update = state.as_mut().unwrap();
    assert!(verified_stage(update, version).is_err());
    update.rechecked = Some(Instant::now() - Duration::from_secs(31));
    assert!(verified_stage(update, version).is_err());
    reconcile(&mut state, Some(candidate(10)), true);
    let update = state.as_mut().unwrap();
    assert!(verified_stage(update, "0.3.0").is_err());
    assert!(verified_stage(update, version).is_ok());
    let mut state = staged();
    reconcile(&mut state, Some(candidate(10)), true);
    let update = state.as_mut().unwrap();
    let file = update.ready.as_ref().unwrap().path().join("package");
    fs::write(&file, b"other").unwrap();
    assert!(verified_stage(update, version).is_err());
    assert!(!file.exists());
    assert_eq!(status(&state)["ready"], false);
}

#[test]
fn node_publisher_and_rust_client_agree() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let js = r#"
      import {generateKeyPairSync} from 'node:crypto';
      import {releaseNotes} from './scripts/release.mjs';
      const pair = generateKeyPairSync('ed25519');
      const publicKey = Buffer.from(pair.publicKey.export({format:'jwk'}).x,'base64url').toString('base64');
      const key = pair.privateKey.export({type:'pkcs8',format:'der'}).toString('base64');
      const body = releaseNotes({repo:'demo/DH', version:'1.2.3', notes:'本地验证',setup:Buffer.from('MZtest'), portable:Buffer.from('PKtest'), key,publicKey});
      console.log(JSON.stringify({body,publicKey}));
    "#;
    let out = Command::new("node")
        .args(["--input-type=module", "-e", js])
        .current_dir(root)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let fixture: Value = serde_json::from_slice(&out.stdout).unwrap();
    let info = json!({"published_at":"2026-12-25","draft":false,"prerelease":false,"tag_name":"v1.2.3","body":fixture["body"],"assets":[
      {"id":10,"name":"DH-1.2.3-windows-x64-setup.exe","state":"uploaded","size":6},
      {"id":11,"name":"DH-1.2.3-windows-x64-portable.zip","state":"uploaded","size":6}]});
    let key = B64.decode(fixture["publicKey"].as_str().unwrap()).unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("package");
    for (installed, bytes) in [(true, "MZtest"), (false, "PKtest")] {
        let update = release(&info, "demo/DH", &key, "1.0.0", installed)
            .unwrap()
            .unwrap();
        assert_eq!(update.notes, "本地验证");
        fs::write(&path, bytes).unwrap();
        update.verify(&path).unwrap();
    }
}

#[test]
fn portable_preserves_data_rejects_unknown_paths_and_rolls_back() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path();
    let package = root.join("archive.zip");
    let pack = |name: &str| {
        let mut zip = ZipWriter::new(File::create(&package).unwrap());
        for name in [EXE, name] {
            zip.start_file(name, SimpleFileOptions::default()).unwrap();
            zip.write_all(b"new").unwrap();
        }
        zip.finish().unwrap();
    };
    for name in [EXE, LOADER, "user.txt"] {
        fs::write(root.join(name), b"old").unwrap();
    }
    pack("../outside");
    assert!(replace_portable(&package, root, |_| Ok(())).is_err());
    pack(LOADER);
    assert!(replace_portable(&package, root, |_| bail!("launch failed")).is_err());
    for name in [EXE, LOADER] {
        assert_eq!(fs::read(root.join(name)).unwrap(), b"old");
    }
    replace_portable(&package, root, |_| Ok(())).unwrap();
    for name in [EXE, LOADER] {
        assert_eq!(fs::read(root.join(name)).unwrap(), b"new");
    }
    assert_eq!(fs::read(root.join("user.txt")).unwrap(), b"old");
}
