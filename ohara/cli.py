"""Command-line interface.

Examples
--------
  ohara --oxides "SiO2=48.5,Al2O3=13,FeO=9.8,MgO=11.5,CaO=10.5,Na2O=2.1"
  ohara --oxides "..." --projection cmas_ol_CS_MS_A --json
  ohara --csv data/example_suite.csv --projection basalt_ab_Di_Ol_Qz
  ohara --csv data/yoder_tilley_1962_table2.csv --ignore-columns "n_*"
  ohara --csv rocks.csv --projection cmas_ol_CS_MS_A --table > coordinates.csv
  ohara --csv etna.csv hawaii.csv --table > norms.csv
  ohara --csv runs.xlsx --sheet Melts --sheet Glasses --table > norms.csv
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
from functools import lru_cache

from .api import Composition, available_projections, project, report
from .components import (_NUMBER_RE, ALIASES, DEFS, IGNORED, MW, VOLATILES, InputError,
                         _normkey, fe_ratio_from_fo2, parse_oxides, suggest,
                         unknown_columns)
from .defs import DEFS
from .geometry import LEFT_WARN, ProjectionError
from .spaces import PROJECTION_BY_ID, PROJECTIONS
from .xlsx import WorkbookError, read as read_workbook

METADATA = [c.lower() for c in DEFS["metadata_columns"]]
TOTALS = DEFS["validation"]["batch_total"]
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


# a cell of a spreadsheet saved as text: no value, as in xlsx.py
_SHEET_ERROR = re.compile(r"#(N/A|NV|DIV/0!|[A-Z]+[!?])$")
# a footnote mark (or %) after a value
_MARK = re.compile(r"(?<=[0-9)])\s*(?:%|[*\u2020\u2021\u00a7]+)$")
# a value with its uncertainty: 53.87 (1.06), 39.6(5), 50.1 \u00b1 0.3
_WITH_ERROR = re.compile(r"([<~]?\s*[-+\u2212]?(?:[0-9]+[.,\u00b7]?[0-9]*|[.,\u00b7][0-9]+))\s*"
                         r"(?:\(\s*<?\s*[0-9.,\u00b7]+\s*\)?|(?:\u00b1|\+/-)\s*[0-9.,\u00b7]+)$")


def _value(cell):
    """The text of an oxide cell as the engine reads it: without a footnote
    mark, % or the uncertainty, with a point for a decimal comma or a raised point, and with
    an ordinary minus sign."""
    v = _MARK.sub("", cell.strip())
    m = _WITH_ERROR.match(v)
    v = m.group(1) if m else v
    if re.match(r"[-\u2212]?[0-9]*[,\u00b7][0-9]+$", v):
        return re.sub("[,\u00b7]", ".", v).replace("\u2212", "-")
    return "-" + v[1:] if re.match(r"\u2212[0-9.]+$", v) else v


def _bare(col):
    """'Si02 (wt%)' -> 'Si02'."""
    bare = re.sub(r"\s+|\[.*?\]|\((wt\.?%?|mass%|m%|%|pct)\)", "", col, flags=re.I)
    return re.sub(r"[_\-.]?(wt\.?%?|mass%|pct|percent|%)$", "", bare, flags=re.I)


def _unit_hint(col):
    """'SiO2 (wt%)' -> 'SiO2', or None."""
    bare = _bare(col)
    return bare if bare and bare != col and not unknown_columns([bare]) else None


@lru_cache(4096)
def _is_oxide(col):
    """An oxide of the model by its name, unit or likely misspelling (as
    isOxideHeader in app/ui.js); any other column is the user's own."""
    col = col.translate(_SUBSCRIPTS)
    k = _normkey(col)
    k = (ALIASES.get(k) or ALIASES.get(_normkey(_unit_hint(col) or ""))
         or suggest(k) or suggest(_bare(col)))
    return k not in VOLATILES and (k in MW or k in ("FeO*", "Fe2O3*"))


_OXIDE_IN = re.compile(r"(si|ti|al|cr|fe|mn|mg|ni|ca|na|k|p)\d?o(?![a-z])", re.I)
_OXIDE_OF = {re.match("[a-z]+?(?=\\d?o)", k.lower()).group(): k for k in (
    "SiO2", "TiO2", "Al2O3", "Cr2O3", "FeO", "MnO", "MgO", "NiO", "CaO",
    "Na2O", "K2O", "P2O5")}


def _doubtful(header, unknown):
    """The unknown columns that may hold an oxide the points would then lack:
    a name like that of an oxide, an oxide or iron that no other column gives,
    or any of them where a major oxide is not found (as doubtful() in
    app/ui.js)."""
    has = {ALIASES.get(_normkey(h)) for h in header}
    if has & {"FeO", "FeO*", "Fe2O3", "Fe2O3*"}:
        has.add("FeO")
    if not has >= {"SiO2", "Al2O3", "MgO", "CaO"}:
        return unknown
    return [h for h in unknown if _is_oxide(h)
            or "FeO" not in has
            and re.search("fe(?![a-z])|fe[ot]|iron", h, re.I)
            or any(_OXIDE_OF[m.lower()] not in has
                   for m in _OXIDE_IN.findall(h))]


