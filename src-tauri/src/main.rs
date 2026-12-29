#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    telemetry_downloader::run();
}
