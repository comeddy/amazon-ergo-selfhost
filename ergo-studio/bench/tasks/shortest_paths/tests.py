_g = {"A": {"B": 7, "C": 9, "F": 14}, "B": {"A": 7, "C": 10, "D": 15}, "C": {"A": 9, "B": 10, "D": 11, "F": 2},
      "D": {"B": 15, "C": 11, "E": 6}, "E": {"D": 6, "F": 9}, "F": {"A": 14, "C": 2, "E": 9}}
_check("classic", lambda: shortest_paths(_g, "A") == {"A": 0, "B": 7, "C": 9, "D": 20, "E": 20, "F": 11})
_check("unreachable_omitted", lambda: shortest_paths({"a": {"b": 1}, "b": {}, "c": {"a": 1}}, "a") == {"a": 0, "b": 1})
_check("target_only_node", lambda: shortest_paths({"a": {"b": 2, "c": 5}, "b": {"c": 1}}, "a") == {"a": 0, "b": 2, "c": 3})
_check("source_is_sink", lambda: shortest_paths({"a": {"z": 1}}, "z") == {"z": 0})
_check("zero_weight", lambda: shortest_paths({"a": {"b": 0}, "b": {"c": 0}, "c": {}}, "a") == {"a": 0, "b": 0, "c": 0})
def _t_keyerr():
    try:
        shortest_paths({"a": {"b": 1}}, "q")
    except KeyError:
        return True
    return False
_check("unknown_source", _t_keyerr)
def _t_big():
    n = 20000
    g = {str(i): {str(i + 1): 1.0, str((i * 7 + 3) % n): 5.0} for i in range(n - 1)}
    d = shortest_paths(g, "0")
    return len(d) == n and d[str(n - 1)] <= n - 1
_check("scales_to_20k_nodes", _t_big)
