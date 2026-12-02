_check("first_of_duplicates", lambda: find_first([1, 2, 2, 2, 3], 2) == 1)
_check("absent", lambda: find_first([1, 3, 5], 4) == -1 and find_first([1, 3, 5], 0) == -1 and find_first([1, 3, 5], 9) == -1)
_check("empty", lambda: find_first([], 1) == -1)
_check("ends", lambda: find_first([4, 5, 6], 4) == 0 and find_first([4, 5, 6], 6) == 2)
_check("all_same", lambda: find_first([7] * 1000, 7) == 0)
def _t_log():
    class Probe(list):
        hits = 0
        def __getitem__(self, i):
            Probe.hits += 1
            return list.__getitem__(self, i)
    p = Probe(range(0, 2_000_000, 2))
    ok = find_first(p, 1_234_566) == 617_283 and find_first(p, 1_234_567) == -1
    return ok and Probe.hits <= 120
_check("logarithmic_probes", _t_log)
