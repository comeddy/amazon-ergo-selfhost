def free_slots(busy, day_start, day_end, min_minutes):
    out = []
    cur = day_start
    for s, e in sorted(busy):
        if e <= cur:
            continue
        if s >= day_end:
            break
        if s - cur >= min_minutes:
            out.append((cur, s))
        cur = max(cur, e)
    if day_end - cur >= min_minutes:
        out.append((cur, day_end))
    return out
