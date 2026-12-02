_check("example", lambda: flatten({"a": {"b": 1, "c": [10, {"d": 2}]}}) == {"a.b": 1, "a.c.0": 10, "a.c.1.d": 2})
_check("empty_containers_kept", lambda: flatten({"x": {}, "y": [], "z": None}) == {"x": {}, "y": [], "z": None})
_check("custom_separator", lambda: flatten({"a": {"b": [True, False]}}, sep="/") == {"a/b/0": True, "a/b/1": False})
_check("top_level_scalar", lambda: flatten(5) == {"": 5} and flatten([]) == {"": []})
_check("top_level_list", lambda: flatten([1, [2, 3]]) == {"0": 1, "1.0": 2, "1.1": 3})
_doc = {"users": [{"name": "kim", "tags": ["a", "b"], "meta": {}}, {"name": "lee", "tags": [], "meta": {"age": 30, "ok": True}}],
        "count": 2, "nested": [[1, 2], [3]]}
_check("roundtrip", lambda: unflatten(flatten(_doc)) == _doc)
_check("roundtrip_custom_separator", lambda: unflatten(flatten(_doc, sep="|"), sep="|") == _doc)
_check("roundtrip_scalar", lambda: unflatten(flatten(7)) == 7 and unflatten(flatten([])) == [])
_check("roundtrip_list_of_12", lambda: unflatten(flatten({"v": list(range(12))})) == {"v": list(range(12))})
