# lib/worldkit

TypeScript bridge for the Rust crate in `crates/worldkit`. Types, the
ten-system manifest, and a validating wasm loader — nothing here is
imported by any page or route, no `.wasm` binary is committed, and
the loader fetches nothing: a caller supplies module bytes.

Full map of the ten kernels, what each does not do, and verification
receipts: `crates/worldkit/AAA10.md`.
