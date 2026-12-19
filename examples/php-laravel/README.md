# Check stock in a Laravel service

Two shops sell the same red wine. Ask how many bottles remain, record a sale
in the app, then ask again. The scripted model needs no credentials. Each
answer must use one fresh SQLite query for the customer's shop.

From the repository root, use Composer, 64-bit PHP 8.2–8.5 with FFI and
PDO SQLite, Laravel's required PHP extensions, and the Rust toolchain.

```sh
cargo build --manifest-path runtime/Cargo.toml --locked --release --no-default-features --target-dir runtime/target/native --lib
cd examples/php-laravel
composer install
composer test
```

The example loads the local SDK through a Composer path repository.
If you built the shared library elsewhere, set `AGENT_INSIDE_LIBRARY`
to its absolute path. The test enables FFI for this CLI invocation.

Expect `12 bottles` and then `11 bottles`. The other shop has 99 bottles.
The test fails if the query uses a different shop or if the second answer
reuses the old count. A third turn prints `Access revoked before lookup`.
It simulates permission loss during review. The agent must stop before
any SQLite query or further model request. Only the SKU appears in the
tool input schema.

In an existing Laravel app, resolve the shop from the authenticated request
and pass the bound method `$inventory->stock(...)` to the agent. Only
`sku` is a model argument. Keep the shop and the database connection inside
the service. The [example](inventory.php) creates its own application and
database for the test.
