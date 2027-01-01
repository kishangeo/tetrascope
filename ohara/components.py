"""Oxide input handling, O'Hara (1968) CMAS reduction, and CIPW norm.

The CMAS reduction follows the caption to Fig.4 of O'Hara (1968, Earth-Sci.
Rev., 4, 69-133):

    C = (CaO - 10/3 P2O5 + 2 Na2O + 2 K2O) x 56.08
    M = (MgO + FeO + MnO + NiO - TiO2)     x 40.31
    A = (Al2O3 + Cr2O3 + Fe2O3 + Na2O + K2O + TiO2) x 101.96
    S = (SiO2 - 2 Na2O - 2 K2O)            x 60.09

all terms being molecular proportions; the multipliers convert back to the
weight of the equivalent simple-system oxide.

Consequences stated by O'Hara (checked in tests/test_validation.py): albite
and orthoclase plot as the equivalent weight of anorthite, jadeite and
aegirine as Ca-Tschermak's molecule, Fe-Ti-Cr oxides as spinel, all olivines
as forsterite, all garnets on the grossular-pyrope join.

Every constant comes from ohara/data/definitions.json, which the browser engine
also uses.
"""
from __future__ import annotations

import math
import re
from functools import lru_cache

from .defs import DEFS

MW = dict(DEFS["molar_mass"])
OXIDES = list(MW)
_EXTRA_MW = dict(DEFS["extra_molar_mass"])
_MULT = DEFS["ohara_multipliers"]
MW_C, MW_M, MW_A, MW_S = _MULT["C"], _MULT["M"], _MULT["A"], _MULT["S"]
ALIASES = dict(DEFS["aliases"])
IGNORED = {c.lower(): c for c in DEFS["ignored_components"]}
TOTAL_MIN = DEFS["validation"]["total_min"]
TOTAL_MAX = DEFS["validation"]["total_max"]
NEAR_ZERO = DEFS["validation"]["negative_as_zero"]
VOLATILES = ("H2O", "CO2")


def _recipe_mw(recipe):
    return sum(n * (MW.get(ox) or _EXTRA_MW[ox]) for ox, n in recipe.items())


NORM_MW = {k: _recipe_mw(v) for k, v in DEFS["norm_recipes"].items()
           if not k.startswith("_")}


class InputError(ValueError):
    """The analysis cannot be used; the message says why."""


# ------------------------------------------------------------------- input --
# the one number syntax accepted for text input, in both engines
_NUMBER_RE = re.compile(r"^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$")
# laboratory tokens for "not detected / below detection / trace", read as 0
_NOT_DETECTED_RE = re.compile(
    r"^(n\.?/?a\.?|n\.? ?[dmr]\.{0,2}|nan|b\.? ?d\.?( ?l)?\.{0,2}|b\.?l\.?d\.?"
    r"|not (detected|determined|analy[sz]ed|measured|reported)|below (the )?(detection|d\.?l\.?)( limit)?"
    r"|[<\u2264]\s*(d\.?l\.?|b\.?d\.?l\.?|lod|loq|lld|mdl)|tr\.?|traces?|nil|none|null|-9999?(\.0*)?|-{1,3}|[\u2012-\u2015\u2212\u2500]"
    r"|[<\u2264]\s*([0-9]+[.,]?[0-9]*|[.,][0-9]+)(e[+-]?[0-9]+)?|([0-9]+[.,]?[0-9]*|[.,][0-9]+)\s*>)\s*[*\u2020\u2021\u00a7]*$", re.I)


def _to_number(key, val):
    if isinstance(val, bool):
        raise InputError("'%s' is not a number" % key)
    if isinstance(val, str):
        if not _NUMBER_RE.match(val.strip()):
            raise InputError("'%s' is not a number (got %r)" % (key, val))
        val = val.strip()
    try:
        v = float(val)
    except (TypeError, ValueError):
        raise InputError("'%s' is not a number (got %r)" % (key, val))
    if not math.isfinite(v):
        raise InputError("'%s' is not a finite number (got %r)" % (key, val))
    if v < 0:
        raise InputError("'%s' is negative (%g); oxide contents cannot be "
                         "negative" % (key, v))
    return v


