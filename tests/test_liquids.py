"""Experimental CMAS liquids (data/cmas_liquids.csv): transcription checks
against the published norms and the published component recalculation."""
import csv
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))

from build_definitions import _liq_oxides  # noqa: E402
from ohara.api import Composition  # noqa: E402

ROWS = list(csv.DictReader(open(os.path.join(ROOT, "data", "cmas_liquids.csv"),
                                encoding="utf-8")))

# Presnall et al. (1979) Table 2, CIPW norms printed under each glass
PRESNALL_1979_NORMS = {
    "1 atm": dict(quartz=12.33, anorthite=42.65, diopside=27.47, hypersthene=17.55),
    "0.7 GPa": dict(quartz=0.72, anorthite=51.72, diopside=20.59, hypersthene=26.98),
    "0.93 GPa": dict(anorthite=56.05, diopside=16.57, hypersthene=26.11, olivine=1.27),
    "1.1 GPa": dict(anorthite=53.81, diopside=17.84, hypersthene=22.62, olivine=5.74),
    "1.4 GPa": dict(anorthite=50.34, diopside=19.51, hypersthene=20.04, olivine=10.11),
    "2.0 GPa": dict(anorthite=47.66, diopside=17.28, hypersthene=18.02, olivine=17.05)}


def test_rows_complete():
    assert len(ROWS) == 33
    for r in ROWS:
        ox = _liq_oxides(r)
        assert 98.0 <= sum(ox.values()) <= 100.6, (r["series"], r["label"])
        assert r["source"] in ("presnall1978", "presnall1979", "liu2000",
                               "milholland1998")


def test_presnall_1979_norms_reproduced():
    for r in ROWS:
        if r["series"] != "solidus" or r["label"] not in PRESNALL_1979_NORMS:
            continue
        ox = _liq_oxides(r)
        t = sum(ox.values())
        norm = Composition({k: v * 100 / t for k, v in ox.items()}).norm_wt()
        for k, v in PRESNALL_1979_NORMS[r["label"]].items():
            assert abs(norm.get(k, 0.0) - v) < 0.1, (r["label"], k, norm.get(k), v)


def test_component_recalculation_matches_milholland_table7():
    # Table 7 prints both oxides and An-Di-Fo-Qz for each invariant point
    for comps, oxides in (((52.8, 9.5, 13.1, 24.6), (58.3, 19.3, 9.3, 13.1)),
                          ((46.4, 16.0, 33.4, 4.2), (47.4, 17.0, 22.1, 13.5))):
        r = dict(zip(("An", "Di", "Fo", "Q"), map(str, comps)), basis="component")
        ox = _liq_oxides(r)
        for k, v in zip(("SiO2", "Al2O3", "MgO", "CaO"), oxides):
            assert abs(ox[k] - v) < 0.1, (k, ox[k], v)


def test_solidus_melts_change_from_quartz_to_olivine_normative():
    # Presnall et al. (1979): quartz-normative below ~0.9 GPa, olivine above
    groups = {r["label"]: Composition(_liq_oxides(r)).yt_group[0]
              for r in ROWS if r["series"] == "solidus"}
    assert groups["1 atm"] == groups["0.7 GPa"] == "1"
    assert all(groups[p] == "3" for p in ("0.93 GPa", "1.1 GPa", "1.4 GPa",
                                          "2.0 GPa", "3.0 GPa"))
