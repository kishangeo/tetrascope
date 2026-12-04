"""Browser modules taken out of app/ui.js, tested in Node.

app/colors.js, colour scales for dataset points (Colour points by):

* text values: one colour each in order of first appearance, at most 12,
  the rest share a grey "other" entry; blanks get "no value";
* numeric values: six equal-width bands from min to max, each value in the
  right band, min in the first and max in the last;
* a constant numeric column gives one entry.
app/png.js: the pHYs chunk records the resolution, with a valid CRC.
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

// png.js
const P = require(process.argv[1] + '/app/png.js');
check(P.crc32(Buffer.from('123456789')).toString(16) === 'cbf43926', 'CRC-32 check value');
const head = Buffer.alloc(33); Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(head); head.writeUInt32BE(13, 8); head.write('IHDR', 12);
const png = Buffer.from(P.withDpi(Uint8Array.from(Buffer.concat([head, Buffer.from('IDAT...')])).buffer, 300));
check(png.toString('latin1', 37, 41) === 'pHYs' && png.readUInt32BE(41) === 11811 && png[49] === 1, 'pHYs after IHDR, 300 dpi in pixels per metre');
check(png.readUInt32BE(50) === P.crc32(png.subarray(37, 50)), 'pHYs CRC');
check(png.toString('latin1', 54) === 'IDAT...', 'rest of the file unchanged');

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
