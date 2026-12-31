"""The browser CSV parser (app/csv.js) against Python's csv module.

The reviewer's case - a quoted label containing a comma, from
data/example_suite.csv - used to shift every oxide one column to the right.
"""
import csv
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

CASES = [
    open(os.path.join(ROOT, "data", "example_suite.csv"), encoding="utf-8").read(),
    open(os.path.join(ROOT, "data", "yoder_tilley_1962_table2.csv"),
         encoding="utf-8").read(),
    'label,SiO2\r\n"a, b",1\r\n"say ""hi""",2\r\n',
    'label,SiO2\n"multi\nline",3\n\n',
    '﻿label,SiO2\nx,4',
    'a,b\n,\n"",""\n',
]
SEMICOLON = 'label;SiO2;MgO\n"x; y";49,5;7\n'


def run():
    try:
        subprocess.check_output(["node", "--version"])
    except Exception:
        print("SKIP: Node.js not available")
        return 0
    tmp = tempfile.mkdtemp()
    data = os.path.join(tmp, "cases.json")
    with open(data, "w", encoding="utf-8") as fh:
        json.dump(CASES + [SEMICOLON], fh)
    script = ("const C=require(process.argv[1]);"
              "const cs=JSON.parse(require('fs').readFileSync(process.argv[2],'utf8'));"
              "process.stdout.write(JSON.stringify(cs.map(t=>C.parse(t))));")
    out = json.loads(subprocess.check_output(
        ["node", "-e", script, os.path.join(ROOT, "app", "csv.js"), data]
    ).decode("utf-8"))
    fails = 0
    for text, got in zip(CASES, out):
        t = text.lstrip("﻿")
        exp = [r for r in csv.reader(io.StringIO(t, newline=""))
               if not (len(r) == 1 and r[0].strip() == "") and r != []]
        if got != exp:
            fails += 1
            print("FAIL\n  input %r\n  js   %r\n  py   %r" % (text[:80], got, exp))
    exp_semi = [["label", "SiO2", "MgO"], ["x; y", "49,5", "7"]]
    if out[-1] != exp_semi:
        fails += 1
        print("FAIL semicolon: %r" % out[-1])
    # the reviewer's regression: every row must keep its oxide columns aligned
    rows = out[0]
    width = len(rows[0])
    if any(len(r) != width for r in rows):
        fails += 1
        print("FAIL example_suite rows have unequal widths")
    print("csv.js: %d cases, %s" % (len(out), "all match Python's csv module"
                                    if not fails else "%d FAILED" % fails))
    return 1 if fails else 0


def test_csv_parser():
    assert run() == 0


def test_decode_and_empty_columns():
    """File bytes in UTF-8, Windows-1252 or UTF-16; nameless empty columns dropped."""
    script = r"""
const C = require(process.argv[1]), assert = require('assert');
const bytes = b => new Uint8Array(b).buffer, t = 'label,SiO2\nB\u00e9,50\n';
assert.strictEqual(C.decode(bytes(Buffer.from(t, 'utf8'))), t);
assert.strictEqual(C.decode(bytes(Buffer.from(t, 'latin1'))), t);
assert.strictEqual(C.decode(bytes(Buffer.from('\ufeff' + t, 'utf16le'))), t);
let p = C.parseObjects('label,SiO2,,\na,50,,\nb,51,,\n');
assert.deepStrictEqual(p.header, ['label', 'SiO2']);
assert.strictEqual(p.records[1].SiO2, '51'); assert(!p.records[0].__extra);
p = C.parseObjects('label,,SiO2\na,7,50\n');            // a value there: kept, so it is asked about
assert.deepStrictEqual(p.header, ['label', '', 'SiO2']);
assert.strictEqual(C.parseObjects('label,SiO2\na,50,9\n').records[0].__extra, 1);
// empty rows of a spreadsheet are no analyses; line numbers are those of the file
// tables as published: samples in columns, titles, units, repeated error columns
const isOx = h => /^(SiO2|Al2O3|MgO|NiO)( ?\\(wt%\\))?$/i.test(h), isLab = h => /^sample$/i.test(h);
const T = t => C.parseObjects(t, null, isOx, isLab);
p = T('Table 1; data\nSample\tB1\t1s\tS\nRock\tx\t\ty\nMajors\nSiO₂\t50\t0.1\t51\nAl2O3\t14\t0.2\t15\nMgO\t9\t0.1\t8\nTotal\t99\t\t98\n');
assert.deepStrictEqual(p.header, ['label', 'Rock', 'SiO2', 'Al2O3', 'MgO', 'Total']);
assert.deepStrictEqual(p.records.map(r => [r.label, r.SiO2, r.MgO, r.__line]), [['B1', '50', '9', 2], ['S', '51', '8', 4]]);
assert(p.turned && p.errors === 1);
p = T('Oxide,B1,B2\nSiO2,50,51\nAl2O3,14,15\nMgO,9,8\n');          // names row without a known name
assert.deepStrictEqual(p.records.map(r => r.label), ['B1', 'B2']);
p = T('Table 1\n\nSample,SiO2,1s,MgO,1s,NiO\n,wt%,,(wt.%),,ppm\na,50,0.1,9,0.2,300\n');
assert.deepStrictEqual(p.header, ['Sample', 'SiO2', '1s (SiO2)', 'MgO', '1s (MgO)', 'NiO (ppm)']);
assert.deepStrictEqual(p.records.map(r => [r.Sample, r['1s (MgO)'], r.__line]), [['a', '0.2', 5]]);
p = T('Sample,SiO2,MgO\na,50,9\n1σ,0.3,0.1\nS,51,8\n± 2sd,0.2,0.1\nSD,49,7\n');
assert.deepStrictEqual([p.records.map(r => r.Sample).join(), p.records[1].__line, p.errors], ['a,S,SD', 4, 2]);
assert.throws(() => T('Sample,SiO2,SiO2,MgO\na,1,2,3\n'), /more than once/);
p = C.parseObjects('# note\nlabel,SiO2\n\n"a\nb",50\n,\nc,51\n,\n');
assert.deepStrictEqual(p.records.map(r => [r.label, r.__line]), [['a\nb', 5], ['c', 7]]);
"""
    if not shutil.which("node"):
        return
    subprocess.run(["node", "-e", script, os.path.join(ROOT, "app", "csv.js")], check=True)


