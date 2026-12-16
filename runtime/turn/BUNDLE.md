# Shared Rust turn runtime for local verification

This archive pairs the shared Rust core with verification builds for one
platform. The internal `probe` filenames remain compatible with the existing
harnesses. The archive is private and CI publishes nothing to a registry. Keep the directory layout intact. Rust embeds the
shared prompt catalog at compile time. Use the neighboring SHA-256 manifest
to check files against a trusted build.

* Rust applications can depend on the path `runtime/turn` with
  `default-features = false`. See `native/main.rs` under that directory.
* JavaScript hosts initialize `wasm/turn_probe.js` with the accompanying
  `.wasm` file. Each turn needs its own handle. Release it with `free()`.
* Install the wheel into a matching Python environment with
  `python -m pip install --no-index ./*.whl`. Run
  `python -I runtime/turn/inventory.py` for a local example.
* The library in `lib/` exports the C functions in
  `runtime/turn/native/turn.h`. Match the host OS and architecture.
  Swift and Kotlin/JNI examples use this private ABI on desktop hosts.
  Each handle has one owner. Copy output before stepping again.

The host authenticates users, checks permission before dispatch and before
disclosing a result, and supplies durable storage and idempotency. Never
treat a generation or review as permission to write. The examples use
synthetic data. No provider credentials are required.
