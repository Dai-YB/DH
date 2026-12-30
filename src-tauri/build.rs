fn main() {
    // Mobile needs the cdylib target. On Windows it has no C API; MinGW's
    // automatic export of Rust dependencies can exceed the PE export limit.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("gnu")
    {
        let linker = std::env::var_os("RUSTC_LINKER").unwrap_or_default();
        let driver = std::path::Path::new(&linker)
            .file_stem()
            .and_then(|s| s.to_str());
        let prefix = match driver {
            Some("rust-lld" | "ld.lld" | "ld") => "",
            _ => "-Wl,",
        };
        println!("cargo:rustc-cdylib-link-arg={prefix}--exclude-all-symbols");
    }
    println!("cargo:rustc-check-cfg=cfg(dh_phone)");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        for input in [
            "src/phone",
            "../scripts/anywhere",
            "../scripts/phone-client.mjs",
            "../package-lock.json",
            "../node_modules/node-win-x64/bin/node.exe",
        ] {
            println!("cargo:rerun-if-changed={input}");
        }
        if std::path::Path::new("../node_modules/node-win-x64/bin/node.exe").exists() {
            let out =
                std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("cloud.mjs");
            assert!(std::process::Command::new("node")
                .arg("../scripts/phone-client.mjs")
                .arg(out)
                .status()
                .expect("node")
                .success());
            println!("cargo:rustc-cfg=dh_phone");
        } else {
            assert!(
                std::env::var_os("CARGO_FEATURE_CUSTOM_PROTOCOL").is_none(),
                "Run npm ci before packaging"
            );
            println!("cargo:warning=Run npm ci for the mobile companion");
        }
    }
    tauri_build::build()
}