def test_command_line_reads_tables_as_the_workbench_does():
    if not shutil.which("node"):
        return
    sys.path.insert(0, ROOT)
    from ohara import cli
    texts = [
        "Table 1; data\nSample\tB1\t1s\tS\nRock\tx\t\ty\nMajors\nSiO\u2082\t50\t0.1\t51\nAl2O3\t14\t0.2\t15\nMgO\t9\t0.1\t8\nTotal\t99\t\t98\n",
        "Oxide,B1,B2\nSiO2,50,51\nAl2O3,14,15\nMgO,9,8\n",
        "Table 1, in wt%\n,,B1,B2\n,Suite,E,W\nmajor,SiO2,50,51\n,Al2O3,14,15\n,,1,2\n,MgO,9,8\n,,wt%,wt%\n",
        "Table 1\n\nSample,SiO2,1s,MgO,1s,NiO\n,wt%,,(wt.%),,ppm\na,50,0.1,9,0.2,300\n",
        "Sample no.,SiO2,MgO\na,50,9\n1\u03c3,0.3,0.1\nS,51,8\n\u00b1 2sd,0.2,0.1\nSD,49,7\n",
        'label;note;note;SiO2;note;MgO\n"a\nb";x;y;50,1;z;9\n;;;;;\nc;;;51;;8\n',
        "SiO2,MgO,CaO\n50,9,11\n",
        # groups side by side and below each other, each with its own order of names; statistics; moles
        ",Olivine,,Avg,1s,,,Glass,\nSiO2,40,41,40.5,0.7,,MgO,9,10\nMgO,50,49,49.5,0.7,,SiO2,50,51\nCaO,1,2,1.5,0.7,,CaO,11,12\nTotal,91,92,,,,,,\n"
        "\nPyroxene,p1,p2,Min,Max\nSiO2,52,53,52,53\nCaO,20,21,20,21\nMgO,20,19,19,20\n\nMoles,p1,p2\nSiO2,1,1\nCaO,1,1\nMgO,1,1\n",
        "No.,SiO2,MgO,\n1,50,9,x\n2,51,8,y\nMinimum,50,8,\nMaximum,51,9,\nAverage,50.5,8.5,\nSigma,40,40,\n",
        "Sample,SiO2,MgO,CaO\na,50,9,11\nb,52,8,11\nMean (n = 2),51,8.5,11\nStd. Dev.,1,1,1\nRSD (%),40,20,30\n1\u03c3 (%),40,20,30\n"
        "Standard deviation (1s),1,1,1\n%RSD,40,20,30\nDetection limit,0.1,0.1,0.1\nCV,34,24,2\nMean (n=9),50,9,11\n",
        "Sample,Phase,SiO2,MgO,CaO\nr1,Ol,40,49,1\nr2,Ol,41,48,1\n,Max,41,49,1\n,Min,40,48,1\n,Avg,40.5,48.5,1\n,St Dev,0.7,0.7,0\nr3,Px,52,20,20\n,Px,53,20,19\n",
        "No.,SiO2,MgO,CaO\n4,50,8,11\n5,51,9,11\n77 Average,50.5,8.5,11\n77 2SD,1,1,1\n77 RSD,40,20,30\n6,52,9,11\nBulk average,50,9,11\nBasalt SD,50,9,11\n",
        "Sample,SiO2,MgO,CaO,Total\na,50,9,11,70\nSample,SiO2,MgO,CaO,Total\nb,51,9,11,71\n\nSample,SiO2,CaO,MgO,K2O,Na2O\n,wt%,wt%,wt%,wt%,wt%\nc,52 (1),11,9,1,2\nd,53,11,9\n",
        ",Melt,,,Cpx,,\nRun,SiO2,MgO,CaO,SiO2,MgO,CaO\na,50,9,11,52,17,20\nb,51,9,11,52,17,20\nRun,MgO,SiO2,CaO,MgO,SiO2,CaO\nc,9,52,11,17,52,20\n",
        "Sample,a,b\nSiO2,50,45\nMgO,9,40\nCaO,11,2\n\nSample,a,b\nSiO2,50,45\nMgO,9,41\nCaO,11,2\n",
        "Peridotites\nSample,SiO2,MgO,CaO\na,44,42,1\nb,45,41,1\n\nGabbros\nc,50,9,11\nd,51,9,11\nno values,,,\n",
        "Sample,SiO2,MgO,CaO\na,44,42,1\nb,45,41,1\nBN,,,\nc,50,9,11\nd,51,9,11\nG18,,,\ne,51,9,11\nf,51,9,11\n",
        ",EPMA,,,LA-ICP-MS,,\nRun,SiO2,MgO,CaO,SiO2 (wt.%),MgO (wt.%),CaO (wt.%)\na,50,9,11,51,9,11\nb,50,9,11,,,\n",
        "Run,SiO2,MgO,CaO,SiO2,MgO,CaO\na,1,1,1,50,20,20\n",
    ]
    script = ("const C=require(process.argv[1]);let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{"
              "const a=JSON.parse(t);process.stdout.write(JSON.stringify(a.map(([x,ox,lab])=>{"
              "const p=C.parseObjects(x,null,h=>ox.includes(h),h=>lab.includes(h));"
              "return [p.header,p.records.map(r=>[r.__line,p.header.map(h=>r[h])]),p.errors];})))})")
    jobs, expected = [], []
    for t in texts:
        rows = cli._table("x", t.splitlines(True), 0)
        cells = {c.strip().translate(cli._SUBSCRIPTS) for d in ",;\t" for _, r in cli_rows(t, d) for c in r}
        jobs.append([t, [x for c in cells if cli._is_oxide(c) for x in (c, c.lower())], [c for c in cells if c and cli._is_label(c)]])
        out, notes = cli._arrange(rows)
        errors = sum(int(n.split()[0]) for n in notes if "statistics" in n)
        head = [c.strip().translate(cli._SUBSCRIPTS) for c in out[0][1]]
        expected.append([head, [[int(n), r + [""] * (len(head) - len(r))] for n, r in out[1:] if any(c.strip() for c in r)], errors])
    got = json.loads(subprocess.run(["node", "-e", script, os.path.join(ROOT, "app", "csv.js")], check=True,
                                    input=json.dumps(jobs).encode(), capture_output=True).stdout)
    for t, a, b in zip(texts, got, expected):
        assert a == b, (t, a, b)
    assert [r[1][0] for r in got[-10][1]] == ["a", "b", "CV", "Mean (n=9)"] and got[-10][2] == 7
    assert [r[1][0] for r in got[-9][1]] == ["r1", "r2", "r3", ""] and [r[1][0] for r in got[-8][1]] == ["4", "5", "6", "Bulk average", "Basalt SD"]

    assert [dict(zip(got[-7][0], r[1])).get("MgO") for r in got[-7][1]] == ["9"] * 4 and got[-7][0][-2:] == ["K2O", "Na2O"]
    assert [r[1][1:4] for r in got[-6][1]] == [["50", "9", "11"], ["51", "9", "11"], ["52", "9", "11"]]
    assert [r[1][0] for r in got[-5][1]] == ["a", "b", "b"]          # a is copied below, b differs there
    assert [r[1][-1] for r in got[-4][1]] == ["Peridotites"] * 2 + ["Gabbros"] * 2 + [""] and "group" not in got[-3][0]
    assert got[-2][0][4] == "SiO2 (wt.%) (LA-ICP-MS)"


def cli_rows(text, delimiter):
    return enumerate(csv.reader(io.StringIO(text, newline=""), delimiter=delimiter))


if __name__ == "__main__":
    test_decode_and_empty_columns()
    sys.exit(run())
