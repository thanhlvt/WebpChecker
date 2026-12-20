pub mod commands;
pub mod state;
pub mod webp;

use state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState::default())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            commands::open_webp,
            commands::open_image,
            commands::get_frame,
            commands::get_thumbnail,
            commands::export_frame,
            commands::replace_frame,
            commands::insert_frames,
            commands::update_frame_pixels,
            commands::update_timeline,
            commands::undo,
            commands::redo,
            commands::save_webp,
            commands::save_png,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    #[test]
    fn libwebp_ffi_links_correctly() {
        unsafe {
            let dec_ver = libwebp_sys::WebPGetDecoderVersion();
            let demux_ver = libwebp_sys::WebPGetDemuxVersion();
            let mux_ver = libwebp_sys::WebPGetMuxVersion();

            assert!(dec_ver > 0, "WebPGetDecoderVersion should be > 0");
            assert!(demux_ver > 0, "WebPGetDemuxVersion should be > 0");
            assert!(mux_ver > 0, "WebPGetMuxVersion should be > 0");
        }
    }

    #[test]
    fn tauri_product_name_is_wix_xml_safe() {
        let conf_str = include_str!("../tauri.conf.json");
        let conf: serde_json::Value =
            serde_json::from_str(conf_str).expect("valid tauri.conf.json");
        let product_name = conf["productName"]
            .as_str()
            .expect("productName must be a string");
        assert!(!product_name.is_empty());
        assert!(
            product_name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'),
            "productName '{product_name}' must be safe for WiX XML & MSI ProgId"
        );
    }
}
