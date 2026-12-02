def sort_semver(versions):
    def key(v):
        core = v.split("+", 1)[0]
        main, _, pre = core.partition("-")
        nums = tuple(int(x) for x in main.split("."))
        if not pre:
            return (nums, 1, ())
        ids = tuple((0, int(p), "") if p.isdigit() else (1, 0, p) for p in pre.split("."))
        return (nums, 0, ids)

    return sorted(versions, key=key)
