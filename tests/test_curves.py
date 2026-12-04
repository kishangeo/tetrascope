"""O'Hara (1968) boundary curves (data/ohara_1968_curves.csv): geometric
checks of the digitised vertices after calibration."""
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "tools"))

import figure_check  # noqa: E402
from build_definitions import ohara_curves  # noqa: E402

DATA = ohara_curves(figure_check)
CURVES = {c["id"]: c for c in DATA["curves"]}
TOL = 0.25   # wt%: 3 px reading uncertainty at ~24 px per wt%, plus tick RMS


def test_all_in_olivine_projection():
    assert len(CURVES) == 23
    for c in CURVES.values():
        assert c["projection"] == "cmas_ol_CS_MS_A"
        for v in c["vertices"]:
            assert abs(sum(v) - 100) < 0.01
            assert min(v) > -TOL, (c["id"], v)


def test_fig9_end_points_on_edges():
    # basis order CS, MS, A
    assert abs(CURVES["9:ABC"]["vertices"][-1][2]) < TOL     # C on CS-MS
    assert abs(CURVES["9:DEF"]["vertices"][0][2]) < TOL      # D on CS-MS
    assert abs(CURVES["9:DEF"]["vertices"][-1][0]) < TOL     # F on MS-A


def test_invariant_points_shared():
    def same(a, b):
        return max(abs(x - y) for x, y in zip(a, b)) < 1e-9
    b1 = CURVES["4A:atm_cpx_plag"]["vertices"][-1]
    for cid in ("4A:atm_plag_opx", "4A:atm_cpx_opx"):
        assert same(CURVES[cid]["vertices"][0], b1)
    b10 = CURVES["4A:kb10_cpx_plag"]["vertices"][-1]
    for cid in ("4A:kb10_sp_opx", "4A:kb10_cpx_opx"):
        assert same(CURVES[cid]["vertices"][0], b10)
    b15 = CURVES["4B:kb15_cpx_sp"]["vertices"][-1]
    for cid in ("4B:kb15_sp_opx", "4B:kb15_cpx_opx"):
        assert same(CURVES[cid]["vertices"][0], b15)
    b20 = CURVES["4C:kb20_cpx_sp"]["vertices"][-1]
    for cid in ("4C:kb20_sp_opx", "4C:kb20_cpx_opx"):
        assert same(CURVES[cid]["vertices"][0], b20)
    j = CURVES["4C:kb20_cpx_gt"]["vertices"][-1]
    assert same(CURVES["4C:kb20_cpx_sp"]["vertices"][0], j)
    assert same(CURVES["4C:kb20_sp_gt"]["vertices"][0], j)
    b30 = CURVES["4C:kb30_cpx_gt"]["vertices"][-1]
    for cid in ("4C:kb30_gt_opx", "4C:kb30_cpx_opx"):
        assert same(CURVES[cid]["vertices"][0], b30)
    e = CURVES["9:DEF"]["vertices"][2]
    assert same(CURVES["9:GHE"]["vertices"][2], e)
    assert same(CURVES["9:BHE"]["vertices"][2], e)
    assert same(CURVES["9:BHE"]["vertices"][0], CURVES["9:ABC"]["vertices"][1])


def test_tie_triangles_closed():
    for cid in ("9:GHE", "9:BHE"):
        v = CURVES[cid]["vertices"]
        assert v[0] == v[-1]


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
