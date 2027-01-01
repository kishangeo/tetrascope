"""Command-line behaviour: clean one-line errors (never a traceback), the
documented exit codes, CSV line numbers, strict column names."""
import contextlib
import csv
import io
import json
import os
import subprocess
import sys
import tempfile
import zipfile

from ohara.cli import main

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def cli(*args):
    """In this process, which saves a start of Python for each call; an
    exception that main() lets through fails the test. The tests that need
    a process of their own (bytes, encodings) start one."""
    out, err, was = io.StringIO(), io.StringIO(), os.getcwd()
    os.chdir(ROOT)
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                rc = main(list(args))
            except SystemExit as exc:            # argparse
                rc = exc.code
    finally:
        os.chdir(was)
    return rc or 0, out.getvalue(), err.getvalue()


def test_rows_without_oxides_and_utf8_output():
    path = _csv("label,SiO2,MgO,CaO,Sr(PPM)\nKr\u00fdsuv\u00edk,49,9,11,\nB,,,,350\nC,,,,\n")
    try:
        p = subprocess.run([sys.executable, "-m", "ohara.cli", "--csv", path, "--lenient", "--table"],
                           cwd=ROOT, capture_output=True)
        assert p.returncode == 0, p.stderr
        assert len(p.stdout.splitlines()) == 2 and "Kr\u00fdsuv\u00edk" in p.stdout.decode("utf-8")
        assert b"2 row(s) without oxide values left out (line 3, line 4)" in p.stderr
    finally:
        os.remove(path)
    path = _csv("label,SiO2,MgO\nB,,\n")
    try:
        assert cli("--csv", path)[0] == 1        # nothing calculated is not a success
    finally:
        os.remove(path)


def _csv(text):
    fd, path = tempfile.mkstemp(suffix=".csv")
    with os.fdopen(fd, "w", newline="", encoding="utf-8") as fh:
        fh.write(text)
    return path


def test_ok():
    rc, out, _ = cli("--oxides", "SiO2=43.19,Al2O3=36.65,CaO=20.16",
                     "--projection", "cmas_ol_CS_MS_A", "--json")
    assert rc == 0
    c = json.loads(out)["projections"][0]["components"]
    assert abs(c["CS"] - 27.73) < 0.05


def test_bad_oxides_are_usage_errors():
    for arg, needle in (("SiO2=50,MgO=abc", "not a number"),
                        ("SiO2=50,MgO", "OXIDE=value"),
                        ("Si02=50,MgO=40", "did you mean SiO2"),
                        ("SiO2=-1,MgO=40", "negative")):
        rc, _, err = cli("--oxides", arg)
        assert rc == 2 and needle in err, (arg, err)


def test_bad_options():
    assert cli("--oxides", "SiO2=50,MgO=40", "--projection", "nope")[0] == 2
    assert cli("--oxides", "SiO2=50,MgO=40", "--fe-ratio", "2")[0] == 2
    assert cli()[0] == 2
    assert cli("--csv", os.path.join(ROOT, "no_such_file.csv"))[0] == 2


def test_csv_rows_report_line_numbers_and_continue():
    path = _csv('label,SiO2,MgO,CaO\nok,50,20,10\nneg,-3,20,10\n'
                '"quoted, label",51,19,9\nbad,abc,1,1\nwide,50,20,10,99\n')
    rc, out, err = cli("--csv", path, "--projection", "cmas_ol_CS_MS_A", "--json")
    assert rc == 1
    for n in (3, 5, 6):
        assert "line %d" % n in err, err
    labels = [r["label"] for r in json.loads(out)]
    assert labels == ["ok", "quoted, label"], labels


def test_csv_unknown_header_is_one_clear_error():
    path = _csv("label,Si02,MgO,CaO\nx,50,40,20\n")
    rc, _, err = cli("--csv", path)
    assert rc == 2 and "Si02" in err and "did you mean SiO2" in err
    rc, out, err = cli("--csv", path, "--lenient", "--projection", "cmas_ol_CS_MS_A")
    assert rc == 0 and "ignored unrecognised column 'Si02'" in out