def _check_wt_percent(oxides):
    """An oxide over 100 wt% is a typing error (4916 for 49.16), not something
    to normalise away; the web application refuses it too."""
    for k, v in oxides.items():
        key = ALIASES.get(_normkey(k), str(k).strip())
        if key not in MW and key not in ("FeO*", "Fe2O3*"):
            continue                        # not read by the model (a ppm column, say)
        try:
            too_big = float(v) > DEFS["validation"]["oxide_max"]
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


# a line that starts with "#" is a comment, unless "#" heads the numbers of a table
_COMMENT = re.compile(r"[ \t]*#(?![ \t]*(no\.?|nr\.?|id)?[ ]*([,;\t])"
                      r"[^\r\n]*[^\s,;][^\r\n]*\2)", re.I)


def read_table(path, sheets=()):
    """[(name, rows)] of a CSV file, or of the sheets of a workbook that hold
    a table: those named, or the first one. Raises UsageError."""
    try:
        with open(path, "rb") as fh:
            data = fh.read()
    except OSError as exc:
        raise UsageError("cannot read %s: %s" % (path, exc.strerror or exc))
    if not data.startswith(b"PK\x03\x04"):
        if data.startswith(b"\xd0\xcf\x11\xe0"):
            raise UsageError("%s is a file of an older Excel; save it as .xlsx "
                             "or CSV" % path)
        lines, skip = _decode(data).splitlines(True), 0
        while skip < len(lines) and _COMMENT.match(lines[skip]):
            skip += 1
        return [(path, _table(path, lines, skip))]
    try:
        book = read_workbook(data)
    except WorkbookError as exc:
        raise UsageError("%s: %s" % (path, exc))
    if not book:
        raise UsageError("%s: the workbook has no cells with values" % path)
    tables = [t for t in book if _layout(t[1])]
    use = [t for t in tables if any(
        fnmatch.fnmatch(t[0].strip().lower(), s.strip().lower())
        for s in sheets)] if sheets else tables[:1] or book[:1]
    names = ", ".join("'%s'" % n for n, _ in tables)
    if not use:
        raise UsageError("%s: --sheet: the sheets with a table of oxides are %s"
                         % (path, names or "none"))
    if len(tables) > 1 and not sheets:
        sys.stderr.write("ohara: %s: sheet '%s' is read (--sheet chooses among "
                         "%s; --sheet \"*\" reads all)\n"
                         % (path, use[0][0], names))
    return [("%s, sheet %s" % (path, n) if len(book) > 1 else path, rows)
            for n, rows in use]


_UNIT = re.compile(r"[(\[]?(wt\.?[ -]?%|wt\.? ?percent|(mass|weight) ?%|%|ppm|ppb"
                   r"|[\u00b5\u03bc]g/g|mg/kg)[)\]]?$", re.I)
_PERCENT = re.compile(r"\W?(wt|mass|weight)?[. -]*%\W?$", re.I)
_ERROR = re.compile(r"\(?(\u00b1 ?|\+/- ?)?([12][ -]?(s|\u03c3|sigma|sd|s\.d\.|se|s\.e\.)"
                    r"|\u03c3|sigma|sd|s\.d\.|s\.?e\.?m\.?|e\.?s\.?d\.?"
                    r"|st(andar)?d?\.? ?(dev(iation)?|err(or)?)\.?|stdv|std"
                    r"|error|err\.?|uncertainty|uncert\.?|unc\.)"
                    r"( ?\([12] ?(s|\u03c3|sigma|sd)\))?\)?$|(\u00b1|\+/-)$", re.I)
_RELATIVE = re.compile(r"([12] ?)?rsd$|rel(\.|ative) ?(st(andar)?d?\.? ?dev(iation)?"
                       r"|error|err|dev|deviation|uncertainty)\.?$"
                       r"|(detection limits?|limits? of detection|det\.? ?lim\.?)$", re.I)
_SOME_MEAN = re.compile(r"(^|[\s_(\[])(average|avg|ave|mean)($|[\s_)\].:])", re.I)
# "Mean (n = 5)", "1s (%)"
_OF_N = re.compile(r"\s*[(\[]?\s*\bn\s*=\s*[0-9]+\s*[)\]]?$", re.I)
_IN_PERCENT = re.compile(r"^%\s*|\s*[(\[]?(%|pct)[)\]]?$", re.I)
_MINIMUM, _MAXIMUM, _AVERAGE = (re.compile(x, re.I) for x in (
    r"min(\.|imum)?$", r"max(\.|imum)?$", r"(average|avg?\.?|ave\.?|mean)$"))
