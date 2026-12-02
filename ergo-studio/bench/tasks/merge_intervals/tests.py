_check("basic", lambda: merge_intervals([[1, 3], [2, 6], [8, 10], [15, 18]]) == [[1, 6], [8, 10], [15, 18]])
_check("touching", lambda: merge_intervals([[1, 3], [3, 5]]) == [[1, 5]])
_check("unsorted", lambda: merge_intervals([[8, 10], [1, 4], [2, 3], [9, 12]]) == [[1, 4], [8, 12]])
_check("empty", lambda: merge_intervals([]) == [])
_check("contained", lambda: merge_intervals([[1, 10], [2, 3], [4, 5]]) == [[1, 10]])
def _t_nomut():
    src = [[5, 6], [1, 3], [2, 4]]
    merge_intervals(src)
    return src == [[5, 6], [1, 3], [2, 4]]
_check("input_not_mutated", _t_nomut)
