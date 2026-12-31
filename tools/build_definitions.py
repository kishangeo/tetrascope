"""Generate the browser copies of the shared data.

  ohara/data/definitions.json -> app/definitions.js   (constants, endmembers,
                                                    planes, projections)
  data/*.csv              -> app/datasets.js      (built-in reference data)
  tools/sw.template.js    -> app/sw.js            (offline cache; the cache
                                                    name is version + a hash
                                                    of every cached file)

The JSON/CSV files are the single source of truth; the Python package reads
them directly, the browser (which cannot read local files from file://) gets
these generated copies. tests/test_parity.py fails if a copy is stale.

    python tools/build_definitions.py           # regenerate
    python tools/build_definitions.py --check   # exit 1 if a copy is stale
"""
import csv
import hashlib
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "ohara", "data", "definitions.json")
DST = os.path.join(ROOT, "app", "definitions.js")
DATASETS = os.path.join(ROOT, "app", "datasets.js")
OXIDE_COLS = ["SiO2", "TiO2", "Al2O3", "Cr2O3", "Fe2O3", "FeO", "MnO", "NiO",
              "MgO", "CaO", "Na2O", "K2O", "P2O5"]


def _wrap(source, var, body):
    return ("/* GENERATED from %s by tools/build_definitions.py - do not edit "
            "by hand. */\n" % source
            + "(function (root) {\n  var DATA = " + body + ";\n"
            "  if (typeof module === \"object\" && module.exports) module.exports = DATA;\n"
            "  else root." + var + " = DATA;\n"
            "}(typeof self !== \"undefined\" ? self : this));\n")


def render():
    with open(SRC, encoding="utf-8") as fh:
        data = json.load(fh)
    return _wrap("ohara/data/definitions.json", "OHARA_DEFS",
                 json.dumps(data, indent=1, sort_keys=True))


def _read(path):
    with open(os.path.join(ROOT, path), newline="", encoding="utf-8") as fh:
        return list(csv.DictReader(fh))


LIQ_SOURCES = {
    "presnall1978": "Presnall, D. C., Dixon, S. A., Dixon, J. R., O'Donnell, T. H., "
                    "Brenner, N. L., Schrock, R. L. & Dycus, D. W. (1978). Contrib. "
                    "Mineral. Petrol. 66, 203-220. https://doi.org/10.1007/BF00372159",
    "presnall1979": "Presnall, D. C., Dixon, J. R., O'Donnell, T. H. & Dixon, S. A. "
                    "(1979). J. Petrol. 20, 3-35. https://doi.org/10.1093/petrology/20.1.3",
    "liu2000": "Liu, T.-C. & Presnall, D. C. (2000). J. Petrol. 41, 3-20. "
               "https://doi.org/10.1093/petrology/41.1.3",
    "milholland1998": "Milholland, C. S. & Presnall, D. C. (1998). J. Petrol. 39, "
                      "3-27. https://doi.org/10.1093/petroj/39.1.3"}
LIQ_SERIES = [
    ("solidus", "line", "Lherzolite solidus melts, 1 atm to 3 GPa"),
    ("pierce_fo", "line", "Fo + Di (+ An or Sp) + liquid on the Di-Fo-An join"),
    ("pierce_an", "line", "Di + Sp + An + liquid on the Di-Fo-An join"),
    ("gpa2_path", "line", "2.0 GPa: diopside-saturated liquid path F-R-A-C-T"),
    ("gpa2_points", "points", "2.0 GPa: other invariant points"),
    ("gpa3_points", "points", "3.0 GPa: invariant points")]
_LIQ_MW = {"SiO2": 60.0843, "Al2O3": 101.9613, "MgO": 40.3044, "CaO": 56.0774}
_LIQ_COMP = {"An": {"CaO": 1, "Al2O3": 1, "SiO2": 2}, "Di": {"CaO": 1, "MgO": 1, "SiO2": 2},
             "Fo": {"MgO": 2, "SiO2": 1}, "Q": {"SiO2": 1}}


