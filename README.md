# TetraScope

**O'Hara projection workbench** - live at <https://tetrascope.vercel.app/app/>

[![Release](https://img.shields.io/badge/release-v0.26.0-blue)](https://github.com/kishangeo/tetrascope/releases/tag/v0.26.0)
[![DOI v0.26.0](https://zenodo.org/badge/DOI/10.5281/zenodo.25847395.svg)](https://doi.org/10.5281/zenodo.25847395)
[![DOI all versions](https://zenodo.org/badge/DOI/10.5281/zenodo.24820778.svg)](https://doi.org/10.5281/zenodo.24820778)

Created by [Kishan Tiwari](https://kishangeo.github.io/) ([ORCID 0000-0003-0014-914X](https://orcid.org/0000-0003-0014-914X)).

An interactive, reproducible implementation of O'Hara's (1968) projection scheme
for the basalt tetrahedron, replacing manual graphical construction.

Enter an analysis (mineral, melt, rock or experimental product). The program
reduces it to the components each scheme needs, decides which subvolume of the
tetrahedron it falls in, lets you choose the projection point and the target
plane, and returns the projected coordinates, the diagram, and every assumption
applied along the way.

Sources implemented:

* **O'Hara, M. J. (1968)**, *Earth-Sci. Rev.* 4, 69-133: the CMAS reduction
  (caption to Fig.4) and the projections of Fig.4/9 (from olivine), Fig.5/10
  (from orthopyroxene) and Fig.11 (from diopside).
* **Yoder, H. S. & Tilley, C. E. (1962)**, *J. Petrol.* 3, 342-532: the
  generalised normative tetrahedron Di-Ol-Ne-Qz, its two dividing planes, the
  five normative groups (p. 352), and Table 2 (25 analyses with norms), which
  is used as published validation data.

---

## Layout

```
data/
  yoder_tilley_1962_table2.csv              Table 2, pp. 361-362 (analyses + norms)
  yoder_tilley_1962_table2.provenance.csv   every transcribed cell: page, printed
                                            label, printed token, value, note
  yoder_tilley_1962_table2.provenance.json  source, method, date, checks, corrections
  tilley_yoder_1963_1964_analyses.csv       basalts plotted by O'Hara (Year Books 62, 63)
  tilley_yoder_1963_1964_analyses.provenance.*  per-cell record, label mapping,
                                            sources that could not be obtained
  ohara_1968_digitised.csv (+ .provenance.json)  points digitised from Figs 4-11
  example_suite.csv                         reference compositions and end members
ohara/                    Python package (numpy only)
  data/definitions.json     SINGLE SOURCE OF TRUTH: molar masses, O'Hara multipliers,
                            endmembers, dividing planes, projections, norm recipes,
                            input limits, metadata-column names. Shipped inside the
                            package; the browser gets a generated copy.
  defs.py                   loads it with importlib.resources
  components.py             input validation, CMAS reduction, CIPW norm
  geometry.py               projection algebra, scale-free tolerances
  spaces.py, basalt.py      endmembers/planes/projections; norm -> tetrahedron
  api.py, cli.py            Composition, classify, project, report; command line
  xlsx.py                   sheets of an Excel workbook for the command line
app/                      the interactive workbench (static files, no build step)
  index.html, ui.js         page and interface (inputs, overlays, datasets, dialogs)
  render2d.js               2-D diagram: drawing, zoom and pan, SVG/PNG figure export
  render3d.js               3-D tetrahedron view: drawing, rotation, picking
  colors.js, png.js, petro.js  colour scales, PNG resolution, fractionation and mixing
  ohara.js                  the engine, mirroring ohara/*.py
  definitions.js            GENERATED from ohara/data/definitions.json
  datasets.js               GENERATED from data/*.csv
  csv.js, xlsx.js           RFC 4180 CSV parser; Excel workbook reader
  labels.js                 collision-free label placement
  config.js                 deployment options (share URL; Firebase for Google sign-in,
                            collection sync and the feedback inbox)
  cloud.js                  optional Google sign-in and collection sync
  tetrascope_template.csv   CSV template offered to users
  manual.html               user manual with the scientific background
  vendor/                   bundled qrcodejs 1.0.0 (MIT), hash-pinned in VENDOR.json
  sw.js, manifest.webmanifest, icon.svg   installable offline app
  serve.js                  local server (127.0.0.1 only, path-contained)
tools/
  build_definitions.py      regenerates app/definitions.js and app/datasets.js
                            (--check: fail if they are stale)
  check_wheel.py            builds the wheel, installs it in a fresh venv and runs
                            the installed CLI from outside the source tree
  check_vendor.py           recomputes the SHA-512 of vendored libraries against
                            app/vendor/VENDOR.json
  figure_check.py           scores the digitised O'Hara figure points
  sw.template.js            template for app/sw.js (cache name = version + a hash
                            of every cached file, generated)
tests/                    fifteen suites, run by run_tests.py (tests/e2e: browser)
.github/workflows/ci.yml  CI: tests on Python 3.9-3.13 and Node 18/20/22 (Linux and
                          Windows), stale-asset and vendor-hash checks, Chromium
                          end-to-end job, wheel build + install test, GitHub
                          release on v* tags
package.json              pins playwright-core for the browser tests
pyproject.toml, requirements.txt
```

## Running it

Requirements: Python 3.9+ with numpy; Node.js 18+ for the local server and the
browser-parity tests.

```bash
pip install .
```

(installs the `ohara` command; the data file travels inside the wheel. Without
installing, `python -m ohara` from the top-level folder does the same.)

```bash
node app/serve.js 8765
```

then open <http://localhost:8765>. Opening `app/index.html` directly from disk also
works; only the offline/install feature needs the server.

Command line:

```bash
ohara --oxides "SiO2=48.5,TiO2=2.2,Al2O3=13,Fe2O3=1.4,FeO=9.8,MgO=11.5,CaO=10.5,Na2O=2.1,K2O=0.4,P2O5=0.2"
```

```bash
ohara --csv data/yoder_tilley_1962_table2.csv --ignore-columns "n_*" --projection cmas_ol_CS_MS_A --json
```

```bash
ohara --csv data/example_suite.csv --projection cmas_ol_CS_MS_A --table
ohara --csv etna.csv hawaii.csv --table        # several files in one table, with a column "source file"
ohara --csv runs.xlsx --sheet Melts --table    # one sheet of an Excel workbook; --sheet "*" for all with oxides
```

(`--table` writes the coordinates as CSV, one row per sample, with the same
columns as the workbench's CSV button. Without `--projection` it writes the CIPW
norm, the CMAS and Di-Ol-Ne-Qz components, the groups and Mg# instead. Both end
with the descriptive columns of the file: suite, locality and so on.)

CSV files are read as in the workbench: comma, semicolon or tab separated,
decimal commas, UTF-8, UTF-16 or Windows-1252 (Excel's plain "CSV"). A row with
an oxide over 100 wt% (101.5, to allow for the analysis of a quartz) is refused
as a typing error.

Errors are one-line messages on stderr (never tracebacks), with the CSV line
number for row problems. Exit status 0 = success, 1 = some rows or projections
failed (the rest are still reported), 2 = unusable input or options.

From Python:

```python
from ohara import Composition, available_projections, project, report

rock = Composition({"SiO2": 48.5, "TiO2": 2.2, "Al2O3": 13, "FeOT": 11, "MgO": 11.5,
                    "CaO": 10.5, "Na2O": 2.1, "K2O": 0.4}, label="my basalt", fe_ratio=0.15)
print(report(rock)["yoder_tilley_group"])
p = project(rock, "cmas_ol_CS_MS_A")
print(p["components"], p["xy"], p["warnings"])
print([q["id"] for q in available_projections(rock) if q["valid"]])
```

Unusable input raises `InputError`; a projection that is undefined for the
composition raises `ProjectionError`. A custom projection is
`project_spec(rock, {"space": "cmas", "points": ["CMS2"], "basis": ["M2S", "CAS2", "S"]})`.

Packaging check (build, install into a clean venv, run the installed CLI):

```bash
python tools/check_wheel.py
```

All tests, one command:

```bash
python run_tests.py
```

Browser end-to-end tests (uses your installed Chrome; CI downloads Chromium):

```bash
npm install
```

```bash
npm run e2e
```

After editing `ohara/data/definitions.json` or `data/*.csv`:

```bash
python tools/build_definitions.py
```

(the parity suite fails if you forget).

---

## The workbench

Three panes: input on the left, diagrams in the middle, an inspector on the right.

* **Input** in three modes: *Single sample* (an oxide sheet with chemical
  subscripts, a live anhydrous total, Fe3+/ΣFe presets for typical MORB, OIB
  and arc basalts, the feldspar treatment and the vertex-weight option; results
  update as you type), *Batch CSV* (drag-and-drop or browse, paste as text,
  Yoder & Tilley's Table 2 built in, template and column guide) and
  *Collection* (saved compositions with their settings).
* **3-D tetrahedron** (CMAS or Di-Ol-Ne-Qz), rotatable, with hidden edges drawn
  dashed, the two dividing planes, the reference phases, the sample, the
  dataset and the projection line; hover a point for its name; *View from*
  turns the tetrahedron so that you look from the projection phase towards the
  target plane, *Fit* zooms to the points and turns the view about them,
  and *Save PNG* saves the view at the figure size. Keyboard: arrow keys rotate, + and − zoom, R resets; on a
  touch screen one finger rotates and two pinch to zoom.
* **Linked selection**: hover or click a point in the 3-D view or the
  projected diagram, or a row of the results table, and the same composition is
  highlighted in all three; a click pins it in an inspector (oxides, Mg#,
  group, position, projection coefficient).
* **Projected diagram**: any preset, or a custom projection from one point onto a
  plane (ternary) or from two points onto a join (binary). Faint grid, ticks
  every 10 % on all edges, labels placed without overlaps. Dataset points are
  coloured by any column (*Colour points by*: group, suite, locality, an oxide,
  Mg# or the Yoder & Tilley group), as categories, each with its own colour and symbol, or six
  equal-width bands, with the legend in exports too. A click on a group in the
  legend hides it, a double-click shows it alone; *Hide this point* in the
  inspector leaves out one analysis. Groups can be given the texts, colours and
  symbols of your other figures (*Figure…*). Export as SVG, PNG or CSV;
  figure presets set the width for journal columns (85, 120, 175 mm), the PNG
  resolution (300-1200 dpi, written into the file), a white or transparent
  background, the font (Arial or Times New Roman), and whether title, labels
  and legend are included. Zoom (buttons,
  Ctrl + wheel, two-finger pinch, + and − keys) and pan (drag, arrow keys) spread a crowded
  corner apart at constant symbol size, *Fit* zooms to the points, and the
  zoomed grid lines are named and numbered; exports show the current view, and
  the SVG comes in named layers (frame, data, boundaries, fractionation,
  labels, legend and so on) for Inkscape or Illustrator, with an object for
  each group of points, and can be placed in Word.
* **The dataset by group**: a table of how many analyses of each suite fall in
  each Yoder & Tilley group, ready to copy into a spreadsheet.
* **Save work to a file**: dataset, legend, hidden rows, sample, overlays,
  diagram and figure options in one JSON file, to go on later or to let a
  co-author remake a figure. Drop it on the page to open it.
* **Inspector**: Yoder & Tilley group, CMAS subvolume and the side of each
  dividing plane; warnings as callouts; the projected position with its
  condition number; CMAS and Di-Ol-Ne-Qz percentages; the CIPW norm in two
  columns; every assumption in a collapsible list.
* **Overlays** (diagram only, nothing changes in the results): *analytical
  uncertainty* draws each oxide from a normal distribution (1σ as a per cent of
  the value, default 2 %, 300 draws, fixed seed) and plots the cloud with its
  95 % confidence ellipse, and reports the mean and 1σ of each projected
  component and how often each Yoder & Tilley group occurs among the draws;
  *fractionation paths* follow the liquid left after removing up to 10 wt %
  (adjustable, up to 90, ticks every 10 % or as set) of olivine,
  clinopyroxene Wo45, orthopyroxene, plagioclase or magnetite, with Fo, Mg#,
  En and An set under *Mineral compositions* (defaults Fo88, Mg# 82, En85,
  An70); a path stops where an oxide runs out. A mineral on the projection
  line (olivine, when projecting from olivine) does not move the point, and
  the caption says so. A *mixing curve* joins the sample and any dataset row
  (or two rows) in weight proportions, ticked every 10 %. A *multi-stage
  path* crystallises up to six successive mineral assemblages (e.g. 15 %
  olivine, then 25 % clinopyroxene + plagioclase, as per cent of the parent),
  optionally assimilating the sample or a dataset row at r = Ma/Mc (AFC,
  DePaolo 1981), by exact mass balance with constant phases per stage.
  The path downloads as CSV (liquid oxides to 100 wt % and plot
  coordinates per tick) to compare with MELTS or Petrolog runs.
* **O'Hara (1968) phase boundaries**: the 1 atm and 10 kb boundaries of his
  Fig. 4A, the 15 kb boundaries of Fig. 4B, the 20 and 30 kb boundaries of
  Fig. 4C, and the 30 kb solid-solution limits and three-phase triangles of his
  Fig. 9 (projection from olivine into CS-MS-A); the 1 atm to 30 kb
  boundaries of Fig. 5 and the 30 kb triangles of Fig. 10 (projection from
  orthopyroxene into M2S-C2S3-A2S3). Digitised from 300 dpi renders and
  converted with each figure's own tick calibration
  (`data/ohara_1968_curves.csv`, with provenance). They are positions in the
  diagram, not compositions, so they are drawn only in the projection of the
  figure they come from; each pressure (1 atm to 30 kb) can be shown or hidden.
* **Experimental liquids in CMAS**: liquid compositions transcribed from the
  tables of Presnall et al. (1978, 1979), Milholland & Presnall (1998) and Liu
  & Presnall (2000) (`data/cmas_liquids.csv`, with provenance), reduced and
  projected like any analysis, so they appear in every diagram and in the 3-D
  view: the CMAS lherzolite-solidus melts from 1 atm to 3 GPa, the piercing
  points on the Di-Fo-An join to 2 GPa, and the invariant points at 2.0 and
  3.0 GPa. Lines join successive compositions of a series; between invariant
  points the true boundary curves need not be straight. The test suite checks
  the transcription: the CIPW norms of Presnall et al. (1979) are reproduced
  within 0.1 wt %.
* **Fe3+/ΣFe from oxygen fugacity**: from temperature, pressure and ΔQFM, with
  the melt model of Kress & Carmichael (1991) and the QFM buffer of Frost
  (1991); on the command line `--dqfm 0 --temperature 1200 [--pressure 1]`
  replaces `--fe-ratio` (a CSV `fe_ratio` column still wins row by row).
* **Validation tab**: re-runs the stoichiometric checks, the comparison with
  Table 2 and the comparison with O'Hara's figures in the page.
* **Share** (a link that reproduces the exact composition, options,
  diagram, overlays and 2-D zoom; copy, device share, email, WhatsApp, X, LinkedIn, QR code),
  **Feedback**, **Docs** (manual, glossary, how to cite, privacy), light/dark
  theme, installable offline app, and a Content-Security-Policy that allows
  only the app's own scripts and Google sign-in.

To enable the cloud feedback inbox or public share links, edit `app/config.js`.

## 1. Reduction of the analysis

### Input rules (identical in Python and the browser)

**Column names are strict.** Every oxide name must be recognised (case and
spaces don't matter; FeOT, FeO*, LOI, H2O+/- and similar aliases are
understood). Components the model does not use (SrO, BaO, SO3, F, Cl, ZrO2 ...)
are accepted, excluded and listed. A name that may be an oxide the calculation
would miss stops it with a hint - `Si02` gives "did you mean SiO2?" - because
silently dropping it would give a wrong result. This applies to names like that
of an oxide, to an oxide or iron that no other column gives, and to every
unknown name in a file without SiO2, Al2O3, MgO or CaO. Other columns (label,
rock, locality, total, cations, trace elements, probe settings ...) are kept as
descriptive and listed; more can be skipped with `--ignore-columns`
(globs allowed) or, deliberately, with `--lenient` / the "lenient import"
checkbox, which ignores unknown columns and lists them in the assumptions. In
the workbench, one or more files (dropped anywhere on the page or
chosen) are plotted together, as are the chosen sheets of an Excel workbook. A file may also be a table as published
(samples in columns, titles, a row of units, uncertainties, minimum, maximum and average, groups side by side or below
each other, several sets of oxides per row such as melt and feldspar), and one with such a column, or with several sets of oxides, opens a column check: every column with its first values and
how it will be read, and a guess for each unknown one (units such as `(wt%)`,
`_wt` or `%` are ignored, `Si02` becomes SiO2), which can be changed to another
oxide, the sample label, or descriptive. "Check the columns" in the import report opens it for any other file.

Blank values are ignored, and the laboratory tokens for "not detected" or
"not analysed" (`n.d.`, `bdl`, `<LOD`, `tr.`, `nil`, `-`, `<0.01`, `n.a.`, `NA`, `NaN`, `not detected`, `n.m.`) and the database codes `-999` and `-9999` are read as zero and reported.
Values of components the model does not use are not read at all. The same
oxide may appear only once (two columns that both mean SiO2 are an error,
not a sum); water and CO2 columns (H2O+, H2O-, LOI) are summed,
and a negative LOI (a gain on ignition) is read as zero; none of them enters
the calculations. A unit of weight per cent in the name (`SIO2(WT%)`,
`MgO [wt%]`) is understood, so GEOROC files can be read as downloaded. A row
of a file whose oxides, without H2O and CO2, add up to less than 50 wt% is refused as
incomplete, and one with more than 110 wt% as not in wt%; `--totals 97 102` sets
other limits.
A value down to -0.05 wt% (microprobe noise near the detection limit) is read as
zero and reported. Every other value must be a finite, non-negative number in plain decimal/scientific
notation; negative, `NaN`, `Infinity`, hex and text values are rejected with
a message naming the oxide. The atomic Fe3+/ΣFe
ratio (used only when total iron is given) must lie in 0-1. Total iron may stand beside
FeO and Fe2O3, or be given both as FeOT and Fe2O3T, only where the two agree within 2 %
(the measured FeO and Fe2O3 are used, else the first total); otherwise the analysis is refused.
Beside FeO or Fe2O3 alone, the other one is the difference, unless the value is the same total
once more (FeO within 2 %, Fe2O3 within 5 %). An analysis with no non-volatile oxide
is rejected; an anhydrous total outside 97-102 wt% is accepted with a warning.

### CMAS (O'Hara 1968, caption to Fig.4)

With molecular proportions:

```
C = (CaO - 10/3 P2O5 + 2 Na2O + 2 K2O)            x 56.08
M = (MgO + FeO + MnO + NiO - TiO2)                x 40.31
A = (Al2O3 + Cr2O3 + Fe2O3 + Na2O + K2O + TiO2)   x 101.96
S = (SiO2 - 2 Na2O - 2 K2O)                       x 60.09
```

so that albite and orthoclase plot as anorthite, jadeite and aegirine as CaTs,
Fe-Ti-Cr oxides as spinel, all olivines as forsterite and all garnets on the
grossular-pyrope join (each checked in `tests/test_validation.py`).

### CIPW norm and the basalt tetrahedron

Classic weight CIPW norm (apatite, chromite, ilmenite, magnetite, hematite,
orthoclase, albite, anorthite, corundum, diopside, wollastonite, hypersthene,
quartz; silica deficiency removed by Hy->Ol, Ab->Ne, Or->Lc, Lc->Ks, Wo->Cs,
Di->Cs+Ol). In peralkaline rocks the Na2O left after albite forms acmite
with Fe2O3 (before magnetite) and then sodium metasilicate. Phosphorus in
excess of CaO and K2O in excess of Al2O3 are left unallocated with a warning,
so no normative mineral can go negative.

The norm is recast into Di-Ol-Ne-Qz with Yoder & Tilley's identities
(Ab = Ne + 2Qz, Hy = Ol + Qz). Feldspar is either projected out (default, the
geometrically exact choice) or read as Ab = Ne + 2Qz with An and Or omitted.
Formula units become weight per cent with the weights of the Mg end-members
(default) or, with `--vertex-weights femg` / the workbench option, of the
sample's own Fe-Mg diopside and olivine, as in the weight-per-cent norm; that
moves iron-rich basalts a few per cent towards Ol.

CSV files may start with `#` comment lines and may carry the optional columns
`fe_ratio`, `plag_mode` and `vertex_weights` (row-by-row settings, also read
by the command line) and `group` / `color` (point colours in the workbench).

## 2. Classification and 3. Projection

A composition's side of a plane through three endmembers is the sign of a 4x4
determinant, computed on unit-normalised vectors so that it does not depend on
units or scale. Every diagram solves

```
X = a1 P1 [+ a2 P2] + b1 B1 + b2 B2 [+ b3 B3]
```

for the projection point(s) `P` and target vertices `B`; the `b` are converted
to weights and normalised to 100 (O'Hara's diagrams are weight-per-cent plots).
Validity is judged on the 1-norm condition number of the column-normalised
system: above 1e10 the projection is refused (point in the plane); above 1e3 it
is flagged as ill-conditioned (analytical error amplified more than 1000x). All
presets have condition numbers below 20.

| id | diagram | source |
| --- | --- | --- |
| `cmas_ol_CS_MS_A` | from olivine into CS-MS-A | O'Hara Fig.4, 9 |
| `cmas_opx_M2S_C2S3_A2S3` | from orthopyroxene into M2S-C2S3-A2S3 | O'Hara Fig.5, 10 |
| `cmas_di_C3A_S_M` | from diopside into C3A-SiO2-MgO | O'Hara Fig.11 |
| `cmas_an_M2S_CMS2_S` | from plagioclase into Ol-Di-SiO2 | sub-projection |
| `cmas_di_M2S_CAS2_S` | from diopside into Ol-An-SiO2 | sub-projection |
| `cmas_ol_CMS2_CAS2_S` | from olivine into Di-An-SiO2 | sub-projection |
| `cmas_s_M2S_CMS2_CAS2` | from silica into Ol-Di-An | sub-projection |
| `cmas_ol_CS_MS_A_join` | from olivine + opx onto CS-A | binary section |
| `cmas_ol_pl_join` | from olivine + plagioclase onto Di-SiO2 | binary section |
| `basalt_di_Ol_Ne_Qz` | from diopside into Ol-Ne-Qz | Yoder & Tilley |
| `basalt_ol_Di_Ne_Qz` | from olivine into Di-Ne-Qz | Yoder & Tilley |
| `basalt_ne_Di_Ol_Qz` | from nepheline into Di-Ol-Qz | Yoder & Tilley |
| `basalt_qz_Di_Ol_Ne` | from silica into Di-Ol-Ne | Yoder & Tilley |
| `basalt_ab_Di_Ol_Qz` | from albite (plagioclase) into Di-Ol-Qz | plagioclase projection |
| `basalt_ab_di_join` | from albite + diopside onto Ol-Qz | binary section |

## 4. Validation

`python run_tests.py` runs fifteen suites:

| suite | what it checks |
| --- | --- |
| `test_validation` | the CMAS reduction and projected positions against hand calculations from mineral stoichiometry (e.g. anorthite from olivine at CS 27.73 / MS 47.93 / A 24.34; the plane CS-MS-A seen edge-on from enstatite, O'Hara Fig.10) |
| `test_published` | **Yoder & Tilley (1962) Table 2** and **Tilley, Yoder & Schairer (1963, 1964)**: transcriptions reproduce every printed total; the CIPW norm matches the printed norms; normative groups match; per-cell provenance is consistent |
| `test_inputs` | input rejection, phosphate-rich and peralkaline inputs never give negative minerals, silica mass balance through the deficiency cascade, scale invariance, coplanar and near-coplanar projections |
| `test_parity` | Python vs browser engine: 1118 cases (250 random compositions from ultramafic to peralkaline, both feldspar modes, both vertex-weight options, Fe ratios 0/0.15/1 with total-iron input, Table 2, examples, not-detected tokens, 16 malformed inputs) x 15 projections - every numeric field to 1e-8 and every warning/assumption string identical; generated files not stale |
| `test_csv_js` | the browser CSV parser against Python's `csv` module, including quoted commas |
| `test_labels_js` | no label overlaps on crowded diagrams, and leaders seldom run through a label or cross another leader |
| `test_cli` | one-line errors and exit codes, CSV line numbers, strict and lenient column handling, the CSV template |
| `test_cloud_js` | sign-in/sync logic: Firestore encoding, RockMin `isValidSavedSample` schema for awkward inputs, merge, SDK pins |
| `test_figures` | 45 points digitised from O'Hara's Figs 4A, 4B, 4C, 5, 9, 10, 11, incl. 11 natural basalts (below), with two negative controls and the documented Fig. 5 discrepancy |
| `test_redox` | Fe<sup>3+</sup>/ΣFe from fO<sub>2</sub> (Kress & Carmichael 1991): reference values, monotonic in fO<sub>2</sub>, identical in both engines, CLI option |
| `test_liquids` | experimental CMAS liquids: complete rows, the printed norms of Presnall et al. (1979) reproduced, Milholland & Presnall (1998) Table 7 recalculated, the change from quartz- to olivine-normative melts with pressure |
| `test_curves` | O'Hara's digitised boundaries: each figure tied to its projection, curves meet at his invariant points, Fig. 9 end points on the triangle edges, Fig. 10 olivine apex, tie triangles closed |
| `test_e2e` | Chromium end-to-end (61 workflows): first load, manual links, CSV upload (quoted comma), strict headers, groups and per-row settings, legend texts, hidden groups and points, work saved to a file, share-link round trips (with overlays, multi-stage path and zoom, and malformed links), SVG/CSV export, fractionation, FC/AFC paths and their CSV, mixing, 2-D and 3-D zoom with mouse, keys and touch, collection across reloads, theme, sign-in loading under the Content-Security-Policy, offline reload with QR (runs when `npm install` has been done) |
| `test_ui_modules_js` | colour scales, PNG resolution chunk, and the fractionation, mixing and FC/AFC mass balance (`petro.js`), in Node |
| `test_zenodo_metadata` | `.zenodo.json` agrees with `CITATION.cff` (title, description, keywords, licence, ORCID, reference DOIs) |

`test_published` also checks the provenance file: every transcribed cell has a
record whose value matches the dataset, whose printed token is consistent
(`n.d.`/`-` blank, `nil`/`tr.` zero, numbers identical), and whose page is
right; the Mt/Il correction list used by the validation is read from it.

### Agreement with Yoder & Tilley's Table 2

Two of Table 2's analyses exposed bugs in the first version of this program
(the Ab->Ne and Or->Lc steps released the wrong amount of silica, and apatite
was under-weighted); both are fixed and covered by tests. Now:

* alkali basalts 18-20 and the olivine nephelinite 24 match to within 0.5 wt%
  in every mineral, including Y&T's larnite and kalsilite;
* for 22 of the 25 analyses the largest difference in any mineral is below
  0.8 wt%. The largest residuals are in the Di-Hy-Ol split of analyses 15
  (1.39 wt%), 23 (0.92) and 14 (0.85). Rounding molecular proportions to three
  decimals as in 1962 (`cipw_norm(..., mol_round=3)`) does not remove them, so
  they appear to come from the hand calculation; the test uses an explicit
  1.8 wt% tolerance on Di, Hy and Ol and 0.8 wt% on everything else;
* **an erratum in the original**: for analyses 10-13 the printed magnetite and
  ilmenite values are transposed (no. 10 prints Mt 5.78, but its 1.72 wt%
  Fe2O3 can make at most 2.49 wt% magnetite). They are compared crosswise;
* the normative group (which of Qz, Hy, Ol, Ne are present) matches for 23 of 25
  analyses. The other two (16, 22) lie on the critical plane of silica
  undersaturation: the deciding mineral is below 1 wt% in both norms (e.g.
  0.33 wt% Ne computed vs none printed).

### Agreement with O'Hara's own figures (Figs 4A, 4B, 4C, 5, 9, 10, 11)

Points were digitised from 300-dpi renders of O'Hara's figures
(`data/ohara_1968_digitised.csv`, method and provenance in the matching
`.provenance.json`). Each figure is calibrated by a least-squares affine map
fitted **only to its own printed tick marks**; the plotted points are then
read in O'Hara's coordinates and compared with the engine
(`python tools/figure_check.py` prints the full table). Two kinds of point:

* **pure phases and exact mixtures** - diopside, pyrope, forsterite,
  enstatite, anorthite and O'Hara & Yoder's diopside-pyrope mixtures
  (labelled by wt% pyrope). These test the projection geometry and the
  weight-per-cent convention.
* **natural basalts** - the rocks O'Hara labels 1921, PB, KA, MK, ML, ML 87,
  E1 and E2, whose analyses were traced to Yoder & Tilley (1962) Table 2 and
  to Tilley, Yoder & Schairer (1963, 1964; Carnegie Institution Year Books
  62 and 63, openly available on archive.org) and transcribed with per-cell
  provenance (`data/tilley_yoder_1963_1964_analyses.*`). These also test
  O'Hara's CMAS reduction of Na, K, Ti, P, Cr and Fe3+.

| figure | projection | points (natural) | tick-fit RMS | mean abs. diff | max abs. diff |
| --- | --- | --- | --- | --- | --- |
| 4A | from olivine into CS-MS-A | 8 (6) | 0.02 wt% | 0.19 wt% | 0.53 wt% |
| 4B | from olivine into CS-MS-A | 1 | 0.02 wt% | 0.14 wt% | 0.14 wt% |
| 4C | from olivine into CS-MS-A | 3 (2) | 0.02 wt% | 0.25 wt% | 0.25 wt% |
| 5 | from opx into M2S-C2S3-A2S3 | 5 (3) | 0.09 wt% | 0.21 wt% | 0.24 wt% |
| 9 | from olivine into CS-MS-A | 12 | 0.01 wt% | 0.17 wt% | 0.33 wt% |
| 10 | from enstatite into M2S-C2S3-A2S3 | 12 | 0.06 wt% | 0.23 wt% | 0.45 wt% |
| 11 | from diopside into C3A-SiO2-MgO | 4 | 0.05 wt% | 0.16 wt% | 0.17 wt% |

**45 points, all within 0.53 wt%; the 11 natural-rock points all within
0.25 wt%.** The differences have mixed signs and are the size of
hand-plotting on a 1968 drawing (0.5 wt% is about 1.3 mm on the printed
page). Two negative controls show the comparison has teeth: plotting in
molecular instead of weight units misses by 11 wt% on average, and a naive
reduction without O'Hara's alkali/Ti/P/Fe3+ terms puts every natural rock
far outside tolerance (mean 21 wt%).

**One documented discrepancy in the original.** The "1921" point of Fig. 5
lies 3.0 wt% from analysis 14 - the analysis the sources give for the 1921
Kilauea olivine tholeiite, and the one that matches O'Hara's own "1921" in
Fig. 4C to 0.25 wt% - but within 0.11 wt% of Yoder & Tilley's analysis 12 of
the same lava. O'Hara appears to have plotted a different 1921 analysis in
Fig. 5. The point is kept in the data with status `discrepancy`, reported,
and not scored; a test pins the finding.

`tests/test_figures.py` requires every scored point within 0.6 wt%, each
figure's mean within 0.35 wt%, natural rocks within 0.35 wt%, and both
negative controls to fail; the same comparison runs in the workbench's
Validation tab (part C).

**Not covered, and why.** The remaining natural points in Figs 4-11 come
from sources that are not openly accessible: Tilley (1960) for 1955/77 and
1955/82; Wentworth & Winchell (1947) for KO (whose identity is also
ambiguous - O'Hara calls it a Kilauea olivine basalt, Tilley et al. the
Koolau basalt); Green & Ringwood (1966, 1967a) and Green et al. (1967) for
AL', OB', P', II-IV, OT', QT, BA, A; Ito & Kennedy (1967) and Cohen et al.
(1967) for AV, IK, NM5'; O'Hara & Yoder (1967), O'Hara & Mercy (1963),
Nixon et al. (1963) and Holmes (1936) for A3, the eclogite mixtures and the
kimberlite nodules of Figs 9-11. With those analyses, the points can be
added to `data/ohara_1968_digitised.csv` (their pixel positions are easy to
read with the same method) and scored immediately.

## 5. Limitations

* CMAS treats all iron as MgO, so Fe/Mg fractionation is invisible in CMAS
  diagrams by construction.
* With total iron the atomic Fe3+/ΣFe ratio is a choice (default 0.15) and moves
  the point; the value used is printed with every result.
* The CIPW norm does not compute potassium metasilicate, sphene/perovskite or
  carbonate/sulphide minerals; such components are left unallocated with a
  warning rather than forced.
* Compositions with normative leucite, kalsilite or larnite lie outside the
  basalt tetrahedron; their position is an approximation and is flagged.
* Offline use is tested in Chromium (install, go offline, reload, compute,
  draw a QR code); other browsers are untested.
* The QR library's integrity pin is enforced only over http(s); browsers cannot
  apply subresource integrity to file:// pages.

## CSV template

Users can download `app/tetrascope_template.csv` from the Dataset panel
("Download CSV template"; a column guide is next to it). It shows one row
with FeO + Fe2O3, one with total iron only (FeOT), and a mineral, plus
descriptive columns (label, rock, notes) that are skipped in the calculation.
`tests/test_cli.py` and the browser tests check that it always imports
cleanly.

## Google sign-in

Optional. When configured, a **Sign in** button appears in the header.
Signed-in users keep their saved compositions in their account (synced
across browsers) and their feedback is attributed to them. It uses Firebase
Authentication with the Google provider and the **same Firestore layout and
document schema as RockMin ID** (`users/{uid}/savedSamples`, `feedback`), so
pointing both apps at one Firebase project gives users one account and one
collection across both. Until configured, the button is hidden and no Google
code is loaded; the Firebase SDK (bundled, hash-pinned) is fetched only when
someone clicks Sign in.

Setup (once, by the site owner):

1. Firebase console -> your project (RockMin ID's, or a new one) -> Project
   settings -> *Your apps* -> add or pick a **Web app**; copy its `apiKey`,
   `authDomain`, `projectId` and `appId` into `firebase` in `app/config.js`.
2. Authentication -> Sign-in method -> enable **Google**.
3. Authentication -> Settings -> **Authorized domains** -> add
   `tetrascope.vercel.app` (and `localhost` for testing).
4. Firestore: use RockMin ID's `firestore.rules` (they already allow
   `users/{uid}/savedSamples` for the signed-in owner and create-only
   `feedback`). A new project needs a Firestore database created first.
5. Google Cloud console -> APIs & Services -> Credentials -> restrict the
   web API key to `https://tetrascope.vercel.app/*` (and your RockMin ID
   domain if shared).
6. Commit `app/config.js`, run `python tools/build_definitions.py`, push.

Saved samples written by TetraScope carry `sampleType: "custom"`, the tag
`tetrascope`, oxides as numbers (`FeOT` for total iron), and TetraScope's
options in a `tetrascope` field that RockMin's rules permit; RockMin's own
samples are read back into TetraScope's collection.

## Deployment

The site is served by Vercel (`vercel.json`; `.vercelignore` lists what is served) from the root of this repository; the root
`index.html` forwards to `app/`. Nothing needs building: the files in `app/`
are the site. After changing `ohara/data/definitions.json` or `data/*.csv`,
run `python tools/build_definitions.py` and commit the regenerated
`app/definitions.js`, `app/datasets.js` and `app/sw.js` (CI fails otherwise).

## How to cite

Please cite the original sources of the method (O'Hara 1968; Yoder & Tilley
1962) and this implementation:

> Tiwari, K. (2026). TetraScope: O'Hara projection workbench (version 0.26.0)
> [Software]. Zenodo. <https://doi.org/10.5281/zenodo.25847395>

To cite all versions, use the concept DOI
[10.5281/zenodo.24820778](https://doi.org/10.5281/zenodo.24820778), which
always resolves to the latest release. `CITATION.cff` has the same data in
machine-readable form, and GitHub turns it into the "Cite this repository"
button.

Each `v*` tag becomes a GitHub release (CI attaches the wheel), and Zenodo
archives it with a new version DOI. Zenodo takes the metadata from
`.zenodo.json` (which, unlike `CITATION.cff`, carries the references and the
links to the app and manual); `tests/test_zenodo_metadata.py` fails if the
title, description, keywords, licence, ORCID or reference DOIs of the two
files disagree. When you bump the version, update it in `pyproject.toml`,
`package.json`, `CITATION.cff` and `TOOL_VERSION` in `app/ui.js`;
`tools/build_definitions.py` refuses to run while they disagree. After Zenodo
mints the new version DOI, put it in the version entry under `identifiers` in
`CITATION.cff`, the citation and the version badges above. `doi` in
`CITATION.cff` and `TOOL_DOI` in `app/ui.js` stay the concept DOI.

## Licence

MIT - see `LICENSE`. Bundled third-party code and the sources of the data
are listed in `THIRD_PARTY_NOTICES.md`.
