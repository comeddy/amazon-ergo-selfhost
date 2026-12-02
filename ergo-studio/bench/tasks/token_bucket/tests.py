def _t_basic():
    b = TokenBucket(2, 1.0)
    return [b.allow(0), b.allow(0), b.allow(0), b.allow(0.5), b.allow(1.0), b.allow(1.0)] == [True, True, False, False, True, False]
_check("burst_then_refill", _t_basic)
def _t_cap():
    b = TokenBucket(2, 1.0)
    b.allow(0); b.allow(0)
    return [b.allow(100), b.allow(100), b.allow(100)] == [True, True, False]
_check("capped_at_capacity", _t_cap)
def _t_frac():
    b = TokenBucket(1, 0.5)
    return [b.allow(0), b.allow(1), b.allow(2), b.allow(2.5), b.allow(4.0)] == [True, False, True, False, True]
_check("fractional_tokens_accumulate", _t_frac)
def _t_rate():
    b = TokenBucket(3, 10.0)
    return sum(b.allow(t / 100) for t in range(100)) == 12
_check("rate_over_window", _t_rate)
def _t_independent():
    a, b = TokenBucket(1, 1.0), TokenBucket(1, 1.0)
    return a.allow(0) and b.allow(0) and not a.allow(0)
_check("instances_independent", _t_independent)