_WT_UNIT_RE = re.compile(r"(?:[\[(](?:wt\.?%?|mass%|%)[\])]|[_,]?(?:wt\.?%|mass%))$")
_IRON_MARK_RE = re.compile("^(feo|fe2o3)[\u2217\uff0a\u2020\u2021\u00a7#\u1d40]+$")
IRON_AGREES = 0.02      # iron given twice: relative difference taken for rounding
FE2O3_IS_TOTAL = 0.05   # Fe2O3 alone within 5 % of the total iron is that total (in GEOROC 7 of 10 such analyses)
BY_DIFFERENCE = " is the difference between the total iron and "


@lru_cache(4096)
def _normkey(key):
    """Lower case, no spaces, no weight-per-cent unit: 'SiO2 (wt%)' is sio2.
    Iron with the mark of a footnote (FeO#, FeO\u2020) is total iron."""
    return _IRON_MARK_RE.sub(r"\1*", _WT_UNIT_RE.sub(
        "", str(key).strip().lower().replace(" ", "")))


def _is_gain(val):
    """A negative number (a published table may use the minus sign U+2212)."""
    s = str(val).strip().replace("\u2212", "-")
    return bool(_NUMBER_RE.match(s)) and float(s) < 0


@lru_cache(4096)
def suggest(key):
    """Deterministic spelling hint (same rule in ohara.js): compare after
    lower-casing and reading the digit 0 as the letter O."""
    probe = _normkey(key).replace("0", "o")
    if re.match("(feo|fe2o3)[a-d]$", probe):       # the letter of a footnote
        probe = probe[:-1] + "*"
    for alias, canon in sorted(ALIASES.items()):
        if alias.replace("0", "o") == probe:
            return canon
    return None


def unknown_columns(keys):
    """[(column, hint)] for every key that is neither an oxide/alias nor a
    known-but-unused component - the columns parse_oxides would reject."""
    bad = []
    for key in keys:
        nk = _normkey(key)
        k = ALIASES.get(nk, str(key).strip())
        if k in MW or k in ("FeO*", "Fe2O3*") or nk in IGNORED:
            continue
        bad.append((key, suggest(key)))
    return bad


