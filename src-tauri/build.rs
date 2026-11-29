fn main() {
    // The executable's icon is embedded by this script. Cargo does not notice a
    // changed icon file on its own, which leaves the old icon in the binary.
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}