def _liq_oxides(r):
    """Published oxides, or oxides from An-Di-Fo-Q weight per cent."""
    if r["basis"] == "oxide":
        return {k: float(r[k]) for k in _LIQ_MW}
    out = {k: 0.0 for k in _LIQ_MW}
    for c, recipe in _LIQ_COMP.items():
        w = float(r[c] or 0)
        m = sum(n * _LIQ_MW[k] for k, n in recipe.items())
        for k, n in recipe.items():
            out[k] += w * n * _LIQ_MW[k] / m
    return {k: round(v, 4) for k, v in out.items()}


def cmas_liquids():
    rows = _read("data/cmas_liquids.csv")
    series = []
    for sid, kind, name in LIQ_SERIES:
        pts = [{"label": r["label"], "p_gpa": float(r["p_gpa"]),
                "t_c": float(r["t_c"]) if r["t_c"] else None,
                "assemblage": r["assemblage"], "source": r["source"],
                "table": r["table"], "note": r["note"], "oxides": _liq_oxides(r)}
               for r in rows if r["series"] == sid]
        series.append({"id": sid, "kind": kind, "name": name, "points": pts})
    return {"title": "Experimental CMAS liquids (Presnall and co-workers)",
            "sources": LIQ_SOURCES, "series": series}


def ohara_curves(figure_check):
    """Boundary curves of O'Hara (1968) Figs 4A, 4B, 4C, 5, 9 and 10, converted from pixels
    with the affine map fitted to the printed ticks of the same figure."""
    from ohara.spaces import PROJECTION_BY_ID
    ticks = figure_check.load()
    curves, cal = [], {}
    for r in _read("data/ohara_1968_curves.csv"):
        fig = r["figure"]
        if fig not in cal:
            rows = ticks[fig]
            spec = PROJECTION_BY_ID[rows[0]["projection"]]
            inverse = figure_check.calibrate(
                [t for t in rows if t["kind"] == "tick"], spec["basis"])[0]
            cal[fig] = (spec, inverse)
        spec, inverse = cal[fig]
        c = inverse(float(r["x_px"]), float(r["y_px"]))
        if not curves or curves[-1]["id"] != fig + ":" + r["curve"]:
            m = re.match(r"(1 atm|\d+ kb)\b", r["name"])
            if not m:
                raise SystemExit("curve name must start with its pressure: " + r["name"])
            curves.append({"id": fig + ":" + r["curve"], "figure": fig,
                           "projection": spec["id"], "name": r["name"],
                           "pressure": m.group(1),
                           "kind": r["kind"], "vertices": []})
        curves[-1]["vertices"].append(
            [round(float(c[k]), 3) for k in spec["basis"]])
    return {"title": "Phase boundaries digitised from O'Hara (1968) Figs 4A, 4B, 4C, 5, 9 and 10",
            "citation": "O'Hara, M. J. (1968). Earth-Science Reviews 4, 69-133. "
                        "https://doi.org/10.1016/0012-8252(68)90147-5",
            "curves": curves}


def _md_inline(t):
    import html

    def link(m):
        url, tail = m.group(0), ""
        while url[-1] in ".":
            url, tail = url[:-1], url[-1] + tail
        return '<a href="%s" target="_blank" rel="noopener">%s</a>%s' % (url, url, tail)
    t = html.escape(t, quote=False)
    # the notes write formulae with <sub>/<sup> (as on GitHub): keep exactly those tags
    t = re.sub(r"&lt;(/?)(sub|sup)&gt;", r"<\1\2>", t)
    t = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", t)
    t = re.sub(r"(?<![\w*])\*([^*\s][^*]*?)\*(?![\w*])", r"<em>\1</em>", t)
    t = re.sub(r"`(.+?)`", r"<code>\1</code>", t)
    # URLs may contain balanced parentheses (Elsevier DOIs)
    return re.sub(r"https://(?:[^\s()<,;]|\([^\s()]*\))+", link, t)