def test_only_columns_that_may_be_an_oxide_are_refused():
    """Cations, probe settings and trace elements are descriptive; an oxide or
    iron that no other column gives is not dropped in silence."""
    row = "p1,50,14,10,9,11,1.8,3,7"
    rc, out, err = cli("--csv", _csv("Point,SiO2 wt%,Al2O3,FeO,MgO,CaO,Si,Beam X,MgO(Norm%)\n" + row), "--table")
    assert rc == 0 and "\np1," in out and "3 column(s) kept as descriptive: Si, Beam X, MgO(Norm%)" in err, err
    for name in ("MnO new", "Si02", "Na2O(Norm%)"):
        rc, _, err = cli("--csv", _csv("Point,SiO2 wt%,Al2O3,FeO,MgO,CaO,Si,Beam X," + name + "\n" + row))
        assert rc == 2 and "'%s'" % name in err and "Beam X" not in err, err
    rc, _, err = cli("--csv", _csv("Point,SiO2,Al2O3,Fe tot,MgO,CaO,Si,Beam X,Y\n" + row))
    assert rc == 2 and "'Fe tot'" in err and "'Si'" not in err, err


def test_csv_template_is_valid():
    """The template users download must import cleanly: strict headers,
    every row computed, no warnings about the analyses."""
    rc, out, err = cli("--csv", "app/tetrascope_template.csv",
                       "--projection", "cmas_ol_CS_MS_A", "--json")
    assert rc == 0 and not err, err
    rows = json.loads(out)
    assert len(rows) == 3
    for r in rows:
        assert not r["projections"][0]["warnings"], r["label"]
        assert not any(a.startswith("WARNING") for a in r["assumptions"]), r["label"]


def test_csv_comment_lines_duplicate_headers_and_row_options():
    rows = ("# exported from the lab sheet\n# second comment\n"
            "label,SiO2,Al2O3,FeOT,MgO,CaO,Na2O,fe_ratio,plag_mode\n"
            "a,49,14,11,10,11,2.2,0.10,plag\n"
            "b,49,14,11,10,11,2.2,,ab\n"
            "c,49,14,11,10,11,2.2,abc,plag\n")
    rc, out, err = cli("--csv", _csv(rows), "--json",
                       "--projection", "cmas_ol_CS_MS_A")
    assert rc == 1                       # row c has a bad fe_ratio
    assert "line 6" in err, err          # line numbers count the comments
    got = {r["label"]: r for r in json.loads(out)}
    assert set(got) == {"a", "b"}
    assert any("= 0.100" in a for a in got["a"]["assumptions"])
    assert any("= 0.150" in a for a in got["b"]["assumptions"])
    rc, _, err = cli("--csv", _csv("label,SiO2,sio2,MgO\na,50,1,40\n"))
    assert rc == 2 and "more than once" in err, err


def test_vertex_weights_option():
    args = ["--oxides", "SiO2=48.5,Al2O3=13,FeO=11,MgO=8,CaO=10.5,Na2O=2.1",
            "--projection", "basalt_ab_Di_Ol_Qz", "--json"]
    _, a, _ = cli(*args)
    _, b, _ = cli(*(args + ["--vertex-weights", "femg"]))
    ol = [json.loads(x)["projections"][0]["components"]["Ol"] for x in (a, b)]
    assert ol[1] > ol[0], ol
    rc, _, _ = cli(*(args + ["--vertex-weights", "nope"]))
    assert rc == 2


def test_table2_with_ignored_columns():
    rc, out, _ = cli("--csv", "data/yoder_tilley_1962_table2.csv",
                     "--ignore-columns", "n_*", "--projection", "cmas_ol_CS_MS_A",
                     "--json")
    assert rc == 0 and len(json.loads(out)) == 25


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


