_v = ["1.0.0", "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-beta", "1.0.0-rc.1", "2.0.0", "1.0.0-alpha.beta", "1.0.0-beta.2", "1.0.0-beta.11"]
_check("spec_example_order", lambda: sort_semver(_v) == ["1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0", "2.0.0"])
_check("numeric_core", lambda: sort_semver(["1.10.0", "1.2.0", "1.9.9", "10.0.0", "2.0.0"]) == ["1.2.0", "1.9.9", "1.10.0", "2.0.0", "10.0.0"])
_check("build_ignored_and_stable", lambda: sort_semver(["1.0.0+b2", "1.0.0+b1", "0.9.0"]) == ["0.9.0", "1.0.0+b2", "1.0.0+b1"])
_check("numeric_below_alphanumeric", lambda: sort_semver(["1.0.0-a", "1.0.0-99"]) == ["1.0.0-99", "1.0.0-a"])
_check("prerelease_with_build", lambda: sort_semver(["1.0.0-rc.1+build.5", "1.0.0-rc.1", "1.0.0-rc.0"]) == ["1.0.0-rc.0", "1.0.0-rc.1+build.5", "1.0.0-rc.1"])
_check("hyphen_inside_prerelease", lambda: sort_semver(["1.0.0-x-y.2", "1.0.0-x-y.10", "1.0.0"]) == ["1.0.0-x-y.2", "1.0.0-x-y.10", "1.0.0"])
_check("empty", lambda: sort_semver([]) == [])
def _t_nomut():
    src = ["2.0.0", "1.0.0"]
    sort_semver(src)
    return src == ["2.0.0", "1.0.0"]
_check("input_not_mutated", _t_nomut)
