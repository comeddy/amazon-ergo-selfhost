Implement `shortest_paths(graph: dict[str, dict[str, float]], source: str) -> dict[str, float]`.

`graph[u][v]` is the non-negative weight of the directed edge u -> v. Return the shortest distance from `source` to every node reachable from it, including `source` itself with distance 0. Unreachable nodes must not appear in the result. A node may appear only as an edge target, without its own key in `graph`. Raise `KeyError` if `source` is neither a key of `graph` nor an edge target.