def test_python_m_ohara():
    """`python -m ohara` works from a fresh download, without installing the package."""
    p = subprocess.run([sys.executable, "-m", "ohara", "--oxides", "SiO2=43.19,Al2O3=36.65,CaO=20.16",
                        "--projection", "cmas_ol_CS_MS_A", "--json"], cwd=ROOT, capture_output=True, text=True)
    assert p.returncode == 0, p.stderr
    assert json.loads(p.stdout)["projections"][0]["components"]


def _bytes(data):
    fd, path = tempfile.mkstemp(suffix=".csv")
    with os.fdopen(fd, "wb") as fh:
        fh.write(data)
    return path


def _components(path, *args):
    rc, out, err = cli("--csv", path, "--projection", "cmas_ol_CS_MS_A", "--json", *args)
    assert rc == 0, err
    return json.loads(out)[0]


def test_csv_encodings_and_separators():
    """UTF-8, Windows-1252 and UTF-16 files; comma, semicolon and tab; decimal commas."""
    text = u"label,SiO2,Al2O3,MgO,CaO\nB\u00e9,49.5,13.5,11,10.5\n"
    ref = _components(_bytes(text.encode("utf-8")))
    semi = text.replace(",", ";").replace(".", ",")
    for data in (text.encode("utf-8-sig"), text.encode("cp1252"), semi.encode("cp1252"),
                 text.replace(",", "\t").encode("utf-16"), semi.replace(";", "\t").encode("utf-8")):
        got = _components(_bytes(data))
        assert got["label"] == u"B\u00e9"
        assert got["projections"][0]["components"] == ref["projections"][0]["components"]


def test_label_outside_console_encoding():
    path = _bytes(u"label,SiO2,MgO\n\u092c\u0947,50,50\n".encode("utf-8"))
    env = dict(os.environ, PYTHONIOENCODING="cp1252")
    p = subprocess.run([sys.executable, "-m", "ohara", "--csv", path], cwd=ROOT, env=env, capture_output=True)
    assert p.returncode in (0, 1) and b"Traceback" not in p.stderr, p.stderr


def test_csv_without_analyses_and_over_100():
    rc, _, err = cli("--csv", _csv("label,SiO2,MgO\n"))
    assert rc == 2 and "no analyses" in err
    rc, out, err = cli("--csv", _csv("label,SiO2,MgO,SrO,Total\ntypo,4950,50,1,100.2\nok,50,50,400,100.2\n"), "--json")
    assert rc == 1 and "line 2: SiO2 is 4950 wt%" in err
    assert [r["label"] for r in json.loads(out)] == ["ok"]


def test_unit_suffix_hint():
    rc, _, err = cli("--csv", _csv("label,SiO2 [wt],MgO_wt\na,50,50\n"))
    assert rc == 2 and "SiO2" not in err and "did you mean MgO?" in err
    a = _components(_csv("SAMPLE NAME,SIO2(WT%),AL2O3 [wt %],MGO (%),CaO\nx,49.5,13.5,11,10.5\n"))
    b = _components(_csv("label,SiO2,Al2O3,MgO,CaO\nx,49.5,13.5,11,10.5\n"))
    assert a == b


def test_totals_outside_the_limits_are_left_out():
    path = _csv("label,SiO2,Al2O3,MgO,CaO,H2O\ngood,50,14,20,15,\nlow,48,12,20,15,5\nsum,80,60,60,41,\n")
    rc, out, err = cli("--csv", path, "--table")
    assert rc == 1 and "line 4: the oxides add up to more than 110 wt%: not an analysis in wt%" in err
    assert "good," in out and "low," in out and "sum," not in out
    rc, out, err = cli("--csv", path, "--table", "--totals", "97", "102")
    assert "in any row" not in err
    assert "no value for Al2O3 or CaO in any row, read as 0" in cli("--csv", _csv("label,SiO2,MgO,FeO\nx,40,50,10\n"), "--table")[2]
    assert "line 3: the oxides add up to less than 97 wt%\n" in err and "good," in out and "low," not in out


