fn main() {
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=Info.plist");
    println!("cargo:rerun-if-changed=native/system_output_audio.m");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        compile_system_audio();
        println!("cargo:rerun-if-env-changed=GIOVAN_SOURCE_WINDOW");
        println!("cargo:rerun-if-changed=local-plugin/Window.swift");
        println!("cargo:rustc-check-cfg=cfg(source_window)");
        if std::env::var("PROFILE").as_deref() == Ok("debug")
            && std::env::var("GIOVAN_SOURCE_WINDOW").as_deref() == Ok("1")
        {
            let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
            let status = std::process::Command::new("/usr/bin/xcrun")
                .args(["--sdk", "macosx", "swiftc", "local-plugin/Window.swift", "-o"])
                .arg(out.join("GameWindow")).status().expect("compile GameWindow");
            assert!(status.success(), "could not build isolated GameWindow");
            println!("cargo:rustc-cfg=source_window");
        }
    }
    tauri_build::build()
}

fn compile_system_audio() {
    use std::{env, path::PathBuf, process::Command};
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR"));
    let object = out.join("system_output_audio.o");
    let archive = out.join("libpets_system_audio.a");
    let arch = if env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("aarch64") {
        "arm64"
    } else {
        "x86_64"
    };
    let status = Command::new("xcrun")
        .args([
            "--sdk",
            "macosx",
            "clang",
            "-fobjc-arc",
            "-arch",
            arch,
            "-mmacosx-version-min=10.15",
            "-c",
            "native/system_output_audio.m",
            "-o",
        ])
        .arg(&object)
        .status()
        .expect("run xcrun clang for Core Audio");
    assert!(status.success(), "could not build Core Audio bridge");
    let status = Command::new("xcrun")
        .args(["--sdk", "macosx", "ar", "rcs"])
        .arg(&archive)
        .arg(&object)
        .status()
        .expect("run xcrun ar for Core Audio");
    assert!(status.success(), "could not archive Core Audio bridge");
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=pets_system_audio");
    println!("cargo:rustc-link-lib=framework=CoreAudio");
    println!("cargo:rustc-link-lib=framework=Foundation");
}
