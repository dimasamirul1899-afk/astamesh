fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&[
                "get_engine_info",
                "set_engine_mode_command",
                "muse_login_cookies",
                "muse_login_cancel",
                "muse_profile_sync",
                "set_remote_control",
                "remote_input",
                "check_update",
                "install_update",
            ]),
        ),
    )
    .expect("tauri build gagal")
}
