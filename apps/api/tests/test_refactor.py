"""The offline auto-fixer must only report fixes it applied, and keep code compiling."""

import shutil
import subprocess

import pytest

from local_refactor import deterministic_local_refactor


def test_reports_nothing_when_nothing_changed():
    code = "#include <cstdio>\nsigned main(){ int n; std::cin >> n; }"  # `signed main` was ignored before
    fixed, summary = deterministic_local_refactor(code, "cpp")
    assert "sync_with_stdio" in fixed and "fast I/O" in summary

    untouched = "int main(){ return 0; }"
    fixed, summary = deterministic_local_refactor(untouched, "cpp")
    assert fixed == untouched
    assert summary.startswith("No automatic fixes applied")


def test_skips_comments_and_strings():
    code = 'int main(){ // cout << endl; strcpy(a, b); int x = 1e18;\n const char* s = "<< endl"; return 0; }'
    fixed, summary = deterministic_local_refactor(code, "cpp")
    assert fixed == code
    assert summary.startswith("No automatic fixes applied")


def test_strcpy_only_for_char_arrays():
    code = "#include <cstring>\nint main(){ char buf[8]; char* p = buf; strcpy(buf, \"hi\"); strcpy(p, \"x\"); }"
    fixed, summary = deterministic_local_refactor(code, "cpp")
    assert 'snprintf(buf, sizeof(buf), "%s", "hi")' in fixed
    assert 'strcpy(p, "x")' in fixed  # pointer: sizeof(p) would truncate, left alone
    assert "1 unsafe 'strcpy'" in summary


def test_int_upgrade_only_when_overflowing():
    code = "int main(){ int big = 1e18; const int MOD = 1e9 + 7; long long ok = 1e18; return 0; }"
    fixed, _ = deterministic_local_refactor(code, "cpp")
    assert "long long big = 1e18" in fixed
    assert "const int MOD = 1e9 + 7" in fixed


GPP = shutil.which("g++")


@pytest.mark.skipif(not GPP, reason="g++ not installed")
def test_fixed_cpp_still_compiles(tmp_path):
    code = (
        "#include <cstdio>\n#include <iostream>\n"
        "int main(){ int n; std::cin >> n; char line[32]; gets(line); int big = 1e18;\n"
        "  std::cout << n << std::endl; printf(\"%s %lld\", line, (long long)big); }\n"
    )
    fixed, summary = deterministic_local_refactor(code, "cpp")
    assert "gets" in summary and "endl" in summary and "fast I/O" in summary
    src = tmp_path / "main.cpp"
    src.write_text(fixed)
    result = subprocess.run([GPP, "-std=c++17", "-fsyntax-only", str(src)], capture_output=True, text=True)
    assert result.returncode == 0, result.stderr


def test_python_alias_after_future_import_and_accepts_prompt():
    code = '"""Docstring."""\nfrom __future__ import annotations\nname = input("Name: ")\nprint(name)\n'
    fixed, summary = deterministic_local_refactor(code, "py")
    compile(fixed, "<fixed>", "exec")  # __future__ import must still come first
    assert fixed.index("from __future__") < fixed.index("import sys")
    assert "lambda *_" in fixed
    assert "input()" in summary
