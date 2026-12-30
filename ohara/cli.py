"""Command-line interface.

Examples
--------
  ohara --oxides "SiO2=48.5,Al2O3=13,FeO=9.8,MgO=11.5,CaO=10.5,Na2O=2.1"
  ohara --oxides "..." --projection cmas_ol_CS_MS_A --json
  ohara --csv data/example_suite.csv --projection basalt_ab_Di_Ol_Qz
  ohara --csv data/yoder_tilley_1962_table2.csv --ignore-columns "n_*"
  ohara --csv rocks.csv --projection cmas_ol_CS_MS_A --table > coordinates.csv
  ohara --csv etna.csv hawaii.csv --table > norms.csv
  ohara --list

Exit status: 0 success; 1 some CSV rows or projections could not be
computed (the others are still reported); 2 unusable input or options.
Errors are reported as one-line messages on stderr, never as tracebacks.
"""
from __future__ import annotations

import argparse
import csv
import fnmatch
import glob
import io
import json
import os
import re
import sys

from .api import Composition, available_projections, project, report
from .components import (_NUMBER_RE, ALIASES, IGNORED, MW, VOLATILES, InputError,
                         _normkey, fe_ratio_from_fo2, parse_oxides, suggest,
                         unknown_columns)
from .defs import DEFS
from .geometry import ProjectionError
from .spaces import PROJECTION_BY_ID, PROJECTIONS

METADATA = [c.lower() for c in DEFS["metadata_columns"]]
LABEL_COLUMNS = ["label", "sample", "sample name", "name", "id", "no", "no."]
# optional per-row settings that override the command-line defaults
ROW_OPTIONS = {"fe_ratio": "fe_ratio", "plag_mode": "plag_mode",
               "vertex_weights": "vertex_weights"}


class UsageError(Exception):
    pass


def _parse_pairs(text):
    out = {}
    for n, part in enumerate(text.replace(";", ",").split(","), 1):
        part = part.strip()
        if not part:
            continue
        if "=" not in part:
            raise UsageError("--oxides item %d ('%s') is not of the form "
                             "OXIDE=value" % (n, part))
        k, _, v = part.partition("=")
        if not k.strip():
            raise UsageError("--oxides item %d ('%s') has no oxide name"
                             % (n, part))
        out[k.strip()] = v.strip()          # validated by the engine
    if not out:
        raise UsageError("--oxides is empty")
    return out


