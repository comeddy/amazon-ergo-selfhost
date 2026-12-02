Implement `free_slots(busy: list[tuple[int, int]], day_start: int, day_end: int, min_minutes: int) -> list[tuple[int, int]]`.

Times are minutes since midnight and every interval is half-open `[start, end)`. Busy intervals may be unsorted, may overlap or touch each other, and may extend outside the working day. Return the free intervals inside `[day_start, day_end)` that are at least `min_minutes` long (`min_minutes >= 1`), in ascending order, as `(start, end)` tuples.