def parse_oxides(raw, fe_ratio=0.15, lenient=False):
    """Validate and normalise an oxide dict to the internal oxide set.

    Rules (identical in app/ohara.js):
      * blank / None values are ignored;
      * every key must be a recognised oxide (or alias). Keys for components
        the model does not use (SrO, BaO, SO3, ...) are accepted, excluded and
        reported. Any other key is an error - a typo such as 'Si02' would
        otherwise silently drop an oxide - unless lenient=True, when it is
        ignored and reported;
      * "n.d.", "bdl", "<LOD", "tr.", "nil", "-", "<0.01"-style entries (not
        detected) and "n.a.", "NA", "NaN" (not analysed) are read as 0 (each
        is reported);
      * the same oxide may appear only once (e.g. not both 'SiO2' and
        'sio2'); water and CO2 columns (H2O+, H2O-, LOI) are summed;
      * values of unused components are not read at all;
      * a negative loss on ignition (a gain, from oxidation of iron) is read
        as 0 and reported; volatiles do not enter the calculations;
      * a value down to -0.05 wt%, as microprobes give near the detection
        limit, is read as 0 and reported;
      * every other value must be a finite, non-negative number;
      * `fe_ratio` (atomic Fe3+/total Fe, used only for total-iron input)
        must be a finite number between 0 and 1;
      * total iron (FeO*, FeOT, Fe2O3T) may be combined with FeO and Fe2O3, or
        given in both forms, only where the two agree within 2 %: the measured
        FeO and Fe2O3 are used, else the first total, and this is reported;
      * an empty analysis is rejected; an anhydrous total outside
        TOTAL_MIN..TOTAL_MAX wt% is accepted with a warning.

    Returns (oxides, notes). Raises InputError.
    """
    if not isinstance(fe_ratio, (int, float)) or isinstance(fe_ratio, bool) \
            or not math.isfinite(fe_ratio) or not 0.0 <= fe_ratio <= 1.0:
        raise InputError("Fe3+/total Fe ratio must be a number between 0 "
                         "and 1 (got %r)" % (fe_ratio,))
    notes = []
    ox = {k: 0.0 for k in OXIDES}
    fe_total = None
    split_iron = False
    seen = {}
    for key, val in raw.items():
        if val is None or (isinstance(val, str) and val.strip() == ""):
            continue
        nk = _normkey(key)
        k = ALIASES.get(nk, str(key).strip())
        if k not in ox and k not in ("FeO*", "Fe2O3*"):
            if nk in IGNORED:
                notes.append("%s is not used by this model and was excluded"
                             % IGNORED[nk])
                continue
            hint = suggest(key)
            if not lenient:
                raise InputError("unrecognised column '%s'%s" % (
                    key, (" - did you mean %s?" % hint) if hint else
                    " - not an oxide this program knows"))
            notes.append("WARNING: ignored unrecognised column '%s'%s" % (
                key, (" (did you mean %s?)" % hint) if hint else ""))
            continue
        if k in seen and k not in VOLATILES and k not in ("FeO*", "Fe2O3*"):
            raise InputError("%s was given twice (columns '%s' and '%s')"
                             % (k, seen[k], key))
        seen[k] = key
        if isinstance(val, str) and _NOT_DETECTED_RE.match(val.strip()):
            notes.append("%s reported as '%s' (not detected or not analysed): taken as 0"
                         % (key, val.strip()))
            v = 0.0
        elif nk == "loi" and _is_gain(val):
            notes.append("%s is negative (a gain on ignition): taken as 0" % key)
            v = 0.0
        elif _is_gain(val) and float(str(val).strip().replace("\u2212", "-")) >= -NEAR_ZERO:
            notes.append("%s is slightly negative (%s), as microprobes give near the "
                         "detection limit: taken as 0" % (key, str(val).strip()))
            v = 0.0
        else:
            v = _to_number(key, val)
        if k in ("FeO*", "Fe2O3*"):
            if v == 0:                   # an empty total-iron box typed as 0 is not total iron
                continue
            v = v if k == "FeO*" else v * (2 * MW["FeO"]) / MW["Fe2O3"]
            if fe_total is not None:
                if abs(v - fe_total) > IRON_AGREES * fe_total:
                    raise InputError("total iron was given twice, with "
                                     "different amounts")
                notes.append("total iron given twice: '%s' agrees and was not "
                             "used" % key)
                continue
            fe_total = v
            continue
        if k in ("FeO", "Fe2O3") and v > 0:
            split_iron = True
        ox[k] += v

    if fe_total is not None and split_iron:
        as_feo = (2 * MW["FeO"]) / MW["Fe2O3"]
        split = ox["FeO"] + ox["Fe2O3"] * as_feo
        only = ("FeO" if not ox["Fe2O3"] > 0
                else None if ox["FeO"] > 0 else "Fe2O3")
        near = FE2O3_IS_TOTAL if only == "Fe2O3" else IRON_AGREES
        if (split - fe_total > near * fe_total
                or not only and fe_total - split > near * fe_total):
            raise InputError("the total iron (FeO*/FeOT/Fe2O3T) does not agree "
                             "with FeO and Fe2O3; leave out one of the two")
        if only and fe_total - split <= near * fe_total:
            ox["FeO"] = ox["Fe2O3"] = 0.0       # the same total once more
            notes.append("'%s' is the total iron once more and was not used"
                         % only)
        else:
            if only == "FeO":
                ox["Fe2O3"] = (fe_total - split) / as_feo
            elif only:
                ox["FeO"] = fe_total - split
            notes.append(("Fe2O3" if only == "FeO" else "FeO") + BY_DIFFERENCE
                         + only if only else
                         "FeO and Fe2O3 used as given; the total iron agrees "
                         "with them and was not used")
            fe_total = None
    if fe_total is not None:
        feo_tot = fe_total
        n_tot = feo_tot / MW["FeO"]
        n_fe3 = n_tot * fe_ratio
        ox["Fe2O3"] += n_fe3 / 2.0 * MW["Fe2O3"]
        ox["FeO"] += (n_tot - n_fe3) * MW["FeO"]
        notes.append("total iron split with atomic Fe3+/total Fe = %.3f; "
                     "affects A (via Fe2O3) and M (via FeO)" % fe_ratio)

    anhydrous = sum(v for k, v in ox.items() if k not in VOLATILES)
    if anhydrous <= 0:
        raise InputError("the analysis contains no non-volatile oxides")
    if not TOTAL_MIN <= anhydrous <= TOTAL_MAX:
        # round half-up after removing float noise, identically in ohara.js
        shown = math.floor(round(anhydrous * 1e6) / 1e4 + 0.5) / 100
        notes.append("WARNING: anhydrous oxide total is %.2f wt%%, outside "
                     "%.0f-%.0f; check the analysis (all calculations are "
                     "ratio-based and will still run)"
                     % (shown, TOTAL_MIN, TOTAL_MAX))
    return ox, notes


def mol_props(ox):
    return {k: ox.get(k, 0.0) / MW[k] for k in OXIDES}