_NUMBER = re.compile(r"[<~]?\s*[-+\u2212]?[0-9]*[.,]?[0-9]+$")
_LABEL = re.compile(r"(#|sample|name|label|id|analysis|spot|spectrum|run|exp|expt|experiment|[a-z]id"
                    r"|(dataset/)?point)"
                    r"([_\-.#]?(id|no\.?|nr|num|name|number|#))?$")


class _Column(int):
    """The place of a sample in a table with one sample per column."""


def _at(line):
    return "%s %d" % ("column" if isinstance(line, _Column) else "line", line)


def _is_label(name):
    k = re.sub(r"[_\-.:]+$", "", re.sub(r"\s+", "", name.lower()))
    return name.lower() in LABEL_COLUMNS or bool(_LABEL.match(k))


def _num(cell):
    """The number a cell starts with, else 0 (parseFloat in app/csv.js)."""
    m = re.match(r"\s*[-+]?([0-9]+\.?[0-9]*|\.[0-9]+)(e[-+]?[0-9]+)?", cell.replace(",", ".", 1),
                 re.I)
    return float(m.group()) if m else 0.0


def _is_number(cell):
    cell = cell.strip()
    return bool(_NUMBER.match(cell) or _WITH_ERROR.match(cell))


def _plain(cell):
    return cell.strip().translate(_SUBSCRIPTS)


def _get(cells, i):
    return cells[i] if i < len(cells) else ""


def _names_in(rows, j):
    return sum(len(c) > j and _is_oxide(c[j]) for _, c in rows[:200])


def _layout(rows):
    """("row", i) for a header row, ("col", j, end) for a table with one sample
    per column above row end, or None; as layout() in app/csv.js."""
    for i, (_, cells) in enumerate(rows[:60]):
        n = len({_plain(c).lower() for c in cells if _is_oxide(c)})
        if n > 1 and sum(map(_is_number, cells)) <= n:
            for j in range(3):  # a summary below the first, or one beside it
                if _names_in(rows[:i], j) > max(n, 2):
                    return "col", j, None if _names_in(rows[i:], j) else i
            return "row", i
    for j in range(3):
        if _names_in(rows, j) > 2:
            return "col", j, None
    return None


def _error_label(label):
    """3: a label of relative uncertainties, in %, or of detection limits,
    whose sum says nothing; 2: of uncertainties; 1: one that ends like that
    ("4451 2SD")."""
    bare = _IN_PERCENT.sub("", label)
    end = re.split(r"[\s_]", bare)[-1]
    if (_RELATIVE.match(bare) or _RELATIVE.match(end)
            or bare != label and _ERROR.match(bare)):
        return 3
    return 2 if _ERROR.match(label) else 1 if _ERROR.match(end) else 0


def _statistics(labels, table, names):
    """Which analyses are statistics of the others, by their labels:
    uncertainties (absolute ones: too little in sum for an analysis), minimum and maximum
    (where a table has both) with their average, and an average that is the
    mean of the analyses before it. One of analyses not listed is kept."""
    ox = [i for i, h in enumerate(names) if _is_oxide(h)]
    labels = [_OF_N.sub("", v.strip()) for v in labels]
    span = any(map(_MINIMUM.match, labels)) and any(map(_MAXIMUM.match, labels))
    run, closed, out = [], False, []

    def is_mean(r):
        same = 0
        for k in ox:
            if all(_is_number(_get(q, k)) for q in run + [r]):
                same += 1
                if abs(sum(_num(_get(q, k)) for q in run) / len(run)
                       - _num(_get(r, k))) >= 0.02:
                    return False
        return same > 1

    for name, r in zip(labels, table):
        total = sum(_num(_get(r, k)) for k in ox)
        average = _SOME_MEAN.search(name)
        error = _error_label(name)
        no = bool(error > 2 or error and total < 50 or error > 1 and span
                  or span and (_MINIMUM.match(name) or _MAXIMUM.match(name))
                  or span and run and _AVERAGE.match(name)
                  or average and len(run) > 1 and is_mean(r))
        if no:
            closed = True
        elif total and not average:
            if closed:
                run, closed = [], False
            run.append(r)
        out.append(no)
    return out


def _sets(rows, i):
    """[(name, columns, number of full analyses)] of the oxides given more
    than once in the header rows[i], as melt | feldspar | cations; or []."""
    head, sets, seen = [_plain(c) for c in rows[i][1]], [], set()
    for j, h in enumerate(head):
        if _is_oxide(h):
            if not sets or _same_oxide(h) in seen:
                sets.append([])
                seen = set()
            seen.add(_same_oxide(h))
            sets[-1].append(j)
    if len(sets) < 2 or len(sets[0]) < 3:
        return []
    out, used = [], set()
    for n, at in enumerate(sets):
        name, start = "", sets[n - 1][-1] + 1 if n else 1
        for _, cells in reversed(rows[:i]):
            name = name or next((c for c in map(_plain, cells[start:at[-1] + 1])
                                 if c and not _UNIT.match(c)), "")
        name = name[:40]
        if not name or name.lower() in used or _is_oxide("SiO2 (%s)" % name):
            name = "set %d" % (n + 1)
        used.add(name.lower())
        out.append((name, at, sum(
            sum(_num(_get(c, j)) for j in at) >= 50 for _, c in rows[i + 1:])))
    return out


