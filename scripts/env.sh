# Optional portable Windows toolchain. Set DH_RUST_ROOT to its directory in Git Bash.
if [[ -z "${DH_RUST_ROOT:-}" ]]; then
  return 0
fi
dh_rust="$(cygpath -u "$DH_RUST_ROOT")"
dh_native="$(cygpath -m "$DH_RUST_ROOT")"
if [[ -f $dh_rust/cargo/bin/cargo.exe ]]; then
  export RUSTUP_HOME="$dh_native/rustup" CARGO_HOME="$dh_native/cargo"
  export PATH="$dh_rust/cargo/bin:$PATH"
fi
if [[ -f $dh_rust/llvm/bin/clang.exe ]]; then
  export PATH="$dh_rust/llvm/bin:$PATH"
  export CC_x86_64_pc_windows_gnu=clang AR_x86_64_pc_windows_gnu=llvm-ar
  export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER=rust-lld
  export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUSTFLAGS='-C link-self-contained=yes'
fi
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-6}"
unset dh_rust dh_native
