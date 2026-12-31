"""Reads the cells of an Excel workbook (.xlsx, .xlsm), as app/xlsx.js does:
the visible sheets, stored results of formulas, no external library."""
from __future__ import annotations

import io
import re
import xml.etree.ElementTree as ET
import zipfile
import zlib
from decimal import Decimal

MAX = 100 * 10 ** 6         # inflated bytes of one part: far above any table


class WorkbookError(Exception):
    pass


def _tag(el):
    return el.tag.rsplit("}", 1)[-1]


def _text(el):
    """The runs of a string joined (SiO + subscript 2), without phonetic guides."""
    if _tag(el) == "rPh":
        return ""
    return (el.text or "") if _tag(el) == "t" else "".join(map(_text, el))


def _column(ref):
    """'AB12' -> 27, or None."""
    m, c = re.match("[A-Z]+", ref or ""), 0
    for ch in m.group() if m else "":
        c = c * 26 + ord(ch) - 64
    return c - 1 if m else None


def _cell(c, strings):
    v = next((x for x in c if _tag(x) == "v"), None)
    s, t = (v.text or "") if v is not None else "", c.get("t")
    if t == "s":
        s = strings[int(s)] if s.isdigit() and int(s) < len(strings) else ""
    elif t == "inlineStr":
        s = _text(c)
    elif t == "b":
        s = "TRUE" if s == "1" else "FALSE"
    elif t == "e":                              # #N/A, #DIV/0!: no value
        s = ""
    elif t != "str" and s:                      # 49.160000000000004
        try:
            f = float("%.12g" % float(s))
            s = (re.sub(r"\.0$", "", format(Decimal(repr(f)), "f"))
                 if f == 0 or 1e-6 <= abs(f) < 1e21      # as JavaScript writes it
                 else re.sub(r"e([-+])0", r"e\1", repr(f)))
        except ValueError:
            pass
    return re.sub(r"\s+", " ", s).strip()


class Covered(str):
    """The empty cell under a text merged over several columns, which stands
    for each of them ("HR" over 29 samples): .text."""
    text = ""


def _elements(zf, name, *tags):
    """The elements of these names one after the other, each freed after use."""
    if zf.getinfo(name).file_size > MAX:
        raise WorkbookError("the sheet is too large")
    with zf.open(name) as fh:
        for _, el in ET.iterparse(fh):
            if _tag(el) in tags:
                yield el
                el.clear()


def _rows(zf, name, strings):
    """[(row number, cells)] without blank rows."""
    rows, at, merged = [], 0, []
    for r in _elements(zf, name, "row", "mergeCell"):
        if _tag(r) == "mergeCell":
            merged.append((r.get("ref") or "").split(":"))
            continue
        at = int(r.get("r") or 0) or at + 1
        cells, j = {}, -1
        for c in r:
            if _tag(c) == "c":
                k = _column(c.get("r"))
                j = j + 1 if k is None else k
                cells[j] = _cell(c, strings)
        last = max((k for k, v in cells.items() if v), default=-1)
        if last >= 0:
            rows.append((at, [cells.get(k, "") for k in range(last + 1)]))
    # notes to the right of the last heading are a column without a name
    w = max((len(c) for _, c in rows), default=0)
    rows = [(n, c + [""] * (w - len(c)) if w < 1000 else c) for n, c in rows]
    cells = dict(rows)
    for ref in merged:
        m = [re.match(r"[A-Z]+(\d+)$", x) for x in ref]
        if len(m) != 2 or not all(m) or m[0][1] != m[1][1]:
            continue
        c, a = cells.get(int(m[0][1]), []), _column(ref[0])
        if a < len(c) and c[a] and not _is_float(c[a]):
            for j in range(a + 1, min(_column(ref[1]) + 1, len(c))):
                if not c[j]:
                    c[j] = Covered()
                    c[j].text = c[a]
    return rows


def _is_float(s):
    try:
        return float(s) == float(s)
    except ValueError:
        return False


def read(data):
    """[(sheet name, rows)] of the visible sheets with cells."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            files, book = set(zf.namelist()), "xl/workbook.xml"
            if book not in files:
                raise WorkbookError("not an Excel workbook")
            rels, target, strings = "xl/_rels/workbook.xml.rels", {}, []
            if rels in files:
                for r in _elements(zf, rels, "Relationship"):
                    target[r.get("Id")] = "xl/" + re.sub(
                        "^/xl/|^/", "", r.get("Target") or "")
            if "xl/sharedStrings.xml" in files:
                strings = [_text(s) for s in
                           _elements(zf, "xl/sharedStrings.xml", "si")]
            out = []
            for s in list(_sheets(zf, book)):
                name = target.get(s[1])
                if name in files:
                    out.append((s[0], _rows(zf, name, strings)))
            return [(n, r) for n, r in out if r]
    except zipfile.BadZipFile:
        raise WorkbookError("the workbook is incomplete or damaged")
    except (ET.ParseError, zlib.error, EOFError, ValueError, KeyError,
            NotImplementedError, RuntimeError):
        raise WorkbookError("the workbook is damaged")


def _sheets(zf, book):
    for s in _elements(zf, book, "sheet"):
        if "idden" not in (s.get("state") or ""):
            yield s.get("name") or "", next(
                (v for k, v in s.attrib.items() if k.endswith("}id")), None)
