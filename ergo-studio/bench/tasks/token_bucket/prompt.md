Implement a class `TokenBucket` with `__init__(self, capacity: int, refill_per_sec: float)` and `allow(self, now: float) -> bool`.

The bucket starts full. Each call to `allow(now)` first adds `refill_per_sec * elapsed` tokens, where `elapsed` is the time since the previous call (fractional tokens accumulate, and the total never exceeds `capacity`). Then, if at least one whole token is available, it consumes one and returns True; otherwise it returns False and consumes nothing. `now` is a non-decreasing timestamp in seconds supplied by the caller. Do not read the system clock.
