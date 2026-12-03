"""Lightweight source scanning used by the forensics worker.

Pure-Python helpers with no third-party dependencies:

* ``strip_comments_and_strings`` blanks comments and string/char literal
  contents (keeping line numbers and columns) so hazard patterns never fire
  on text inside comments or strings.
* ``max_loop_nesting`` measures real loop nesting for C-like languages
  (C++, Java, JavaScript, Rust) with a small statement parser, so brace-less
  bodies (``for (..) for (..) x;``) count as nested while sequential loops
  do not. Function-like macros that expand to loops (``rep(i, n)``) are
  recognised.
* ``recursion_kind`` finds functions that call themselves inside their own
  body, distinguishing linear from branching recursion.
* ``int_overflow_constant`` / ``divides_by_literal_zero`` are precise
  replacements for the old line regexes.
"""

from __future__ import annotations

import io
import re
import tokenize
from typing import Iterable, Optional

C_LIKE = {"cpp", "java", "js", "rs"}

_INT_MAX = 2**31 - 1


# --------------------------------------------------------------------------
# Comment / string stripping
# --------------------------------------------------------------------------
def _blank(chars: list[str], start: int, end: int) -> None:
    for k in range(max(0, start), min(len(chars), end)):
        if chars[k] != "\n":
            chars[k] = " "


def _strip_c_like(code: str, language: str) -> str:
    chars = list(code)
    n = len(code)
    i = 0
    while i < n:
        c = code[i]
        nxt = code[i + 1] if i + 1 < n else ""
        if c == "/" and nxt == "/":
            j = code.find("\n", i)
            j = n if j == -1 else j
            _blank(chars, i, j)
            i = j
            continue
        if c == "/" and nxt == "*":
            j = code.find("*/", i + 2)
            j = n if j == -1 else j + 2
            _blank(chars, i, j)
            i = j
            continue
        if c == "'":
            prev = code[i - 1] if i > 0 else ""
            if language == "cpp" and prev.isalnum():
                i += 1  # C++14 digit separator: 1'000'000
                continue
            if language == "rs":
                # 'x' / '\n' are char literals; 'a (no closing quote) is a lifetime.
                is_char = nxt == "\\" or (i + 2 < n and code[i + 2] == "'")
                if not is_char:
                    i += 1
                    continue
        if c in "\"'`":
            quote = c
            j = i + 1
            while j < n:
                if code[j] == "\\":
                    j += 2
                    continue
                if code[j] == quote:
                    break
                if code[j] == "\n" and quote != "`":
                    break  # unterminated literal: stop at end of line
                j += 1
            _blank(chars, i + 1, j)  # keep the quotes so tokens stay separated
            i = j + 1
            continue
        i += 1
    return "".join(chars)


def _strip_python(code: str) -> str:
    lines = code.splitlines(keepends=True)
    rows = [list(line) for line in lines]
    fstring_middle = getattr(tokenize, "FSTRING_MIDDLE", None)
    blank_types = {tokenize.COMMENT, tokenize.STRING}
    if fstring_middle is not None:
        blank_types.add(fstring_middle)

    def blank_span(start: tuple[int, int], end: tuple[int, int]) -> None:
        (sr, sc), (er, ec) = start, end
        for r in range(sr, er + 1):
            if not 1 <= r <= len(rows):
                continue
            row = rows[r - 1]
            c0 = sc if r == sr else 0
            c1 = ec if r == er else len(row)
            for c in range(c0, min(c1, len(row))):
                if row[c] != "\n":
                    row[c] = " "

    try:
        for tok in tokenize.generate_tokens(io.StringIO(code).readline):
            if tok.type in blank_types:
                blank_span(tok.start, tok.end)
    except (tokenize.TokenError, IndentationError, SyntaxError):
        # Unparseable code: fall back to dropping '#' comments only.
        return re.sub(r"#[^\n]*", lambda m: " " * len(m.group(0)), code)
    return "".join("".join(row) for row in rows)


def strip_comments_and_strings(code: str, language: str) -> str:
    """Return ``code`` with comments and literal contents replaced by spaces."""
    try:
        if language == "py":
            return _strip_python(code)
        return _strip_c_like(code, language)
    except Exception:
        return code


# --------------------------------------------------------------------------
# Loop nesting for C-like languages
# --------------------------------------------------------------------------
_TOKEN_RE = re.compile(r"[A-Za-z_]\w*|\d[\w.]*|\S")
_LOOP_MACRO_RE = re.compile(r"^\s*#\s*define\s+([A-Za-z_]\w*)\s*\([^)]*\)\s*([A-Za-z_]\w*)")


