"""End-to-end tests for POST /execute.

They need the real toolchains and, for the isolation tests, bubblewrap on a
host that allows user namespaces. Anything unavailable is skipped, not failed.
"""

import pytest
from fastapi.testclient import TestClient

from main import app

client = TestClient(app)
STATUS = client.get("/health").json()["sandbox"]

needs_isolation = pytest.mark.skipif(not STATUS["isolated"], reason=f"sandbox not isolated: {STATUS['reason']}")


def run(language: str, code: str, stdin: str = "") -> dict:
    resp = client.post("/execute", json={"code": code, "language": language, "stdin": stdin})
    assert resp.status_code == 200, resp.text
    return resp.json()


PROGRAMS = {
    "cpp": "#include <iostream>\nint main(){long long n; std::cin>>n; std::cout<<n*2<<'\\n';}",
    "py": "print(int(input()) * 2)",
    "js": "const fs=require('fs'); console.log(Number(fs.readFileSync(0,'utf8'))*2);",
    "java": "public class Main{public static void main(String[] a){System.out.println(new java.util.Scanner(System.in).nextLong()*2);}}",
    "rs": "fn main(){let mut s=String::new();std::io::stdin().read_line(&mut s).unwrap();println!(\"{}\", s.trim().parse::<i64>().unwrap()*2);}",
}


@needs_isolation
@pytest.mark.parametrize("language", sorted(PROGRAMS))
def test_each_language_runs(language):
    if not STATUS["toolchains"][language]:
        pytest.skip(f"{language} toolchain not installed")
    result = run(language, PROGRAMS[language], "21\n")
    assert result["status"] == "success", result
    assert result["stdout"].strip() == "42"


@needs_isolation
def test_environment_is_empty():
    result = run("py", "import os; print(os.environ.get('CB_TEST_SECRET'), os.environ.get('GROQ_API_KEY'))")
    assert result["stdout"].strip() == "None None"


@needs_isolation
def test_host_filesystem_hidden():
    result = run("py", "import os; print(os.path.exists('/etc/passwd'), os.path.exists('/home'), os.path.exists('/root'))")
    assert result["stdout"].strip() == "False False False"


@needs_isolation
def test_compiler_cannot_include_host_files():
    result = run("cpp", '#include "/etc/passwd"\nint main(){}')
    assert result["status"] == "compile_error"


@needs_isolation
def test_no_network():
    code = "import socket\ntry:\n    socket.create_connection(('1.1.1.1', 53), 2); print('connected')\nexcept OSError:\n    print('blocked')"
    assert run("py", code)["stdout"].strip() == "blocked"


@needs_isolation
def test_infinite_loop_is_tle():
    result = run("py", "while True: pass")
    assert result["status"] == "tle"


@needs_isolation
def test_output_limit():
    result = run("py", "while True: print('x' * 1000)")
    assert result["status"] == "ole"


@needs_isolation
def test_memory_limit():
    result = run("py", "a = []\nwhile True: a.append(bytearray(10**7))")
    assert result["status"] == "runtime_error"
    assert "MemoryError" in result["stderr"] or "out of memory" in result["stderr"]


@needs_isolation
def test_compile_error_reported():
    result = run("cpp", "int main(){ return undefined_name; }")
    assert result["status"] == "compile_error"
    assert "undefined_name" in result["stderr"]


def test_unsupported_language():
    resp = client.post("/execute", json={"code": "x", "language": "cobol"})
    assert resp.status_code == 400


def test_empty_code_rejected():
    resp = client.post("/execute", json={"code": "   ", "language": "py"})
    assert resp.status_code == 400


@needs_isolation
@pytest.mark.parametrize("std, expected", [("c++17", "201703"), ("c++20", "202002")])
def test_cpp_standard_is_applied(std, expected):
    if not STATUS["toolchains"]["cpp"]:
        pytest.skip("g++ not installed")
    resp = client.post(
        "/execute",
        json={"code": '#include <cstdio>\nint main(){ printf("%ld", __cplusplus); }', "language": "cpp", "cpp_std": std},
    )
    assert resp.json()["stdout"] == expected


def test_invalid_cpp_standard_rejected():
    resp = client.post("/execute", json={"code": "int main(){}", "language": "cpp", "cpp_std": "c++99 -fplugin=x"})
    assert resp.status_code == 422


def test_health_reports_versions():
    assert set(STATUS["versions"]) == {"cpp", "py", "js", "rs", "java"}
