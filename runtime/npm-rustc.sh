#!/bin/sh
# Cargo hashes the build host and absolute paths into crate metadata.
# Give the locked Wasm dependencies stable identities across producers.
set -eu
case " $* " in
  *" --target wasm32-unknown-unknown "*)
    for arg do
      shift
      case "$arg" in
        metadata=*) arg="metadata=$CARGO_PKG_NAME-$CARGO_PKG_VERSION" ;;
      esac
      set -- "$@" "$arg"
    done
    set -- "$@" "--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo"
    ;;
esac
exec "$@"
