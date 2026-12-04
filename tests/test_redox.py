"""Fe3+/total Fe from fO2 (Kress & Carmichael 1991): reference values,
monotonic in fO2, Python and browser engines identical, CLI option."""
import json
import math
import os
import shutil
import subprocess
import sys

import pytest

from ohara.components import InputError, fe_ratio_from_fo2, log_fo2_qfm

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MORB = {"SiO2": 50.5, "TiO2": 1.5, "Al2O3": 15.0, "FeO*": 10.0, "MnO": 0.18,
        "MgO": 7.8, "CaO": 11.3, "Na2O": 2.7, "K2O": 0.15, "P2O5": 0.15}
CASES = [(MORB, 1200, 0, 1), (MORB, 1200, -1, 1), (MORB, 1150, 2, 5000),
         ({"SiO2": 47, "Al2O3": 16, "FeO": 8, "Fe2O3": 3, "MgO": 6, "CaO": 9,
           "Na2O": 4, "K2O": 2}, 1100, 1.5, 1)]


def test_qfm_buffer():
    # Frost (1991): log fO2(QFM) at 1200 C, 1 bar
    assert abs(log_fo2_qfm(1473.15) - (-8.3008)) < 1e-3


def test_morb_value_and_monotonic():
    r0, lf = fe_ratio_from_fo2(MORB, 1200, 0)
    assert abs(r0 - 0.1553) < 5e-4 and abs(lf + 8.3008) < 1e-3
    rs = [fe_ratio_from_fo2(MORB, 1200, d)[0] for d in (-2, -1, 0, 1, 2)]
    assert all(a < b for a, b in zip(rs, rs[1:]))


def test_bad_input():
    with pytest.raises(InputError):
        fe_ratio_from_fo2(MORB, 300, 0)
    with pytest.raises(InputError):
        fe_ratio_from_fo2({"SiO2": 50, "MgO": 10}, 1200, 0)


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_js_matches_python():
    js = ("const O=require(process.argv[1]);const c=JSON.parse(process.argv[2]);"
          "console.log(JSON.stringify(c.map(x=>{const r=O.feRatioFromFo2(...x);"
          "return [r.ratio,r.logFo2];})));")
    out = json.loads(subprocess.check_output(
        ["node", "-e", js, os.path.join(ROOT, "app", "ohara.js"),
         json.dumps(CASES)]).decode())
    for case, (r, lf) in zip(CASES, out):
        pr, plf = fe_ratio_from_fo2(*case)
        assert math.isclose(r, pr, rel_tol=1e-12) and math.isclose(lf, plf, rel_tol=1e-12)


def test_cli_option():
    args = [sys.executable, "-m", "ohara.cli", "--oxides",
            "SiO2=50.5,Al2O3=15,FeOT=10,MgO=7.8,CaO=11.3,Na2O=2.7",
            "--dqfm", "0", "--temperature", "1200", "--json"]
    p = subprocess.run(args, cwd=ROOT, capture_output=True, text=True)
    assert p.returncode == 0, p.stderr
    assert "Kress & Carmichael" in json.loads(p.stdout)["assumptions"][0]
    p = subprocess.run(args[:5] + ["--dqfm", "0"], cwd=ROOT,
                       capture_output=True, text=True)
    assert p.returncode == 2 and "go together" in p.stderr