def _words(cells, start, end):
    return len({c.strip() for c in cells[start:end]
                if c.strip() and not _is_number(c)})


def _sections(body, j, end):
    """The rows of a turned table with its names in column j and its samples
    up to column end, cut where the oxides begin again: after the nearest gap,
    or at a row of words just above."""
    keys = [_plain(_get(c, j)).lower() for _, c in body]
    line = [n for n, _ in body]
    cuts, seen, last = [0], set(), 0

    def count(start):
        n = set()
        for h in keys[start:]:
            if _is_oxide(h):
                if h in n:
                    break
                n.add(h)
        return len(n)

    for i, h in enumerate(keys):
        if not _is_oxide(h):
            continue
        if h in seen and count(i) > 2:
            cut = i
            while cut > last + 1 and line[cut] == line[cut - 1] + 1:
                cut -= 1
            if cut == last + 1 and line[cut] == line[last] + 1:
                cut = i - 1 if i - 1 > last and _words(
                    body[i - 1][1], j + 1, end) else i
            cuts.append(cut)
            seen = set()
        seen.add(h)
        last = i
    return [body[a:b] for a, b in zip(cuts, cuts[1:] + [len(body)])]


def _turn(rows, j):
    """(rows, statistics, groups and copies left out): a table with one sample
    per column as one with a sample per row; as turn() in app/csv.js."""
    width = max(len(c) for _, c in rows)
    starts = [j] + [k for k in range(j + 1, width) if _names_in(rows, k) > 2]
    names, at, errors, blocks, line = [], {}, 0, [], None
    for start, end in zip(starts, starts[1:] + [width]):
        body = [(n, c) for n, c in rows if any(          # no title, no units
            v.strip() and not _PERCENT.match(v.strip())
            for v in c[start + 1:end])]
        if not _names_in(body, start):
            continue
        line = line or body[0][0]
        for part in _sections(body, start, end):
            heads = [_plain(_get(c, start)) or _plain(_get(c, j))
                     for _, c in part]
            first = next(i for i, (_, c) in enumerate(part)
                         if _is_oxide(_get(c, start)))
            lab = next((i for i, h in enumerate(heads) if h and _is_label(h)),
                       None)
            if lab is None and first:
                lab = max(range(first),
                          key=lambda i: _words(part[i][1], start + 1, end))
            count, to = {}, []
            for i, (n, c) in enumerate(part):
                h = "label" if i == lab else _plain(_get(c, start)) or "row %d" % n
                key = h.lower()
                count[key] = count.get(key, 0) + 1
                key = key, count[key]
                if key not in at:
                    at[key] = len(names)
                    names.append(h)
                to.append(at[key])
            table = []
            for k in range(start + 1, end):
                cells = [""] * len(names)
                for i, (_, c) in zip(to, part):
                    cells[i] = _get(c, k)
                table.append((_Column(k + 1), cells))
            own = None if lab is None else to[lab]
            labels = ["" if lab is None else _get(part[lab][1], k)
                      for k in range(start + 1, end)]
            ox = [i for i, h in enumerate(names) if _is_oxide(h)]
            full = any(sum(_num(c[i]) for i in ox) >= 50 for _, c in table)
            block, last, n, filled = [], "", 1, False
            head = "" if lab is None else _plain(_get(part[lab][1], start))
            if (_is_label(head) or _is_number(head)
                    or head.lower() in ("oxide", "oxides")):
                head = ""
            for no, name, row in zip(_statistics(
                    labels, [c for _, c in table], names), labels, table):
                some = any(c.strip() for c in row[1])
                if name.strip():
                    last, n = "" if no else name.strip(), 1
                elif last and some:                      # merged cells
                    n, filled = n + 1, True
                    row[1][at["label", 1]] = "%s %d" % (last, n)
                if no:
                    errors += 1
                elif some:                               # "HR" over 29 samples
                    block.append((row[0], [
                        v or (getattr(v, "text", "") if i != own
                              and not _is_oxide(names[i]) else "")
                        for i, v in enumerate(row[1])], last))
            if block:
                blocks.append((full, block if filled else
                               [(n, c, head) for n, c, _ in block]))
    if not blocks:
        return None
    kept = [b for full, b in blocks if full] or [b for _, b in blocks]
    # the same column again further down: copied there for a calculation
    had, out, copies = set(), [], 0
    ox = [i for i, h in enumerate(names) if _is_oxide(h)]
    for n, c, g in (row for b in kept for row in b):
        key = int(n), tuple(_num(_get(c, i)) for i in ox)
        if key in had:
            copies += 1
            continue
        if any(key[1]):
            had.add(key)
        out.append((n, c + [""] * (len(names) - len(c)), g))
    groups = {g for _, _, g in out if g}
    if 1 < len(groups) <= len(out) / 2 and "group" not in map(str.lower, names):
        names.append("group")
        out = [(n, c + [g], g) for n, c, g in out]
    return ([(line, names)] + [(n, c) for n, c, _ in out],
            errors, len(blocks) - len(kept), copies)


