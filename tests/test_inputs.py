"""Regression tests for input validation, norm edge cases and numerics."""
import math
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from ohara.api import Composition, InputError, project, project_spec  # noqa
from ohara.components import cipw_norm, parse_oxides                  # noqa
from ohara.geometry import (ProjectionError, side_of_plane,            # noqa
                            solve_projection)
from ohara.spaces import cmas_vector                                  # noqa

BASALT = dict(SiO2=48.5, TiO2=2.2, Al2O3=13.0, Fe2O3=1.4, FeO=9.8, MnO=0.17,
              MgO=11.5, CaO=10.5, Na2O=2.1, K2O=0.4, P2O5=0.2)


def _raises(fn, *a, **k):
    try:
        fn(*a, **k)
    except (InputError, ProjectionError):
        return True
    return False


# ------------------------------------------------------------ validation --
def test_negative_oxide_rejected():
    assert _raises(Composition, dict(BASALT, MgO=-1))


def test_nan_and_infinite_rejected():
    for bad in (float("nan"), float("inf"), "abc", "1e999"):
        assert _raises(Composition, dict(BASALT, CaO=bad)), bad


def test_boolean_rejected():
    assert _raises(Composition, dict(BASALT, CaO=True))


def test_fe_ratio_must_be_between_0_and_1():
    for r in (-0.1, 1.1, float("nan"), "0.2"):
        assert _raises(Composition, BASALT, fe_ratio=r), r
    Composition(BASALT, fe_ratio=0.0)
    Composition(BASALT, fe_ratio=1.0)


def test_total_iron_beside_feo_or_fe2o3_alone():
    """The missing one is the difference; the same total under another name is
    not used; more than the total, or both at odds with it, is refused."""
    assert _raises(Composition, dict(BASALT, FeOT=10.0))
    rest = {k: v for k, v in BASALT.items() if k not in ("FeO", "Fe2O3")}
    f = 2 * 71.844 / 159.687
    want = Composition(dict(rest, FeO=8.0, Fe2O3=3.0)).cmas_vec
    for given in (dict(FeO=8.0), dict(Fe2O3=3.0)):
        c = Composition(dict(rest, FeOT=8.0 + 3.0 * f, **given))
        assert np.allclose(c.cmas_vec, want, rtol=1e-4), given
        assert any("is the difference between the total iron and" in n for n in c.assumptions)
    want = Composition(dict(rest, FeOT=10.0)).cmas_vec
    for given in (dict(FeO=10.0), dict(FeO=9.9), dict(Fe2O3=11.11), dict(Fe2O3=10.7)):
        c = Composition(dict(rest, FeOT=10.0, **given))
        assert np.allclose(c.cmas_vec, want), given
        assert any("once more" in n for n in c.assumptions)
    assert _raises(Composition, dict(rest, FeOT=10.0, FeO=10.5))
    assert _raises(Composition, dict(rest, FeOT=10.0, Fe2O3=12.0))


def test_iron_given_twice_must_agree():
    split = Composition(BASALT)                       # FeO 9.8 + Fe2O3 1.4 = 11.06 as FeO
    both = Composition(dict(BASALT, FeOT=11.1))
    assert np.allclose(split.cmas_vec, both.cmas_vec)
    assert any("agrees" in n for n in both.assumptions)
    assert _raises(Composition, dict(BASALT, FeOT=11.4))
    iron = {k: v for k, v in BASALT.items() if k not in ("FeO", "Fe2O3")}
    one, two = Composition(dict(iron, FeOT=10.0)), Composition(dict(iron, FeOT=10.0, Fe2O3T=11.1))
    assert np.allclose(one.cmas_vec, two.cmas_vec)
    assert _raises(Composition, dict(iron, FeOT=10.0, Fe2O3T=10.0))


def test_gain_on_ignition_is_zero():
    a = Composition(dict(BASALT, LOI=-0.3))
    assert np.allclose(a.cmas_vec, Composition(BASALT).cmas_vec)
    assert any("gain on ignition" in n for n in a.assumptions)
    assert _raises(Composition, dict(BASALT, H2O=-0.3))


def test_zero_total_iron_is_not_given():
    # an empty FeOT box typed as 0 next to FeO and Fe2O3 is not total iron (v0.16.1)
    a, b = Composition(dict(BASALT, FeOT=0)), Composition(BASALT)
    assert np.allclose(a.cmas_vec, b.cmas_vec)
    assert _raises(Composition, dict(BASALT, FeOT=0, Fe2O3T=5.0))


def test_empty_analysis_rejected():
    assert _raises(Composition, {})
    assert _raises(Composition, {"H2O": 5.0})


