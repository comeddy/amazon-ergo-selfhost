import re

def evaluate(expr):
    toks = re.findall(r"\d+\.\d+|\d+|[-+*/()]|\S", expr)
    pos = 0

    def peek():
        return toks[pos] if pos < len(toks) else None

    def take():
        nonlocal pos
        t = peek()
        pos += 1
        return t

    def atom():
        t = take()
        if t is None:
            raise ValueError("unexpected end of expression")
        if t == "-":
            return -atom()
        if t == "(":
            v = expression()
            if take() != ")":
                raise ValueError("expected ')'")
            return v
        try:
            return float(t)
        except ValueError:
            raise ValueError(f"unexpected token {t!r}") from None

    def term():
        v = atom()
        while peek() in ("*", "/"):
            if take() == "*":
                v *= atom()
            else:
                v /= atom()
        return v

    def expression():
        v = term()
        while peek() in ("+", "-"):
            if take() == "+":
                v += term()
            else:
                v -= term()
        return v

    v = expression()
    if pos != len(toks):
        raise ValueError("unexpected trailing input")
    return v