def _same_oxide(h):
    """The name without its unit: 'SiO2 (wt.%)' and 'SiO2 wt%' are sio2."""
    return re.sub(r"[\[(](wt|mass|%)[^)\]]*[)\]]|(wt\.?|mass)?%$", "",
                  re.sub(r"\s+", "", _plain(h).lower()))


def _reheaded(rows, used, sets):
    """A header row that comes again below: the rows after it follow its own
    order of the oxides. -> (rows, places of headers with another order)."""
    head = [_plain(h) for h in rows[0][1]]
    cols = [j for j, u in enumerate(used) if u]
    where = {_same_oxide(head[j]): j for j in cols}
    lo, hi = (cols[0], cols[-1]) if sets else (0, 10 ** 9)
    out, moved, move, after = [], [], None, False
    for line, r in rows[1:]:
        found = [(_same_oxide(c), j) for j, c in enumerate(r)
                 if lo <= j <= hi and _is_oxide(c)]
        at = dict(found)
        no_numbers = not any(_is_number(_get(r, j)) for j in cols)
        if len(found) > 2 and len(at) == len(found) and no_numbers:
            move = None if len(at) == len(cols) and all(
                where.get(k) == j for k, j in at.items()) else at
            if move:
                moved.append(line)
                names = {k: _plain(r[j]) for k, j in found}
            after = True
            continue
        if (after and no_numbers
                and sum(bool(_UNIT.match(c.strip())) for c in r) > 1):
            after = False
            continue
        after = False
        if move:
            s = list(r)
            for j in cols + list(move.values()):
                if j < len(s):
                    s[j] = ""
            for k, j in move.items():
                c = _get(r, j)
                if k not in where:
                    if not c.strip():
                        continue
                    where[k] = len(head)
                    head.append(names[k])
                s += [""] * (where[k] + 1 - len(s))
                s[where[k]] = c
            r = s
        out.append((line, r))
    return [(rows[0][0], head)] + out, moved


def _headings(rows, above, ox):
    """Section headings (Peridotites | Gabbros), rows with one text alone, as
    a column "group" of the rows below them -> (rows, how many), or None: as
    headings() in app/csv.js."""
    first = max(1, ox.index(True) if True in ox else 0)
    width = len(rows[0][1])

    def title(r):
        c = [x for x in r if x.strip()]
        t = _plain(c[0]) if len(c) == 1 else ""
        return t if (t and len(t) <= 60 and not _is_number(t)
                     and any(x.strip() for x in r[:first])) else ""

    if any(_plain(h).lower() == "group" for h in rows[0][1]):
        return None
    now = title(above)
    if re.match(r"(suppl\S* |online )?(table|appendix|data)\b", now, re.I):
        now = ""
    drop, at = set(), None
    top, used, n, out = now, [], 0, [(rows[0][0], list(rows[0][1]) + ["group"])]
    for line, r in rows[1:]:
        t = title(r)
        if t:
            top = now = t
            at = len(out)                       # stays, as a row without values, unless used
            out.append((line, list(r) + [""] * (width - len(r)) + [""]))
            continue
        out.append((line, r if len(r) > width else
                    list(r) + [""] * (width - len(r)) + [now]))
        if any(u and _is_number(_get(r, j)) for j, u in enumerate(ox)):
            n += 1
            if top:
                used.append(top)
                top = ""
                if at is not None:
                    drop.add(at)
    if (len({t.lower() for t in used}) < 2 or len(used) * 2 > n
            or sum(bool(re.search("[a-z\u00c0-\u024f]{4}", t, re.I))
                   for t in used) * 2 < len(used)):
        return None
    return [r for i, r in enumerate(out) if i not in drop], len(used)


