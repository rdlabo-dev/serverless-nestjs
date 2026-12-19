"""Assemble a private, host-specific archive and test it outside the checkout."""

import ctypes
import json
import platform
import subprocess
import sys
import tarfile
import tempfile
import tomllib
import zipfile
from hashlib import sha256
from pathlib import Path

root = Path(__file__).resolve().parents[2]
runtime = root / "runtime"
out = Path(__file__).resolve().parent / "dist"
modules = (
    "__init__.py",
    "_contracts.py",
    "_http.py",
    "_mcp_tools.py",
    "_schema.py",
    "_thread.py",
    "_tools.py",
    "_utils.py",
    "providers.py",
    "mcp.py",
)


def built_wheel():
    version = tomllib.loads((root / "sdk/python/pyproject.toml").read_text())["project"]["version"]
    (wheel,) = (out / "python").glob(f"agent_inside-{version}-*.whl")
    return wheel


def assemble():
    # Use an allowlist. In particular, never ship local evaluation logs, build
    # caches, the virtual environment, or an unrelated wheel left in dist.
    native = "libturn_probe." + {"darwin": "dylib", "linux": "so"}[sys.platform]
    files = {
        "LICENSE": root / "LICENSE",
        "runtime/src/prompts.json": root / "runtime/src/prompts.json",
        "sdk/typescript/core/src/loop/policy.ts": root / "sdk/typescript/core/src/loop/policy.ts",
        "sdk/typescript/core/src/tools/write-policy.ts": root / "sdk/typescript/core/src/tools/write-policy.ts",
        "README.md": root / "eval/turn/BUNDLE.md",
        "lib/" + native: runtime / "target/native/release" / native,
    }
    for name in [
        "runtime/Cargo.toml",
        "runtime/Cargo.lock",
        "runtime/npm.rs",
        "sdk/python/pyproject.toml",
        "sdk/python/LICENSE",
        "sdk/python/README.md",
        "runtime/include/turn.h",
        "runtime/include/module.modulemap",
        "test/native/main.rs",
        "test/native/main.swift",
        "test/native/Replay.kt",
        "runtime/jni/turn.c",
        "runtime/jni/Native.kt",
        "examples/python/inventory.py",
        "examples/python/recovery.py",
    ]:
        files[name] = root / name
    for module in modules:
        name = "sdk/python/agent_inside/" + module
        files[name] = root / name
    for source in sorted((runtime / "src").glob("*.rs")):
        files["runtime/src/" + source.name] = source
    for name in [
        "package.json",
        "turn_probe.js",
        "turn_probe.d.ts",
        "turn_probe_bg.wasm",
        "turn_probe_bg.wasm.d.ts",
    ]:
        files["wasm/" + name] = out / name
    wheel = built_wheel()
    files[wheel.name] = wheel
    archive = out / f"turn-probe-{sys.platform}-{platform.machine()}.tar.gz"
    with tarfile.open(archive, "w:gz") as bundle:
        for name, path in files.items():
            if path.is_symlink() or not path.is_file():
                raise ValueError(f"Expected a regular file for {name}")
            bundle.add(path, name, recursive=False)
    return archive, {name: sha256(path.read_bytes()).hexdigest() for name, path in files.items()}


def smoke(unpacked):
    env = unpacked / ".venv"
    (wheel,) = unpacked.glob("*.whl")
    with zipfile.ZipFile(wheel) as built:
        for module in modules:
            source = unpacked / "sdk/python/agent_inside" / module
            if built.read("agent_inside/" + module) != source.read_bytes():
                raise ValueError(f"Wheel contains a stale Python binding: {module}")
    subprocess.run([sys.executable, "-m", "venv", str(env)], check=True)
    python = env / "bin/python"
    subprocess.run([python, "-I", "-m", "pip", "install", "--no-index", str(wheel)], check=True)
    subprocess.run([python, "-I", "examples/python/inventory.py"], cwd=unpacked, check=True)
    (library,) = (unpacked / "lib").glob("libturn_probe.*")
    abi = ctypes.CDLL(str(library))
    abi.turn_open.argtypes = [ctypes.c_uint32, ctypes.c_char_p, ctypes.c_size_t]
    abi.turn_open.restype = ctypes.c_void_p
    abi.turn_step.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t]
    abi.turn_step.restype = ctypes.c_char_p
    abi.turn_close.argtypes = [ctypes.c_void_p]
    abi.turn_close.restype = None
    handle = abi.turn_open(1, b"[]", 2)
    if not handle:
        raise ValueError("Native turn did not open")
    try:
        receipt = b'{"value":null}'
        if "generate" not in json.loads(abi.turn_step(handle, receipt, len(receipt))):
            raise ValueError("Missing native generation")
    finally:
        abi.turn_close(handle)


def verify(archive, expected):
    with tempfile.TemporaryDirectory() as directory:
        unpacked = Path(directory)
        with tarfile.open(archive) as bundle:
            bundle.extractall(directory, filter="data")
        actual = {
            p.relative_to(unpacked).as_posix(): sha256(p.read_bytes()).hexdigest()
            for p in unpacked.rglob("*")
            if p.is_file()
        }
        if actual != expected:
            raise ValueError("Unexpected archive contents")
        smoke(unpacked)
        subprocess.run(
            ["cargo", "check", "--offline", "--locked", "--no-default-features", "--lib"],
            cwd=unpacked / "runtime",
            check=True,
        )
        subprocess.run(
            [
                "node",
                "--input-type=module",
                "-e",
                """
            import { readFileSync } from 'node:fs';
            import { initSync, Turn } from './wasm/turn_probe.js';
            initSync({ module: readFileSync('wasm/turn_probe_bg.wasm') });
            const turn = new Turn(1, '[]');
            try {
              if (!JSON.parse(turn.step('{"value":null}')).generate) throw Error('Missing generation');
            } finally {
              turn.free();
            }
        """,
            ],
            cwd=unpacked,
            check=True,
        )
    archive.with_suffix(".sha256.json").write_text(json.dumps(expected, indent=2) + "\n")
    print(f"Verified {len(expected)} files in {archive.name}")


if __name__ == "__main__":
    verify(*assemble())
