Implement `sort_semver(versions: list[str]) -> list[str]` that returns the versions sorted ascending by Semantic Versioning 2.0.0 precedence.

Each version is `MAJOR.MINOR.PATCH` with an optional pre-release part after `-` (dot-separated identifiers) and optional build metadata after `+`, which is ignored for ordering. Pre-release rules: a version with a pre-release is lower than the same version without one; identifiers are compared left to right; numeric identifiers compare numerically and are always lower than alphanumeric identifiers; alphanumeric identifiers compare in ASCII order; if all shared identifiers are equal, the shorter list is lower.

Return the original strings, and keep the input order for versions with equal precedence.