def _arrange(rows, choice=None):
    """[(place, cells)] of a table as published -> the same with one header
    row above the analyses, and notes on what was left out. As arrange() in
    app/csv.js: titles, samples in columns, a row of units, error columns with
    the same name, statistics, several sets of oxides (choice: the name or
    number of the one to read)."""
    at, notes, errors = _layout(rows), [], 0
    turned = at and at[0] == "col" and _turn(rows[:at[2]], at[1])
    if not at or at[0] == "col" and not turned:
        return rows, []
    if turned:
        out, errors, blocks, copies = turned
        if at[2]:
            notes.append("another table, from line %s down, is not read"
                         % rows[at[2]][0])
        if copies:
            notes.append("%d column(s) that come again further down with the "
                         "same oxide values are read once" % copies)
        if blocks:
            notes.append("%d group(s) without a full analysis (cations, "
                         "moles) left out" % blocks)
    else:
        out, sets = rows[at[1]:], _sets(rows, at[1])
        if sets:
            keys = [k for n, s in enumerate(sets, 1)
                    for k in (str(n), s[0].lower())]
            if choice and choice.lower() not in keys:
                raise UsageError("--set: the sets of oxides are " + ", ".join(
                    "%d '%s'" % (n, s[0]) for n, s in enumerate(sets, 1)))
            use = keys.index(choice.lower()) // 2 if choice else next(
                (n for n, s in enumerate(sets) if s[2]), 0)
            head = [_plain(c) for c in out[0][1]]
            for n, (name, cols, _) in enumerate(sets):
                for j in cols if n != use else ():
                    head[j] += " (%s)" % name
            out = [(out[0][0], head)] + out[1:]
            notes.append("of %d sets of oxides, '%s' is read (--set chooses "
                         "another: %s)" % (len(sets), sets[use][0], ", ".join(
                             "%d '%s'" % (n, s[0]) for n, s in
                             enumerate(sets, 1) if s[2] and n != use + 1) or "-"))
    line, head = out[0]
    head = [_plain(h) for h in head]
    first = list(head)
    ox = [_is_oxide(h) for h in head]
    units = [c.strip() for c in out[1][1]] if len(out) > 1 else []
    if any(u and o for u, o in zip(units, ox)) and all(
            not u or _UNIT.match(u) for u, o in zip(units, ox) if o):
        # an oxide in ppm must not be read as wt%
        head = [h if not (o and u) or re.search("%|percent", u, re.I)
                else "%s (%s)" % (h, u.strip("()[]"))
                for h, o, u in zip(head, ox, units + [""] * len(head))]
        del out[1]
    if not turned:
        out, moved = _reheaded(out, ox, bool(sets))
        ox += [True] * (len(out[0][1]) - len(head))
        head += out[0][1][len(head):]
        first += head[len(first):]
        if moved:
            notes.append("the header comes again with other columns in line%s "
                         "%s, and the rows below follow it" % (
                             "s" if len(moved) > 1 else "",
                             ", ".join(map(str, moved[:3]))
                             + (", ..." if len(moved) > 3 else "")))
        lab = next((i for i, h in enumerate(first) if h and _is_label(h)),
                   None if ox[0] else 0)
        if lab is not None:
            # or in another column before the oxides, where that is empty
            before = ox.index(True) if True in ox else 0
            no = _statistics([_get(c, lab).strip() or next(
                (v for v in c[:before] if v.strip()), "") for _, c in out[1:]],
                             [c for _, c in out[1:]], first)
            out = out[:1] + [r for r, n in zip(out[1:], no) if not n]
            errors = sum(no)
        headed = _headings(out, rows[at[1] - 1][1] if at[1] else [], ox)
        if headed:
            out = headed[0]
            for row in (head, first):
                row.append("group")
            ox.append(False)
            notes.append("%d section headings are read as the column group"
                         % headed[1])
    if errors:
        notes.append("%d %s(s) of uncertainties or statistics left out" % (
            errors, "column" if turned else "row"))
    lower, seen, last = [h.lower() for h in first], set(), ""
    for i, h in enumerate(head):
        name, n = h, 2
        if ox[i]:                           # an oxide given twice is an error
            last = h
        else:
            if h and last and lower.count(h.lower()) > 1:
                name = "%s (%s)" % (h, last)
            while name and name.lower() in seen:
                name, n = "%s (%d)" % (h, n), n + 1
        head[i] = name
        seen.add(name.lower())
    out[0] = (line, head)
    return out, notes


def _table(path, lines, skip):
    """[(line number, cells)] without blank lines. The delimiter is that of
    the first line, unless it is a title and another one gives a table."""
    text, found = "".join(lines[skip:]), None
    for d in [_delimiter(lines[skip]) if skip < len(lines) else ","] + list(",;\t"):
        reader, rows = csv.reader(io.StringIO(text, newline=""), delimiter=d), []
        try:
            for cells in reader:
                cells = ["" if c[:1] == "#" and _SHEET_ERROR.match(c) else c
                         for c in cells]
                if any(c.strip() for c in cells):
                    rows.append((reader.line_num + skip, cells))
        except csv.Error as exc:
            if found is None:
                raise UsageError("%s line %d: %s" % (
                    path, reader.line_num + skip, exc))
            continue
        if found is None:
            found = rows
        if _layout(rows):
            return rows
    return found