def test_implausible_total_warns_but_runs():
    c = Composition({k: v * 0.5 for k, v in BASALT.items()})
    assert any("anhydrous oxide total" in a for a in c.assumptions)
    ok = Composition(BASALT)
    assert not any("anhydrous oxide total" in a for a in ok.assumptions)


def test_blank_values_are_ignored():
    c = Composition(dict(BASALT, Cr2O3="", NiO=None))
    assert c.oxides["Cr2O3"] == 0


# --------------------------------------------------------------- the norm --
def test_phosphate_rich_input_never_gives_negative_minerals():
    """Reviewer's case: apatite used to exhaust CaO and make anorthite -15.7%."""
    ox, _ = parse_oxides(dict(SiO2=40, Al2O3=15, CaO=5, P2O5=10, MgO=10,
                              FeO=10, Na2O=2))
    norm, notes = cipw_norm(ox)
    assert all(v >= 0 for k, v in norm.items() if k != "_moles"), norm
    assert any("P2O5 exceeds" in n for n in notes)


def test_peralkaline_input_is_flagged_not_negative():
    ox, _ = parse_oxides(dict(SiO2=70, Al2O3=8, Na2O=8, K2O=5, FeO=5, CaO=1,
                              MgO=0.5))
    norm, notes = cipw_norm(ox)
    assert all(v >= 0 for k, v in norm.items() if k != "_moles")
    assert any("peralkaline" in n for n in notes)


def test_norm_conserves_mass():
    ox, _ = parse_oxides(BASALT)
    norm, _ = cipw_norm(ox)
    total = sum(v for k, v in norm.items() if k != "_moles")
    # apatite carries 1/3 CaF2 per P2O5 by convention, so allow for it
    assert abs(total - sum(BASALT.values())) < 0.05


def test_silica_deficient_cascade_frees_the_right_silica():
    """Nepheline-normative input: after the cascade, oxide SiO2 must equal the
    silica bound in the normative minerals (formula-unit bookkeeping)."""
    ox, _ = parse_oxides(dict(SiO2=40, Al2O3=12, Fe2O3=4, FeO=8, MgO=13,
                              CaO=13, Na2O=4, K2O=1.2, TiO2=2.5, P2O5=0.6))
    norm, _ = cipw_norm(ox)
    m = norm["_moles"]
    si_bound = (6 * m["or"] + 6 * m["ab"] + 2 * m["an"] + 2 * m["ne"]
                + 4 * m["lc"] + 2 * m["ks"] + m["wo"] + m["cs"]
                + 2 * m["di"] + m["hy"] + m["ol"] + m["qz"])
    assert abs(si_bound - 40 / 60.0843) < 1e-9


# ------------------------------------------------------------- numerics ----
def test_projection_is_invariant_to_scale_of_input():
    c1 = Composition(BASALT)
    c2 = Composition({k: v * 1e-4 for k, v in BASALT.items()})
    r1 = project(c1, "cmas_ol_CS_MS_A")["components"]
    r2 = project(c2, "cmas_ol_CS_MS_A")["components"]
    for k in r1:
        assert abs(r1[k] - r2[k]) < 1e-9


def test_side_of_plane_is_scale_free():
    P = [cmas_vector(k) for k in ("CMS2", "M2S", "CAS2")]
    x = cmas_vector("S") * 1e-9
    assert side_of_plane(x, P, cmas_vector("S"))[0] == 1
    assert side_of_plane(x * 1e12, P, cmas_vector("S"))[0] == 1


def test_coplanar_projection_refused():
    # enstatite lies in CS-MS-A
    assert _raises(solve_projection, cmas_vector("CAS2"), [cmas_vector("MS")],
                   [cmas_vector(k) for k in ("CS", "MS", "A")])


def test_composition_near_the_projection_point_warns():
    near = lambda c: any("almost the projection point" in w for w in c["warnings"])
    olivine = Composition(dict(SiO2=37.59, FeO=22.6, MgO=39.0, MnO=0.4, CaO=0.03))
    r = project(olivine, "cmas_ol_CS_MS_A")
    assert near(r) and r["left"] < 0.1
    r = project(Composition(BASALT), "cmas_ol_CS_MS_A")
    assert not near(r) and r["left"] > 0.1


def test_near_coplanar_projection_warns():
    c = Composition(BASALT)
    nearly_ms = cmas_vector("MS") + 1e-5 * cmas_vector("M2S")
    spec = dict(space="cmas", points=["MS"], basis=["CS", "MS", "A"])
    # direct: build a spec whose point is almost in the plane
    from ohara import spaces
    spaces.CMAS_ENDMEMBERS["_nearMS"] = dict(
        f=tuple(nearly_ms / np.array([56.08, 40.31, 101.96, 60.09])),
        name="nearly enstatite")
    try:
        r = project_spec(c, dict(space="cmas", points=["_nearMS"],
                                 basis=["CS", "MS", "A"]))
        assert any("ill-conditioned" in w for w in r["warnings"])
    finally:
        del spaces.CMAS_ENDMEMBERS["_nearMS"]



