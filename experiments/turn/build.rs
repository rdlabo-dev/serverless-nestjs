// Borrow the shipped wording while the two implementations coexist.
fn main() {
    println!("cargo:rerun-if-changed=prompts.mjs");
    println!("cargo:rerun-if-changed=../../packages/core/dist");
    let output = std::process::Command::new("node")
        .arg("prompts.mjs")
        .output()
        .expect("Node is required to bundle the prompts");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    std::fs::write(out.join("prompts.json"), output.stdout).unwrap();
}
