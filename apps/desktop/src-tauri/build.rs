use std::env;
use std::path::PathBuf;

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos")
        && env::var("PROFILE").as_deref() != Ok("release")
    {
        // The Sparkle plugin links Sparkle.framework via `@rpath`. Bundled apps
        // find it in Contents/Frameworks, but Cargo's test binaries live under
        // target/<profile>/deps and need the staged framework directory on
        // their rpath. Keep this absolute fallback limited to non-release
        // builds so shipped binaries do not embed a build-machine path.
        let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("manifest dir"));
        println!("cargo:rustc-link-arg=-Wl,-rpath,{}", manifest_dir.display());
    }

    tauri_build::build();
}