# -------------------------------------------------------------------- CMAS --
def cmas(ox):
    """O'Hara (1968) four-component reduction. Returns (dict C,M,A,S, notes)."""
    n = mol_props(ox)
    notes = []
    C = (n["CaO"] - 10.0 / 3.0 * n["P2O5"] + 2 * n["Na2O"] + 2 * n["K2O"]) * MW_C
    M = (n["MgO"] + n["FeO"] + n["MnO"] + n["NiO"] - n["TiO2"]) * MW_M
    A = (n["Al2O3"] + n["Cr2O3"] + n["Fe2O3"] + n["Na2O"] + n["K2O"]
         + n["TiO2"]) * MW_A
    S = (n["SiO2"] - 2 * n["Na2O"] - 2 * n["K2O"]) * MW_S

    if n["P2O5"] > 0:
        notes.append("apatite removed: CaO reduced by 10/3 x P2O5")
    if n["Na2O"] + n["K2O"] > 0:
        notes.append("albite and orthoclase recast as the equivalent weight of "
                     "anorthite (CAS2); jadeite/aegirine recast as CaTs (CAS)")
    if n["TiO2"] > 0:
        notes.append("TiO2 recast with the spinel component: M reduced and A "
                     "increased by mol TiO2")
    if n["Fe2O3"] + n["Cr2O3"] > 0:
        notes.append("magnetite and chromite recast as spinel (Fe2O3, Cr2O3 -> A)")
    if n["FeO"] + n["MnO"] + n["NiO"] > 0:
        notes.append("FeO, MnO and NiO treated as MgO; all olivines plot as "
                     "forsterite (M2S)")
    for name, v in (("C", C), ("M", M), ("A", A), ("S", S)):
        if v < 0:
            notes.append("WARNING: component %s is negative (%.3f) - the "
                         "composition lies outside the range for which this "
                         "reduction is defined" % (name, v))
    return {"C": C, "M": M, "A": A, "S": S}, notes


def cmas_wt_percent(comp):
    tot = sum(comp.values())
    scale = sum(abs(v) for v in comp.values())
    if scale == 0 or abs(tot) < 1e-12 * scale:
        raise InputError("the CMAS components sum to zero")
    return {k: 100.0 * v / tot for k, v in comp.items()}