def test_points_near_the_projection_point_are_named():
    path = _csv("label,SiO2,FeO,MgO,CaO\nol,37.6,22.5,39.1,0.03\npx,52,8,22,16\n")
    rc, out, err = cli("--csv", path, "--projection", "cmas_ol_CS_MS_A", "--table")
    left = {r["label"]: float(r["left_percent"]) for r in csv.DictReader(io.StringIO(out))}
    assert rc == 0 and left["ol"] < 10 < left["px"] and "1 point(s) almost the projection point itself (ol)" in err, err


def test_incomplete_row_is_refused():
    rc, out, err = cli("--csv", _csv("label,SiO2,MgO,K2O\na,50,50,\nb,,,0.4\n"), "--table")
    assert rc == 1 and "line 3" in err and "less than 50 wt%" in err and "a," in out
    a = _components(_csv("label,SiO2,MgO\ra,50,50\r"))          # old Macintosh line ends, as in GEOROC files
    assert a == _components(_csv("label,SiO2,MgO\na,50,50\n"))


def test_empty_spreadsheet_columns():
    assert _components(_csv("label,SiO2,Al2O3,MgO,CaO,,\na,49.5,13.5,11,10.5,,\n"))["label"] == "a"
    rc, _, err = cli("--csv", _csv("label,SiO2,MgO,\na,50,50,7\n"))
    assert rc == 2 and "column 4 has values ('7') but is without a name" in err
    assert cli("--csv", _csv("label,SiO2,MgO,\na,50,50,7\n"), "--lenient")[0] == 0


def test_assumptions_grouped_by_step():
    """Nothing lost or reordered by the grouping; exported collections read back."""
    from ohara.api import Composition
    c = Composition({"SiO2": 48.5, "TiO2": 2, "Al2O3": 13, "FeO*": 9.8, "MgO": 11.5, "CaO": 10.5, "Na2O": 2.1})
    assert [a for _, notes in c.assumption_steps for a in notes] == c.assumptions
    rc, out, _ = cli("--oxides", "SiO2=48.5,Al2O3=13,FeO*=9.8,MgO=11.5,CaO=10.5,Na2O=2.1", "--projection", "cmas_ol_CS_MS_A")
    assert rc == 0 and out.index("reading the analysis:") < out.index("CMAS projection (O'Hara 1968):") < out.index("basalt tetrahedron (Yoder")
    assert _components(_csv("label,SiO2,Al2O3,MgO,CaO,fe_ratio,saved_at\na,49.5,13.5,11,10.5,0.15,2026-12-19T17:17:14Z\n"))["label"] == "a"


def test_samples_in_columns():
    text = "Table 1, glasses\nSample;B1;1s;B2;half;none\nRock;x;;y;z;z\nMajors\nSiO\u2082;50,1;0,1;51;20;\nAl2O3;14;0,2;15;;\nMgO;9;0,1;8;;\nCaO;11;;;;\n"
    fd, path = tempfile.mkstemp(suffix=".csv")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(text)
    try:
        rc, out, err = cli("--csv", path, "--json")
        rep = json.loads(out)
        assert rc == 1 and [(r["label"], r["csv_column"]) for r in rep] == [("B1", 2), ("B2", 4)], (out[:300], err)
        for note in (path + " column 5: the oxides add up", "1 column(s) of uncertainties or statistics", "1 column(s) without oxide values left out (column 6)",
                     "1 column(s) without a value for a major oxide read as 0 (column 4)"):
            assert note in err, err
        rows = _csv("label,Rock,SiO2,Al2O3,MgO,CaO\nB1,x,50.1,14,9,11\nB2,y,51,15,8,\n")
        assert cli("--csv", rows, "--table")[1] == cli("--csv", path, "--table")[1]
    finally:
        os.remove(path)


