The function below should return the index of the FIRST occurrence of `target` in the ascending sorted list `nums`, or -1 if it is absent, in O(log n) time. It has bugs: wrong results on some inputs, an infinite loop on others, and a crash on an empty list. Return a corrected `find_first` with the same signature.

```python
def find_first(nums, target):
    lo, hi = 0, len(nums)
    while lo < hi:
        mid = (lo + hi) // 2
        if nums[mid] < target:
            lo = mid
        else:
            hi = mid - 1
    return lo if nums[lo] == target else -1
```
