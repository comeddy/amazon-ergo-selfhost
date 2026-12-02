import heapq

def shortest_paths(graph, source):
    nodes = set(graph)
    for nbrs in graph.values():
        nodes.update(nbrs)
    if source not in nodes:
        raise KeyError(source)
    dist = {source: 0}
    pq = [(0, source)]
    while pq:
        d, u = heapq.heappop(pq)
        if d > dist[u]:
            continue
        for v, w in graph.get(u, {}).items():
            nd = d + w
            if v not in dist or nd < dist[v]:
                dist[v] = nd
                heapq.heappush(pq, (nd, v))
    return dist