def test_workbook_sheets_and_repeated_analyses():
    row = '<row r="%d">%s</row>'
    cell = lambda i, v: ('<c r="%s"><v>%s</v></c>' if isinstance(v, float) else '<c r="%s" t="inlineStr"><is><t>%s</t></is></c>') % (i, v)
    def sheet(rows, merged=()):
        return '<worksheet xmlns="urn:x"><sheetData>%s</sheetData><mergeCells>%s</mergeCells></worksheet>' % ("".join(
            row % (n, "".join(cell("ABCDEF"[j] + str(n), v) for j, v in enumerate(r))) for n, r in rows),
            "".join('<mergeCell ref="%s"/>' % m for m in merged))
    head = ["#", "SiO2", "Al2O3", "FeO", "MgO", "CaO"]
    a, b = [50.1, 14.0, 10.0, 9.0, 11.000000000000004], [41.0, 1.0, 9.0, 48.0, 1.0]
    sheets = [("Notes", [(1, ["text"])]), ("Melt", [(2, ["Table 1"]), (3, head), (4, ["m1"] + a)]),
              ("Rock", [(1, head), (2, ["r1"] + b), (3, ["r2"] + a)]),
              # a sample per column; Host over B and C, Vein over D to F of which F is empty, grain g1 over B to D
              ("Zones", [(1, ["Table 2. Zones"]), (2, ["Locality", "Host", "", "Vein"]), (3, ["Point", "g1", "", "", "g2"])]
               + [(4 + i, [head[1 + i]] + [v[i]] * 4) for i, v in enumerate([a] * 5)], ["A1:E1", "B2:C2", "D2:F2", "B3:D3"])]
    fd, path = tempfile.mkstemp(suffix=".xlsx")
    os.close(fd)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("xl/workbook.xml", '<workbook xmlns:r="urn:r"><sheets>%s</sheets></workbook>' % "".join(
            '<sheet name="%s" r:id="r%d"/>' % (n, i) for i, (n, *_) in enumerate(sheets)))
        z.writestr("xl/_rels/workbook.xml.rels", "<Relationships>%s</Relationships>" % "".join(
            '<Relationship Id="r%d" Target="s%d.xml"/>' % (i, i) for i in range(len(sheets))))
        for i, s in enumerate(sheets):
            z.writestr("xl/s%d.xml" % i, sheet(*s[1:]))
    try:
        rc, out, err = cli("--csv", path, "--table")
        assert rc == 0 and out.count("\n") == 2 and "\nm1," in out and "sheet 'Melt' is read" in err, err
        rc, out, err = cli("--csv", path, "--sheet", "Zones", "--table")
        assert rc == 0 and [(r["label"], r["Locality"]) for r in csv.DictReader(io.StringIO(out))] == [
            ("g1", "Host"), ("g1 2", "Host"), ("g1 3", "Vein"), ("g2", "Vein")], out + err
        rc, out, err = cli("--csv", path, "--sheet", "[MR]*", "--table")
        assert rc == 0 and out.count("\n") == 4 and "sheet Rock line 3 as " in err and "sheet Melt line 4)" in err, err
        rc, out, err = cli("--csv", path, "--sheet", "melt", "--sheet", "rock", "--table", "--unique")
        assert rc == 0 and out.count("\n") == 3 and "\nr2," not in out and "1 analysis(es)" in err, err
        rc, _, err = cli("--csv", path, "--sheet", "Notes")
        assert rc == 2 and "'Melt', 'Rock'" in err
        with open(path, "r+b") as fh:
            fh.truncate(200)
        rc, _, err = cli("--csv", path)
        assert rc == 2 and "incomplete or damaged" in err
    finally:
        os.remove(path)