# --------------------------------------------------------------- CIPW norm --
def cipw_norm(ox, mol_round=None):
    """Classic weight CIPW norm, anhydrous basis.

    Allocation order (Cross, Iddings, Pirsson & Washington; as used by
    Yoder & Tilley 1962): apatite, chromite, ilmenite, magnetite, hematite,
    orthoclase, albite, anorthite, corundum, diopside, wollastonite,
    hypersthene, quartz (peralkaline Na2O in excess of Al2O3 forms acmite
    with Fe2O3, then sodium metasilicate); a silica deficiency is then removed in the order
    Hy->Ol, Ab->Ne, Or->Lc, Lc->Ks, Wo->Cs, Di->Cs+Ol. (Putting Lc->Ks before
    the larnite steps is the order that reproduces Yoder & Tilley's printed
    norm for their olivine nephelinite, analysis 24.)

    Amounts are carried as formula units of the recipes in
    ohara/data/definitions.json (e.g. one albite unit = Na2O.Al2O3.6SiO2), so the
    silica released by each conversion is: Hy->Ol 1 per Ol, Ab->Ne 4, Or->Lc
    2, Wo->Cs 1 per Cs, Di->Cs+Ol 2 per Cs, Lc->Ks 2.

    By default molecular proportions are not rounded. Hand-calculated norms
    of the period (including Yoder & Tilley's Table 2) rounded them to 3
    decimals; pass mol_round=3 to reproduce such a norm exactly.

    Returns (norm dict in wt%, notes); norm['_moles'] holds the formula-unit
    amounts used by the tetrahedron recast.
    """
    notes = []
    n = dict(mol_props(ox))
    if mol_round is not None:
        n = {k: round(v, mol_round) for k, v in n.items()}

    # apatite - 10/3 CaO per P2O5 (traditional CIPW, F balancing as CaF2)
    ap = n["P2O5"]
    ca_need = 10.0 / 3.0 * ap
    if ca_need > n["CaO"]:
        ap = n["CaO"] * 3.0 / 10.0
        notes.append("WARNING: P2O5 exceeds what the CaO can take up as "
                     "apatite; %.4f mol P2O5 left unallocated (outside the "
                     "scope of the CIPW norm)" % (n["P2O5"] - ap))
        ca_need = n["CaO"]
    n["CaO"] = max(n["CaO"] - ca_need, 0.0)
    if ap:
        notes.append("apatite taken from P2O5, CaO reduced by 10/3 P2O5")

    cm = min(n["Cr2O3"], n["FeO"])
    n["Cr2O3"] -= cm
    n["FeO"] -= cm
    if n["Cr2O3"] > 1e-12:
        notes.append("Cr2O3 in excess of FeO left unallocated")

    il = min(n["TiO2"], n["FeO"])
    n["TiO2"] -= il
    n["FeO"] -= il
    ru = n["TiO2"]
    if ru > 1e-12:
        notes.append("TiO2 in excess of FeO (%.4f mol) left as rutile and "
                     "excluded from the silicate norm" % ru)

    # feldspar alkalis first, so that a peralkaline excess of Na2O can take
    # Fe2O3 as acmite before magnetite is formed (classic CIPW order)
    or_ = min(n["K2O"], n["Al2O3"])
    if n["K2O"] - or_ > 1e-12:
        notes.append("WARNING: K2O exceeds Al2O3 (peralkaline); excess K2O not "
                     "allocated - outside the scope of this norm")
    al = n["Al2O3"] - or_
    ab = min(n["Na2O"], al)
    al -= ab
    na_x = n["Na2O"] - ab
    ac = ns = 0.0
    if na_x > 1e-12:
        ac = min(na_x, n["Fe2O3"])
        n["Fe2O3"] -= ac
        ns = na_x - ac
        if ac:
            notes.append("peralkaline: Na2O in excess of Al2O3 allocated as "
                         "acmite (NaFeSi2O6) with Fe2O3")
        if ns > 1e-12:
            notes.append("peralkaline: Na2O left after acmite allocated as "
                         "sodium metasilicate (Na2SiO3)")

    mt = min(n["Fe2O3"], n["FeO"])
    n["Fe2O3"] -= mt
    n["FeO"] -= mt
    hm = n["Fe2O3"]

    mg = n["MgO"]
    fe = n["FeO"] + n["MnO"] + n["NiO"]
    if n["MnO"] + n["NiO"] > 0:
        notes.append("MnO and NiO pooled with FeO")
    pool = mg + fe
    xmg = mg / pool if pool > 0 else 1.0

    an = min(al, n["CaO"])
    al -= an
    ca = n["CaO"] - an
    co = al

    di = min(ca, pool)
    ca -= di
    wo = ca
    hy = pool - di

    si = (n["SiO2"] - 6 * or_ - 6 * ab - 4 * ac - ns - 2 * an - 2 * di
          - wo - hy)
    ne = lc = ks = cs = ol = 0.0
    if si < 0:
        d = -si
        x = min(d, hy / 2.0)
        ol += x; hy -= 2 * x; d -= x
        if d > 1e-12:
            x = min(d / 4.0, ab)
            ne += x; ab -= x; d -= 4 * x
            if x:
                notes.append("silica deficiency: albite converted to nepheline")
        if d > 1e-12:
            x = min(d / 2.0, or_)
            lc += x; or_ -= x; d -= 2 * x
            if x:
                notes.append("silica deficiency: orthoclase converted to "
                             "leucite")
        if d > 1e-12:
            x = min(d / 2.0, lc)
            ks += x; lc -= x; d -= 2 * x
            if x:
                notes.append("silica deficiency: leucite converted to "
                             "kalsilite (Ks)")
        if d > 1e-12:
            x = min(d, wo / 2.0)
            cs += x; wo -= 2 * x; d -= x
            if x:
                notes.append("silica deficiency: wollastonite converted to "
                             "larnite (Cs)")
        if d > 1e-12:
            x = min(d / 2.0, di / 2.0)
            cs += x; ol += x; di -= 2 * x; d -= 2 * x
            if x:
                notes.append("silica deficiency: diopside converted to larnite "
                             "(Cs) + olivine")
        if d > 1e-9:
            notes.append("WARNING: a silica deficiency of %.4f mol remains "
                         "after every CIPW conversion - outside the scope of "
                         "the norm" % d)
        si = 0.0
    qz = si
    if wo > 1e-12:
        notes.append("CaO in excess of the mafic oxides carried as "
                     "wollastonite")

    W = NORM_MW
    norm = {
        "apatite": ap * W["apatite"], "chromite": cm * W["chromite"],
        "ilmenite": il * W["ilmenite"], "magnetite": mt * W["magnetite"],
        "hematite": hm * W["hematite"], "rutile": ru * W["rutile"],
        "quartz": qz * W["quartz"], "orthoclase": or_ * W["orthoclase"],
        "albite": ab * W["albite"], "acmite": ac * W["acmite"],
        "sodium_metasilicate": ns * W["sodium_metasilicate"],
        "anorthite": an * W["anorthite"],
        "nepheline": ne * W["nepheline"], "leucite": lc * W["leucite"],
        "kalsilite": ks * W["kalsilite"], "corundum": co * W["corundum"],
        "wollastonite": wo * W["wollastonite"], "larnite": cs * W["larnite"],
        "diopside": di * (xmg * W["di_mg"] + (1 - xmg) * W["di_fe"]),
        "hypersthene": hy * (xmg * W["enstatite"] + (1 - xmg) * W["ferrosilite"]),
        "olivine": ol * (xmg * W["forsterite"] + (1 - xmg) * W["fayalite"]),
    }
    out = {k: v for k, v in norm.items() if v > 1e-9}
    for k, v in out.items():                      # invariant, never negative
        assert v >= 0, (k, v)
    out["_moles"] = {"qz": qz, "or": or_, "ab": ab, "an": an, "ne": ne,
                     "lc": lc, "ks": ks, "cs": cs, "wo": wo, "di": di,
                     "hy": hy, "ol": ol, "ac": ac, "ns": ns, "xmg": xmg}
    return out, notes