def _decode(data):
    """UTF-16 by its byte-order mark, else UTF-8, else Windows-1252 (what
    Excel's plain "CSV" writes in Western locales); as in app/csv.js."""
    if data[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return data.decode("utf-16", "replace")
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("cp1252", "replace")


_SUBSCRIPTS = {0x2080 + d: str(d) for d in range(10)}       # SiO\u2082 is SiO2


def _delimiter(header_line):
    """Comma, semicolon or tab: the most frequent outside quotes."""
    bare = re.sub(r'"[^"]*"', "", header_line)
    return max(",;\t", key=bare.count)


def _decimal_comma(value):
    """'49,16' -> '49.16' (semicolon or tab files from European spreadsheets)."""
    v = value.strip()
    return v.replace(",", ".") if re.match(r"^\d*,\d+$", v) else value


def _unit_hint(col):
    """'SiO2 (wt%)' -> 'SiO2', or None."""
    bare = re.sub(r"\s+|\[.*?\]|\((wt\.?%?|mass%|m%|%|pct)\)", "", col, flags=re.I)
    bare = re.sub(r"[_\-.]?(wt\.?%?|mass%|pct|percent|%)$", "", bare, flags=re.I)
    return bare if bare and bare != col and not unknown_columns([bare]) else None


def _is_oxide(col):
    """An oxide of the model by its name, unit or likely misspelling (as
    isOxideHeader in app/ui.js); any other column is the user's own."""
    k = _normkey(col)
    k = ALIASES.get(k) or ALIASES.get(_normkey(_unit_hint(col) or "")) or suggest(k)
    return k not in VOLATILES and (k in MW or k in ("FeO*", "Fe2O3*"))


def _check_wt_percent(oxides):
    """An oxide over 100 wt% is a typing error (4916 for 49.16), not something
    to normalise away; the web application refuses it too."""
    for k, v in oxides.items():
        key = ALIASES.get(_normkey(k), str(k).strip())
        if key not in MW and key not in ("FeO*", "Fe2O3*"):
            continue                        # not read by the model (a ppm column, say)
        try:
            too_big = float(v) > 100
        except (TypeError, ValueError):
            continue
        if too_big:
            raise InputError("%s is %s wt%%; an oxide content cannot exceed "
                             "100 wt%%" % (k, str(v).strip()))


def _is_ignored(col, patterns):
    c = col.strip().lower()
    return c in METADATA or any(fnmatch.fnmatch(c, p.lower()) for p in patterns)


def _row_options(row, opt_cols, where):
    """Per-row fe_ratio / plag_mode / vertex_weights (blank = default)."""
    out = {}
    for i, name in opt_cols:
        v = row[i].strip() if i < len(row) else ""
        if not v:
            continue
        if name == "fe_ratio":
            try:
                out[name] = float(v)
            except ValueError:
                raise InputError("%s: fe_ratio '%s' is not a number" % (where, v))
        else:
            out[name] = v
    return out


def read_csv(path, patterns, lenient):
    """Yield (line_no, label, oxides, row_options, own): own holds the
    descriptive columns; oxides is None for a row without any oxide value. Raises UsageError for file/header problems.
    Leading lines starting with '#' are comments."""
    try:
        with open(path, "rb") as fh:
            text = _decode(fh.read())
    except OSError as exc:
        raise UsageError("cannot read %s: %s" % (path, exc.strerror or exc))
    if text.startswith("PK\x03\x04"):
        raise UsageError("%s is a spreadsheet, not a CSV file; save the table "
                         "as CSV, or open it in the workbench" % path)
    lines = text.splitlines(True)
    skip = 0
    while skip < len(lines) and lines[skip].lstrip().startswith("#"):
        skip += 1
    yield from _rows(path, lines, skip, patterns, lenient)


_PERCENT = re.compile(r"\s*\W?(wt|mass|weight)?[. -]*%\W?\s*$", re.I)


def _names_oxides(line):
    cells = next(csv.reader([line], delimiter=_delimiter(line)), [])
    return sum(map(_is_oxide, cells)) > 1


def _rows(path, lines, skip, patterns, lenient):
    """The rows of read_csv, with the header in lines[skip] or, below titles,
    in the first line with two oxide names."""
    with io.StringIO("".join(lines[skip:]), newline="") as fh:
        delimiter = _delimiter(lines[skip]) if skip < len(lines) else ","
        reader = csv.reader(fh, delimiter=delimiter)
        try:
            header = next(reader)
        except StopIteration:
            raise UsageError("%s is empty" % path)
        except csv.Error as exc:
            raise UsageError("%s line %d: %s" % (path, skip + 1, exc))
        header = [h.strip().translate(_SUBSCRIPTS) for h in header]
        lower = [h.lower() for h in header]
        dup = sorted({h for h in lower if h and lower.count(h) > 1})
        if dup:
            raise UsageError("%s: column%s %s appear%s more than once" % (
                path, "s" if len(dup) > 1 else "", ", ".join(dup),
                "" if len(dup) > 1 else "s"))
        opt_cols = [(i, ROW_OPTIONS[h]) for i, h in enumerate(lower)
                    if h in ROW_OPTIONS]
        label_col = next((lower.index(c) for c in LABEL_COLUMNS if c in lower),
                         None)
        use = [i for i, h in enumerate(header)
               if h and not _is_ignored(h, patterns)]
        below = [] if sum(map(_is_oxide, header)) > 1 else [
            n for n in range(skip + 1, min(len(lines), skip + 60))
            if _names_oxides(lines[n])]
        if below:
            yield from _rows(path, lines, below[0], patterns, lenient)
            return
        if not any(map(_is_oxide, header)):
            raise UsageError(
                "%s line %d: no oxide column in the header line. The command "
                "line reads one analysis per row; the workbench also opens "
                "tables with one sample per column" % (path, skip + 1))
        bad = unknown_columns([header[i] for i in use])
        if bad and not lenient:
            # checked once on the header, so a typo is one clear message
            # rather than the same error on every row
            raise UsageError(
                "%s: unrecognised column%s %s. Rename, list in "
                "--ignore-columns, or use --lenient." % (
                    path, "s" if len(bad) > 1 else "",
                    ", ".join("'%s'%s" % (c, " (did you mean %s?)" % h if h
                                          else "")
                              for c, h in ((c, _unit_hint(c) or h)
                                           for c, h in bad))))
        unknown = {c for c, _ in bad}
        oxides = [i for i in use if header[i] not in unknown
                  and _normkey(header[i]) not in IGNORED
                  and ALIASES.get(_normkey(header[i])) not in VOLATILES]
        own_cols = [(i, h) for i, h in enumerate(header)
                    if h and i != label_col and lower[i] not in ("color", "colour")
                    and not _is_oxide(h)]
        rows = 0
        try:
            for row in reader:
                line = reader.line_num + skip
                if not any(c.strip() for c in row):
                    continue
                if not rows and oxides and all(
                        _PERCENT.match(row[i]) for i in oxides if i < len(row)):
                    continue                    # a row of units
                rows += 1
                if len(row) > len(header):
                    yield line, None, InputError(
                        "%d fields but the header has %d (unquoted comma?)"
                        % (len(row), len(header))), {}, {}
                    continue
                if any(not h and v.strip() for h, v in zip(header, row)):
                    yield line, None, InputError(
                        "a value under a column without a name"), {}, {}
                    continue
                label = (row[label_col].strip() if label_col is not None
                         and label_col < len(row) else "") or "line %d" % line
                if oxides and not any(row[i].strip() for i in oxides
                                      if i < len(row)):
                    yield line, label, None, {}, {}
                    continue
                row = [_decimal_comma(v) for v in row]
                ox = {header[i]: row[i] for i in use if i < len(row)}
                own = {h: row[i].strip() if i < len(row) else ""
                       for i, h in own_cols}
                try:
                    opts = _row_options(row, opt_cols, "line %d" % line)
                except InputError as exc:
                    yield line, label, exc, {}, {}
                    continue
                yield line, label, ox, opts, own
        except csv.Error as exc:
            raise UsageError("%s line %d: %s" % (path, reader.line_num + skip,
                                                 exc))
        if not rows:
            raise UsageError("%s has a header but no analyses" % path)


STEP_HEADINGS = {"input": "reading the analysis",
                 "cmas": "CMAS projection (O'Hara 1968)",
                 "norm": "CIPW norm",
                 "tetra": "basalt tetrahedron (Yoder & Tilley 1962)"}


def _print_report(rep, steps):
    print("sample: %s" % rep["label"])
    print("\nCMAS components (weight units, O'Hara 1968):")
    for k in ("C", "M", "A", "S"):
        print("   %-2s %9.3f   (%6.2f wt%%)" % (k, rep["cmas"][k],
                                                rep["cmas_pct"][k]))
    print("\nbasalt-tetrahedron components (wt% of Di-Ol-Ne-Qz):")
    for k in ("Di", "Ol", "Ne", "Qz"):
        print("   %-2s %6.2f" % (k, rep["basalt_pct"][k]))
    print("\nCIPW norm (wt%):")
    for k, v in sorted(rep["norm"].items(), key=lambda kv: -kv[1]):
        print("   %-12s %6.2f" % (k, v))
    print("\nclassification:")
    print("   Yoder & Tilley group : %s" % rep["yoder_tilley_group"])
    print("   CMAS subspace        : %s" % rep["cmas_subspace"])
    for t in rep["cmas_planes"]:
        print("   %-52s %s" % (t["plane"], t["side"]))
    print("\nassumptions and normalisations applied:")
    for step, notes in steps:
        if notes:
            print("   %s:" % STEP_HEADINGS[step])
        for a in notes:
            print("      - %s" % a)


def _csv_text(s):
    """Text a spreadsheet would run as a formula gets a leading quote."""
    s = str(s)
    return ("'" + s if s[:1] in ("=", "+", "-", "@")
            and not _NUMBER_RE.match(s) else s)


def _write_table(head, rows, owns):
    """CSV on stdout: the results, then the descriptive columns of the file;
    one of those named like a result gets " (file)". LOCATION in one file and
    Location in the next are one column."""
    names = {}
    for own in owns:
        for h in own:
            names.setdefault(h.lower(), h)
    owns = [{h.lower(): v for h, v in own.items()} for own in owns]
    taken = {h.lower() for h in head}
    w = csv.writer(sys.stdout, lineterminator="\n")
    w.writerow(head + [h + " (file)" if k in taken else h
                       for k, h in names.items()])
    for row, own in zip(rows, owns):
        w.writerow(row + [_csv_text(own.get(h, "")) for h in names])


def _print_table(reports, owns):
    """One row per sample, the columns of the workbench's CSV button."""
    rows = [(r, p, own) for r, own in zip(reports, owns)
            for p in r["projections"] if not p.get("error")]
    if not rows:
        return
    keys = list(rows[0][1]["components"])
    _write_table(["label"] + keys + ["x", "y", "condition_number",
                                     "yoder_tilley_group", "projection"],
                 [[_csv_text(r["label"])]
                  + ["%.4f" % (p["components"][k] + 0.0) for k in keys]
                  + ["%.5f" % (v + 0.0) for v in p["xy"]]
                  + ["%.2f" % p["condition_number"], r["yoder_tilley_group"],
                     p["title"]] for r, p, _ in rows],
                 [own for _, _, own in rows])


# columns and order as in the workbench's "Norms and components" file
NORM_COLUMNS = ("quartz", "orthoclase", "albite", "anorthite", "nepheline",
                "leucite", "kalsilite", "acmite", "sodium_metasilicate",
                "corundum", "diopside", "hypersthene", "olivine",
                "wollastonite", "larnite", "magnetite", "ilmenite", "chromite",
                "hematite", "apatite", "rutile")


def _print_components(reports, owns):
    """One row per sample: groups, components, CIPW norm (wt%) and Mg#."""
    if not reports:
        return
    cm, bt = ("C", "M", "A", "S"), ("Di", "Ol", "Ne", "Qz")
    head = (["label", "yoder_tilley_group", "cmas_subvolume"]
            + ["CMAS_" + k for k in cm] + ["tetra_" + k for k in bt]
            + list(NORM_COLUMNS) + ["mg_number"])
    rows = []
    for r in reports:
        mg = r["oxides"].get("MgO", 0.0) / MW["MgO"]
        fe = r["oxides"].get("FeO", 0.0) / MW["FeO"]
        rows.append([_csv_text(r["label"]), r["yoder_tilley_group"],
                     r["cmas_subspace"]]
                    + ["%.4f" % (r["cmas_pct"][k] + 0.0) for k in cm]
                    + ["%.4f" % (r["basalt_pct"][k] + 0.0) for k in bt]
                    + ["%.4f" % r["norm"].get(k, 0.0) for k in NORM_COLUMNS]
                    + ["%.2f" % (100 * mg / (mg + fe)) if mg + fe > 0 else ""])
    _write_table(head, rows, owns)


def _print_projection(res):
    print("\nprojection: %s" % res["title"])
    if res.get("error"):
        print("   not available: %s" % res["error"])
        return
    if res["source"]:
        print("   source: %s" % res["source"])
    print("   projected from : %s" % ", ".join(
        "%s (%s)" % (p["key"], p["name"]) for p in res["projected_from"]))
    print("   onto           : %s" % " - ".join(o["key"] for o in res["onto"]))
    print("   coordinates (weight %):")
    for k, v in res["components"].items():
        print("      %-6s %8.3f" % (k, v))
    print("   %s x, y = %.4f, %.4f" % (res["diagram"], res["xy"][0],
                                       res["xy"][1]))
    for line in res.get("projection_line", []):
        print("   %s" % line)
    for w in res["warnings"]:
        print("   ! %s" % w)


def _given(ox):
    """The major oxides a row has a value for."""
    return {ALIASES.get(_normkey(h)) for h, v in ox.items()
            if v.strip()} & {"SiO2", "Al2O3", "MgO", "CaO"}


def _lines(text, at):
    sys.stderr.write("ohara: %d row(s) %s (%s%s)\n" % (
        len(at), text, ", ".join(at[:3]), ", ..." if len(at) > 3 else ""))


def _err(msg):
    sys.stderr.write("ohara: error: %s\n" % msg)


def main(argv=None):
    ap = argparse.ArgumentParser(prog="ohara", description="O'Hara basalt-"
                                 "tetrahedron projection calculator")
    ap.add_argument("--oxides", help="comma-separated OXIDE=wt%% pairs")
    ap.add_argument("--csv", nargs="+", action="extend", metavar="FILE",
                    help="CSV file(s), one analysis per row; *.csv works too")
    ap.add_argument("--label", default="sample")
    ap.add_argument("--projection", action="append", default=[],
                    help="projection id (repeatable); default: all valid ones")
    ap.add_argument("--fe-ratio", type=float, default=0.15,
                    help="atomic Fe3+/total Fe when only total Fe is given")
    ap.add_argument("--dqfm", type=float, default=None,
                    help="instead of --fe-ratio: oxygen fugacity in log units "
                         "relative to QFM; Fe3+/total Fe then follows from "
                         "Kress & Carmichael (1991). Needs --temperature")
    ap.add_argument("--temperature", type=float, default=None,
                    help="melt temperature in degrees C (with --dqfm)")
    ap.add_argument("--pressure", type=float, default=1.0,
                    help="pressure in bar (with --dqfm; default 1)")
    ap.add_argument("--plag-mode", choices=("plag", "ab"), default="plag",
                    help="basalt-tetrahedron treatment of feldspar")
    ap.add_argument("--vertex-weights", choices=("mg", "femg"), default="mg",
                    help="basalt-tetrahedron vertex weights: fixed Mg "
                         "end-members (mg) or the sample's Fe-Mg diopside "
                         "and olivine (femg)")
    ap.add_argument("--ignore-columns", default="",
                    help="comma-separated CSV column names or glob patterns to "
                         "skip (in addition to label/rock/locality/total/...)")
    ap.add_argument("--lenient", action="store_true",
                    help="ignore (and report) unrecognised oxide columns "
                         "instead of stopping")
    ap.add_argument("--complete", action="store_true",
                    help="with --csv: leave out rows without a value for "
                         "SiO2, Al2O3, MgO or CaO (otherwise read as 0)")
    ap.add_argument("--json", action="store_true", help="machine-readable output")
    ap.add_argument("--table", action="store_true",
                    help="CSV, one row per sample: the coordinates in the "
                         "given --projection, or without one the CIPW norm, "
                         "components and groups; then the descriptive columns "
                         "of the file")
    ap.add_argument("--list", action="store_true", help="list projections")
    args = ap.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):     # a sample name the console cannot show is not an error
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="backslashreplace")
            if not stream.isatty():             # a file or a pipe: not the code page of Windows
                stream.reconfigure(encoding="utf-8", newline="")    # a line break inside a cell stays as it is

    if args.list:
        for p in PROJECTIONS:
            print("%-28s [%s] %s" % (p["id"], p["space"], p["title"]))
        return 0

    try:
        unknown = [p for p in args.projection if p not in PROJECTION_BY_ID]
        if unknown:
            raise UsageError("unknown projection %s (see --list)"
                             % ", ".join(unknown))
        if (args.dqfm is None) != (args.temperature is None):
            raise UsageError("--dqfm and --temperature go together")
        if args.table and (args.json or len(args.projection) > 1):
            raise UsageError("--table takes at most one --projection and "
                             "excludes --json")
        if not args.oxides and not args.csv:
            raise UsageError("give --oxides or --csv")
        samples = []
        if args.oxides:
            samples.append((None, args.label, _parse_pairs(args.oxides), {}, {}, ""))
        if args.csv:
            patterns = [p.strip() for p in args.ignore_columns.split(",")
                        if p.strip()]
            files = [f for name in args.csv for f in
                     (sorted(glob.glob(name)) if not os.path.exists(name)
                      else []) or [name]]       # Windows shells leave *.csv
            for path in files:
                samples.extend(row + (path,) for row in
                               read_csv(path, patterns, args.lenient))
    except UsageError as exc:
        _err(exc)
        return 2

    out, steps, owns, failures, empty = [], [], [], 0, []
    several = len({row[5] for row in samples}) > 1
    has, partial = {}, []                   # major oxides of each file
    for line, _, ox, _, _, path in samples:
        if line and isinstance(ox, dict):
            has.setdefault(path, set()).update(_given(ox))
    for line, label, ox, row_opts, own, path in samples:
        where = ("%s line %d" % (path, line)) if line else "--oxides"
        if ox is None:
            empty.append(where if several else "line %d" % line)
            continue
        try:
            if isinstance(ox, InputError):
                raise ox
            _check_wt_percent(ox)
            if line and sum(v for k, v in parse_oxides(
                    ox, lenient=args.lenient)[0].items()
                    if k not in VOLATILES) < 50:      # as in the workbench
                raise InputError("the oxides add up to less than 50 wt%: "
                                 "not a full analysis")
            if line and _given(ox) != has[path]:
                partial.append(where if several else "line %d" % line)
                if args.complete:
                    continue
            settings = dict(fe_ratio=args.fe_ratio, plag_mode=args.plag_mode,
                            vertex_weights=args.vertex_weights)
            redox = None
            if args.dqfm is not None and "fe_ratio" not in row_opts:
                fr, lf = fe_ratio_from_fo2(ox, args.temperature, args.dqfm,
                                           args.pressure, args.lenient)
                settings["fe_ratio"] = round(fr, 4)
                redox = ("Fe3+/total Fe = %.4f from Kress & Carmichael (1991)"
                         " at %g C, %g bar, QFM%+g (log fO2 %.2f)"
                         % (fr, args.temperature, args.pressure, args.dqfm,
                            lf))
            settings.update(row_opts)
            comp = Composition(ox, label=label, lenient=args.lenient,
                               **settings)
            if redox:
                comp.assumptions.insert(0, redox)
                comp.assumption_steps[0][1].insert(0, redox)
        except InputError as exc:
            _err("%s: %s" % (where, exc))
            if not line:            # the single --oxides sample is unusable
                return 2
            failures += 1
            continue
        rep = report(comp)
        ids = args.projection
        if not ids and not args.table:      # the table without a projection shows none
            ids = [p["id"] for p in available_projections(comp) if p["valid"]]
        rep["projections"] = []
        for pid in ids:
            try:
                rep["projections"].append(project(comp, pid))
            except ProjectionError as exc:
                failures += 1
                sys.stderr.write("ohara: %s (%s): %s: %s\n"
                                 % (where, label, pid, exc))
                rep["projections"].append(dict(
                    id=pid, error=str(exc), title=PROJECTION_BY_ID[pid]["title"],
                    source="", warnings=[str(exc)], components={}))
        if line:
            rep["csv_line"] = line
            if several:
                rep["csv_file"] = path
                own = dict(own)
                own.setdefault("source file", os.path.basename(path))
        out.append(rep)
        steps.append(comp.assumption_steps)
        owns.append(own)

    if args.table and not args.projection:
        _print_components(out, owns)
    elif args.table:
        _print_table(out, owns)
    elif args.json:
        json.dump(out if (args.csv or len(out) > 1) else out[0], sys.stdout,
                  indent=2)
        print()
    else:
        for rep, st in zip(out, steps):
            print("=" * 72)
            _print_report(rep, st)
            for res in rep["projections"]:
                _print_projection(res)
            print()
    if empty:       # database files: rows with trace elements or isotopes alone
        _lines("without oxide values left out", empty)
    if partial:
        _lines("without a value for a major oxide " + (
            "left out" if args.complete else "read as 0"), partial)
    if failures:
        sys.stderr.write("ohara: %d problem(s) reported above; %d sample(s) "
                         "computed\n" % (failures, len(out)))
    return 1 if failures or not out else 0


if __name__ == "__main__":
    sys.exit(main())