def read_rows(path, table, patterns, lenient, choice=None):
    """Yield (line_no, label, oxides, row_options, own) of a table: own holds
    the descriptive columns; oxides is None for a row without any oxide value.
    Raises UsageError for problems of the header."""
    if not table:
        raise UsageError("%s is empty" % path)
    top = table[0][0]
    table, notes = _arrange(table, choice)
    for note in notes:
        sys.stderr.write("ohara: %s: %s\n" % (path, note))
    header, table, unnamed = [_plain(c) for c in table[0][1]], table[1:], 0
    filled = {i for _, c in table for i, v in enumerate(c) if v.strip()}
    for i, h in enumerate(header):              # as parseObjects() in app/csv.js
        if not h and i in filled:
            unnamed += 1
            header[i] = "unnamed %d" % unnamed if unnamed > 1 else ""
    if not any(map(_is_oxide, header)):
        raise UsageError("%s line %d: no oxide column in the header line, and "
                         "no table with one sample per column"
                         % (path, top))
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
    if label_col is None:
        label_col = next((i for i, h in enumerate(header)
                          if h and _is_label(h)), None)
    if label_col is None and unnamed and not header[0]:
        label_col = 0                           # sample names without a heading
    use = [i for i, h in enumerate(header)
           if h and i != label_col and not _is_ignored(h, patterns)]
    nameless = [i for i, h in enumerate(header)
                if i in filled and i != label_col
                and (not h or h.startswith("unnamed "))]
    if nameless and not lenient and _doubtful(header, [header[nameless[0]]]):
        i = nameless[0]
        raise UsageError(
            "%s: column %d has values (%s) but is without a name. Name it, or "
            "use --lenient." % (path, i + 1, next(
                "'%s'" % c[i].strip() for _, c in table if _get(c, i).strip())))
    bad = unknown_columns([header[i] for i in use])
    ask = bad and not lenient and _doubtful(header, [c for c, _ in bad])
    if bad and not lenient and not ask:
        use = [i for i in use if header[i] not in {c for c, _ in bad}]
        sys.stderr.write("ohara: %s: %d column(s) kept as descriptive: %s%s\n"
                         % (path, len(bad), ", ".join(c for c, _ in bad[:3]),
                            " and %d more" % (len(bad) - 3) if len(bad) > 3
                            else ""))
    if ask:
        # checked once on the header, so a typo is one clear message
        # rather than the same error on every row
        bad = [(c, h) for c, h in bad if c in ask]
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
    if not table:
        raise UsageError("%s has a header but no analyses" % path)
    beside = []                                 # values given with their uncertainty
    for line, row in table:
        if len(row) > len(header):
            yield line, None, InputError(
                "%d fields but the header has %d (unquoted comma?)"
                % (len(row), len(header))), {}, {}
            continue
        label = (row[label_col].strip() if label_col is not None
                 and label_col < len(row) else "") or _at(line)
        if oxides and not any(row[i].strip() for i in oxides
                              if i < len(row)):
            yield line, label, None, {}, {}
            continue
        ox = {header[i]: _value(row[i]) for i in use if i < len(row)}
        for i in oxides:
            if i < len(row) and _WITH_ERROR.match(row[i].strip()):
                beside.append(row[i].strip())
        row = [_decimal_comma(v) for v in row]
        own = {h: row[i].strip() if i < len(row) else ""
               for i, h in own_cols}
        try:
            opts = _row_options(row, opt_cols, _at(line))
        except InputError as exc:
            yield line, label, exc, {}, {}
            continue
        yield line, label, ox, opts, own
    if beside:
        sys.stderr.write("ohara: %s: the uncertainty in %d value(s) such as %s "
                         "is not used\n" % (path, len(beside), beside[0]))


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
                                     "left_percent", "yoder_tilley_group",
                                     "projection"],
                 [[_csv_text(r["label"])]
                  + ["%.4f" % (p["components"][k] + 0.0) for k in keys]
                  + ["%.5f" % (v + 0.0) for v in p["xy"]]
                  + ["%.2f" % p["condition_number"], "%.2f" % (100 * p["left"]),
                     r["yoder_tilley_group"], p["title"]] for r, p, _ in rows],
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
    sys.stderr.write("ohara: %d %s(s) %s (%s%s)\n" % (
        len(at), "column" if at[0].split()[-2] == "column" else "row", text,
        ", ".join(at[:3]), ", ..." if len(at) > 3 else ""))


def _err(msg):
    sys.stderr.write("ohara: error: %s\n" % msg)


