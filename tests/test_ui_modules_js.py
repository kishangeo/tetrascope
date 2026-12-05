"""Browser modules taken out of app/ui.js, tested in Node.

app/colors.js, colour scales for dataset points (Colour points by):

* text values: one colour each in order of first appearance, at most 12,
  the rest share a grey "other" entry; blanks get "no value";
* numeric values: six equal-width bands from min to max, each value in the
  right band, min in the first and max in the last;
* a constant numeric column gives one entry.
app/png.js: the pHYs chunk records the resolution, with a valid CRC.
app/petro.js: mineral formulae, mass balance of fractionation, mixing, steps.
Author: Kishan Tiwari. Requires Node.js (skipped otherwise).
"""
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

SCRIPT = r"""
const K = require(process.argv[1] + '/app/colors.js');
let fails = 0;
function check(cond, msg) { if (!cond) { fails++; console.log('FAIL ' + msg); } }

// categories
const cat = K.scale(['Etna', 'Kilauea', 'Etna', '', ' Kilauea '], false);
check(cat.type === 'cat', 'text column is categorical');
check(cat.entries.map(e => e.label).join() === 'Etna,Kilauea,no value', 'entries in order of appearance: ' + cat.entries.map(e => e.label));
check(cat.colorOf('Etna') !== cat.colorOf('Kilauea'), 'distinct colours');
check(cat.colorOf('Kilauea') === cat.colorOf(' Kilauea '), 'values are trimmed');
check(cat.colorOf('') === cat.entries[2].color, 'blank is grey');
const many = K.scale(Array.from({length: 15}, (_, i) => 's' + i), false);
check(many.entries.length === 12 && /^other \(4\)/.test(many.entries[11].label), 'more than 12 categories: 11 + other');
check(many.colorOf('s14') === many.entries[11].color && many.colorOf('s0') !== many.colorOf('s14'), 'overflow shares the grey');

// numeric bands
const num = K.scale(['40', 46, '52', 58, '64', '70', 'x'.slice(1)], false);
check(num.type === 'num' && num.min === 40 && num.max === 70, 'numeric column: range');
check(num.entries.length === 7 && num.entries[6].label === 'no value', 'six bands plus no value');
check(num.entries[0].label === '40.0–45.0' && num.entries[5].label === '65.0–70.0', 'band labels: ' + num.entries.map(e => e.label));
check(num.colorOf(40) === num.entries[0].color && num.colorOf(70) === num.entries[5].color, 'min in first band, max in last');
check(num.colorOf(46) === num.entries[1].color && num.colorOf('64.9') === num.entries[4].color, 'values fall in their band');
check(num.colorOf('abc') === num.entries[6].color, 'non-numbers are grey');
const flat = K.scale([5, '5', 5], true);
check(flat.entries.length === 1, 'constant column: one entry');
check(K.scale(['1e2', '3'], false).type === 'num', 'exponent notation is numeric');
const proto = K.scale(['constructor', 'toString', 'basalt'], false);
check(proto.entries.length === 3 && /^#/.test(proto.colorOf('constructor')) && proto.colorOf('constructor') !== proto.colorOf('toString'), 'prototype names are ordinary categories');
const big = K.scale(Array.from({length: 300000}, (_, i) => i), false);
check(big.min === 0 && big.max === 299999, '300 000 values without a stack overflow');
const tiny = K.scale([0.70301, 0.70302, 0.70304], false).entries.map(e => e.label);
check(new Set(tiny).size === 6, 'tiny span: band labels distinct: ' + tiny);

// png.js
const P = require(process.argv[1] + '/app/png.js');
check(P.crc32(Buffer.from('123456789')).toString(16) === 'cbf43926', 'CRC-32 check value');
const head = Buffer.alloc(33); Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(head); head.writeUInt32BE(13, 8); head.write('IHDR', 12);
const png = Buffer.from(P.withDpi(Uint8Array.from(Buffer.concat([head, Buffer.from('IDAT...')])).buffer, 300));
check(png.toString('latin1', 37, 41) === 'pHYs' && png.readUInt32BE(41) === 11811 && png[49] === 1, 'pHYs after IHDR, 300 dpi in pixels per metre');
check(png.readUInt32BE(50) === P.crc32(png.subarray(37, 50)), 'pHYs CRC');
check(png.toString('latin1', 54) === 'IDAT...', 'rest of the file unchanged');

// petro.js
const R = require(process.argv[1] + '/app/petro.js');
const ol = R.MINERALS.find(m => m.key === 'ol'), pl = R.MINERALS.find(m => m.key === 'pl');
const fo = ol.ox(0.88), an = pl.ox(0.7), near = (a, b) => Math.abs(a - b) < 1e-9;
check(near(fo.MgO, 1.76) && near(fo.FeO, 0.24) && fo.SiO2 === 1, 'Fo88 olivine moles');
check(near(an.CaO, 0.7) && near(an.Na2O, 0.15) && near(an.Al2O3, 0.85) && near(an.SiO2, 2.3), 'An70 plagioclase moles');
check(R.title(ol, 88) === 'olivine Fo88, (Mg0.88Fe0.12)2SiO4', 'title: ' + R.title(ol, 88));
const MW = {SiO2: 60.08, MgO: 40.30, FeO: 71.84, CaO: 56.08, Al2O3: 101.96, Na2O: 61.98, H2O: 18.02};
const w = R.wtPercent(fo, MW);
check(near(Object.values(w).reduce((a, b) => a + b, 0), 100), 'mineral wt % sums to 100');
const keys = Object.keys(MW), base = {SiO2: 50, MgO: 10, FeO: 10, CaO: 11, Al2O3: 15, Na2O: 2, H2O: 2};
const r = R.subtract(base, w, 0.2, keys);
check(!r.short.length && keys.every(k => near(r.ox[k] + (k === 'H2O' ? 0 : 0.2 * 98 * (w[k] || 0) / 100), base[k])), 'mass balance, water not counted');
check(R.subtract(base, w, 0.9, keys).short.indexOf('MgO') >= 0 && R.subtract(base, w, 0.05, keys).short.length === 0, 'an oxide that runs out is reported');
check(R.steps(30, 10).join() === '10,20,30' && R.steps(25, 10).join() === '10,20,25' && R.steps(0, 5).length === 0, 'steps');
const m0 = R.mix(base, w, 0, keys), m1 = R.mix(base, w, 1, keys), mh = R.mix(base, w, 0.5, keys);
check(m0.SiO2 === 50 && near(m1.SiO2, w.SiO2) && near(mh.MgO, (10 + w.MgO) / 2), 'mixing end members and midpoint');

console.log('ui modules: ' + (fails ? fails + ' FAILED' : 'all checks passed'));
process.exit(fails ? 1 : 0);
"""


def run():
    try:
        subprocess.check_output(["node", "--version"])
    except Exception:
        print("SKIP: Node.js not available")
        return 0
    return subprocess.call(["node", "-e", SCRIPT, ROOT])


def test_ui_modules():
    assert run() == 0


if __name__ == "__main__":
    sys.exit(run())