def test_summary_below_a_table_total_iron_beside_feo_and_no_oxides():
    """A small MgO-FeO table below, named twice across, does not hide the analyses above it."""
    path = _csv("Sample,a,b,,,\nSiO2,50,51,,,\nAl2O3,14,13,,,\nFeOT,10,10,,,\nFeO,8,,,,\nMgO,9,8,,,\nCaO,11,12,,,\n\n"
                ",name,MgO,FeO,MgO,FeO\n,a,9,8,8,10\n")
    rc, out, err = cli("--csv", path, "--table")
    assert rc == 0 and [r.split(",")[0] for r in out.splitlines()[1:]] == ["a", "b"], out + err
    assert "1 analysis(es) with total iron beside FeO or Fe2O3 alone" in err, err
    assert "another table, from line 9 down, is not read" in err and "name" not in out, err
    # two tables side by side: a line with an oxide of each is no header
    rc, out, err = cli("--csv", _csv(",a,,\nSiO2,50,,\nAl2O3,14,,\nFeO,10,,\nMgO,9,Al2O3,14\nCaO,11,FeO,10\nNa2O,2,MgO,8\n"), "--table")
    want = cli("--csv", _csv("label,SiO2,Al2O3,FeO,MgO,CaO,Na2O\na,50,14,10,9,11,2\n"), "--table")[1]
    assert rc == 0 and out == want and "another table" not in err, out + err
    rc, _, err = cli("--csv", _csv("x,t,T,t,T\n1,2,3,4,5\n"))
    assert rc == 2 and "no oxide column" in err, err


def test_footnote_marks_spreadsheet_errors_and_detection_limits():
    head = "Sample,SiO2,Al2O3,MgO,CaO,TiO2,K2O\n"
    rc, want, _ = cli("--csv", _csv(head + "a,50,14,20,12,0,0.2\n"), "--table")
    for row in ("a,50*,14.0\u2020,20 %,12,#DIV/0!,0.2", "a,50 (1)*,14,20,12,not detected,0.2", "a,50,14,20,12,\u22640.01,0.2**",
                "a,50,14,20,12,#N/A,0.2"):
        rc, out, err = cli("--csv", _csv(head + row + "\n"), "--table")
        assert rc == 0 and out == want, (row, out, err)
    for bad in ("50a", "about 50", "50 51"):
        assert cli("--csv", _csv(head + "a,%s,14,20,12,0,0.2\n" % bad), "--table")[0] != 0, bad


def test_header_repeated_in_another_order_and_uncertainties():
    """The rows below a second header follow its own order; 50 (1.2) and -0.01 are read, -0.2 is refused."""
    text = ("Sample,SiO2,Al2O3,Cr2O3,MgO,CaO\na,50 (1.2),14(1),-0.01,20,12\n\nSample,SiO2 wt%,Cr2O3,Al2O3,MgO,CaO\n"
            "b,50,\u22120.01,14,20 \u00b1 0.3,12\nc,50,-0.2,14,20,12\n")
    fd, path = tempfile.mkstemp(suffix=".csv")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(text)
    try:
        rc, out, err = cli("--csv", path, "--table")
        a, b = [line.split(",", 1)[1] for line in out.splitlines()[1:]]
        assert rc == 1 and a == b, out
        assert "in line 4, and the rows below follow it" in err and "in 3 value(s) such as 50 (1.2)" in err
        assert "line 6: 'Cr2O3' is negative" in err, err
    finally:
        os.remove(path)


def test_groups_of_samples_become_a_column():
    text = ",Olivine,,Glass,\nSiO2,40,41,50,51\nMgO,50,49,9,10\nCaO,1,2,11,12\nAl2O3,1,1,14,14\n"
    sys.path.insert(0, ROOT)
    from ohara import cli as ohara_cli
    rows, _ = ohara_cli._arrange(ohara_cli._table("x", text.splitlines(True), 0))
    assert rows[0][1][-1] == "group"
    assert [(c[0], c[-1]) for _, c in rows[1:]] == [
        ("Olivine", "Olivine"), ("Olivine 2", "Olivine"), ("Glass", "Glass"), ("Glass 2", "Glass")]


