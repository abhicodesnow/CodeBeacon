"""Regression tests for the static-analysis heuristics in worker.py / code_scan.py."""

import pytest

import code_scan
import worker


def analyze(code: str, language: str = "cpp") -> dict:
    return worker.extract_code_forensics(code, language)


def messages(result: dict) -> list[str]:
    return [d["message"] for d in result["diagnostics"]]


@pytest.mark.parametrize(
    "language, code, expected",
    [
        ("cpp", "int main(){ int s=0;\n for(int i=0;i<9;i++) { s+=i; }\n for(int j=0;j<9;j++) { s-=j; }\n}", "O(N)"),
        ("cpp", "int main(){ int s=0;\n for(int i=0;i<9;i++)\n  for(int j=0;j<9;j++)\n   s+=i*j;\n}", "O(N^2)"),
        ("cpp", "int main(){ int i=0; do { for(int j=0;j<3;j++) i++; } while(i<10); }", "O(N^2)"),
        ("cpp", "int main(){ int s=0; for(int i=0;i<4;i++) if(i%2) s++; else for(int j=0;j<4;j++) s--; }", "O(N^2)"),
        ("cpp", "#define rep(i,n) for(int i=0;i<(n);i++)\n#define REP(i,n) rep(i,n)\nint main(){ int s=0; rep(i,3) REP(j,3) rep(k,3) s+=i; }", "O(N^3)"),
        ("java", "class Main{ public static void main(String[] a){ int s=0; for(int i=0;i<9;i++) for(int j=0;j<9;j++) s+=i; } }", "O(N^2)"),
        ("js", "const a=[1,2];\nfor (const x of a) {\n  for (const y of a) console.log(x*y);\n}", "O(N^2)"),
        ("rs", "fn main(){ for i in 0..5 { let mut s = vec![i]; while let Some(x) = s.pop() { if x > 0 { s.push(x-1); } } } }", "O(N^2)"),
        ("rs", 'struct P;\nimpl std::fmt::Display for P { fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { write!(f, "{}", 1) } }\nfn main(){ for x in 0..3 { println!("{} {}", x, P); } }', "O(N)"),
        ("py", "n=int(input())\nfor i in range(n):\n    for j in range(n):\n        print(i*j)", "O(N^2)"),
    ],
)
def test_loop_nesting(language, code, expected):
    assert analyze(code, language)["time_complexity"] == expected


def test_helper_called_once_is_not_recursion():
    cpp = analyze("int sq(int x){ return x*x; }\nint main(){ return sq(3); }")
    py = analyze("def sq(x):\n    return x*x\n\nprint(sq(3))", "py")
    assert cpp["time_complexity"] == py["time_complexity"] == "O(1)"


def test_branching_recursion_is_exponential_unless_memoized():
    naive = analyze("int fib(int n){ if(n<2) return n; return fib(n-1)+fib(n-2); }\nint main(){ return fib(30); }")
    memo = analyze(
        "long long dp[100];\nlong long f(int n){ if(n<2) return n; if(dp[n]) return dp[n]; return dp[n]=f(n-1)+f(n-2); }\n"
        "int main(){ return (int)f(80); }"
    )
    assert naive["time_complexity"] == "O(2^N)"
    assert memo["time_complexity"] == "O(N)"


def test_no_hazards_from_comments_or_strings():
    result = analyze('int main(){ int a = 1; // never call gets() or x/0\n const char* s = "strcpy(a, b)"; return a; }')
    assert messages(result) == []


@pytest.mark.parametrize(
    "line, flagged",
    [
        ("int big = 1e18;", True),
        ("const int INF = LLONG_MAX;", True),
        ("int x = 3000000000;", True),
        ("int n = 3; long long x = 1e18;", False),
        ("long long int x = 1e18;", False),
        ("const int MOD = 1e9 + 7;", False),
        ("unsigned int x = 4e9;", False),
    ],
)
def test_int_overflow_constant(line, flagged):
    assert code_scan.int_overflow_constant(line) is flagged


def test_define_int_long_long_suppresses_overflow_warning():
    result = analyze("#include <bits/stdc++.h>\n#define int long long\nsigned main(){ int INF = 1e18; }")
    assert not any("INT_MAX" in m for m in messages(result))


@pytest.mark.parametrize(
    "line, expected",
    [
        ("return a / 0;", "division"),
        ("b = a % 0;", "modulo"),
        ("int b = a % 0; return a / 0;", "division and modulo"),
        ("double x = 3 / 0.5;", None),
        ("int y = a / 0x10;", None),
        ("x = 10 // 0", "division"),
    ],
)
def test_divides_by_literal_zero(line, expected):
    assert code_scan.divides_by_literal_zero(line) == expected


def test_review_flags_quartic_loops():
    code = "int main(){ int s=0; for(int a=0;a<9;a++) for(int b=0;b<9;b++) for(int c=0;c<9;c++) for(int d=0;d<9;d++) s++; }"
    result = analyze(code)
    review = worker.synthesize_local_review(result, "cpp")
    assert result["time_complexity"] == "O(N^4)"
    assert "Algorithmic Bottleneck" in review


def test_pathological_nesting_does_not_crash():
    deep = "int main(){" + "if(1){" * 400 + "}" * 400 + "}"
    assert analyze(deep)["max_nesting_depth"] == 401


def test_string_literals_do_not_change_brace_depth():
    rust = analyze('fn main(){ println!("{{{{{}}}}}", 1); }', "rs")
    assert rust["max_nesting_depth"] == 1


def test_nesting_depth_counts_braceless_bodies_like_braced_ones():
    braceless = analyze("int f(int n){ int s=0;\n for(int i=0;i<n;i++)\n  for(int j=0;j<n;j++)\n   s+=i;\n return s; }")
    braced = analyze("int f(int n){ int s=0; for(int i=0;i<n;i++){ for(int j=0;j<n;j++){ s+=i; } } return s; }")
    python = analyze("def f(n):\n    s = 0\n    for i in range(n):\n        for j in range(n):\n            s += i\n    return s", "py")
    assert braceless["max_nesting_depth"] == braced["max_nesting_depth"] == python["max_nesting_depth"] == 3


def test_else_if_chains_do_not_inflate_nesting():
    chain = "int g(int x){ if(x==1) return 1; else if(x==2) return 2; else if(x==3) return 3; else if(x==4) return 4; else return 5; }"
    assert analyze(chain)["max_nesting_depth"] == 2


def test_review_reports_loop_depth_not_block_depth():
    code = "int f(int n){ int s=0;\n for(int i=0;i<n;i++)\n  for(int j=0;j<n;j++)\n   s+=i;\n return s; }"
    result = analyze(code)
    assert result["max_loop_depth"] == 2 and result["max_nesting_depth"] == 3
    assert "2 nested loops" in worker.synthesize_local_review(result, "cpp")