def release_notes(n=4):
    """The latest n release-notes/*.md as small HTML fragments for the
    workbench's What's new dialog (headings, lists, bold, code, links)."""
    folder = os.path.join(ROOT, "release-notes")
    key = lambda f: tuple(int(x) for x in f[1:-3].split("."))
    files = sorted((f for f in os.listdir(folder)
                    if re.fullmatch(r"v\d+\.\d+\.\d+\.md", f)), key=key)
    out = []
    for f in reversed(files[-n:]):
        lines = open(os.path.join(folder, f), encoding="utf-8").read().splitlines()
        body, in_list = [], False
        for ln in lines[1:]:                      # line 1 is the title
            item = re.match(r"\s*- (.*)", ln)
            if in_list and not item and not ln.startswith("  "):
                body.append("</ul>"); in_list = False
            if item:
                if not in_list:
                    body.append("<ul>"); in_list = True
                body.append("<li>" + _md_inline(item.group(1)) + "</li>")
            elif ln.startswith("### "):
                body.append("<h5>" + _md_inline(ln[4:]) + "</h5>")
            elif ln.strip():
                body.append(("<p>" if not in_list else "<p class=\"cont\">")
                            + _md_inline(ln.strip()) + "</p>")
        if in_list:
            body.append("</ul>")
        out.append({"version": f[1:-3], "html": "".join(body)})
    return out


def render_datasets():
    yt = []
    for r in _read("data/yoder_tilley_1962_table2.csv"):
        yt.append({
            "label": "Y&T %s%s %s" % (r["no"], "*" if r["investigated"] == "yes"
                                      else "", r["rock"]),
            "no": r["no"], "rock": r["rock"], "locality": r["locality"],
            "source": r["source"],
            "oxides": {k: float(r[k]) for k in OXIDE_COLS if r.get(k)},
            "published_norm": {k[2:]: float(v) for k, v in r.items()
                               if k.startswith("n_") and k != "n_total" and v}})
    tys = [{"label": "TYS %s %s" % (r["ohara_label"], r["rock"].split(",")[0]),
            "oxides": {k: float(r[k]) for k in OXIDE_COLS if r.get(k)}}
           for r in _read("data/tilley_yoder_1963_1964_analyses.csv")]
    ex = [{"label": r["label"],
           "oxides": {k: float(r[k]) for k in OXIDE_COLS if r.get(k)}}
          for r in _read("data/example_suite.csv")]
    import sys
    sys.path.insert(0, ROOT)
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import figure_check
    fig_rows = _read("data/ohara_1968_digitised.csv")
    comps = sorted({r["composition"] for r in fig_rows if r["composition"]})
    figures = {
        "title": "Points digitised from O'Hara (1968) Figs 4, 5, 9 and 10",
        "rows": [{k: r[k] for k in ("figure", "projection", "kind", "label",
                                    "x_px", "y_px", "c1", "v1", "c2", "v2",
                                    "composition", "status")} for r in fig_rows],
        "compositions": {c: {k: round(v, 10) for k, v in
                             figure_check.composition(c).items()} for c in comps},
        "point_tolerance": 0.6, "mean_tolerance": 0.35}
    data = {
        "cmas_liquids": cmas_liquids(),
        "ohara_1968_curves": ohara_curves(figure_check),
        "release_notes": release_notes(),
        "ohara_1968_figures": figures,
        "yoder_tilley_1962": {
            "title": "Yoder & Tilley (1962) Table 2 - basalts investigated (*) "
                     "and closely related rocks",
            "citation": "Yoder, H. S. & Tilley, C. E. (1962). Origin of basalt "
                        "magmas. Journal of Petrology 3, 342-532, Table 2 "
                        "(pp. 361-362).",
            "rows": yt},
        "tilley_yoder_schairer": {
            "title": "Tilley, Yoder & Schairer (1963, 1964) - basalts plotted by O'Hara (1968)",
            "rows": tys},
        "examples": {"title": "Reference compositions and end members",
                     "rows": ex}}
    return _wrap("data/*.csv", "OHARA_DATASETS",
                 json.dumps(data, indent=1, sort_keys=True))


SW = os.path.join(ROOT, "app", "sw.js")
SW_TEMPLATE = os.path.join(ROOT, "tools", "sw.template.js")
SW_EXCLUDE = {"sw.js", "serve.js", "VENDOR.json"}


def app_version():
    with open(os.path.join(ROOT, "pyproject.toml"), encoding="utf-8") as fh:
        return re.search(r'^version\s*=\s*"([^"]+)"', fh.read(), re.M).group(1)