# ------------------------------------------------- v0.3.2 regressions --
def test_unused_component_values_are_not_read():
    for v in ("n.d.", "<0.01", "x"):
        Composition(dict(BASALT, SrO=v, BaO=v))         # must not raise


def test_not_detected_tokens_read_as_zero():
    for tok in ("-9999", "-999.0", "n.d.", "nd", "b.d.l.", "bdl", "tr.", "nil", "-", "<0.01",
                "< 0.005", "<1e-4", "< 2.5E-3", "n.a.", "NA", "N/A", "NaN",
                "b.d.", "<LOD", "< d.l.", "--", "\u2013"):
        ox, notes = parse_oxides(dict(BASALT, MnO=tok))
        assert ox["MnO"] == 0.0, tok
        assert any("not detected" in n for n in notes), tok
    for bad in ("abc", "n", "<", "1.2.3", "----"):
        assert _raises(Composition, dict(BASALT, MnO=bad)), bad


def test_same_oxide_twice_is_an_error():
    assert _raises(Composition, dict(BASALT, sio2=48.5))
    assert _raises(Composition, dict(BASALT, **{"Al2O3 ": 13.0}))
    # water and CO2 columns are summed, not rejected
    ox, _ = parse_oxides(dict(BASALT, LOI=1.0, **{"H2O+": 0.5, "H2O-": 0.2}))
    assert abs(ox["H2O"] - 1.7) < 1e-12


def test_no_false_silica_deficiency_notes():
    # nepheline-normative but orthoclase-free: no "orthoclase converted" note
    c = Composition(dict(SiO2=42, Al2O3=14, FeO=10, MgO=12, CaO=12, Na2O=4))
    assert c.norm.get("nepheline", 0) > 0
    assert not any("orthoclase converted" in a for a in c.assumptions)


def test_peralkaline_acmite_and_sodium_metasilicate():
    ox = dict(SiO2=70, Al2O3=8, Fe2O3=3, FeO=3, MgO=0.2, CaO=0.5, Na2O=7,
              K2O=4.5)
    norm, notes = cipw_norm(parse_oxides(ox)[0])
    m = norm["_moles"]
    assert norm["acmite"] > 0 and norm["sodium_metasilicate"] > 0
    # acmite took Fe2O3 before magnetite, and every Na is accounted for
    na = ox["Na2O"] / 61.9789
    assert abs(m["ab"] + m["ac"] + m["ns"] - na) < 1e-9
    # mass balance: the norm sums to the anhydrous total
    tot = sum(v for k, v in norm.items() if k != "_moles")
    assert abs(tot - sum(ox.values())) < 1e-6, tot


def test_quartz_without_hypersthene_is_classified():
    c = Composition(dict(SiO2=75, Al2O3=13, CaO=0.3, Na2O=4, K2O=5,
                         Fe2O3=1.5))
    assert c.yt_group.startswith("1. tholeiite, oversaturated"), c.yt_group


def test_composition_at_projection_point_is_refused():
    fo = {"MgO": 2 * 40.3044, "SiO2": 60.0843}            # exact Mg2SiO4
    assert _raises(project, Composition(fo), "cmas_ol_CS_MS_A")


def test_femg_vertex_weights_move_iron_rich_basalt_towards_olivine():
    mg = project(Composition(BASALT), "basalt_ab_Di_Ol_Qz")["components"]
    fe = project(Composition(BASALT, vertex_weights="femg"),
                 "basalt_ab_Di_Ol_Qz")["components"]
    assert fe["Ol"] > mg["Ol"]
    # a pure-Mg rock is unaffected by the choice
    mgrock = dict(SiO2=50, Al2O3=15, MgO=15, CaO=12, Na2O=2)
    a = project(Composition(mgrock), "basalt_ab_Di_Ol_Qz")["components"]
    b = project(Composition(mgrock, vertex_weights="femg"),
                "basalt_ab_Di_Ol_Qz")["components"]
    assert all(abs(a[k] - b[k]) < 1e-9 for k in a)
    assert _raises(Composition, BASALT, vertex_weights="x")


if __name__ == "__main__":
    fails = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print("PASS %s" % name)
            except AssertionError as exc:
                fails += 1
                print("FAIL %s: %s" % (name, exc))
    print("\n%s" % ("all checks passed" if not fails else "%d FAILED" % fails))
    sys.exit(1 if fails else 0)


# ------------------------------------------------- v0.9.4 regressions --
def test_zero_column_condition_number_is_infinite():
    from ohara.geometry import condition_number
    assert condition_number([[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 0]]) == float("inf")