def _drop_preprocessor(stripped: str) -> tuple[str, set[str]]:
    """Remove preprocessor lines (keeping line count) and collect loop macros."""
    out = []
    macros: dict[str, str] = {}
    continuing = False
    for line in stripped.split("\n"):
        if continuing or line.lstrip().startswith("#"):
            m = _LOOP_MACRO_RE.match(line)
            if m:
                macros[m.group(1)] = m.group(2)
            continuing = line.rstrip().endswith("\\")
            out.append("")
        else:
            out.append(line)
    loop_macros: set[str] = set()
    changed = True
    while changed:  # resolve macros defined in terms of other loop macros
        changed = False
        for name, first in macros.items():
            if name not in loop_macros and (first in ("for", "while") or first in loop_macros):
                loop_macros.add(name)
                changed = True
    return "\n".join(out), loop_macros


class _LoopNesting:
    def __init__(self, toks: list[str], language: str, loop_macros: Iterable[str]):
        self.t = toks
        self.n = len(toks)
        self.rust = language == "rs"
        self.js = language == "js"
        self.loop_macros = set(loop_macros)
        self.max = 0  # deepest loop nesting
        self.max_nest = 0  # deepest block nesting

    # -- helpers ---------------------------------------------------------
    def tok(self, i: int) -> str:
        return self.t[i] if 0 <= i < self.n else ""

    def skip_parens(self, i: int) -> int:
        if self.tok(i) != "(":
            return i
        depth = 0
        while i < self.n:
            if self.t[i] == "(":
                depth += 1
            elif self.t[i] == ")":
                depth -= 1
                if depth == 0:
                    return i + 1
            i += 1
        return i

    def is_loop(self, i: int) -> bool:
        t = self.t[i]
        if self.rust:
            if t == "loop":
                return self.tok(i + 1) == "{"
            if t == "while":
                return True
            if t == "for":
                # `impl Trait for Type` (preceded by a type) and `for<'a>`
                # trait bounds are not loops.
                prev = self.tok(i - 1)
                return self.tok(i + 1) != "<" and prev != ">" and not re.fullmatch(r"\w+", prev)
            return False
        if t in ("for", "while") or t in self.loop_macros:
            nxt = self.tok(i + 1)
            return nxt == "(" or (self.js and t == "for" and nxt == "await")
        return False

    # -- grammar ---------------------------------------------------------
    # `depth` counts enclosing loops (for Big-O); `nest` counts enclosing
    # blocks, where a brace-less control-statement body counts as one level,
    # so `for (..) for (..) x;` nests as deeply as its braced equivalent.
    def block(self, i: int, depth: int, nest: int) -> int:
        i += 1  # '{'
        inner = nest + 1
        self.max_nest = max(self.max_nest, inner)
        while i < self.n and self.t[i] != "}":
            i = self.statement(i, depth, inner)
        return i + 1

    def statement(self, i: int, depth: int, nest: int) -> int:
        t = self.t[i]
        if t == "{":
            return self.block(i, depth, nest)
        if t == ";":
            return i + 1
        if self.is_loop(i):
            return self.loop(i, depth, nest)
        if not self.rust and t == "do":
            i = self._body(i + 1, depth + 1, nest)
            if self.tok(i) == "while":
                i = self.skip_parens(i + 1)
                if self.tok(i) == ";":
                    i += 1
            return i
        if not self.rust and t == "if":
            i += 1
            if self.tok(i) == "constexpr":
                i += 1
            i = self.skip_parens(i)
            i = self._body(i, depth, nest)
            if self.tok(i) == "else":
                if self.tok(i + 1) == "if":  # `else if` chains stay at the same level
                    return self.statement(i + 1, depth, nest)
                i = self._body(i + 1, depth, nest)
            return i
        return self.generic(i, depth, nest)

    def _body(self, i: int, depth: int, nest: int) -> int:
        """Body of a control statement: a block adds its own level, a lone statement one."""
        self.max = max(self.max, depth)
        if i >= self.n:
            return i
        if self.t[i] == "{":
            return self.block(i, depth, nest)
        self.max_nest = max(self.max_nest, nest + 1)
        return self.statement(i, depth, nest + 1)

    def generic(self, i: int, depth: int, nest: int) -> int:
        start = i
        paren = 0
        while i < self.n:
            t = self.t[i]
            if t == "}":
                return i if i > start else i + 1
            if t == "{":
                i = self.block(i, depth, nest)
                continue
            if self.is_loop(i) or (t == "do" and not self.rust):
                i = self.statement(i, depth, nest)
                continue
            if t in "([":
                paren += 1
            elif t in ")]":
                paren = max(0, paren - 1)
            elif t == ";" and paren == 0:
                return i + 1
            i += 1
        return i

    def loop(self, i: int, depth: int, nest: int) -> int:
        inner = depth + 1
        self.max = max(self.max, inner)
        if self.rust:
            i += 1
            paren = 0
            while i < self.n:
                t = self.t[i]
                if t in "([":
                    paren += 1
                elif t in ")]":
                    paren -= 1
                elif t == "{":
                    if paren <= 0:
                        return self.block(i, inner, nest)
                    i = self.block(i, depth, nest)  # closure inside the loop header
                    continue
                elif t in (";", "}") and paren <= 0:
                    return i
                i += 1
            return i
        i += 1
        if self.tok(i) == "await":
            i += 1
        i = self.skip_parens(i)
        return self._body(i, inner, nest)

    def run(self) -> tuple[int, int]:
        i = 0
        while i < self.n:
            i = self.statement(i, 0, 0)
        return self.max, self.max_nest