def version_mismatches():
    """Files that state the release version but disagree with pyproject.toml
    (they are hand-edited, so a stale one would mis-cite the release)."""
    v, bad = app_version(), []
    for rel, pattern in (("package.json", r'"version":\s*"([^"]+)"'),
                         ("CITATION.cff", r'^version:\s*(\S+)'),
                         ("app/ui.js", r'TOOL_VERSION = "([^"]+)"')):
        with open(os.path.join(ROOT, rel), encoding="utf-8") as fh:
            m = re.search(pattern, fh.read(), re.M)
        if not m or m.group(1) != v:
            bad.append("%s (%s)" % (rel, m.group(1) if m else "missing"))
    years = []                          # of the release, in the citation too
    for rel, pattern in (("CITATION.cff", r'^date-released:\s*(\d{4})'),
                         ("app/ui.js", r'TOOL_YEAR = "(\d{4})"')):
        with open(os.path.join(ROOT, rel), encoding="utf-8") as fh:
            years += re.findall(pattern, fh.read(), re.M)
    if len(years) != 2 or years[0] != years[1]:
        bad.append("year of the release in CITATION.cff and app/ui.js %s" % years)
    return bad


def csp_mismatch():
    """The Content-Security-Policy in app/index.html allows its one inline
    script by hash; editing that script without updating the hash would
    stop it running. Returns an error message or None."""
    import base64
    import hashlib
    with open(os.path.join(ROOT, "app", "index.html"), encoding="utf-8") as fh:
        html = fh.read()
    m = re.search(r"<script>(.*?)</script>", html, re.S)
    if not m:
        return None
    digest = base64.b64encode(hashlib.sha256(m.group(1).encode("utf-8"))
                              .digest()).decode()
    if "'sha256-%s'" % digest not in html:
        return ("app/index.html: the Content-Security-Policy does not allow "
                "the inline script (expected 'sha256-%s')" % digest)
    return None


def shell_files(generated):
    """Every file the page needs offline, as paths relative to app/.
    `generated` maps relative paths to content not yet written to disk."""
    files = set(generated)
    app = os.path.join(ROOT, "app")
    for dirpath, _, names in os.walk(app):
        for n in names:
            rel = os.path.relpath(os.path.join(dirpath, n), app).replace(os.sep, "/")
            # the Firebase SDK is fetched only when a visitor signs in; it is
            # cached on first use rather than pre-downloaded for everyone
            if n not in SW_EXCLUDE and not rel.startswith("vendor/firebase-"):
                files.add(rel)
    return sorted(files)


def render_sw(generated):
    """sw.js with a cache name = version + hash of every cached file, so any
    change to the app (or a new release) invalidates old offline caches."""
    h = hashlib.sha256()
    for rel in shell_files(generated):
        if rel in generated:
            data = generated[rel].encode("utf-8")
        else:
            with open(os.path.join(ROOT, "app", rel), "rb") as fh:
                data = fh.read()
        h.update(rel.encode() + b"\0" + data + b"\0")
    cache = "ohara-workbench-%s-%s" % (app_version(), h.hexdigest()[:12])
    shell = ["./"] + ["./" + f for f in shell_files(generated)]
    with open(SW_TEMPLATE, encoding="utf-8") as fh:
        tpl = fh.read()
    return (tpl.replace("__CACHE__", cache)
               .replace("__SHELL__", json.dumps(shell, indent=2)))


def main(argv):
    check = "--check" in argv
    csp = csp_mismatch()
    if csp:
        print("CSP MISMATCH: " + csp)
        return 1
    bad = version_mismatches()
    if bad:
        print("VERSION MISMATCH: pyproject.toml says %s, but %s"
              % (app_version(), ", ".join(bad)))
        return 1
    stale = []
    defs, data = render(), render_datasets()
    sw = render_sw({"definitions.js": defs, "datasets.js": data})
    for dst, out in ((DST, defs), (DATASETS, data), (SW, sw)):
        rel = os.path.relpath(dst, ROOT)
        if check:
            try:
                with open(dst, encoding="utf-8") as fh:
                    same = fh.read() == out
            except OSError:
                same = False
            if not same:
                stale.append(rel)
            continue
        with open(dst, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(out)
        print("wrote %s (%d bytes)" % (rel, len(out)))
    if check:
        if stale:
            print("STALE: %s - run python tools/build_definitions.py"
                  % ", ".join(stale))
            return 1
        print("generated browser assets are up to date")
    return 0


if __name__ == "__main__":
    import sys
    sys.exit(main(sys.argv[1:]))