def test_several_sets_of_oxides_and_summary_rows():
    path = _csv(",,Melt,,,,,Feldspar,,,\nRun,T,SiO2,Al2O3,MgO,CaO,Total,SiO2,Al2O3,MgO,CaO\n"
                "r1,1200,50,14,20,15,99,45,35,0,19\nr2,1250,52,12,20,15,99,46,34,0,19\n"
                "Average,,51,13,20,15,99,,,,\nMean,,48,16,20,15,99,,,,\n")
    try:
        first = lambda out: [(r["label"], r["oxides"]["SiO2"]) for r in json.loads(out)]
        rc, out, err = cli("--csv", path, "--lenient", "--json")
        assert rc == 0 and first(out) == [("r1", 50), ("r2", 52), ("Mean", 48)], (out[:200], err)    # not the mean of r1 and r2
        assert "'Melt' is read (--set chooses another: 2 'Feldspar')" in err and "1 row(s) of uncertainties or statistics left out" in err, err
        for name in ("2", "feldspar"):
            assert first(cli("--csv", path, "--lenient", "--json", "--set", name)[1])[:2] == [("r1", 45), ("r2", 46)]
        rc, _, err = cli("--csv", path, "--lenient", "--set", "olivine")
        assert rc == 2 and "1 'Melt', 2 'Feldspar'" in err, err
    finally:
        os.remove(path)


def test_no_table_is_one_clear_message():
    for text in ("Table 1. Glasses\na,50,50\n",):
        for extra in ((), ("--lenient",)):
            rc, _, err = cli("--csv", _csv(text), *extra)
            assert rc == 2 and "no oxide column" in err and err.count("\n") == 1, err


def test_titles_and_a_row_of_units():
    path = _csv('Table 1. Glasses, SiO2; "microprobe"\n\nlabel;SiO2;MgO\n;(wt.%);wt%\na;50,5;49\nbad;x;49\n')
    try:
        rc, out, err = cli("--csv", path, "--table")
        assert rc == 1 and [r.split(",")[0] for r in out.splitlines()] == ["label", "a"], (out, err)
        assert "line 6: " in err and err.count("line ") == 1, err
    finally:
        os.remove(path)


def test_table_output():
    import csv as _c
    from ohara.cli import _csv_text
    assert [_csv_text(s) for s in ("-3", "-3a", "+x")] == ["-3", "'-3a", "'+x"]
    path = _csv("label,SiO2,Al2O3,MgO,CaO\n=a,49.5,13.5,11,10.5\nb,50,14,9,11\n")
    rc, out, err = cli("--csv", path, "--projection", "cmas_ol_CS_MS_A", "--table")
    rows = list(_c.reader(out.splitlines()))
    assert rc == 0 and [r[0] for r in rows] == ["label", "'=a", "b"], err
    assert rows[0][1:6] == ["CS", "MS", "A", "x", "y"]
    assert abs(sum(map(float, rows[1][1:4])) - 100) < 1e-3
    assert cli("--csv", path, "--table", "--json")[0] == 2
    # the descriptive columns of the file follow, whatever their cells hold; one named like a result is marked
    path2 = _csv('label,suite,SiO2 (wt%),Al2O3,MgO,CaO,x,LOI,color\na,"K, 1\r\n2",49.5,13.5,11,10.5,7,"1,2",red\nb,=E,50,14,9,11\n')
    p = subprocess.run([sys.executable, "-m", "ohara.cli", "--csv", path2, "--lenient", "--projection", "cmas_ol_CS_MS_A", "--table"], cwd=ROOT, capture_output=True)
    rows = list(_c.reader(p.stdout.decode("utf-8").splitlines(True)))
    assert [r[10:] for r in rows] == [["suite", "x (file)", "LOI"], ["K, 1\r\n2", "7", "1.2"], ["'=E", "", ""]], (rows, p.stderr)
    # without a projection: norm and components, in the columns of the workbench's file
    rc, out, err = cli("--csv", path, "--table")
    rows = list(_c.reader(out.splitlines()))
    assert rc == 0 and len(rows) == 3 and rows[0][3:11] == ["CMAS_C", "CMAS_M", "CMAS_A", "CMAS_S", "tetra_Di", "tetra_Ol", "tetra_Ne", "tetra_Qz"], err
    assert abs(sum(map(float, rows[1][3:7])) - 100) < 1e-3
    import re
    with open(os.path.join(ROOT, "app", "ui.js"), encoding="utf-8") as fh:
        js = fh.read()
    web = [k for name in ("FELSIC", "MAFIC") for k in re.findall(r'"(\w+)"', re.search(r"var %s = \[(.*?)\]" % name, js, re.S).group(1))]
    assert rows[0][11:-1] == web and rows[0][-1] == "mg_number"


