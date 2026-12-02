Implement two functions.

`flatten(obj, sep: str = ".") -> dict` flattens nested dicts and lists into a single-level dict. Dict keys are joined with `sep`; list items use their index as the key part. Scalars (str, int, float, bool, None) are leaf values. Empty dicts and empty lists are kept as leaf values. If the top-level object is a scalar or an empty container, return `{"": obj}`.

Example: `flatten({"a": {"b": 1, "c": [10, {"d": 2}]}}) == {"a.b": 1, "a.c.0": 10, "a.c.1.d": 2}`

`unflatten(flat: dict, sep: str = ".") -> object` is the inverse, for structures whose dict keys are non-numeric strings that do not contain `sep`. A container whose key parts are exactly the consecutive integers 0..n-1 becomes a list.