# ------------------------------------------------------------------ redox --
# Kress & Carmichael (1991, Contrib. Mineral. Petrol. 108, 82-92), eq. 7 and
# Table 7; QFM buffer of Frost (1991, Rev. Mineral. 25, 1-10). Identical in
# app/ohara.js (feRatioFromFo2).
_KC91_D = {"Al2O3": -2.243, "FeO": -1.828, "CaO": 3.201, "Na2O": 5.854,
           "K2O": 6.215}
_KC91_OXIDES = ("SiO2", "TiO2", "Al2O3", "FeO", "MnO", "MgO", "CaO", "Na2O",
                "K2O", "P2O5")


def log_fo2_qfm(t_kelvin, p_bar=1.0):
    """log10 fO2 of the quartz-fayalite-magnetite buffer (Frost 1991)."""
    return -25096.3 / t_kelvin + 8.735 + 0.110 * (p_bar - 1.0) / t_kelvin


def fe_ratio_from_fo2(raw, t_celsius, dqfm=0.0, p_bar=1.0, lenient=False):
    """Atomic Fe3+/total Fe of a melt at the given T, P and fO2 (log units
    relative to QFM), from Kress & Carmichael (1991).

    Returns (ratio, log10 fO2). Raises InputError.
    """
    for name, v in (("temperature", t_celsius), ("delta QFM", dqfm),
                    ("pressure", p_bar)):
        if not isinstance(v, (int, float)) or isinstance(v, bool) \
                or not math.isfinite(v):
            raise InputError("%s must be a number (got %r)" % (name, v))
    if not 600.0 <= t_celsius <= 2000.0:
        raise InputError("temperature must be between 600 and 2000 C")
    if not 0.0 < p_bar <= 1e5:
        raise InputError("pressure must be between 0 and 100000 bar")
    ox, _ = parse_oxides(raw, fe_ratio=0.0, lenient=lenient)
    feo_t = ox["FeO"] + ox["Fe2O3"] * 2 * MW["FeO"] / MW["Fe2O3"]
    if feo_t <= 0:
        raise InputError("the analysis contains no iron")
    mol = {k: (feo_t if k == "FeO" else ox[k]) / MW[k] for k in _KC91_OXIDES}
    tot = sum(mol.values())
    t = t_celsius + 273.15
    p = p_bar * 1e5                          # Pa
    log_fo2 = log_fo2_qfm(t, p_bar) + dqfm
    t0 = 1673.0
    ln_r = (0.196 * log_fo2 * math.log(10) + 11492.0 / t - 6.675
            + sum(d * mol[k] / tot for k, d in _KC91_D.items())
            - 3.36 * (1 - t0 / t - math.log(t / t0))
            - 7.01e-7 * p / t - 1.54e-10 * (t - t0) * p / t
            + 3.85e-17 * p * p / t)
    r = math.exp(ln_r)                       # X(Fe2O3) / X(FeO)
    return 2 * r / (1 + 2 * r), log_fo2