def test_rows_without_a_major_oxide():
    path = _csv("label,SiO2,MgO,CaO\na,50,9,40\nb,50,40,\nc,50,,40\n")
    try:
        rc, out, err = cli("--csv", path, "--table")       # no Al2O3 in the file at all: that is not reported
        assert rc == 0 and len(out.splitlines()) == 4 and "2 row(s) without a value for a major oxide read as 0 (line 3, line 4)" in err, err
        rc, out, err = cli("--csv", path, "--table", "--complete")
        assert rc == 0 and len(out.splitlines()) == 2 and "major oxide left out (line 3, line 4)" in err, err
    finally:
        os.remove(path)


def test_several_files_in_one_table():
    import csv as _c
    with tempfile.TemporaryDirectory() as d:
        for name, text in (("a.csv", "label,Location,SiO2,Al2O3,MgO,CaO\nm,Koyna,50,14,9,11\nhalf,Koyna,20,1,1,1\n"),
                           ("b.csv", "SAMPLE NAME,LOCATION,Rock,SIO2(WT%),Al2O3,MgO,CaO\nd,ETNA,x,48,15,8,10\nnone,ETNA,x,,,,\n")):
            with open(os.path.join(d, name), "w") as fh:
                fh.write(text)
        a, b = os.path.join(d, "a.csv"), os.path.join(d, "b.csv")
        for args in (("--csv", a, b), ("--csv", a, "--csv", b), ("--csv", os.path.join(d, "*.csv"))):
            rc, out, err = cli(*args, "--table")
            rows = [[r[0]] + r[r.index("mg_number") + 1 if "mg_number" in r else 33:] for r in _c.reader(out.splitlines())]
            assert rc == 1 and rows == [["label", "Location", "source file", "Rock"], ["m", "Koyna", "a.csv", ""], ["d", "ETNA", "b.csv", "x"]], (rows, err)
            assert a + " line 3: the oxides add up" in err and "left out (" + b + " line 3)" in err, err
        rep = json.loads(cli("--csv", a, b, "--json")[1])
        assert [(r["csv_file"], r["csv_line"]) for r in rep] == [(a, 2), (b, 2)]
        assert cli("--csv", os.path.join(d, "none*.csv"))[0] == 2


def test_readme_python_example():
    import re
    with open(os.path.join(ROOT, "README.md"), encoding="utf-8") as fh:
        code = re.findall(r"```python\n(.*?)```", fh.read(), re.S)
    assert code
    code = "\n".join(code) + "\nfrom ohara import project_spec, InputError\n" \
        "project_spec(rock, {'space': 'cmas', 'points': ['CMS2'], 'basis': ['M2S', 'CAS2', 'S']})\n" \
        "try:\n    project(rock, 'nope')\n    raise SystemExit(3)\nexcept InputError:\n    pass\n"
    p = subprocess.run([sys.executable, "-c", code], cwd=ROOT, capture_output=True, text=True)
    assert p.returncode == 0, p.stderr
