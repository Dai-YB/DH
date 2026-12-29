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
    tauri_build::build()
}