def main(argv=None):
    ap = argparse.ArgumentParser(prog="ohara", description="O'Hara basalt-"
                                 "tetrahedron projection calculator")
    ap.add_argument("--oxides", help="comma-separated OXIDE=wt%% pairs")
    ap.add_argument("--csv", nargs="+", action="extend", metavar="FILE",
                    help="CSV files or Excel workbooks (.xlsx), one analysis "
                         "per row or per column; *.csv works too")
    ap.add_argument("--sheet", action="append", default=[], metavar="NAME",
                    help="sheet of a workbook to read (repeatable; \"*\" for "
                         "all with a table of oxides); default: the first one")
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
    ap.add_argument("--set", metavar="NAME",
                    help="with --csv: which set of oxides to read, by name or "
                         "number, in a table that gives several per row (melt "
                         "and feldspar, say)")
    ap.add_argument("--complete", action="store_true",
                    help="with --csv: leave out rows without a value for "
                         "SiO2, Al2O3, MgO or CaO (otherwise read as 0)")
    ap.add_argument("--unique", action="store_true",
                    help="with --csv: leave out analyses with the oxide values "
                         "of an earlier one, in the same file or another")
    ap.add_argument("--totals", nargs=2, type=float, metavar=("MIN", "MAX"),
                    help="with --csv: leave out analyses whose oxides, without "
                         "H2O and CO2, add up to less or more (wt%%; default "
                         "%g %g)" % tuple(TOTALS))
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
                for name, table in read_table(path, args.sheet):
                    samples.extend(row + (name,) for row in read_rows(
                        name, table, patterns, args.lenient, args.set))
    except UsageError as exc:
        _err(exc)
        return 2

    out, steps, owns, failures, empty = [], [], [], 0, []
    several = len({row[5] for row in samples}) > 1
    has, partial = {}, []                   # major oxides of each file
    first, again = {}, []                   # oxide values already read
    for line, _, ox, _, _, path in samples:
        if line and isinstance(ox, dict):
            has.setdefault(path, set()).update(_given(ox))
    for line, label, ox, row_opts, own, path in samples:
        where = ("%s %s" % (path, _at(line))) if line else "--oxides"
        if ox is None:
            empty.append(where if several else _at(line))
            continue
        try:
            if isinstance(ox, InputError):
                raise ox
            _check_wt_percent(ox)
            if line:                                  # as in the workbench
                low, high = args.totals or TOTALS
                s = round(sum(v for k, v in parse_oxides(
                    ox, lenient=args.lenient)[0].items()
                    if k not in VOLATILES), 6)
                if s < low:
                    raise InputError("the oxides add up to less than %g wt%%%s"
                                     % (low, ": not a full analysis"
                                        if low <= TOTALS[0] else ""))
                if s > high:
                    raise InputError("the oxides add up to more than %g wt%%%s"
                                     % (high, ": not an analysis in wt%"
                                        if high >= TOTALS[1] else ""))
            if line and _given(ox) != has[path]:
                partial.append(where if several else _at(line))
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
        values = tuple(sorted((k, v) for k, v in comp.oxides.items() if v))
        if line and len(values) > 4:
            key = values, tuple(sorted(row_opts.items()))
            one = first.setdefault(key, (path, line))
            if one != (path, line):
                file = os.path.basename(path) + " " if several else ""
                again.append("%s%s as %s%s" % (
                    file, _at(line), "" if one[0] == path else
                    os.path.basename(one[0]) + " ", _at(one[1])))
                if args.unique:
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
            rep["csv_%s" % _at(line).split()[0]] = line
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
    iron = sum(any("difference between the total iron" in a
                   for a in r["assumptions"]) for r in out)
    if iron and args.csv:
        sys.stderr.write("ohara: %d analysis(es) with total iron beside FeO or "
                         "Fe2O3 alone; the other one is the difference\n" % iron)
    near = [r["label"] for r in out for p in r["projections"]
            if p.get("left", 1) < LEFT_WARN]
    if near and args.table:
        sys.stderr.write("ohara: %d point(s) almost the projection point itself"
                         " (%s%s): less than 10 %% of the composition is left, "
                         "so the position is mostly analytical error; see "
                         "left_percent\n" % (len(near), ", ".join(near[:3]),
                                             ", ..." if len(near) > 3 else ""))
    for path, given in has.items():
        lack = [k for k in ("SiO2", "Al2O3", "MgO", "CaO") if k not in given]
        if given and lack:
            sys.stderr.write("ohara: no value for %s in any row%s, read as 0\n"
                             % (" or ".join(lack), " of " + path if several
                                else ""))
    if partial:
        _lines("without a value for a major oxide " + (
            "left out" if args.complete else "read as 0"), partial)
    if again:
        sys.stderr.write("ohara: %d analysis(es) with the oxide values of an "
                         "earlier one%s (%s%s)\n" % (
                             len(again), " left out" if args.unique else
                             "; --unique leaves them out",
                             ", ".join(again[:3]), ", ..." if len(again) > 3
                             else ""))
    if failures:
        sys.stderr.write("ohara: %d problem(s) reported above; %d sample(s) "
                         "computed\n" % (failures, len(out)))
    return 1 if failures or not out else 0


if __name__ == "__main__":
    sys.exit(main())
