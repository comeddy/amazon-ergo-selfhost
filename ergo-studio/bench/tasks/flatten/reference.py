def flatten(obj, sep="."):
    out = {}

    def walk(o, parts):
        if isinstance(o, dict) and o:
            for k, v in o.items():
                walk(v, parts + [str(k)])
        elif isinstance(o, list) and o:
            for i, v in enumerate(o):
                walk(v, parts + [str(i)])
        else:
            out[sep.join(parts)] = o

    walk(obj, [])
    return out


def unflatten(flat, sep="."):
    if list(flat) == [""]:
        return flat[""]
    root = {}
    for key, value in flat.items():
        parts = key.split(sep)
        node = root
        for p in parts[:-1]:
            node = node.setdefault(p, {})
        node[parts[-1]] = value

    def fix(o, built):
        if built and isinstance(o, dict):
            keys = list(o)
            children = {k: fix(v, isinstance(v, dict) and bool(v)) for k, v in o.items()}
            if all(k.isdigit() for k in keys) and sorted(int(k) for k in keys) == list(range(len(keys))):
                return [children[str(i)] for i in range(len(keys))]
            return children
        return o

    return fix(root, True)