def nesting_metrics(stripped: str, language: str) -> Optional[tuple[int, int]]:
    """(deepest loop nesting, deepest block nesting) for C-like ``stripped`` code.

    None for other languages or pathologically deep code (the caller then
    falls back to plain brace counting).
    """
    if language not in C_LIKE:
        return None
    try:
        code, loop_macros = _drop_preprocessor(stripped) if language == "cpp" else (stripped, set())
        return _LoopNesting(_TOKEN_RE.findall(code), language, loop_macros).run()
    except RecursionError:
        return None


def max_loop_nesting(stripped: str, language: str) -> Optional[int]:
    """Deepest loop nesting in C-like ``stripped`` code, or None if unknown."""
    metrics = nesting_metrics(stripped, language)
    return metrics[0] if metrics else None


# --------------------------------------------------------------------------
# Recursion
# --------------------------------------------------------------------------
_MEMO_RE = re.compile(r"\b(memo\w*|dp|cache|lru_cache|functools\.cache|HashMap|unordered_map|Map)\b|@cache\b")


def recursion_kind(stripped: str, functions: list[dict]) -> Optional[str]:
    """'branching', 'memoized', 'linear' or None, from per-function self-calls.

    A function is recursive when its own name is called inside its body
    (beyond the definition itself). Two or more self-calls mean branching
    recursion (e.g. naive Fibonacci); with a memo table it is 'memoized'.
    """
    lines = stripped.split("\n")
    kind: Optional[str] = None
    for fn in functions:
        short = re.split(r"::|\.", str(fn.get("name", "")))[-1]
        if not short or short == "main" or not re.fullmatch(r"[A-Za-z_]\w*", short):
            continue
        start = max(1, int(fn.get("start_line", 1)))
        end = max(start, int(fn.get("end_line", start)))
        body = "\n".join(lines[start - 1 : end])
        self_calls = len(re.findall(rf"\b{re.escape(short)}\s*\(", body)) - 1  # minus the definition
        if self_calls >= 2:
            if _MEMO_RE.search(body):
                kind = "memoized" if kind in (None, "linear") else kind
            else:
                return "branching"
        elif self_calls == 1 and kind is None:
            kind = "linear"
    return kind


# --------------------------------------------------------------------------
# Line-level hazards (run on stripped lines)
# --------------------------------------------------------------------------
_INT_DECL_RE = re.compile(
    r"\b((?:(?:unsigned|signed|long|short|const|static|constexpr)\s+)*)int\s+[A-Za-z_]\w*\s*=\s*"
    r"(LLONG_MAX|LONG_LONG_MAX|ULLONG_MAX|INT64_MAX|\d+(?:\.\d+)?[eE]\+?\d+|\d+)"
)


def int_overflow_constant(line: str) -> bool:
    """True if a plain 32-bit ``int`` is initialised with a value above INT_MAX."""
    for m in _INT_DECL_RE.finditer(line):
        qualifiers, literal = m.group(1), m.group(2)
        if "long" in qualifiers or "short" in qualifiers:
            continue
        if literal.isalpha() or "_" in literal:
            return True
        try:
            value = float(literal) if any(ch in literal for ch in ".eE") else int(literal)
        except ValueError:
            continue
        limit = 2**32 - 1 if "unsigned" in qualifiers else _INT_MAX
        if value > limit:
            return True
    return False


# Runs on stripped code, so `//` can only be Python floor division here.
_DIV_ZERO_RE = re.compile(r"(//|/|%)=?\s*0(?![\w.])")


def divides_by_literal_zero(line: str) -> Optional[str]:
    """'division', 'modulo' or 'division and modulo' for literal-zero divisors."""
    ops = {"modulo" if op == "%" else "division" for op in _DIV_ZERO_RE.findall(line)}
    if not ops:
        return None
    return " and ".join(sorted(ops))
