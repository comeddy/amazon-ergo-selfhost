_close = lambda a, b: abs(a - b) < 1e-9
_check("precedence", lambda: _close(evaluate("1 + 2 * 3"), 7))
_check("parentheses", lambda: _close(evaluate("(1 + 2) * 3"), 9))
_check("unary_minus", lambda: _close(evaluate("-3 + 5"), 2))
_check("nested", lambda: _close(evaluate("2 * (3 + (4 - 1)) / 3"), 4))
_check("left_associative", lambda: _close(evaluate("100 / 10 / 5"), 2) and _close(evaluate("10 - 4 - 3"), 3))
_check("double_negative", lambda: _close(evaluate("7 - -2"), 9) and _close(evaluate("-(2 + 3) * -2"), 10))
_check("decimals", lambda: _close(evaluate("1.5 * 4"), 6) and _close(evaluate("0.1 + 0.2"), 0.30000000000000004))
def _raises(exc, s):
    try:
        evaluate(s)
    except exc:
        return True
    except Exception:
        return False
    return False
_check("malformed_raises_value_error", lambda: all(_raises(ValueError, s) for s in ["2 +", "(1", "", "1 2", "2 * * 3", "1 + a", ")"]))
_check("zero_division", lambda: _raises(ZeroDivisionError, "1 / (2 - 2)"))
_check("deep_nesting", lambda: _close(evaluate("(" * 200 + "1" + ")" * 200), 1))
_check("no_eval_used", lambda: callable(globals().get("evaluate")) and "eval(" not in _SRC.replace("evaluate(", "") and "exec(" not in _SRC and "import ast" not in _SRC)
