/* Browser end-to-end tests for the workbench (Chromium via playwright-core).
 *
 *   npm install            (once; pins playwright-core)
 *   npm run e2e            (uses the locally installed Google Chrome)
 *
 * In CI:  npx playwright-core install chromium  and  E2E_BROWSER=bundled.
 * E2E_PART=1/3 (2/3, 3/3) runs a third of them, to run the parts side by side.
 * E2E_BROWSER can also be "msedge" or "chrome" (default); E2E_ONLY=<text>
 * runs only the workflows whose name contains <text>.
 *
 * Workflows covered: first load without errors, CSV upload (incl. a quoted
 * label containing a comma), strict CSV headers, share-link round trip, SVG
 * and CSV export, the local collection surviving a reload, theme persistence,
 * and an offline reload after the service worker has installed.
 */
"use strict";
const { chromium } = require("playwright-core");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const results = [];
let server, browser, base, count = 0;

function startServer() {
  return new Promise((resolve, reject) => {
    server = spawn(process.execPath, [path.join(ROOT, "app", "serve.js"), "0"]);
    server.stdout.on("data", (d) => {
      const m = /http:\/\/localhost:(\d+)/.exec(String(d));
      if (m) resolve("http://localhost:" + m[1]);
    });
    server.on("error", reject);
    setTimeout(() => reject(new Error("server did not start")), 10000);
  });
}

async function test(name, fn) {
  if (process.env.E2E_ONLY && !name.includes(process.env.E2E_ONLY)) return;
  const part = (process.env.E2E_PART || "1/1").split("/").map(Number);      // "2/3": every third test, from the second
  if (count++ % part[1] !== part[0] - 1) return;
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const t0 = Date.now();
  try {
    await fn(page, context, errors);
    if (errors.length) throw new Error("console/page errors: " + errors.join(" | "));
    results.push([true, name, Date.now() - t0]);
    console.log("PASS " + name);
  } catch (e) {
    results.push([false, name, Date.now() - t0]);
    console.log("FAIL " + name + "\n     " + (e && e.stack ? e.stack.split("\n").slice(0, 3).join("\n     ") : e));
  } finally {
    await context.close();
  }
}

/* {name: text} as a zip archive without compression, the outer form of an .xlsx file */
function zip(files) {
  const local = [], central = []; let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), d = Buffer.from(text), l = Buffer.alloc(30), c = Buffer.alloc(46);
    l.writeUInt32LE(0x04034b50); l.writeUInt32LE(d.length, 18); l.writeUInt32LE(d.length, 22); l.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    local.push(l, n, d); central.push(c, n); at += 30 + n.length + d.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22), count = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...local, dir, end]);
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

async function ready(page, url) {
  await page.goto(url || base + "/index.html");
  await page.waitForFunction(() => document.querySelector("#projout table"));
}

async function projected(page) {
  return page.$$eval("#projout td", (tds) => tds.map((t) => t.textContent));
}

(async function main() {
  base = await startServer();
  const which = process.env.E2E_BROWSER || "chrome";
  browser = await chromium.launch(which === "bundled" ? {} : { channel: which });
  console.log("browser: " + which + " " + browser.version() + ", app: " + base);

  await test("first load renders every panel without errors", async (page) => {
    await ready(page);
    assert(await page.locator("#classout b").count() === 1, "classification missing");
    assert((await projected(page)).length >= 9, "projection table missing");
    // help labels stay in the text flow (v0.8.0 shared a class with the floating 3-D hover box)
    const helpPos = await page.$$eval(".helptip", (els) => els.map((e) => getComputedStyle(e).position));
    assert(helpPos.length >= 2 && helpPos.every((p) => p === "static"), "help labels float: " + helpPos);
    for (const tab of ["t2d", "ttab", "tval"]) {
      await page.click('[data-tab="' + tab + '"]');
      assert(await page.locator("#" + tab).isVisible(), tab + " not shown");
    }
    const val = await page.textContent("#valout");
    assert(/all checks pass/.test(val), "in-page validation did not pass");
  });

  await test("Clear empties the result with the form; a 0 in FeOT next to FeO is accepted", async (page) => {
    await ready(page);
    await page.click("#clear");
    assert(/Enter a composition/.test(await page.textContent("#classout")), "classification kept after Clear");
    assert(await page.inputValue("#label") === "" && await page.locator("#inputError").isHidden(), "label kept or error shown after Clear");
    await page.click('[data-tab="t2d"]');
    assert(!/Y&amp;T 14|Y&T 14/.test(await page.innerHTML("#svgwrap")), "cleared sample still plotted");
    await page.fill("#label", "Dyke");
    for (const [k, v] of [["SiO2", "50.5"], ["Al2O3", "15"], ["FeO", "9.5"], ["FeOT", "0"], ["Fe2O3", "0"], ["MgO", "8"], ["CaO", "11.5"], ["Na2O", "2.6"]])
      await page.fill("#ox_" + k, v);
    await page.click("#calc");
    assert(await page.locator("#inputError").isHidden(), "FeOT 0 rejected: " + await page.textContent("#inputError"));
    assert(await page.locator("#classout b").count() === 1 && /Dyke/.test(await page.innerHTML("#svgwrap")), "sample not classified and plotted");
    assert(await page.textContent("#classFor") === "for Dyke", "classification does not name the sample");
  });

  await test("a new visit without a link picks up the last session; Clear makes it open on the example again", async (page) => {
    await ready(page);
    await page.fill("#label", "Dyke 7"); await page.fill("#ox_SiO2", "48.9"); await page.click("#calc");
    await ready(page);                     // no hash: a fresh visit
    assert(await page.inputValue("#label") === "Dyke 7" && await page.inputValue("#ox_SiO2") === "48.9", "last session not restored");
    await page.click("#clear");
    await ready(page);
    assert(/Y&T 14\*/.test(await page.inputValue("#label")), "cleared session still restored");
  });

  await test("batch CSV: a row with an oxide over 100 wt% is skipped; a Total column is not checked", async (page) => {
    await ready(page);
    await page.click('[data-mode="dataset"]');
    await page.click("#pasteBox summary");
    await page.fill("#csv", "label,SiO2,Al2O3,FeO,MgO,CaO,Na2O,Total\nok,49.5,13.5,11,9,10.5,2.3,100.4\ntypo,4950,13.5,11,9,10.5,2.3,100.4");
    await page.click("#loadcsv");
    await page.waitForFunction(() => /1 plotted/.test(document.getElementById("csvReport").textContent));
    const rep = await page.textContent("#csvReport");
    assert(/1 skipped/.test(rep) && /SiO2 is 4950 wt%/.test(rep), "typo row not skipped: " + rep);
    // a European spreadsheet: semicolons and decimal commas
    await page.fill("#csv", "label;SiO2;Al2O3;FeO;MgO;CaO;Na2O;fe_ratio\nEU;49,5;13,5;11;9;10,5;2,3;0,2");
    await page.click("#loadcsv");
    await page.waitForFunction(() => /EU|1 plotted/.test(document.getElementById("csvReport").textContent));
    const eu = await page.textContent("#csvReport");
    assert(/1 plotted/.test(eu) && !/skipped/.test(eu), "decimal-comma CSV not read: " + eu);
  });

  await test("a loaded dataset follows the settings of the form; rows with their own keep them; numbers sort as numbers", async (page) => {
    await ready(page);
    await page.click('[data-mode="dataset"]');
    await page.click("#pasteBox summary");
    await page.fill("#csv", "label;SiO2;Al2O3;FeOT;MgO;CaO;Na2O;fe_ratio;group\nform;49;15;11;8;10;2,5;;0,5\nown;49;15;11;8;10;2,5;0,15;0,15\n;;;;;;;;");
    await page.click("#loadcsv");
    await page.waitForFunction(() => /2 plotted$/.test(document.getElementById("csvReport").textContent));
    await page.click('[data-tab="ttab"]');
    const rows = () => page.$$eval("#tabout tr[data-i]", (r) => r.map((x) => [x.cells[0].textContent, x.cells[2].textContent]));
    const was = await rows();
    assert(was[0][1] === was[1][1], "same analysis, same setting, different result: " + was);
    await page.click('[data-mode="sample"]');
    await page.$eval("#feratio", (e) => { e.value = "0.6"; e.dispatchEvent(new Event("change")); });
    const now = await rows();
    assert(now[0][1] !== was[0][1] && now[1][1] === was[1][1], "dataset did not follow the form: " + was + " / " + now);
    await page.click('[data-sort="group"]');
    assert((await rows()).length === 2 && await page.textContent("#tabout tr[data-i] td") === "own", "0.15 does not sort before 0.5");
  });

  await test("an invalid iron ratio is reported, and correcting it brings the result back", async (page) => {
    await ready(page);
    const set = (v) => page.$eval("#feratio", (e, x) => { e.disabled = false; e.value = x; e.dispatchEvent(new Event("change")); }, v);
    await set("");
    assert(/it is empty/.test(await page.textContent("#inputError")), "empty ratio not reported");
    await set("0.2");
    assert(await page.locator("#inputError").isHidden() && await page.locator("#projout table").count() === 1, "error stays after the correction");
  });

  await test("the 3-D view saves as a PNG at the figure size, in light colours, and leaves the screen as it was", async (page) => {
    await ready(page);
    await page.click("#themeSwitch");
    const theme = await page.getAttribute("html", "data-theme"), view = () => page.$eval("#cv", (c) => c.toDataURL());
    const was = await view();
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#dl3d")]);
    assert(dl.suggestedFilename() === "tetrascope_3d_CMAS_85mm_600dpi.png", "name " + dl.suggestedFilename());
    const png = fs.readFileSync(await dl.path());
    assert(png.readUInt32BE(16) === 2008 && png.indexOf(Buffer.from("pHYs")) > 0, "size " + png.readUInt32BE(16));
    const corner = await page.evaluate(async (b64) => {
      const i = new Image(); i.src = "data:image/png;base64," + b64; await i.decode();
      const c = document.createElement("canvas"); c.width = i.width; c.height = i.height;
      const g = c.getContext("2d"); g.drawImage(i, 0, 0); return [...g.getImageData(3, 3, 1, 1).data].join();
    }, png.toString("base64"));
    assert(corner === "255,255,255,255", "background " + corner);
    assert(await page.getAttribute("html", "data-theme") === theme && await view() === was, "the view on screen changed");
  });

  await test("cells pasted from a spreadsheet fill the form: with names, transposed, or values alone", async (page) => {
    await ready(page);
    const paste = (t, id) => page.$eval(id || "#ox_SiO2", (e, x) => {
      const d = new DataTransfer(); d.setData("text", x);
      return e.dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true }));
    }, t);
    const v = (k) => page.inputValue("#ox_" + k);
    await paste("Sample\tSiO2 (wt%)\tMgO\tFe2O3T\tNi (ppm)\tCaO\tAl2O3\r\nD-1\t49,5\t9.1\t10\t120\t11\t15\r\n");
    assert(await v("SiO2") === "49.5" && await v("MgO") === "9.1" && await v("FeOT") === "8.998" && await v("Na2O") === "", "header paste: " + [await v("SiO2"), await v("MgO"), await v("FeOT"), await v("Na2O")]);
    assert(await page.inputValue("#label") === "D-1" && /D-1/.test(await page.textContent("#classFor")), "label not taken or not calculated");
    await paste("SiO2\t51\nAl2O3\t14\nMgO\t8\nCaO\t10");
    assert(await v("SiO2") === "51" && await v("CaO") === "10" && await v("FeOT") === "", "transposed paste");
    await paste("1.5\t16", "#ox_TiO2");
    assert(await v("SiO2") === "51" && await v("TiO2") === "1.5" && await v("Al2O3") === "16" && await v("MgO") === "8", "values alone");
    assert(await paste("50") === true, "a single value must paste as usual");
  });

  await test("a composition deleted from the collection comes back in its place with Undo", async (page) => {
    await ready(page);
    for (const n of ["one", "two", "three"]) { await page.fill("#label", n); await page.click("#saveSample"); }
    await page.click('[data-mode="collection"]');
    const names = () => page.$$eval("#collection li > span:first-child", (s) => s.map((x) => x.title).join());
    const was = await names();
    await page.click('[aria-label="Delete two"]');
    assert(await names() === "three,one", "not deleted: " + await names());
    await page.click(".toast button");
    assert(await names() === was && await page.evaluate(() => localStorage.getItem("ohara_collection_deleted_v1")) === "[]", "not restored: " + await names());
  });

  await test("norms and components of a dataset download as CSV, also in a projection that cannot show them", async (page) => {
    await ready(page);
    await page.evaluate(() => { document.getElementById("loadYT").click(); document.getElementById("withSample").click(); });
    await page.click('[data-tab="ttab"]');
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#dlnorm")]);
    const rows = fs.readFileSync(await dl.path(), "utf8").split("\r\n");
    assert(dl.suggestedFilename() === "tetrascope_norms.csv" && rows.length === 27, "rows " + rows.length);
    assert(/^label,yoder_tilley_group,cmas_subvolume,CMAS_C,.*,quartz,.*,rutile,mg_number$/.test(rows[0]) && !/NaN|undefined/.test(rows.join()), "columns: " + rows[0]);
  });

  await test("an Excel workbook is read: second sheet, title row, unnamed sample column, bad value refused with its row", async (page) => {
    await ready(page);
    await page.setInputFiles("#csvFile", require("path").join(__dirname, "suite.xlsx"));
    await page.waitForFunction(() => /plotted/.test(document.getElementById("csvReport").textContent));
    const t = await page.textContent("#csvReport");
    assert(/sheet Data: 2 plotted \(sample names from the column without a name\), 1 skipped/.test(t) && /line 6: SiO2 is 4920/.test(t), t);
    await page.click('[data-tab="ttab"]');
    assert(/B-1[^]*B-2/.test(await page.textContent("#tabout")), "sample names lost");
  });

  await test("a published table: samples in columns, title, units, uncertainties; the same pasted into the form", async (page) => {
    const text = "Table 2. Analyses\nSample\tB-1\t1s\tB-2\t\nRock\tbasalt\t\tdolerite\tnote\nMajor elements\n\twt%\twt%\twt%\nSiO2\t49,2\t0.1\t50.1\nAl2O3\t13.3\t0.1\t14.1\n"
      + "FeOT\t11\t0.1\t10.5\nMgO\t10.4\t0.1\t8.1\nCaO\t10.9\t0.1\t11\nNa2O\t2.1\t0.1\tn.d.\n";
    await ready(page);
    await page.setInputFiles("#csvFile", { name: "t2.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
    await page.waitForFunction(() => /plotted/.test(document.getElementById("csvReport").textContent));
    const t = await page.textContent("#csvReport");
    assert(/2 plotted \(one sample per column; 1 column\(s\) of uncertainties or statistics left out/.test(t), t);
    await page.click('[data-tab="ttab"]');
    assert(/B-1[^]*B-2/.test(await page.textContent("#tabout")), "names lost");
    await page.evaluate((s) => {
      document.querySelector('[data-mode="single"]') && document.querySelector('[data-mode="single"]').click();
      const d = new DataTransfer(); d.setData("text", s);
      document.querySelector('input[data-ox="SiO2"]').dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true }));
    }, text);
    const got = await page.evaluate(() => [document.getElementById("label").value, document.querySelector('input[data-ox="SiO2"]').value, document.querySelector('input[data-ox="Na2O"]').value]);
    assert(got.join() === "B-1,49.2,2.1", "pasted: " + got);
  });

  await test("tables of the laboratory: summary rows left out, one of several sets of oxides chosen, sheets of a workbook chosen", async (page) => {
    await ready(page);
    const load = async (name, text) => page.setInputFiles("#csvFile", { name, mimeType: "text/plain", buffer: Buffer.from(text) });
    const report = (re) => page.waitForFunction((r) => { const t = document.getElementById("csvReport").textContent; return !/^Reading /.test(t) && new RegExp(r).test(t); }, re).then(() => page.textContent("#csvReport"));
    await load("epma.csv", "Point,Comment,SiO2(Mass%),Al2O3(Mass%),MgO(Mass%),CaO(Mass%)\n1,g,50,14,20,15\n2,g,52,12,22,13\n\nMinimum,,50,12,20,13\nMaximum,,52,14,22,15\nAverage,,51,13,21,14\nSigma,,30,20,1,1\nNo. of data 2,,,,,\n");
    let t = await report("plotted");
    assert(/2 plotted \(4 row\(s\) of uncertainties or statistics left out/.test(t), t);
    // the mineral noted with each point colours the points; olivine projected from olivine is said to be uncertain
    await load("probe.csv", "Point,Comment,SiO2(Mass%),Al2O3(Mass%),FeO(Mass%),MgO(Mass%),CaO(Mass%)\n1,Ol,37.59,0,22.6,39,0.03\n2,Ol,37.6,0,22.5,39.1,0.03\n3,Px,52,3,8,20,16\n4,Px,52,3,8,20,16\n");
    await report("probe.csv");
    assert(await page.inputValue("#colorBy") === "Comment", "colour by: " + await page.inputValue("#colorBy"));
    assert(/2 dataset points are almost the projection point itself/.test(await page.textContent("#cap2d")), "caption: " + await page.textContent("#cap2d"));
    // and can be left out of that diagram: its legend, table and CSV; another projection shows them again
    const dots = () => page.$$eval("#svgwrap svg [data-i]", (d) => d.filter((x) => x.dataset.i >= 0).length);
    assert(await dots() === 4, "points: " + await dots());
    await page.click('[data-tab="t2d"]'); await page.click("#nearOut");
    assert(await dots() === 2 && !/Ol/.test(await page.textContent("#legend2d")) && /Px/.test(await page.textContent("#legend2d")), "left out: " + await dots() + await page.textContent("#legend2d"));
    assert(/left out of this diagram/.test(await page.textContent("#cap2d")) && !/cannot be shown/.test(await page.textContent("#tabout")), await page.textContent("#cap2d"));
    await page.click("#nearOut"); assert(await dots() === 4, "plotted again: " + await dots());
    await load("runs.csv", ",,,Melt,,,,,Feldspar,,,,\nRun,T,,SiO2,Al2O3,MgO,CaO,,SiO2,Al2O3,MgO,CaO\nr1,1200,,50,14,20,15,,45,35,0.1,19\nr2,1250,,51,14,20,14,,46,34,0.1,19\n");
    await page.waitForSelector("#mapSet", { state: "visible" });
    assert(await page.$$eval("#mapSet option", (o) => o.map((x) => x.textContent).join()) === "Melt (2 analyses),Feldspar (2 analyses)", "sets");
    const first = () => page.evaluate(() => [...document.querySelectorAll("#mapBody tr")].filter((r) => r.cells[0].textContent === "SiO2")[0].cells[1].textContent);
    assert(await first() === "50, 51", "melt: " + await first());
    await page.selectOption("#mapSet", "1");
    assert(await first() === "45, 46", "feldspar: " + await first());
    await page.click("#mapGo");
    t = await report("runs.csv");
    assert(/2 plotted \(of 2 sets of oxides, Feldspar is read/.test(t), t);
    // "#" may head the numbers of the analyses; an analysis given twice is named, and plotted once if wanted
    await load("twice.csv", "#,SiO2,Al2O3,FeO,MgO,CaO\n1,50,14,10,9,11\n2,51,14,10,9,11\n3,50,14,10,9,11\n");
    t = await report("twice.csv");
    assert(/3 plotted/.test(t) && /1 analysis has the oxide values of an earlier one and is plotted twice: line 4 as line 2/.test(t), t);
    await page.click("#onceOnly");
    t = await report("2 plotted");
    assert(/line 4: the same oxide values/.test(t) && await page.evaluate(() => document.activeElement.id) === "onceOnly", t);
    await page.click("#onceOnly"); await report("3 plotted");
    // a second header with another order of the oxides; values with their uncertainty, or slightly negative
    await load("again.csv", "Sample,SiO2,Al2O3,Cr2O3,MgO,CaO\na,50 (1.2),14,-0.01,20,12\nSample,SiO2,Cr2O3,Al2O3,MgO,CaO\nb,51,0.1,14,20,12\nc,51,0.1,14,20,-2\n");
    t = await report("again.csv");
    assert(/2 plotted/.test(t) && /other columns in line 3, and the rows below follow it/.test(t) && /uncertainty in 1 value\(s\) such as 50 \(1.2\)/.test(t) && /line 5: 'CaO' is negative/.test(t), t);
    // an EDS report: a heading above each image, the names under "Spectrum"; the mineral colours the points, not the image
    const eds = "Image 1\nSpectrum,Phase/Mineral,SiO2,Al2O3,FeO,MgO,CaO\nSpectrum 1,Ol,40,0,20,39,0.1\nSpectrum 2,Cpx,54,1,6,18,21\nImage 2\nSpectrum,Phase/Mineral,SiO2,Al2O3,FeO,MgO,CaO\nSpectrum 3,Ol,41,0,20,39,0.1\nSpectrum 4,Cpx,53,1,6,18,21\n";
    await load("eds.csv", eds);
    t = await report("eds.csv");
    assert(/4 plotted \(2 section headings are read as the column group; sample names from Spectrum; 1 column\(s\) kept as descriptive: Phase.Mineral\)/.test(t), t);
    assert(await page.inputValue("#colorBy") === "Phase/Mineral", "colour by: " + await page.inputValue("#colorBy"));
    await load("eds2.csv", eds.replace(/Phase.Mineral/g, "Zz"));
    await report("eds2.csv");
    assert(/Image 1[^]*Image 2/.test(await page.textContent("#legend2d")), "legend: " + await page.textContent("#legend2d"));
    // a summary below a table of analyses, total iron beside FeO alone, a table without oxides
    await load("below.csv", "Sample,a,b,,,\nSiO2,50,51,,,\nAl2O3,14,13,,,\nFeOT,10,10,,,\nFeO,8,,,,\nMgO,9,8,,,\nCaO,11,12,,,\n\n,name,MgO,FeO,MgO,FeO\n,a,9,8,8,10\n");
    t = await report("below.csv");
    assert(/2 plotted/.test(t) && /1 analysis has total iron beside FeO or Fe2O3 alone; the other one is the difference/.test(t) && /another table, from line 9 down, is not read/.test(t), t);
    await load("marks.csv", "Sample,SiO2,Al2O3,MgO,CaO,TiO2,K2O\na,50*,14\u2020,20 %,12,#DIV/0!,\u22640.01\nb,50 (1)*,14,20,12,not detected,\"<0,01\"\n");
    t = await report("marks.csv"); assert(/2 plotted/.test(t) && !/not a number/.test(t), t);
    await load("none.csv", "x,t,T,t,T\n1,2,3,4,5\n"); t = await report("none.csv");
    assert(/no row or column with the names of oxides/.test(t) && !/more than once/.test(t), t);
    // no column for a major oxide: said once for the file, with nothing to leave out
    await load("noal.csv", "Sample,SiO2,MgO,FeO,CaO\na,50,8,10,12\nb,49,9,10,12\n"); t = await report("noal.csv");
    assert(/2 plotted/.test(t) && /no value for Al2O3 in any row, read as 0; check/.test(t) && !(await page.isVisible("#wholeOnly")), t);
    // the limits of the oxide total: 50 to 110 wt% at first, then the author's own, kept over a reload
    await load("totals.csv", "Sample,SiO2,Al2O3,MgO,CaO,H2O\ngood,50,14,20,15,\nlow,48,12,20,15,5\nsum,80,60,60,41,\n");
    t = await report("totals.csv");
    assert(/2 plotted, 1 skipped/.test(t) && /line 4: the oxides add up to more than 110 wt%: not an analysis in wt%/.test(t), t);
    await page.fill("#totMin", "97"); await page.press("#totMin", "Tab");
    await page.waitForFunction(() => /1 plotted, 2 skipped/.test(document.getElementById("csvReport").textContent));
    assert(/line 3: the oxides add up to less than 97 wt%/.test(await page.textContent("#csvReport")), await page.textContent("#csvReport"));
    await page.fill("#totMin", "200"); await page.press("#totMin", "Tab");
    assert(await page.inputValue("#totMin") === "97", "limits the wrong way round are not taken: " + await page.inputValue("#totMin"));
    await page.reload(); await page.waitForFunction(() => /1 plotted, 2 skipped/.test(document.getElementById("csvReport").textContent));
    assert(await page.inputValue("#totMin") === "97", "limit after a reload");
    // a workbook cut off in the middle says so; a cancelled import leaves the report as it was
    await page.setInputFiles("#csvFile", { name: "cut.xlsx", mimeType: "application/zip", buffer: zip({ "xl/workbook.xml": "<workbook/>" }).subarray(0, 40) });
    t = await report("cut.xlsx");
    assert(/the end of the file is missing/.test(t), t);
    await load("x.csv", "XID,K20,SiO2,Al2O3,MgO,CaO\nX1,1,50,14,20,15\n");
    await page.waitForSelector("#mapGo", { state: "visible" });
    assert(/^Reading x\.csv/.test(await page.textContent("#csvReport")), "no progress: " + await page.textContent("#csvReport"));
    assert(await page.$$eval("#mapBody tr", (r) => r.filter((x) => x.cells[0].textContent === "XID").map((x) => x.querySelector("select").value).join()) === "__label", "XID");
    await page.keyboard.press("Escape");
    t = await report("cut.xlsx");
    // two sheets with a table and one without
    const sheet = (rows, merged) => '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' + rows.map((r) => "<row>" + r.map((c) => '<c t="inlineStr"><is><t>' + c + "</t></is></c>").join("") + "</row>").join("") + "</sheetData><mergeCells>" + (merged || []).map((m) => '<mergeCell ref="' + m + '"/>').join("") + "</mergeCells></worksheet>";
    const head = ["label", "SiO2", "Al2O3", "MgO", "CaO"], names = ["Read me", "Ol", "Px"];
    await page.setInputFiles("#csvFile", { name: "b.xlsx", mimeType: "application/zip", buffer: zip({
      "xl/workbook.xml": '<workbook xmlns:r="r"><sheets>' + names.map((n, i) => '<sheet name="' + n + '" r:id="r' + i + '"/>').join("") + "</sheets></workbook>",
      "xl/_rels/workbook.xml.rels": "<Relationships>" + names.map((n, i) => '<Relationship Id="r' + i + '" Target="s' + i + '.xml"/>').join("") + "</Relationships>",
      "xl/s0.xml": sheet([["notes"]]), "xl/s1.xml": sheet([head, ["o", 40, 1, 50, 1]]), "xl/s2.xml": sheet([head, ["p", 52, 3, 25, 18], ["q", 53, 2, 25, 18]]) }) });
    await page.waitForSelector("#sheetGo", { state: "visible" });
    assert(await page.$$eval("#sheetList label", (l) => l.map((x) => x.textContent.trim() + x.firstChild.checked).join()) === "Ol (1)true,Px (2)false", "sheets");
    await page.check('#sheetList input[value="1"]');
    await page.click("#sheetGo");
    t = await report("b.xlsx");
    assert(/3 plotted/.test(t) && !/earlier one/.test(t), t);
    assert(/Ol[^]*Px/.test(await page.textContent("#legend2d")) && !/xlsx/.test(await page.textContent("#legend2d")), "legend: " + await page.textContent("#legend2d"));
    // a text in a merged cell stands for every sample it covers, though not for the empty column E
    const same = (n, v) => [n, v, v, v, "", v];
    await page.setInputFiles("#csvFile", { name: "zones.xlsx", mimeType: "application/zip", buffer: zip({
      "xl/workbook.xml": '<workbook xmlns:r="r"><sheets><sheet name="Z" r:id="r0"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="r0" Target="s0.xml"/></Relationships>',
      "xl/s0.xml": sheet([["", "Host", "", "Vein"], ["Point", "g1", "", "", "", "g2"], same("SiO2", 50), same("Al2O3", 14), same("MgO", 20), same("CaO", 15)], ["B1:C1", "D1:F1", "B2:D2"]) }) });
    t = await report("zones.xlsx");
    assert(/4 plotted/.test(t) && /Host[^]*Vein/.test(await page.textContent("#legend2d")) && !/no value/.test(await page.textContent("#legend2d")), t + await page.textContent("#legend2d"));
  });

  await test("a row of the dataset opens as the single sample with the same result; Undo brings the last one back", async (page) => {
    await ready(page);
    await page.setInputFiles("#csvFile", { name: "g.csv", mimeType: "text/csv", buffer: Buffer.from("label,SiO2,Al2O3,Fe2O3T,MgO,CaO,Na2O,fe_ratio\ntotal,50,14,12,9,11,2.1,\nown,50,14,12,9,11,2.1,0.4\n") });
    await page.waitForFunction(() => /2 plotted/.test(document.getElementById("csvReport").textContent));
    await page.click('[data-tab="ttab"]');
    const before = await page.inputValue("#label"), cells = (i) => page.$$eval('#tabout tr[data-i="' + i + '"] td', (t) => t.slice(1).map((c) => c.textContent).join());
    await page.evaluate(() => document.querySelector("#fxChips button").click());
    assert(/<sub>0\.88<\/sub>Fe<sub>0\.12<\/sub>\)<sub>2<\/sub>SiO<sub>4<\/sub>/.test(await page.innerHTML("#cap2d")), "formula in the caption: " + await page.innerHTML("#cap2d"));
    await page.evaluate(() => document.querySelector("#fxChips button").click());
    for (const [i, name, field] of [[0, "total", "FeO*"], [1, "own", "Fe2O3"]]) {
      await page.click('#tabout tr[data-i="' + i + '"]'); await page.click("#inspOpen");
      assert(await page.inputValue("#label") === name && await page.textContent("#classFor") === "for " + name, "not opened: " + name);
      assert(await cells(-1) === await cells(i), name + ": " + await cells(-1) + " / " + await cells(i));
      assert(Number(await page.inputValue('#oxgrid input[data-ox="' + field + '"]')) > 0, name + ": iron not in " + field);
      await page.click(".toast button");
      assert(await page.inputValue("#label") === before && await page.locator('#tabout tr[data-i="-1"]').count() === 0, "not undone: " + name);
    }
  });

  await test("legend texts can be changed and count the analyses: page, export, after a reload; a new dataset starts afresh", async (page) => {
    await ready(page);
    const f = (name, n) => ({ name, mimeType: "text/csv", buffer: Buffer.from("label,SiO2,Al2O3,MgO,CaO\n" + Array.from({ length: n }, (_, i) => "s" + i + ",5" + i + ",14,9,11").join("\n") + "\n") });
    await page.setInputFiles("#csvFile", [f("one.csv", 3), f("two.csv", 2)]);
    await page.waitForFunction(() => /5 plotted/.test(document.getElementById("csvReport").textContent));
    await page.click('[data-tab="t2d"]');
    const legend = () => page.$$eval("#legend2d > *", (els) => els.map((e) => e.textContent).join("|"));
    // the example the workbench opens with is not part of the user's data: left out until it is edited or asked for
    const inTable = () => page.locator('#tabout tr[data-i="-1"]').count();
    assert(/^source file:\|one\|two\|Reference phases/.test(await legend()) && await page.locator('#svgwrap [data-i="-1"]').count() === 0 && await inTable() === 0, "example among the data: " + await legend());
    await page.click('[data-mode="sample"]'); const was = await page.inputValue('#oxgrid input[data-ox="MgO"]');
    await page.fill('#oxgrid input[data-ox="MgO"]', "12"); await page.click("#calc");
    assert(/^Sample\|/.test(await legend()) && await inTable() === 1, "an edited sample is not shown");
    await page.fill('#oxgrid input[data-ox="MgO"]', was); await page.click("#calc");
    assert(await inTable() === 0, "example back"); await page.click('[data-mode="dataset"]'); await page.check("#withSample", { force: true });
    assert(/^Sample\|source file:\|one\|two\|Reference phases/.test(await legend()) && await inTable() === 1, await legend());
    await page.click(".expopts > summary"); await page.check("#expCount", { force: true }); await page.click("#expNamesBox > summary");
    const set = async (label, text) => { await page.fill('#expNames input[aria-label="' + label + '"]', text); await page.keyboard.press("Tab"); };
    await set("Heading of the groups", ""); await set("Legend text for one.csv", "Etna <2 ka"); await set("Legend text for Sample", "Mine");
    assert(/^Mine\|Etna <2 ka \(n = 3\)\|two \(n = 2\)\|Reference phases/.test(await legend()), await legend());
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#dlsvg")]);
    assert(/Etna &lt;2 ka \(n = 3\)/.test(fs.readFileSync(await dl.path(), "utf8")), "exported legend");
    await page.reload(); await page.waitForFunction(() => window.tetrascopeReady && /plotted/.test(document.getElementById("csvReport").textContent));
    assert(/^Mine\|Etna <2 ka \(n = 3\)\|two \(n = 2\)\|/.test(await legend()), "after a reload: " + await legend());
    await page.click(".expopts > summary"); await page.click("#expNamesBox > summary");
    await set("Legend text for one.csv", "");
    assert(/\|one \(n = 3\)\|/.test(await legend()), "an empty field gives the original text: " + await legend());
    await page.setInputFiles("#csvFile", [f("one.csv", 1), f("two.csv", 1)]);
    await page.waitForFunction(() => /2 plotted/.test(document.getElementById("csvReport").textContent));
    assert(/^Sample\|source file:\|/.test(await legend()), "texts of the last dataset: " + await legend());
  });

  const SUITES = { name: "suites.csv", mimeType: "text/csv", buffer: Buffer.from("label,suite,SiO2,Al2O3,MgO,CaO\na1,Koyna,50,14,9,11\nb1,Bushe,48,15,10,11\nc1,Neral,51,13,8,10\na2,Koyna,49,14,8,11\nb2,Bushe,47,15,11,11\n") };
  await test("groups and single points can be hidden from the legend and the inspector: diagrams, table, CSV and figure files, after a reload", async (page) => {
    await ready(page);
    await page.setInputFiles("#csvFile", SUITES);
    await page.waitForFunction(() => /5 plotted/.test(document.getElementById("csvReport").textContent));
    await page.click('[data-tab="t2d"]');
    const dots = () => page.$$eval("#svgwrap [data-i]", (e) => e.map((x) => /^\w+/.exec(x.textContent)[0]).sort().join());
    const entry = (n, id) => page.locator("#" + (id || "legend2d") + ' [data-key="' + n + '"]');
    const file = async (sel) => { const [d] = await Promise.all([page.waitForEvent("download"), page.click(sel)]); return fs.readFileSync(await d.path(), "utf8"); };
    await entry("Koyna").click();
    assert(await dots() === "b1,b2,c1" && await entry("Koyna").getAttribute("aria-pressed") === "false", "hidden: " + await dots());
    assert(await page.evaluate(() => document.activeElement.dataset.key) === "Koyna", "focus lost");
    assert(await page.locator("#tabout tr[data-i]").count() === 3 && /2 row\(s\) hidden/.test(await page.textContent("#tabout")), "table");
    const svg = await file("#dlsvg");
    assert(/<g id="data-Bushe"/.test(svg) && !/Koyna|hidden/.test(svg), "figure");
    assert((await file("#dlcsv")).split("\r\n").length === 4, "coordinates"); await page.click('[data-tab="ttab"]');
    assert((await file("#dlnorm")).split("\r\n").length === 4, "norms");
    await page.click('[data-tab="t3d"]'); await entry("Koyna", "legend3d").click(); await page.click('[data-tab="t2d"]');
    assert(await dots() === "a1,a2,b1,b2,c1", "back from the 3-D legend: " + await dots());
    await entry("Neral").dblclick(); assert(await dots() === "c1", "only these: " + await dots());
    await entry("Neral").dblclick(); assert(await dots() === "a1,a2,b1,b2,c1", "all again: " + await dots());
    await page.click('#svgwrap [data-i="3"]'); await page.click("#inspHide");
    assert(await dots() === "a1,b1,b2,c1" && !(await page.isVisible("#inspector")), "one point: " + await dots());
    await page.click(".toast button"); assert(await dots() === "a1,a2,b1,b2,c1", "undo: " + await dots());
    await entry("Bushe").focus(); await page.keyboard.press("Enter");
    await page.selectOption("#colorBy", "__mg");                     // the rows stay hidden under other colours and settings
    await page.selectOption("#dotSize", "6"); await page.reload();
    await page.waitForFunction(() => window.tetrascopeReady && /plotted/.test(document.getElementById("csvReport").textContent));
    assert(await dots() === "a1,a2,c1" && await page.getAttribute("#svgwrap circle[data-i]", "r") === "6", "after a reload: " + await dots());
    await page.click("#legend2d [data-showall]"); assert(await dots() === "a1,a2,b1,b2,c1" && !(await page.locator("[data-showall]").count()), "show all: " + await dots());
    await page.click('[data-mode="dataset"]'); await page.selectOption("#colorBy", "suite"); await entry("Koyna").click();      // and when another file is added
    await page.check("#csvAdd", { force: true });
    await page.setInputFiles("#csvFile", { name: "more.csv", mimeType: "text/csv", buffer: Buffer.from("label,suite,SiO2,Al2O3,MgO,CaO\nk1,constructor,50,15,9,12\nk2,toString,49,15,9,12\n") });
    await page.waitForFunction(() => /7 plotted/.test(document.getElementById("csvReport").textContent));
    await page.selectOption("#colorBy", "suite");
    assert(await dots() === "b1,b2,c1,k1,k2" && /Ko[^]*constructor ?toString ?Ref/.test(await page.textContent("#legend2d")), "file added: " + await dots() + await page.textContent("#legend2d"));
    await entry("constructor").click(); await page.reload();
    await page.waitForFunction(() => window.tetrascopeReady && /plotted/.test(document.getElementById("csvReport").textContent));
    assert(await dots() === "b1,b2,c1,k2", "after a reload, two files: " + await dots());
  });

  await test("work saved to a file opens again with its dataset, colours, symbols, hidden rows, diagram and figure options; Undo; other files are refused", async (page) => {
    await ready(page);
    await page.setInputFiles("#csvFile", SUITES);
    await page.waitForFunction(() => /5 plotted/.test(document.getElementById("csvReport").textContent));
    await page.click('[data-tab="t2d"]');
    await page.click(".expopts > summary");
    await page.waitForFunction(() => { const p = document.querySelector(".expopts-panel").getBoundingClientRect(); return p.width && p.left >= document.getElementById("svgwrap").closest(".pane").getBoundingClientRect().left; }, null, { timeout: 3000 });      // not cut off at 1280 px
    await page.selectOption("#expWidth", "120"); await page.check("#expCount", { force: true }); await page.click("#expNamesBox > summary");
    await page.fill('#expNames input[aria-label="Colour of Bushe"]', "#123456"); await page.selectOption('#expNames select[aria-label="Symbol of Bushe"]', "3");
    await page.fill('#expNames input[aria-label="Legend text for Neral"]', "Upper Neral"); await page.keyboard.press("Tab");
    await Promise.all([page.waitForEvent("download"), page.click("#dlpng")]); const open = () => page.evaluate(() => document.querySelector("details.expopts").open);
    assert(await open(), "the figure options close when the figure is saved");
    await page.locator('#legend2d [data-key="Koyna"]').click(); assert(!(await open()), "the figure options stay open over the page");
    await page.evaluate(() => { const s = document.getElementById("proj"); s.selectedIndex = 2; s.dispatchEvent(new Event("change")); });
    await page.fill("#totMin", "60"); await page.keyboard.press("Tab"); await page.click('[data-tab="t3d"]'); await page.click("#zoomFit"); await page.click('[data-tab="t2d"]');
    const view = () => page.evaluate(() => [document.getElementById("legend2d").innerHTML, document.getElementById("svgwrap").innerHTML, document.getElementById("csvReport").textContent,
      document.getElementById("expWidth").value, document.getElementById("totMin").value, document.getElementById("label").value, document.getElementById("proj").value].join("\n"));
    const was = await view();
    assert(/background:#123456/.test(was) && /data-shape="3"/.test(was) && /Upper Neral \(n = 1\)/.test(was), was.slice(0, 900));
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#saveWork")]);
    assert(/^tetrascope_suites_\d{4}-\d\d-\d\d\.json$/.test(dl.suggestedFilename()), dl.suggestedFilename());
    const saved = fs.readFileSync(await dl.path()), work = { name: "work.json", mimeType: "application/json", buffer: saved };
    // another window, another dataset and sample
    await page.evaluate(() => { sessionStorage.clear(); localStorage.clear(); }); await page.goto("about:blank"); await ready(page);
    await page.click('[data-tab="t2d"]'); await page.evaluate(() => document.getElementById("loadYT").click());
    await page.setInputFiles("#csvFile", work); await page.waitForFunction(() => /suites.csv: 5 plotted/.test(document.getElementById("csvReport").textContent));
    assert(await view() === was, "not the same view:\n" + (await view()).slice(0, 1500));
    await page.reload(); await page.waitForFunction(() => window.tetrascopeReady && /plotted/.test(document.getElementById("csvReport").textContent));
    assert(await page.textContent("#legend2d") === await page.evaluate((h) => { const d = document.createElement("div"); d.innerHTML = h; return d.textContent; }, was.split("\n")[0]), "after a reload");
    await page.evaluate(() => document.getElementById("dropcsv").click()); await page.setInputFiles("#csvFile", work);
    await page.click(".toast button"); assert(await page.textContent("#csvReport") === "" && await page.locator('#svgwrap [data-i="-1"]').count() === 1, "undo");
    for (const bad of ["{}", "[1", '{"tetrascope":"1","state":{"v":1},"dataset":{"records":[null],"columns":[]}}']) {
      await page.setInputFiles("#csvFile", { name: "x.json", mimeType: "application/json", buffer: Buffer.from(bad) });
      await page.waitForFunction(() => [...document.querySelectorAll(".toast")].some((t) => /not a file saved by TetraScope/.test(t.textContent)));
      await page.evaluate(() => document.querySelectorAll(".toast").forEach((t) => t.remove()));
    }
    const half = JSON.parse(saved), before = await page.textContent("#legend2d"); half.dataset.records[0].oxides = { SiO2: {} }; half.view.totals = "x"; half.view.off = 3; half.dataset.groupKey = { a: 1 }; half.view.looks.Bushe = null;
    await page.setInputFiles("#csvFile", { name: "x.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(half)) });
    await page.waitForSelector(".toast"); await page.waitForTimeout(200);
    assert(before && await page.locator("#svgwrap svg").count() === 1, "a damaged file leaves no diagram");
    const evil = JSON.parse(saved); evil.view.looks.Bushe.c = "red;background-image:url(//x.test/a)"; evil.dataset.records[0].color = '"><img src=x>'; evil.view.names.Neral = "<img src=x onerror=alert(1)>";
    evil.dataset.name = evil.dataset.note = evil.view.names.Neral + ".csv"; evil.dataset.columns.push(evil.view.names.Neral); evil.dataset.records.forEach((r) => { r.label = r.from = r.meta.suite = r.line = "<img src=x>" + r.label; });
    await page.setInputFiles("#csvFile", { name: "x.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(evil)) });
    await page.waitForFunction(() => /<img.*5 plotted/.test(document.getElementById("csvReport").textContent));
    await page.click('#svgwrap [data-i="2"]');                 // it lies free; a1 is hidden
    assert(!/x\.test/.test(await page.innerHTML("#legend2d")) && await page.locator('img[src="x"]').count() === 0, "an edited file");
  });

  await test("a dataset is counted by Yoder & Tilley group, and coloured by it: table, renamed and hidden groups, copy, own colour for each", async (page) => {
    await ready(page);
    assert(!(await page.isVisible("#ytBox")), "shown without a dataset");
    await page.click('[data-mode="dataset"]'); await page.setInputFiles("#csvFile", { name: "s.csv", mimeType: "text/csv", buffer: Buffer.from(
      "label,suite,SiO2,Al2O3,MgO,CaO,Na2O\nq1,Upper,55,14,8,11,2\nq2,Lower,54,14,8,11,2\no1,Upper,48,15,12,11,2\nn1,Lower,42,14,12,13,4\nn2,Lower,41,14,12,13,4\nm1,Lower,41,0,50,0,0\n") });
    await page.waitForFunction(() => /6 plotted/.test(document.getElementById("csvReport").textContent));
    const table = () => page.$$eval("#ytout tr", (r) => r.map((x) => [...x.children].map((c) => c.textContent).join(" ")).join(" | "));
    const first = await table();
    assert(first === "suite Qz Ol+Hy Ne other n | Upper 1 1 – – 2 | Lower 1 – 2 1 4 | All 2 1 2 1 6 | % 33 17 33 17 ", "table: " + first);
    await page.evaluate(() => { navigator.clipboard.writeText = (t) => { window.copied = t; return Promise.resolve(); }; });
    await page.click("#ytout .copytsv"); const tsv = await page.evaluate(() => window.copied);
    assert(/^suite\t1\. tholeiite, oversaturated\t3\. olivine/.test(tsv) && /\nLower\t1\t0\t2\t1\t4\n/.test(tsv), "copied: " + tsv);
    await page.click('[data-tab="t2d"]'); await page.locator('#legend2d [data-key="Upper"]').click();
    assert(/^suite Qz Ne other n \| Lower 1 2 1 4 \| %/.test(await table()) && /4 analyses/i.test(await page.textContent("#ytSum")), "hidden group: " + await table());
    await page.click("#legend2d [data-showall]");
    await page.selectOption("#colorBy", "__yt");
    const look = () => page.$$eval("#legend2d .lgb", (b) => b.map((x) => x.dataset.key + getComputedStyle(x.firstChild).backgroundColor));
    const all = await look();
    assert(all.length === 4 && /^1\. tholeiite, oversaturated/.test(all[0]) && /^3\./.test(all[1]) && /^5\. alkali basaltrgb/.test(all[2]) && /^feldspar-free/.test(all[3]), "legend: " + all.join("; "));
    assert(/^ Qz Ol\+Hy Ne other n \| All 2/.test(await table()) && !/suite|Group/.test(await page.textContent("#tabout tr")) && await page.locator("#tabout td:last-child .sw").count() === 6, "coloured by group: " + await table());
    // another dataset without the first groups: the colour of a group is the same
    await page.setInputFiles("#csvFile", { name: "n.csv", mimeType: "text/csv", buffer: Buffer.from("label,SiO2,Al2O3,MgO,CaO,Na2O\nn1,42,14,12,13,4\nn2,41,14,12,13,4\n") });
    await page.waitForFunction(() => /2 plotted/.test(document.getElementById("csvReport").textContent));
    await page.selectOption("#colorBy", "__yt"); const two = await look();
    assert(two.length === 1 && two[0] === all[2], "colour differs: " + two + " / " + all[2]);
  });

  await test("groups differ in symbol: diagram, table, legend, export, selection ring, and the switch survives a reload", async (page) => {
    await ready(page);
    await page.setInputFiles("#csvFile", { name: "g.csv", mimeType: "text/csv", buffer: Buffer.from("label,suite,SiO2,Al2O3,MgO,CaO\na,Koyna,50,14,9,11\nb,Bushe,48,15,10,11\nc,Neral,51,13,8,10\n") });
    await page.waitForFunction(() => /3 plotted/.test(document.getElementById("csvReport").textContent));
    const shapes = () => page.evaluate(() => [
      [0, 1, 2].map((i) => document.querySelector('#svgwrap [data-i="' + i + '"]').tagName).join(),
      [...document.querySelectorAll("#legend2d .lgin .sw")].map((e) => e.dataset.shape).join(),
      [...document.querySelectorAll('#tabout tr[data-i] .sw')].map((e) => e.dataset.shape).join()].join(" | "));
    assert(await shapes() === "circle,path,path | 0,1,2 | 0,1,2", "symbols: " + await shapes());
    await page.click('[data-tab="t2d"]');
    await page.click('#svgwrap [data-i="1"]');
    const off = await page.evaluate(() => { const a = document.querySelector('#svgwrap [data-i="1"]').getBoundingClientRect(), b = document.getElementById("hlring").getBoundingClientRect();
      return Math.hypot(a.x + a.width / 2 - b.x - b.width / 2, a.y + a.height / 2 - b.y - b.height / 2); });
    assert(off < 1, "ring off its point by " + off);
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#dlsvg")]);
    const leg = /id="layer-legend"[^]*$/.exec(fs.readFileSync(await dl.path(), "utf8"))[0];
    assert((leg.match(/<path/g) || []).length === 4 && !/<rect/.test(leg), "exported legend symbols");
    await page.evaluate(() => document.getElementById("symbols").click());
    assert(await shapes() === "circle,circle,circle | 0,0,0 | 0,0,0", "switched off: " + await shapes());
    await page.reload();
    await page.waitForFunction(() => /3 plotted/.test(document.getElementById("csvReport").textContent));
    assert(await shapes() === "circle,circle,circle | 0,0,0 | 0,0,0", "after a reload: " + await shapes());
  });

  await test("Fit zooms to the points; the zoomed scale names its grid lines correctly, on screen and in the figure", async (page) => {
    await ready(page);
    await page.evaluate(() => { document.getElementById("loadYT").click(); document.getElementById("withSample").click(); document.querySelector('[data-tab="t2d"]').click(); });
    await page.click("#z2fit");
    const cap = await page.textContent("#cap2d");
    assert(Number(/Zoomed ×([0-9.]+)/.exec(cap)[1]) > 2 && /1 point\(s\) outside the view/.test(cap), "fit: " + cap.slice(-160));
    // every named grid line must pass where its name says: compare with the sample, whose components are known
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#dlsvg")]);
    const svg = fs.readFileSync(await dl.path(), "utf8");
    const bad = await page.evaluate((t) => {
      const d = new DOMParser().parseFromString(t, "image/svg+xml"), out = [];
      const c = d.querySelector('[data-i="-1"]'), x = +c.getAttribute("cx"), y = +c.getAttribute("cy");
      const comp = Object.fromEntries([...document.querySelectorAll("#projout tr")].slice(1).map((r) => [r.cells[0].textContent, +r.cells[1].textContent]));
      const names = [...d.querySelectorAll("#layer-frame text")].map((e) => [/^(CS|MS|A) (\d+)$/.exec(e.textContent), +e.getAttribute("x"), +e.getAttribute("y")]).filter((e) => e[0]);
      const lines = [...d.querySelectorAll("#layer-frame line[stroke-dasharray]")].map((l) => ["x1", "y1", "x2", "y2"].map((k) => +l.getAttribute(k)));
      const slope = { A: 0, MS: 1, CS: -1 };       // horizontal, rising and falling lines
      const dist = (l, px, py) => ((l[2] - l[0]) * (py - l[1]) - (l[3] - l[1]) * (px - l[0])) / Math.hypot(l[2] - l[0], l[3] - l[1]);
      const kind = (l) => Math.abs(l[3] - l[1]) < 0.2 ? 0 : (l[3] - l[1]) * (l[2] - l[0]) < 0 ? 1 : -1;
      ["A", "MS", "CS"].forEach((k) => {
        const own = names.filter((n) => n[0][1] === k).map((n) => {
          const l = lines.filter((q) => kind(q) === slope[k]).sort((a, b) => Math.abs(dist(a, n[1] + 14, n[2] - 3)) - Math.abs(dist(b, n[1] + 14, n[2] - 3)))[0];
          return [+n[0][2], Math.abs(dist(l, x, y))]; }).sort((a, b) => a[0] - b[0]);
        if (own.length < 2) { out.push(k + ": " + own.length + " names"); return; }
        const near = own.reduce((a, b) => (a[1] < b[1] ? a : b));      // the named line nearest the sample
        const gap = Math.abs(near[0] - comp[k]), next = own.map((o) => Math.abs(o[0] - comp[k])).sort((a, b) => a - b)[0];
        if (gap > next + 2.5) out.push(k + ": sample at " + comp[k] + ", nearest line named " + near[0]);
      });
      return out;
    }, svg);
    assert(!bad.length, bad.join("; "));
    assert(/id="layer-view"/.test(svg), "no locator in the figure");
    await page.click("#z2reset");
    assert(!/Zoomed/.test(await page.textContent("#cap2d")), "reset");
    const said = () => page.evaluate(() => /Saved the projected diagram/.test(document.body.innerText));
    assert(!await said(), "message shown on the diagram's own tab");
    await page.click('[data-tab="t3d"]');
    await Promise.all([page.waitForEvent("download"), page.click("#dlsvg")]);
    assert(await said(), "the 3-D tab does not say which figure was saved");
  });

  await test("Fit in the 3-D view spreads the points about the middle; Reset and another tetrahedron undo it", async (page) => {
    await ready(page);
    await page.evaluate(() => { document.getElementById("loadYT").click(); document.querySelector('[data-tab="t3d"]').click();
      ["showplanes", "showline"].forEach((id) => document.getElementById(id).click()); });
    // the box around the pixels in the dataset colour, as parts of the canvas
    const box = () => page.evaluate(() => {
      const c = document.getElementById("cv"), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      let x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1;
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200 && d[i + 2] > 170 && d[i] < 60 && d[i + 1] < 140) {
        const p = i / 4, x = p % c.width, y = (p - x) / c.width; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      return { w: (x1 - x0) / c.width, h: (y1 - y0) / c.height, x: (x0 + x1) / 2 / c.width, y: (y0 + y1) / 2 / c.height, x0, y0, right: c.width - x1, bottom: c.height - y1 };
    });
    const same = (p, q) => ["x0", "y0", "right", "bottom"].every((k) => Math.abs(p[k] - q[k]) <= 2);   // edges are smoothed differently from draw to draw
    const a = await box();
    assert(a.w > 0 && a.w < 0.3, "start: " + JSON.stringify(a));
    await page.click("#zoomFit");
    const b = await box();
    assert(b.w > 1.8 * a.w && Math.abs(b.x - 0.5) < 0.2 && Math.abs(b.y - 0.5) < 0.2 && Math.min(b.x0, b.y0, b.right, b.bottom) > 5, "fit: " + JSON.stringify([a, b]));
    await page.click("#viewReset");
    assert(same(await box(), a), "reset did not restore the view: " + JSON.stringify([a, await box()]));
    await page.focus("#cv"); await page.keyboard.press("f");
    assert(same(await box(), b), "the F key differs from the button");
    const set = (v) => page.evaluate((s) => { const e = document.getElementById("space"); e.value = s; e.dispatchEvent(new Event("change", { bubbles: true })); }, v);
    await set("basalt"); await set("cmas");
    assert(same(await box(), a), "the fitted view was kept for another tetrahedron");
  });

  await test("both CSV files end with the descriptive columns of the dataset's file", async (page) => {
    await ready(page);
    await page.setInputFiles("#csvFile", { name: "g.csv", mimeType: "text/csv", buffer: Buffer.from('label,suite,X,SiO2,Al2O3,MgO,CaO,locality\na,Koyna,7,50,14,9,11,"Pune, W"\nb,Bushe,,48,15,10,11,\n') });
    await page.waitForFunction(() => /2 plotted/.test(document.getElementById("csvReport").textContent));
    for (const [tab, id] of [["t2d", "#dlcsv"], ["ttab", "#dlnorm"]]) {
      await page.click('[data-tab="' + tab + '"]');
      const [dl] = await Promise.all([page.waitForEvent("download"), page.click(id)]);
      const t = fs.readFileSync(await dl.path(), "utf8").split("\r\n"), x = id === "#dlcsv" ? "X (file)" : "X";
      assert(t[0].endsWith(",suite," + x + ",locality") && t[1].endsWith(',Koyna,7,"Pune, W"') && t[2].endsWith(",Bushe,,") && t.filter(Boolean).length === 3, id + ": " + t.join(" / "));
    }
  });

  await test("a GEOROC file opens with one click: units in names, two sample columns, LOI beside H2O, iron given twice", async (page) => {
    await ready(page);
    await page.setInputFiles("#csvFile", { name: "georoc.csv", mimeType: "text/csv", buffer: Buffer.from(
      '"CITATION","TECTONIC SETTING","LOCATION","SAMPLE NAME","SAMPLE ID","ROCK TYPE","SIO2(WT%)","TIO2(WT%)","AL2O3(WT%)","FE2O3(WT%)","FEO(WT%)","FEOT(WT%)","CAO(WT%)","MGO(WT%)","MNO(WT%)","K2O(WT%)","NA2O(WT%)","P2O5(WT%)","H2O(WT%)","LOI(WT%)","NI(PPM)"\n'
      + '"[1]","CFB","DECCAN","MB-1","11","VOL","49.1","2.3","13.6","","","13.2","10.4","6.1","0.2","0.25","2.4","0.22","","-0.4","80"\n'
      + '"[1]","CFB","RAJMAHAL","RJ-2","12","VOL","50.2","2.6","13.1","3.5","10.2","13.35","9.8","5.4","0.2","0.4","2.5","0.25","0.6","1.1","60"\n'
      + '"[2]","CFB","DECCAN","K-only","13","VOL","","1.1","","","","","","","","0.4","","","","",""\n"[2]","CFB","DECCAN","K-too","14","VOL","","","","","","","","","","0.4","","","","",""\n'
      + '"[2]","CFB","DECCAN","Ni-only","15","VOL","","","","","","","","","","","","","","","70"\n"[2]","CFB","DECCAN","no-Ca","16","VOL","49","2","14","","","12","","7","","","2.4","","","",""\n') });
    await page.waitForFunction(() => /plotted/.test(document.getElementById("csvReport").textContent));
    const rep = await page.textContent("#csvReport");
    assert(/3 plotted \(1 row\(s\) without oxide values left out: Ni-only; 3 column\(s\) kept as descriptive: TECTONIC SETTING, SAMPLE ID, NI\(PPM\)\), 2 skipped/.test(rep) && /lines 4, 5: the oxides add up to less than 50/.test(rep)
      && /line 7: no value for CaO, read as 0/.test(rep), rep);
    assert(await page.inputValue("#colorBy") === "LOCATION", "coloured by " + await page.inputValue("#colorBy"));
    await page.click('[data-tab="ttab"]');
    assert(/MB-1[^]*RJ-2/.test(await page.textContent("#tabout")), "sample names");
    // a hundred other columns: not asked about, but shown (folded) on request, unless a major oxide may be among them;
    // import and choices stay reachable on a phone
    await page.setViewportSize({ width: 390, height: 800 });
    const traces = Array.from({ length: 14 }, (_, i) => "T" + i + "(PPM)"), zeros = traces.map(() => "1").join();
    for (const [cao, open] of [["CaO", false], ["Lime", true]]) {
      await page.setInputFiles("#csvFile", { name: "t.csv", mimeType: "text/csv", buffer: Buffer.from("label," + traces + ",SiO2,Al2O3,MgO," + cao + "\na," + zeros + ",50,14,9,11\n") });
      if (!open) {
        await page.waitForFunction(() => /1 plotted \(14 column\(s\) kept as descriptive: T0\(PPM\)/.test(document.getElementById("csvReport").textContent));
        await page.click("#columnsAgain");
      }
      await page.waitForSelector("#dlgMap[open]");
      assert(await page.evaluate(() => document.querySelector("#mapBody details").open) === open, cao + ": other columns " + (open ? "folded" : "open"));
      assert(/SiO2/.test(await page.textContent("#mapBody > table")) && !/T3/.test(await page.textContent("#mapBody > table")), "oxides not first");
      if (open) await page.selectOption('#mapBody select[aria-label="Read column Lime as"]', "CaO");
      await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)).then(() => 1));      // the sheet slides in
      const box = await page.locator("#mapGo").boundingBox(), sel = await page.locator("#mapBody select").last().evaluate((e) => e.getBoundingClientRect().right);
      assert(box.y + box.height <= 800 && sel <= 390, "import button or choices off the screen");
      await page.click("#mapGo");
      await page.waitForFunction(() => /t\.csv: 1 plotted/.test(document.getElementById("csvReport").textContent));
      assert(!/no value/.test(await page.textContent("#csvReport")), "CaO not read");
      await page.evaluate(() => { document.getElementById("csvReport").textContent = ""; });
    }
  });

  await test("a large dataset: the largest groups are coloured and drawn last, too many labels are not tried, the table follows its tab", async (page) => {
    await ready(page);
    const rows = Array.from({ length: 1120 }, (_, i) => "r" + i + "," + (i < 40 ? "small" + i : i % 2 ? "ARC / a" + i : "PLUME / b" + i) + "," + (45 + i % 9) + "," + (12 + i % 5) + "," + (6 + i % 7) + "," + (9 + i % 4));
    await page.setInputFiles("#csvFile", { name: "big.csv", mimeType: "text/csv", buffer: Buffer.from("label,location,SiO2,Al2O3,MgO,CaO\n" + rows.join("\n") + "\n") });
    await page.waitForFunction(() => /1120 plotted/.test(document.getElementById("csvReport").textContent));
    const legend = await page.evaluate(() => [...document.querySelectorAll("#legend2d .lgin")].map((e) => e.textContent).join());
    assert(/^(PLUME,ARC|ARC,PLUME),small0,.*other \(31\)$/.test(legend), "legend: " + legend);
    const drawn = await page.evaluate(() => [...document.querySelectorAll("#layer-data [data-i]")].map((e) => +e.dataset.i));
    assert(drawn.length === 1120 && drawn.slice(0, 31).every((i) => i >= 9 && i < 40), "grey points not drawn first: " + drawn.slice(0, 35));
    await page.evaluate(() => document.getElementById("showDataLabels").click());
    assert(/More than 300 dataset points are in view/.test(await page.textContent("#cap2d")), "no word on the labels");
    assert(await page.evaluate(() => document.getElementById("tabout").innerHTML === ""), "table made while hidden");
    await page.click('[data-tab="ttab"]');
    assert(await page.locator("#tabout tr[data-i]").count() === 1000 && /First 1000 of 1120 rows/.test(await page.textContent("#tabout")), "long table not shortened");
    await page.click("#tableAll");
    assert(await page.locator("#tabout tr[data-i]").count() === 1120 && !(await page.locator("#tableAll").count()), "show all");
    const found = (t) => page.fill("#find", t).then(() => page.$$eval("#tabout tr[data-i]", (e) => e.length + " " + (e[0] ? e[0].cells[0].textContent : ""))), name = await page.evaluate(() => document.querySelector("#tabout tr[data-i='700'] td").textContent);
    assert(/^[1-9]\d* /.test(await found(name.toUpperCase())) && / of 1120$/.test(await page.textContent("#findN")), "find: " + name + ", " + await found(name));
    assert(await found("no such sample") === "0 " && /No sample or group/.test(await page.textContent("#tabout")) && /^1120 /.test(await found("")), "nothing found");
    await page.selectOption("#space", "basalt");
    assert(/Ol/.test(await page.textContent("#tabout tr")), "table not redrawn in view");
  });

  await test("a link naming an unknown diagram opens the first preset instead of failing", async (page) => {
    for (const d of [{ pr: "gone" }, { cu: { p: ["Q"], b: ["X"] } }]) {
      await page.goto("about:blank");
      await ready(page, base + "/index.html#s=" + Buffer.from(JSON.stringify(Object.assign({ v: 1, sp: "cmas", o: { SiO2: "50", MgO: "20", CaO: "12", Al2O3: "15" } }, d))).toString("base64url"));
      assert(await page.evaluate(() => window.tetrascopeReady === true) && await page.inputValue("#proj"), "not started");
    }
  });

  await test("typing over the example: leftover values are listed and can be removed; Clear resets the example menu", async (page) => {
    await ready(page);
    await page.fill("#ox_SiO2", "50.5"); await page.fill("#ox_Cr2O3", "0.2");
    const note = await page.textContent("#exNote");
    assert(/Fe₂O₃ 1\.31/.test(note) && !/SiO₂|Cr₂O₃/.test(note), "note lists typed oxides or misses leftovers: " + note);
    await page.waitForFunction(() => /Includes values left from the example: .*Fe₂O₃ 1\.31/.test(document.getElementById("classout").textContent));
    await page.click("#exDrop");
    assert(await page.locator("#exNote").isHidden(), "note still shown");
    assert(await page.inputValue("#ox_Fe2O3") === "" && await page.inputValue("#ox_SiO2") === "50.5" && await page.inputValue("#ox_Cr2O3") === "0.2", "wrong fields removed");
    await page.fill("#ox_MgO", "-3"); await page.fill("#ox_CaO", "abc"); await page.click("#calc");
    assert(/CaO \(not a number\)/.test(await page.textContent("#inputError")) || /MgO \(negative\)/.test(await page.textContent("#inputError")), "no reason given: " + await page.textContent("#inputError"));
    await page.fill("#ox_CaO", "11.5"); await page.fill("#ox_SiO2", "abc"); await page.click("#calc");
    assert(/^SiO₂ is not a number/.test(await page.textContent("#inputError")), "formula not subscripted in the message: " + await page.textContent("#inputError"));
    await page.click("#clear");
    assert(await page.inputValue("#examples") === "", "example menu still names an example after Clear");
  });

  await test("assumptions are listed by calculation step", async (page) => {
    await ready(page);
    const heads = await page.$$eval("#assumeout .asmhead", (hs) => hs.map((h) => h.textContent));
    assert(heads.join("|") === "CMAS projection (O'Hara 1968)|CIPW norm|Basalt tetrahedron (Yoder & Tilley 1962)", "steps: " + heads.join("|"));
  });

  await test("a script that fails to download is reported on the page, not left half-built", async (page, context, errors) => {
    await page.route("**/petro.js", (r) => r.abort());
    await page.goto(base + "/index.html");
    await page.waitForSelector(".bootfail", { timeout: 5000 });
    assert(/did not load completely/.test(await page.textContent(".bootfail")), "no load-failure notice");
    errors.length = 0;                     // the failed file and its knock-on errors are the point of this test
  });

  await test("typed but not calculated work survives leaving the page; the total waits for a fixed value; the example menu lets go", async (page) => {
    await ready(page);
    await page.fill("#label", "Halfway"); await page.fill("#ox_SiO2", "5000");
    assert(await page.inputValue("#examples") === "", "example menu still names the example after an edit");
    assert(/Anhydrous total —/.test(await page.textContent("#totalbar")), "total shown with a rejected value: " + await page.textContent("#totalbar"));
    await page.goto(base + "/index.html");                // leave at once: no Calculate ran
    await page.waitForFunction(() => document.querySelector("#projout table") || window.tetrascopeReady);
    assert(await page.inputValue("#label") === "Halfway" && await page.inputValue("#ox_SiO2") === "5000", "typed work lost on leaving");
  });

  await test("decimal comma read as a point; an oxide over 100 wt% is flagged; a repeated Save adds nothing", async (page) => {
    await ready(page);
    await page.fill("#ox_SiO2", "49,16");
    assert(await page.inputValue("#ox_SiO2") === "49.16", "decimal comma not converted");
    assert(/Still from the example .*Cr₂O₃ 0\.09/.test(await page.textContent("#exNote")), "no note on example values left in the form");
    assert(await page.getAttribute("#ox_SiO2", "aria-invalid") === "false", "converted value flagged");
    await page.fill("#ox_MgO", "1e9");
    assert(await page.getAttribute("#ox_MgO", "aria-invalid") === "true", "1e9 wt% not flagged");
    await page.click("#calc");
    assert(/exceed 100 wt%/.test(await page.textContent("#inputError")), "1e9 wt% not rejected");
    await page.fill("#ox_CaO", "-3"); await page.click("#calc");
    assert(/also check CaO/.test(await page.textContent("#inputError")), "second bad oxide not named: " + await page.textContent("#inputError"));
    await page.fill("#ox_CaO", "11.2");
    await page.fill("#ox_MgO", "10.41");
    await page.dblclick("#saveSample"); await page.click("#saveSample");
    assert(await page.locator("#collection li").count() === 1, "repeated Save made duplicates");
  });

  await test("manual opens from the workbench; every contents link resolves", async (page) => {
    await ready(page);
    await page.click("#btnHelp");
    const [manual] = await Promise.all([page.context().waitForEvent("page"),
                                        page.click('#dlgDocs a[href="manual.html"]')]);
    await manual.waitForLoadState();
    const broken = await manual.$$eval("nav.toc a", (as) => as.map((a) => a.getAttribute("href"))
      .filter((h) => !document.querySelector(h)));
    assert(!broken.length, "broken contents links: " + broken);
    assert((await manual.$$eval("h2", (h) => h.length)) >= 15, "manual sections missing");
  });

  await test("CSV upload, including a quoted label with a comma", async (page) => {
    await ready(page);
    await page.setInputFiles("#csvFile", path.join(ROOT, "data", "example_suite.csv"));
    await page.waitForFunction(() => /plotted/.test(document.getElementById("csvReport").textContent));
    const rep = await page.textContent("#csvReport");
    assert(/10 plotted/.test(rep), "expected 10 plotted, got: " + rep);
    await page.click('[data-tab="ttab"]');
    const rowText = await page.textContent("#tabout");
    assert(rowText.includes("Olivine nephelinite, strongly undersaturated (synthetic)"), "quoted label lost");
    // the nephelinite must be classified as alkaline: its SiO2 was not shifted
    const group = await page.$$eval("#tabout tr", (rows) => {
      const r = rows.find((x) => x.textContent.includes("Olivine nephelinite"));
      return r ? r.lastElementChild.textContent : "";
    });
    assert(/alkali basalt/.test(group), "nephelinite misclassified: " + group);
  });

  await test("CSV with a misspelt oxide header opens the column preview; lenient import skips it", async (page) => {
    await ready(page);
    const f = path.join(os.tmpdir(), "ohara_e2e_typo.csv");
    fs.writeFileSync(f, "label,Si02,MgO,CaO\nx,50,20,10\n");
    await page.setInputFiles("#csvFile", f);
    await page.waitForSelector("#dlgMap[open]");
    assert(await page.inputValue('#mapBody select[aria-label="Read column Si02 as"]') === "SiO2", "typo not guessed as SiO2");
    await page.click("#mapGo");
    await page.waitForFunction(() => /1 plotted/.test(document.getElementById("csvReport").textContent));
    assert(!(await page.evaluate(() => document.getElementById("dlgMap").open)), "preview left open");
    await page.check("#csvLenient");
    await page.setInputFiles("#csvFile", f);
    await page.waitForFunction(() => /plotted/.test(document.getElementById("csvReport").textContent));
    assert(!(await page.evaluate(() => document.getElementById("dlgMap").open)), "lenient import still asked");
  });

  await test("phone: corner labels stay inside the diagram; Excel's plain CSV (Windows-1252, empty columns) imports directly", async (page) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await ready(page);
    await page.click('[data-tab="t2d"]');
    for (const id of ["cmas_ol_CMS2_CAS2_S", "cmas_an_M2S_CMS2_S"]) {
      await page.selectOption("#proj", id);
      const out = await page.$$eval("#svgwrap svg text", (ts) => ts.filter((t) => {
        const b = t.getBBox(), vb = t.ownerSVGElement.viewBox.baseVal;
        return b.x < -0.5 || b.x + b.width > vb.width + 0.5;
      }).map((t) => t.textContent));
      assert(!out.length, id + ": cut off: " + out.join(", "));
    }
    await page.click('[data-mode="dataset"]');
    await page.setInputFiles('input[type=file]', { name: "excel.csv", mimeType: "text/csv",
      buffer: Buffer.from("label;SiO2;Al2O3;MgO;CaO;;\nB\xe9;49,5;13,5;11;10,5;;\n", "latin1") });
    await page.waitForFunction(() => /1 plotted/.test(document.getElementById("csvReport").textContent));
    assert((await page.content()).includes("B\u00e9"), "Windows-1252 label not decoded");
  });

  await test("an exported collection imports again without questions; a save that cannot be stored says so", async (page) => {
    await ready(page);
    await page.click("#saveSample");
    await page.click('[data-mode="collection"]');
    const [d] = await Promise.all([page.waitForEvent("download"), page.click("#exportCollection")]);
    await page.click('[data-mode="dataset"]');
    await page.setInputFiles("#csvFile", await d.path());
    await page.waitForFunction(() => /1 plotted/.test(document.getElementById("csvReport").textContent));
    assert(!(await page.locator("#dlgMap").isVisible()), "our own export asks about its columns");
    await page.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); }; });
    await page.click('[data-mode="sample"]');
    await page.fill("#label", "unstorable");
    await page.click("#saveSample");
    await page.waitForFunction(() => [...document.querySelectorAll(".toast")].some((t) => /^Not saved/.test(t.textContent)));
  });

  await test("printing shows the analysis and results without controls; the share dialog says dataset rows are not in the link", async (page) => {
    await ready(page);
    await page.click('[data-mode="dataset"]');
    await page.click("#loadYT");
    await page.click("#btnShare");
    assert(/dataset compositions are not in the link/.test(await page.textContent("#shareNote")), "no note on dataset rows");
    await page.keyboard.press("Escape");
    await page.click('[data-tab="t2d"]'); await page.emulateMedia({ media: "print" });
    await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
    assert(await page.locator('#legend2d [data-key]').first().isVisible(), "legend of the dataset not printed");
    assert(await page.locator("#oxgrid").isVisible() && await page.locator("#assumeout").isVisible(), "analysis or assumptions missing in print");
    for (const s of ["#btnShare", "#modeDataset", "#calc", ".viewbar", "footer"]) assert(await page.locator(s).first().isHidden(), s + " printed");
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
    assert(await page.evaluate(() => !document.getElementById("assumeBox").open), "state not restored after printing");
  });

  await test("results table sorts by any column; phone folds unused overlays, a link that uses one opens them", async (page) => {
    await ready(page);
    await page.click('[data-mode="dataset"]');
    await page.click("#loadYT");
    await page.click('[data-tab="ttab"]');
    const col = (n) => page.$$eval("#tabout tr[data-i]", (rows, n) => rows.map((r) => Number(r.cells[n].textContent)), n);
    const before = await col(1), num = (a, b) => a - b;
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    await page.click('#tabout [data-sort="CS"]');
    assert(same(await col(1), [...before].sort(num)), "not ascending");
    assert(await page.evaluate(() => document.activeElement.dataset.sort) === "CS", "focus lost");
    await page.keyboard.press("Enter");
    assert(same(await col(1), [...before].sort(num).reverse()), "not descending");
    await page.keyboard.press("Enter");
    assert(same(await col(1), before), "file order not restored");
    await page.click('#tabout [data-sort="CS"]');
    await page.selectOption("#space", "basalt");      // no CS here: file order, no error
    assert((await page.$$("#tabout tr[data-i]")).length === before.length, "rows lost");
    await page.click('[data-mode="sample"]');
    await page.check("#mcOn");
    await page.click("#calc");
    await page.setViewportSize({ width: 375, height: 740 });
    await page.reload(); await page.waitForFunction(() => window.tetrascopeReady);
    assert(await page.evaluate(() => document.getElementById("ovBox").open), "overlay in use but folded");
    await page.uncheck("#mcOn"); await page.click("#calc");
    await page.reload(); await page.waitForFunction(() => window.tetrascopeReady);
    assert(!(await page.evaluate(() => document.getElementById("ovBox").open)), "unused overlays not folded on a phone");
  });

  await test("a reload keeps the dataset, its colouring and the tab; a removed dataset stays removed", async (page) => {
    await ready(page);
    const again = async () => { await page.reload(); await page.waitForFunction(() => window.tetrascopeReady); };
    await page.click('[data-mode="dataset"]');
    await page.setInputFiles("#csvFile", { name: "two.csv", mimeType: "text/csv", buffer: Buffer.from(
      "label,suite,SiO2,Al2O3,FeO,MgO,CaO,Na2O\nA1,Kilauea,49.5,13.5,11,9,10.5,2.3\nB1,Etna,47.8,16.5,9.7,6,10.4,3.6\nbad,x,4950,1,1,1,1,1\n") });
    await page.selectOption("#colorBy", "suite");
    await page.click('[data-tab="ttab"]');
    const before = await page.textContent("#tabout"), report = await page.textContent("#csvReport");
    await again();
    assert(await page.textContent("#tabout") === before, "table differs after a reload");
    assert(await page.textContent("#csvReport") === report && /1 skipped/.test(report), "report differs: " + report);
    assert(await page.inputValue("#colorBy") === "suite", "colouring lost");
    assert(await page.locator("#tabout").isVisible(), "tab lost");
    await page.click('[data-mode="dataset"]');
    await page.click("#dropcsv");
    await again();
    assert((await page.$$("#tabout tr[data-i]")).length === 1, "a removed dataset came back");
    // more than a tab may store as it is: kept compressed
    const many = "label,suite,SiO2,Al2O3,FeO,MgO,CaO,Na2O,note\n" + Array.from({ length: 1000 }, (_, i) => "L" + i + ",S" + i % 3 + ",49.5,13.5,11,9,10.5,2.3," + "x".repeat(6000)).join("\n");
    await page.setInputFiles("#csvFile", { name: "many.csv", mimeType: "text/csv", buffer: Buffer.from(many) });
    if (await page.isVisible("#mapGo")) await page.click("#mapGo");
    await page.waitForFunction(() => /^data:/.test(sessionStorage.getItem("tetrascope.dataset")));
    await page.selectOption("#colorBy", "suite");
    await again();
    await page.waitForFunction(() => /1000 plotted/.test(document.getElementById("csvReport").textContent));
    assert(await page.inputValue("#colorBy") === "suite", "colouring of a large dataset lost");
  });

  await test("a file is added to the loaded dataset: one column per oxide, coloured by file, small groups on top, reports name the file", async (page) => {
    await ready(page);
    await page.click('[data-mode="dataset"]');
    assert(!(await page.locator("#addRow").isVisible()), "nothing to add to yet");
    const put = (name, text) => page.setInputFiles("#csvFile", { name, mimeType: "text/csv", buffer: Buffer.from(text) });
    await put("own.csv", "label,Location,SiO2,Al2O3,MgO,CaO\nmine,Koyna,50,14,9,11\nhalf,Koyna,20,1,1,1\n");
    await page.waitForFunction(() => /1 plotted/.test(document.getElementById("csvReport").textContent));
    await page.check("#csvAdd", { force: true });
    await put("db.csv", "SAMPLE NAME,LOCATION,SIO2(WT%),AL2O3(WT%),MGO(WT%),CAO(WT%)\n" + ["d1", "d2", "d3"].map((l, i) => l + ",ETNA," + (48 + i) + ",15,8,10").join("\n") + "\nnoCa,ETNA,52,15,8,\nbad,ETNA,5200,15,8,1\n");
    await page.waitForFunction(() => /own.csv \+ db.csv: 5 plotted/.test(document.getElementById("csvReport").textContent));
    const rep = await page.textContent("#csvReport");
    assert(/2 skipped/.test(rep) && /line 3 of own.csv: the oxides add up/.test(rep) && /line 6 of db.csv/.test(rep) && /line 5 of db.csv: no value for CaO/.test(rep), rep);
    assert(await page.inputValue("#colorBy") === "source file", "coloured by " + await page.inputValue("#colorBy"));
    const cols = await page.$$eval("#colorBy option", (els) => els.map((e) => e.value));
    assert(cols.join() === ",__mg,__yt,Location,SiO2,Al2O3,MgO,CaO,source file", "columns: " + cols);
    assert(await page.evaluate(() => [...document.querySelectorAll("#layer-data [data-i]")].pop().dataset.i) === "0", "the single sample is not on top");
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#dlcsv")]);
    assert(/mine,.*Koyna,own.csv\r\nd1,.*ETNA,db.csv/.test(fs.readFileSync(await dl.path(), "utf8")), "file names in the CSV");
    await page.reload(); await page.waitForFunction(() => window.tetrascopeReady && /plotted/.test(document.getElementById("csvReport").textContent));
    assert(await page.textContent("#csvReport") === rep, "report after a reload");
    await page.click('[data-mode="dataset"]');
    // rows without a major oxide can be left out, also after a reload
    await page.click("#wholeOnly");
    const whole = await page.textContent("#csvReport");
    assert(/: 4 plotted, 3 skipped/.test(whole) && /line 5 of db.csv: no value for a major oxide/.test(whole), whole);
    await page.reload(); await page.waitForFunction(() => window.tetrascopeReady && /plotted/.test(document.getElementById("csvReport").textContent));
    assert(await page.textContent("#csvReport") === whole, "rows left out are back after a reload");
    await page.click('[data-mode="dataset"]');
    await page.click("#wholeOnly");
    assert(await page.textContent("#csvReport") === rep, "rows are not plotted again");
    // several files at once: one column check for files with the same header, one bad file does not stop the others
    await page.uncheck("#csvAdd", { force: true });
    const csv = (name, text) => ({ name, mimeType: "text/csv", buffer: Buffer.from(text) }), odd = "label,K2O new,SiO2,Al2O3,MgO,CaO\n";
    await page.setInputFiles("#csvFile", [csv("a.csv", odd + "a1,x,50,14,9,11\n"), csv("b.xls", "x"), csv("a.csv", odd + "a2,y,48,15,10,11\n"), csv("c.csv", "label,MnO?,SiO2,Al2O3,MgO,CaO\nc1,z,47,15,10,11\n"),
      csv("d.csv", "label,SiO2,Al2O3,MgO,CaO\nd1,51,14,8,11\n")]);
    await page.waitForSelector("#dlgMap[open]");
    await page.click("#mapGo");
    await page.waitForFunction(() => /^c.csv/.test(document.getElementById("mapIntro").textContent) && document.getElementById("dlgMap").open);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => /c.csv: left out/.test(document.getElementById("csvReport").textContent));
    const many = await page.textContent("#csvReport");
    assert(/^a.csv \+ a.csv \(2\) \+ d.csv: 3 plotted/.test(many) && /b.xls: save the table as .xlsx/.test(many) && /c.csv: left out/.test(many), many);
    assert(await page.locator("#csvReport details").count() === 0, "nothing was left out of the files that were read");
    // the collection joins the dataset
    await page.click('[data-mode="sample"]'); await page.click("#saveSample");
    await page.click('[data-mode="collection"]'); await page.click("#addCollection");
    assert(/^a.csv and 3 more: 4 plotted/.test(await page.textContent("#csvReport")), await page.textContent("#csvReport"));
    await page.click('[data-mode="dataset"]');
    await page.click("#dropcsv");
    assert(!(await page.locator("#addRow").isVisible()) && !(await page.isChecked("#csvAdd")), "add switch left on");
  });

  await test("a file dropped anywhere is imported; unit-suffixed headers are mapped in the preview", async (page) => {
    await ready(page);
    const csv = "Sample ID,SiO2 (wt%),Al2O3 wt.%,FeOT,MgO_wt,CaO [%],Na2O %,Suite,Mystery\n" +
                "K1,49.5,13.5,11,9,10.5,2.3,Kilauea,7\nE1,47.8,16.5,9.7,6,10.4,3.6,Etna,8\n";
    // drop on the 3-D view, not on the Batch CSV box
    await page.evaluate((text) => {
      const dt = new DataTransfer();
      dt.items.add(new File([text], "lab_export.csv", { type: "text/csv" }));
      const target = document.getElementById("cv");
      for (const type of ["dragenter", "dragover"]) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
      if (document.getElementById("dropOverlay").classList.contains("hidden")) throw new Error("no drop overlay");
      target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
    }, csv);
    await page.waitForSelector("#dlgMap[open]");
    assert(await page.locator("#dropOverlay").isHidden(), "overlay left after drop");
    const picks = await page.$$eval("#mapBody select", (els) => Object.fromEntries(els.map((e) => [e.getAttribute("aria-label").replace(/^Read column | as$/g, ""), e.value])));
    const want = { "Sample ID": "__label", "MgO_wt": "MgO", "Na2O %": "Na2O", "Mystery": "__meta" };
    Object.keys(want).forEach((k) => assert(picks[k] === want[k], k + " read as " + picks[k] + ": " + JSON.stringify(picks)));
    assert(!("FeOT" in picks) && !("SiO2 (wt%)" in picks) && !("Al2O3 wt.%" in picks) && !("CaO [%]" in picks) && !("Suite" in picks), "recognised columns offered for mapping");
    // two columns onto one oxide is refused in the dialog
    await page.selectOption('#mapBody select[aria-label="Read column Mystery as"]', "SiO2");
    await page.click("#mapGo");
    assert(/two columns are read as SiO2/.test(await page.textContent("#mapErr")), "duplicate target accepted");
    await page.selectOption('#mapBody select[aria-label="Read column Mystery as"]', "__meta");
    await page.click("#mapGo");
    await page.waitForFunction(() => /lab_export\.csv: 2 plotted/.test(document.getElementById("csvReport").textContent));
    assert(await page.getAttribute('[data-mode="dataset"]', "aria-selected") === "true", "Batch CSV not shown");
    assert(await page.inputValue("#colorBy") === "Suite", "suite not the default colouring");
    const opts = await page.$$eval("#colorBy option", (els) => els.map((e) => e.value));
    assert(opts.includes("Mystery"), "descriptive column not offered for colouring");
    await page.click('[data-tab="ttab"]');
    assert(/K1/.test(await page.textContent("#tabout")) && /E1/.test(await page.textContent("#tabout")), "labels from Sample ID missing");
  });

  await test("share link reproduces composition, options and diagram", async (page, context) => {
    await ready(page);
    await page.selectOption("#space", "basalt");
    await page.selectOption("#proj", "basalt_ab_Di_Ol_Qz");
    await page.fill("#label", 'shared, "quoted" sample');
    await page.fill("#ox_MgO", "12.5");
    await page.click("#calc");
    const before = await projected(page);
    await page.click("#btnShare");
    const link = await page.inputValue("#shareLink");
    assert(/#s=/.test(link), "no state in link");
    // links point at the public site (config.js appUrl); open the same
    // state on the local test server
    const local = base + "/index.html" + link.slice(link.indexOf("#"));
    const other = await context.newPage();
    await ready(other, local);
    assert(await other.inputValue("#label") === 'shared, "quoted" sample', "label not restored");
    assert(await other.inputValue("#proj") === "basalt_ab_Di_Ol_Qz", "projection not restored");
    const after = await projected(other);
    assert(JSON.stringify(before) === JSON.stringify(after), "coordinates differ:\n" + before + "\n" + after);
  });

  await test("share link carries overlays, the multi-stage path and the 2-D zoom", async (page, context) => {
    await ready(page);
    await page.fill("#fxPct", "20"); await page.dispatchEvent("#fxPct", "change");
    await page.click('#liqChips [data-liq="solidus"]');
    await page.click("#stBox summary");
    await page.check("#stOn");
    await page.fill("#stRows .strow:nth-child(1) input[data-k=amt]", "20");
    await page.dispatchEvent("#stRows .strow:nth-child(1) input[data-k=amt]", "change");
    await page.selectOption("#stAsm", "s");
    await page.fill("#stR", "0.5"); await page.dispatchEvent("#stR", "change");
    await page.click('[data-tab="t2d"]');
    await page.click("#z2in"); await page.click("#z2in");
    const path = await page.textContent('#svgwrap polygon[fill="#c2185b"] title');
    assert(/^AFC: /.test(path), "AFC path not drawn: " + path);
    await page.click("#btnShare");
    const link = await page.inputValue("#shareLink");
    const other = await context.newPage();
    await ready(other, base + "/index.html" + link.slice(link.indexOf("#")));
    assert(await other.inputValue("#fxPct") === "20", "fractionation amount not restored");
    assert(await other.getAttribute('#liqChips [data-liq="solidus"]', "aria-pressed") === "true", "liquid chip not restored");
    assert(await other.isChecked("#stOn"), "multi-stage path not switched on");
    assert(await other.inputValue("#stRows .strow:nth-child(1) input[data-k=amt]") === "20", "stage amount not restored");
    assert(await other.inputValue("#stAsm") === "s" && await other.inputValue("#stR") === "0.5", "assimilant or r not restored");
    await other.click('[data-tab="t2d"]');
    assert(/Zoomed ×1\.6/.test(await other.textContent("#cap2d")), "zoom not restored: " + (await other.textContent("#cap2d")).slice(-120));
    assert(await other.textContent('#svgwrap polygon[fill="#c2185b"] title') === path, "path differs after sharing");
    // a link with nonsense in the overlay part still opens, with defaults
    const bad = Buffer.from(JSON.stringify({ v: 1, sp: "cmas", ov: { mc: "x", fx: [1e9, -4], st: { s: [{ amt: "<b>", props: { zz: 3 } }] }, z: [99, "a"] } })).toString("base64url");
    const third = await context.newPage();
    await ready(third, base + "/index.html#s=" + bad);
    assert(await third.inputValue("#fxPct") === "10" && !/Zoomed/.test(await third.textContent("#cap2d")), "bad overlay values were applied");
  });

  await test("SVG and CSV export contain the plotted result", async (page) => {
    await ready(page);
    await page.click('[data-mode="dataset"]');
    await page.click("#loadYT"); await page.evaluate(() => document.getElementById("withSample").click());
    await page.click('[data-tab="t2d"]');
    const [svgDl] = await Promise.all([page.waitForEvent("download"), page.click("#dlsvg")]);
    const svg = fs.readFileSync(await svgDl.path(), "utf8");
    assert(svg.startsWith("<svg") && svg.replace(/<[^>]+>/g, "").includes("from olivine (M2S) into CS-MS-A"), "SVG export wrong");
    // for Word, Illustrator and CorelDRAW: no outline over the letters, no characters Arial lacks
    assert(!/paint-order|[\u2080-\u2089]/.test(svg.replace(/<title>[^<]*/g, "")) && /font-family="Arial/.test(svg) && /M<tspan dy="[\d.]+" font-size="[\d.]+">2<\/tspan><tspan dy="-[\d.]+">S/.test(svg), "text of the SVG file");
    assert([...svg.matchAll(/<text [^>]*stroke="[^>]*>/g)].every((m) => /fill="#ffffff"/.test(m[0])), "an outline on a text with its own colour");
    assert(await page.locator(".toast", { hasText: "Downloaded tetrascope_from-" }).count() > 0, "no confirmation after export");
    // the default 85 mm figure: no text smaller than 6 pt once printed at that width
    const mmW = Number((svg.match(/width="([\d.]+)mm"/) || [])[1]), vbW = Number(svg.match(/viewBox="0 0 ([\d.]+)/)[1]);
    const minPt = Math.min(...[...svg.matchAll(/<text [^>]*font-size="([\d.]+)"/g)].map(m => Number(m[1]))) * mmW / vbW / (25.4 / 72);
    assert(mmW === 85 && minPt >= 5.95, "85 mm figure has " + minPt.toFixed(2) + " pt text");
    assert(/M<sub>2<\/sub>S/.test(await page.innerHTML("#projout")) && (await page.locator("#proj option").first().textContent()).includes("M₂S"), "formula subscripts missing in the projection panel");
    assert((svg.match(/<circle/g) || []).length >= 26, "SVG missing points");
    // Y&T 24 has MS < 0 here: it plots past the CS-A edge, drawn hollow and named in the caption
    assert((svg.match(/stroke-width="1.8"/g) || []).length === 1 && (await page.textContent("#cap2d")).includes("Y&T 24* Olivine nephelinite has a negative component"), "point beyond the edge not marked");
    assert(/<svg[^>]* width="85mm"/.test(svg), "SVG not sized for a single column");
    assert(/class="bg"[^>]*fill="#ffffff"|fill="#ffffff"[^>]*class="bg"/.test(svg), "SVG background not white");
    assert(svg.includes("Reference phases"), "SVG legend missing");
    // PNG: 85 mm at 600 dpi, with the resolution recorded in a pHYs chunk
    const [pngDl] = await Promise.all([page.waitForEvent("download"), page.click("#dlpng")]);
    assert(pngDl.suggestedFilename() === "tetrascope_from-M2S_CS-MS-A_85mm_600dpi.png", "PNG name " + pngDl.suggestedFilename());
    const png = fs.readFileSync(await pngDl.path());
    assert(png.readUInt32BE(16) === 2008, "PNG width " + png.readUInt32BE(16));
    const phys = png.indexOf(Buffer.from("pHYs"));
    assert(phys > 0 && png.readUInt32BE(phys + 4) === Math.round(600 / 0.0254), "PNG dpi not recorded");
    // options: transparent, no labels, on-screen size
    await page.click(".expopts summary");
    await page.selectOption("#expWidth", "screen");
    await page.selectOption("#expBg", "transparent");
    await page.uncheck("#expLabels");
    const [svg2] = await Promise.all([page.waitForEvent("download"), page.click("#dlsvg")]);
    const t2 = fs.readFileSync(await svg2.path(), "utf8");
    assert(!t2.includes('class="bg"') && !t2.includes('class="plabel"') && !/width="\d+mm"/.test(t2), "export options ignored");
    // a binary diagram's figure closes the room kept above the axis for stacked labels
    await page.evaluate(() => { const s = document.getElementById("proj"); s.value = "cmas_ol_pl_join"; s.dispatchEvent(new Event("change", { bubbles: true })); });
    const [svg3] = await Promise.all([page.waitForEvent("download"), page.click("#dlsvg")]);
    const vb3 = fs.readFileSync(await svg3.path(), "utf8").match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
    assert(vb3[2] / vb3[1] < 0.5, "binary figure keeps the gap under the title: " + vb3[0]);
    // without its title, in Times; the page itself stays as it was
    await page.uncheck("#expTitle", { force: true }); await page.selectOption("#expFont", "times");
    const [svg4] = await Promise.all([page.waitForEvent("download"), page.click("#dlsvg")]);
    const t4 = fs.readFileSync(await svg4.path(), "utf8"), vb4 = t4.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
    assert(!/class="hd"|sub-projection of/.test(t4) && /font-family="'Times/.test(t4) && vb3[2] - vb4[2] > 40, "no title, Times: " + vb3[0] + " " + vb4[0]);
    assert(await page.locator("#svgwrap .hd").count() === 3 && /^Segoe/.test(await page.getAttribute("#svgwrap svg", "font-family")), "the diagram on the page changed");
    await page.evaluate(() => { const s = document.getElementById("proj"); s.value = "cmas_ol_CS_MS_A"; s.dispatchEvent(new Event("change", { bubbles: true })); });
    const [csvDl] = await Promise.all([page.waitForEvent("download"), page.click("#dlcsv")]);
    const lines = fs.readFileSync(await csvDl.path(), "utf8").trim().split(/\r?\n/);
    assert(lines[0].startsWith("label,CS,MS,A,x,y"), "CSV header: " + lines[0]);
    assert(lines.length === 1 + 1 + 25, "CSV rows: " + lines.length);
    const shown = (await projected(page))[1];              // CS wt% of the sample, on screen
    assert(Math.abs(parseFloat(lines[1].split(",")[1]) - parseFloat(shown)) < 0.001, "CSV value differs from page");
    // a label a spreadsheet would run as a formula is written as text; a negative number is not touched
    await page.click('[data-mode="sample"]');
    await page.fill("#label", "=1+2");
    await page.waitForFunction(() => {                  // recalculated: the share hash carries the new label
      try { return JSON.parse(atob(location.hash.split("s=")[1].replace(/-/g, "+").replace(/_/g, "/"))).l === "=1+2"; }
      catch (e) { return false; }
    });
    const [csvDl2] = await Promise.all([page.waitForEvent("download"), page.click("#dlcsv")]);
    const row = fs.readFileSync(await csvDl2.path(), "utf8").split(/\r?\n/)[1];
    assert(row.startsWith("'=1+2,") && /,-?\d/.test(row), "formula label not neutralised: " + row);
  });

  await test("collection survives a reload; load and delete work", async (page) => {
    await ready(page);
    await page.fill("#label", "kept sample");
    await page.click("#saveSample");
    await page.reload();
    await page.waitForFunction(() => document.querySelector("#projout table"));
    assert(/kept sample/.test(await page.textContent("#collection")), "not persisted");
    // the Fe3+/total Fe setting is shown only when the saved analysis gives total iron
    const totalFe = parseFloat(await page.inputValue('[data-ox="FeO*"]')) > 0, meta = await page.textContent("#collection .meta");
    assert(/Fe³⁺\/ΣFe/.test(meta) === totalFe, "collection meta: " + meta);
    await page.fill("#label", "something else");
    await page.click('[data-mode="collection"]');
    await page.click('#collection [data-load="0"]');
    assert(await page.inputValue("#label") === "kept sample", "load failed");
    await page.click('#collection [data-del="0"]');
    assert(!/kept sample/.test(await page.textContent("#collection")), "delete failed");
  });

  await test("CSV groups colour the points; per-row settings, comments and n.d. are honoured", async (page) => {
    await ready(page);
    const f = path.join(os.tmpdir(), "ohara_e2e_groups.csv");
    fs.writeFileSync(f, "# lab export\nlabel,group,SiO2,TiO2,Al2O3,FeOT,MnO,MgO,CaO,Na2O,K2O,fe_ratio\n"
      + "g1,Rift,49,2,14,11,n.d.,9,11,2.6,0.5,0.10\n"
      + "g2,Rift,48,2.2,14,11.5,0.2,10,11,2.4,0.4,0.20\n"
      + "g3,Arc,52,0.8,17,8,<0.01,6,10,3,0.8,\n");
    await page.setInputFiles("#csvFile", f);
    await page.waitForFunction(() => /3 plotted/.test(document.getElementById("csvReport").textContent));
    await page.click('[data-tab="t2d"]');
    const legend = await page.textContent("#legend2d");
    assert(/Rift/.test(legend) && /Arc/.test(legend), "group legend missing: " + legend);
    const fills = await page.$$eval("#svgwrap [data-i][fill-opacity]", (cs) => [...new Set(cs.map((c) => c.getAttribute("fill")))]);
    assert(fills.length >= 2, "groups not coloured differently: " + fills);
    await page.click('[data-tab="t3d"]');
    await page.click("#viewProj");
    await page.click("#viewReset");
  });

  await test("theme choice persists", async (page) => {
    await ready(page);
    const first = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await page.click("#themeSwitch");
    await page.reload();
    await page.waitForFunction(() => document.querySelector("#projout table"));
    const second = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert(first !== second, "theme did not persist");
  });

  await test("CSV template downloads and imports cleanly", async (page) => {
    await ready(page);
    await page.click('[data-mode="dataset"]');
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#dlTemplate")]);
    const got = fs.readFileSync(await dl.path(), "utf8");
    assert(got === fs.readFileSync(path.join(ROOT, "app", "tetrascope_template.csv"), "utf8"), "template differs");
    await page.click("#csvGuideToggle");
    assert(await page.locator("#csvGuide").isVisible(), "column guide not shown");
    await page.setInputFiles("#csvFile", await dl.path());
    await page.waitForFunction(() => /plotted/.test(document.getElementById("csvReport").textContent));
    const rep = await page.textContent("#csvReport");
    assert(/^.*: 3 plotted$/.test(rep.trim()), "template import: " + rep);
  });

  await test("sign-in stays hidden and loads nothing when not configured", async (page, context) => {
    await context.route("**/config.js", (route) => route.fulfill({
      contentType: "text/javascript", body: "window.OHARA_CONFIG = {appUrl: null, firebase: null};"}));
    const requested = [];
    page.on("request", (r) => requested.push(r.url()));
    await ready(page);
    assert(await page.locator("#btnAccount").isHidden(), "sign-in button shown without config");
    assert(!requested.some((u) => /firebase|googleapis|gstatic/.test(u)), "Google/Firebase requested: " + requested.filter((u) => /firebase|google/.test(u)));
  });

  await test("the deployed config shows the sign-in button without loading Google code", async (page) => {
    const requested = [];
    page.on("request", (r) => requested.push(r.url()));
    await ready(page);
    assert(await page.locator("#btnAccount").isVisible(), "sign-in button hidden with the real config");
    assert(!requested.some((u) => /firebase|googleapis|gstatic/.test(u)), "Google code loaded before sign-in");
  });

  await test("sign-in button appears when configured and loads the pinned SDK on click", async (page, context, errors) => {
    await context.route("**/config.js", (route) => route.fulfill({
      contentType: "text/javascript",
      body: 'window.OHARA_CONFIG = {appUrl: null, firebase: {apiKey: "AIzaTestTestTestTestTestTestTestTestTe", ' +
            'authDomain: "tetrascope-test.firebaseapp.com", projectId: "tetrascope-test", appId: "1:1:web:1"}};'}));
    context.on("page", (p) => p.close().catch(() => {}));      // the Google pop-up (cannot sign in here)
    const requested = [];
    page.on("request", (r) => requested.push(r.url()));
    await ready(page);
    assert(await page.locator("#btnAccount").isVisible(), "sign-in button not shown");
    assert(!requested.some((u) => /vendor\/firebase/.test(u)), "SDK loaded before the visitor asked to sign in");
    await page.click("#btnAccount");
    await page.waitForFunction(() => window.firebase && window.firebase.apps.length === 1, null, { timeout: 10000 });
    assert(requested.some((u) => /vendor\/firebase-auth-compat-12\.19\.0\.js/.test(u)), "pinned auth SDK not requested");
    const sri = await page.$$eval("script[src*='vendor/firebase']", (els) => els.map((e) => !!e.integrity));
    assert(sri.length === 2 && sri.every(Boolean), "SDK scripts not integrity-pinned");
    errors.length = 0;          // the dummy project cannot complete a real Google sign-in
  });

  await test("feedback carries the ID token when signed in (rules bind userId to auth)", async (page, context) => {
    await context.route("**/config.js", (route) => route.fulfill({
      contentType: "text/javascript",
      body: 'window.OHARA_CONFIG = {appUrl: null, firebase: {apiKey: "AIzaTestTestTestTestTestTestTestTestTe", ' +
            'authDomain: "tetrascope-test.firebaseapp.com", projectId: "tetrascope-test", appId: "1:1:web:1"}};'}));
    const sent = [];
    await context.route(/\/documents\/feedback\?/, (route) => {
      const r = route.request();
      // the Authorization header makes the browser send a CORS preflight first
      const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type",
                     "access-control-allow-methods": "POST" };
      if (r.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
      sent.push({ auth: r.headers()["authorization"] || null, userId: JSON.parse(r.postData()).fields.userId.stringValue });
      route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: "{}" });
    });
    await ready(page);
    const send = async (msg) => {
      await page.click("#btnFeedback");
      await page.fill("#fbMsg", msg);
      await page.click("#fbSubmit");
      await page.waitForFunction(() => /Thank you/.test(document.getElementById("fbStatus").textContent));
      assert(/has been sent/.test(await page.textContent("#fbStatus")), "status: " + await page.textContent("#fbStatus"));
      await page.click("#dlgFeedback [data-close]");
    };
    await send("signed out");
    await page.evaluate(() => { window.OharaCloud.currentUser = () => ({ uid: "u123", email: "u@example.org", raw: { getIdToken: () => Promise.resolve("tok") } }); });
    await send("signed in");
    assert(sent.length === 2, "feedback requests: " + sent.length);
    assert(sent[0].auth === null && sent[0].userId === "anonymous", "signed out: " + JSON.stringify(sent[0]));
    assert(sent[1].auth === "Bearer tok" && sent[1].userId === "u123", "signed in: " + JSON.stringify(sent[1]));
  });

  await test("signed in on two devices: a deletion reaches the other device, with Undo; unsynced items are kept", async (page, context, errors) => {
    const docs = new Map(), other = await browser.newContext();
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type",
                   "access-control-allow-methods": "GET, PATCH, DELETE" };
    let slow = 0;
    const device = async (ctx, p) => {
      await ctx.route("**/config.js", (r) => r.fulfill({ contentType: "text/javascript",
        body: 'window.OHARA_CONFIG = {appUrl: null, firebase: {apiKey: "k", authDomain: "d.firebaseapp.com", projectId: "p", appId: "1:1:web:1"}};' }));
      await ctx.route("**/fake-*.js", (r) => r.fulfill({ contentType: "text/javascript", body:
        `(function () { var cb, u = {uid: "u1", email: "u@example.org", displayName: "U", getIdToken: function () { return Promise.resolve("t"); }};
          var auth = {onAuthStateChanged: function (f) { cb = f; }, signInWithPopup: function () { cb(u); return Promise.resolve(); }};
          var app = {auth: function () { return auth; }};
          window.firebase = {apps: [app], app: function () { return app; }, auth: {GoogleAuthProvider: function () { this.setCustomParameters = function () {}; }}}; })();` }));
      await ctx.route(/documents\/users\/u1\/savedSamples/, async (r) => {
        const q = r.request(), id = new URL(q.url()).pathname.split("/savedSamples/")[1];
        if (q.method() === "PATCH") docs.set(id, JSON.parse(q.postData()));
        if (q.method() === "DELETE") docs.delete(id);
        const body = JSON.stringify(id ? {} : { documents: [...docs.values()] });
        if (q.method() === "GET" && slow) await new Promise((k) => setTimeout(k, slow));
        r.fulfill({ status: q.method() === "OPTIONS" ? 204 : 200, headers: cors, contentType: "application/json", body });
      });
      await ready(p);
      await p.evaluate(() => { OharaCloud.SDK.forEach((s, i) => { s.src = "fake-" + i + ".js"; s.sri = ""; }); });
      await p.click("#btnAccount");
      await synced(p);
    };
    const synced = (p) => p.waitForFunction(() => /^Collection synced/.test(document.getElementById("accStatus").textContent));
    const sync = async (p) => { await p.evaluate(() => { document.getElementById("accSync").click(); }); await synced(p); };
    const save = (p, name) => p.evaluate((n) => { document.getElementById("label").value = n; document.getElementById("saveSample").click(); }, name);
    const names = (p) => p.evaluate(() => JSON.parse(localStorage.getItem("ohara_collection_v1") || "[]").map((x) => x.label).sort().join());
    const size = async (n) => { for (let i = 0; i < 50 && docs.size !== n; i++) await new Promise((k) => setTimeout(k, 50)); assert(docs.size === n, "account holds " + docs.size + ", expected " + n); };
    const del = (p, name) => p.evaluate((n) => { document.querySelector('#collection button[aria-label="Delete ' + n + '"]').click(); }, name);
    try {
      const b = await other.newPage();
      b.on("pageerror", (e) => errors.push(String(e)));
      await device(context, page);
      await save(page, "one"); await save(page, "two"); await size(2);
      await device(other, b);
      assert(await names(b) === "one,two", "second device: " + await names(b));
      await del(page, "one"); await size(1);
      await b.evaluate(() => {          // an item that never reached the account
        const k = "ohara_collection_v1", l = JSON.parse(localStorage.getItem(k)); l.unshift({ label: "offline", oxides: { SiO2: "50", MgO: "50" }, savedAt: "2026-01-01" });
        localStorage.setItem(k, JSON.stringify(l)); });
      await sync(b);
      assert(await names(b) === "offline,two", "after the deletion: " + await names(b));
      await size(2);
      assert(/1 removed \(deleted on another device\)/.test(await b.textContent("#accStatus")), await b.textContent("#accStatus"));
      await b.click(".toast button"); await size(3); await synced(b);
      assert(await names(b) === "offline,one,two", "after Undo: " + await names(b));
      await sync(page);
      assert(await names(page) === "offline,one,two", "first device after Undo: " + await names(page));
      slow = 600;                       // saved and deleted while the account is answering
      await page.evaluate(() => { document.getElementById("accSync").click(); });
      await save(page, "during"); await del(page, "two"); await synced(page); slow = 0; await size(3);
      assert(await names(page) === "during,offline,one", "changes during a sync: " + await names(page));
      await sync(page); await sync(b);
      assert(await names(page) === "during,offline,one" && await names(b) === "during,offline,one", "in the end: " + await names(page) + " / " + await names(b));
    } finally { await other.close(); }
  });

  await test("small phone: header fits, figure options stay on screen, dialogs close popovers, keyboard tabs", async (page) => {
    await page.setViewportSize({ width: 340, height: 700 });
    await ready(page);
    assert(await page.locator("#verBadge").isHidden(), "version badge shown on a 340 px screen");
    assert(/What's new in v\d/.test(await page.textContent("#footNews")), "footer does not name the version");
    const over = await page.evaluate(() => {
      const r = (el) => el.getBoundingClientRect();
      const h1 = r(document.querySelector(".brand h1")), first = r(document.querySelector(".actions > :not(.hidden)"));
      return { overlap: h1.right > first.left, scroll: document.documentElement.scrollWidth - innerWidth };
    });
    assert(!over.overlap && over.scroll <= 0, "header overlaps or page scrolls sideways: " + JSON.stringify(over));
    await page.click('[data-tab="t2d"]');
    await page.click(".expopts summary");
    const box = await page.locator(".expopts-panel").boundingBox();
    assert(box.x >= 0 && box.x + box.width <= 340, "figure options off screen: " + JSON.stringify(box));
    await page.evaluate(() => document.getElementById("btnShare").click());
    assert(!(await page.evaluate(() => document.querySelector("details.expopts").open)), "figure options left open behind a dialog");
    await page.keyboard.press("Escape");
    // a tap on a 2-D reference point shows its name (no hover on touch)
    const tapped = await page.evaluate(() => {
      const c = document.querySelector("#svgwrap circle"), r = c.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      c.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", clientX: x, clientY: y }));
      c.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: x, clientY: y }));
      const t = document.getElementById("tip2d"), tr = t.getBoundingClientRect();
      return { text: t.textContent, hidden: t.classList.contains("hidden"), title: c.querySelector("title").textContent, right: tr.right };
    });
    assert(!tapped.hidden && tapped.text === tapped.title && tapped.right <= 340, "tap did not name the point: " + JSON.stringify(tapped));
    // Calculate on a phone brings the diagram into view
    await page.evaluate(() => { scrollTo(0, 0); document.getElementById("calc").click(); });
    await page.waitForFunction(() => document.querySelector('section[aria-label="Diagram"]').getBoundingClientRect().top < innerHeight, null, { timeout: 3000 });
    // tabs: one tab stop per bar; arrow keys move and select
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.focus('[data-tab="t2d"]');
    await page.keyboard.press("ArrowRight");
    assert(await page.getAttribute('[data-tab="ttab"]', "aria-selected") === "true", "ArrowRight did not select the next tab");
    assert(await page.evaluate(() => document.activeElement.dataset.tab) === "ttab", "focus did not follow");
    const stops = await page.$$eval('.tabs [role="tab"]', (els) => els.map((e) => e.tabIndex));
    assert(stops.filter((t) => t === 0).length === 1, "tab stops: " + stops);
    await page.keyboard.press("Home");
    assert(await page.getAttribute('[data-tab="t3d"]', "aria-selected") === "true", "Home did not select the first tab");
  });

  await test("batch colouring by suite and Mg#; selection linked across 3-D, diagram, table and inspector", async (page) => {
    await ready(page);
    await page.click('[data-mode="dataset"]');
    await page.click("#pasteBox summary");
    await page.fill("#csv", "label,suite,SiO2,Al2O3,FeO,MgO,CaO,Na2O\nA1,Kilauea,49.5,13.5,11,9,10.5,2.3\n" +
      "A2,Kilauea,50.2,13.9,10.8,8,10.9,2.4\nB1,Etna,47.8,16.5,9.7,6,10.4,3.6\nB2,Etna,48.5,17,9.2,5,10,3.9\nC1,,50,14,10,7,11,2.5");
    await page.click("#loadcsv");
    await page.waitForFunction(() => /5 plotted/.test(document.getElementById("csvReport").textContent));
    assert(await page.inputValue("#colorBy") === "suite", "suite column not the default colouring");
    await page.click('[data-tab="t2d"]');
    const leg = await page.textContent("#legend2d");
    assert(/suite:/.test(leg) && /Kilauea/.test(leg) && /Etna/.test(leg) && /no value/.test(leg), "suite legend: " + leg);
    const fills = await page.$$eval("#svgwrap [data-i]", (els) => els.filter((e) => e.dataset.i !== "-1").sort((a, b) => a.dataset.i - b.dataset.i).map((e) => e.getAttribute("fill")));
    assert(fills[0] === fills[1] && fills[2] === fills[3] && fills[0] !== fills[2] && fills[4] !== fills[0], "suite colours: " + fills);
    await page.selectOption("#colorBy", "__mg");
    assert(/Mg# \(equal bands\):/.test(await page.textContent("#legend2d")), "Mg# legend missing");
    // export: legend heading kept as text, no selection ring
    // click a point: ring in the diagram, row selected in the table, inspector open
    await page.click('#svgwrap [data-i="2"]');
    assert(await page.locator("#hlring").count() === 1, "no highlight ring");
    assert(/^B1/.test(await page.textContent("#inspector")), "inspector: " + await page.textContent("#inspector"));
    assert(/Plot x = /.test(await page.textContent("#inspector")), "inspector lacks the position");
    await page.click('[data-tab="ttab"]');
    assert(await page.getAttribute('#tabout tr[data-i="2"]', "aria-selected") === "true", "table row not selected");
    const dl = page.waitForEvent("download");
    await page.click('[data-tab="t2d"]');
    await page.click("#dlsvg");
    const svg = require("fs").readFileSync(await (await dl).path(), "utf8");
    assert(!/hlring/.test(svg) && /Mg# \(equal bands\):/.test(svg), "export: ring present or legend heading missing");
    // hovering a table row moves the ring; Esc clears the pin
    await page.click('[data-tab="ttab"]');
    await page.hover('#tabout tr[data-i="0"]');
    assert(await page.evaluate(() => document.querySelector('#tabout tr[data-i="0"]').classList.contains("hl")), "hover not highlighted");
    await page.keyboard.press("Escape");
    assert(await page.locator("#inspector").isHidden(), "Esc did not clear the selection");
    // keyboard on a table row pins it
    await page.focus('#tabout tr[data-i="1"]');
    await page.keyboard.press("Enter");
    assert(/^A2/.test(await page.textContent("#inspector")), "Enter on a row did not select it");
  });

  await test("3-D view by keyboard, zoom buttons, and help bubbles on focus", async (page) => {
    await ready(page);
    const snap = () => page.evaluate(() => document.getElementById("cv").toDataURL());
    const before = await snap();
    await page.focus("#cv");
    await page.keyboard.press("ArrowLeft");
    const rotated = await snap();
    assert(rotated !== before, "arrow key did not rotate");
    await page.keyboard.press("+");
    assert(await snap() !== rotated, "+ did not zoom");
    await page.keyboard.press("r");
    assert(await snap() === before, "R did not reset rotation and zoom");
    await page.click("#zoomIn");
    const zoomed = await snap();
    assert(zoomed !== before, "zoom button did nothing");
    // a two-finger pinch zooms by the ratio of finger spacings and does not rotate
    await page.focus("#cv"); await page.keyboard.press("r");
    const cb = await page.locator("#cv").boundingBox(), cx = cb.x + cb.width / 2, cy = cb.y + cb.height / 2;
    const t3 = (type, id, x) => page.dispatchEvent("#cv", type, { pointerId: id, pointerType: "touch", isPrimary: id === 21, button: 0, clientX: x, clientY: cy, bubbles: true });
    await t3("pointerdown", 21, cx - 40); await t3("pointerdown", 22, cx + 40);
    await t3("pointermove", 22, cx + 52);          // 80 -> 92 px apart: x 1.15, the zoom button's step
    await t3("pointerup", 22, cx + 52); await t3("pointerup", 21, cx - 40);
    assert(await snap() === zoomed, "pinch did not zoom like the + button, or rotated the view");
    // help label: keyboard focus shows the explanation, Escape hides it
    await page.focus("#projout .helptip");
    assert(await page.locator("#helpbubble").isVisible(), "help bubble not shown on focus");
    assert(/amplified/.test(await page.textContent("#helpbubble")), "help text wrong");
    assert(await page.getAttribute("#projout .helptip", "aria-describedby") === "helpbubble", "not linked to the bubble");
    await page.keyboard.press("Escape");
    assert(await page.locator("#helpbubble").isHidden(), "Escape did not hide the bubble");
  });

  await test("overlays: uncertainty cloud, fractionation arrows and fO2-derived iron ratio", async (page) => {
    await ready(page);
    await page.click("#mcOn");
    await page.click('[data-fx="pl"]');
    await page.click('[data-tab="t2d"]');
    await page.waitForFunction(() => document.querySelector("#svgwrap ellipse"));
    assert(await page.locator("#svgwrap circle").count() > 200, "Monte Carlo cloud missing");
    assert(/Yoder & Tilley group across the draws/.test(await page.textContent("#mcout")), "uncertainty summary missing");
    assert(/Arrows: the liquid left after removing up to 10 wt %/.test(await page.textContent("#cap2d")), "fractionation caption missing");
    await page.click('[data-liq="solidus"]');
    assert(await page.locator("#svgwrap rect[transform]").count() === 7, "solidus liquids missing");
    assert(/Lherzolite solidus melts/.test(await page.textContent("#legend2d")), "liquids legend missing");
    await page.fill("#ox_FeO", ""); await page.fill("#ox_Fe2O3", ""); await page.fill("#ox_FeOT", "10");
    await page.click("#redoxBox summary");
    await page.click("#rxApply");
    assert(/^Fe³⁺\/ΣFe = 0\.\d{3}/.test(await page.textContent("#rxOut")), "redox result missing");
    assert(Number(await page.inputValue("#feratio")) > 0.05, "Fe ratio not applied");
  });

  await test("custom fractionation paths and mixing lines", async (page) => {
    await ready(page);
    await page.click('[data-fx="pl"]');
    await page.fill("#fxPct", "30"); await page.dispatchEvent("#fxPct", "change");
    await page.fill("#fxStep", "10"); await page.dispatchEvent("#fxStep", "change");
    await page.click('[data-tab="t2d"]');
    await page.waitForFunction(() => document.querySelectorAll('#svgwrap line[stroke="#8e5bd0"]').length === 2);   // ticks at 10 and 20 %, arrowhead at 30 %
    const path70 = await page.getAttribute('#svgwrap polyline[stroke="#8e5bd0"]', "points");
    const plTips = await page.$$eval('#svgwrap line[stroke="#8e5bd0"] title', (t) => t.map((x) => x.textContent));
    assert(/^−10 % plagioclase An70/.test(plTips[0]) && /^−20 %/.test(plTips[1]), "tick titles wrong: " + plTips);
    await page.click("details.fxcomp summary");
    await page.fill("#fxp_pl", "50"); await page.dispatchEvent("#fxp_pl", "change");
    assert(/An50, Ca0\.5Na0\.5Al1\.5Si2\.5O8/.test(await page.getAttribute('[data-fx="pl"]', "title")), "chip title not updated");
    await page.waitForFunction((p) => document.querySelector('#svgwrap polyline[stroke="#8e5bd0"]').getAttribute("points") !== p, path70);
    assert(/up to 30 wt %.*ticks every 10 %.*plagioclase An50/.test(await page.textContent("#cap2d")), "caption wrong");
    // mixing: the sample with a Yoder & Tilley rock, ticks every 10 %
    await page.click('[data-mode="dataset"]');
    await page.click("#loadYT");
    await page.click('[data-mode="sample"]');                              // the overlay controls sit under the sample
    await page.check("#mixOn");
    await page.selectOption("#mixA", "s"); await page.selectOption("#mixB", "d3");
    await page.waitForFunction(() => document.querySelectorAll('#svgwrap line[stroke="#d97706"]').length === 9);
    assert(await page.locator('#svgwrap polyline[stroke="#d97706"]').count() === 1, "mixing line missing");
    const tips = await page.$$eval('#svgwrap line[stroke="#d97706"] title', (t) => t.map((x) => x.textContent));
    assert(/^10 % .* \+ 90 % Sample: /.test(tips[0]) && /^90 % /.test(tips[8]), "tick titles wrong: " + tips[0]);
    assert(/Mixing Sample: /.test(await page.textContent("#legend2d")), "mixing legend missing");
    await page.selectOption("#mixB", "s");
    await page.waitForFunction(() => /Mixing: choose two different compositions/.test(document.getElementById("cap2d").textContent));
    assert(await page.locator('#svgwrap polyline[stroke="#d97706"]').count() === 0, "self-mixing drawn");
  });

  await test("multi-stage fractionation (FC) and assimilation (AFC) paths", async (page) => {
    await ready(page);
    const plag = await page.$eval("#proj", (s) => [...s.options].find((o) => /from plagioclase/.test(o.text)).value);
    await page.selectOption("#proj", plag);
    await page.click('[data-tab="t2d"]');
    await page.click("#stBox summary");
    await page.check("#stOn");
    const end = () => page.textContent('#svgwrap polygon[fill="#c2185b"] title');
    await page.waitForSelector('#svgwrap polygon[fill="#c2185b"]');
    assert(await end() === "FC: 40 % crystallised (stage 2, 25 % Cpx 50 + Pl 50), liquid 60 % of the parent", "default stages: " + await end());
    await page.click("#stAdd");
    await page.fill("#stRows .strow:nth-child(3) input[data-k=amt]", "5");
    await page.fill("#stRows .strow:nth-child(3) input[data-k=pl]", "1");
    await page.dispatchEvent("#stRows .strow:nth-child(3) input[data-k=pl]", "change");
    await page.waitForFunction(() => /^FC: 45 % crystallised \(stage 3, 5 % Pl\)/.test(document.querySelector('#svgwrap polygon[fill="#c2185b"] title').textContent));
    await page.click('#stRows [data-del="2"]');
    await page.waitForFunction(() => /^FC: 40 %/.test(document.querySelector('#svgwrap polygon[fill="#c2185b"] title').textContent));
    // AFC: assimilate a Yoder & Tilley quartz dolerite at r = 0.3
    await page.click('[data-mode="dataset"]');
    await page.click("#loadYT");
    await page.click('[data-mode="sample"]');
    await page.selectOption("#stAsm", "d0");
    await page.waitForFunction(() => /^AFC: 40 % crystallised .*, 12 % assimilated, liquid 72 % of the parent$/.test(document.querySelector('#svgwrap polygon[fill="#c2185b"] title').textContent));
    assert(/Magenta path: assimilation with fractional crystallisation, 15 % Ol, then 25 % Cpx 50 \+ Pl 50 .*assimilating Y&T 1 Quartz dolerite at r = 0\.3/.test(await page.textContent("#cap2d")), "AFC caption wrong");
    assert(await page.locator('#svgwrap text:text-is("AFC")').count() > 0, "AFC label missing");
    // the path as CSV: parent row, then one per tick, liquid oxides to 100 wt %
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#stCsv")]);
    assert(dl.suggestedFilename() === "tetrascope_afc_path.csv", "CSV name: " + dl.suggestedFilename());
    const lines = fs.readFileSync(await dl.path(), "utf8").split("\r\n");
    assert(/^"# AFC: .*assimilating Y&T 1 Quartz dolerite at r = 0\.3; projection: /.test(lines[0]), "CSV title: " + lines[0]);
    const head = lines[1].split(","), last = lines[lines.length - 1].split(",");
    assert(head.slice(0, 6).join() === "step,stage,assemblage,crystallised_pct_of_parent,assimilated_pct_of_parent,liquid_pct_of_parent" && head.includes("SiO2_wt%") && head[head.length - 1] === "y", "CSV header: " + lines[1]);
    assert(lines[2].split(",").slice(1, 6).join() === "0,parent,0,0,100", "CSV parent row: " + lines[2]);
    assert(last[3] === "40" && last[4] === "12" && last[5] === "72", "CSV last row: " + lines[lines.length - 1]);
    const oxSum = head.map((h, i) => /_wt%$/.test(h) ? Number(last[i]) : 0).reduce((x, y) => x + y, 0);
    assert(Math.abs(oxSum - 100) < 0.05, "liquid oxides do not sum to 100: " + oxSum);
    await page.uncheck("#stOn");
    await page.waitForFunction(() => document.querySelector("#stCsv").disabled);
  });

  await test("2-D zoom and pan; SVG export in named layers", async (page) => {
    await ready(page);
    await page.click('[data-mode="dataset"]');
    await page.click("#loadYT"); await page.evaluate(() => document.getElementById("withSample").click());
    await page.click('[data-tab="t2d"]');
    const cx = () => page.getAttribute('#svgwrap [data-i="-1"]', "cx");
    const x0 = await cx();
    assert(await page.isDisabled("#z2out"), "zoom out enabled at full view");
    await page.click("#z2in"); await page.click("#z2in");
    assert(/Zoomed ×1\.6/.test(await page.textContent("#cap2d")), "zoom caption missing");
    assert(await page.locator("#svgwrap g[clip-path]").count() === 1, "zoomed view not clipped");
    const x1 = await cx();
    assert(x1 !== x0, "zoom did not move the sample");
    const r = await page.getAttribute('#svgwrap [data-i="-1"]', "r");
    assert(r === "6.5", "markers must keep their size: " + r);
    await page.focus("#svgwrap");
    await page.keyboard.press("ArrowLeft");
    assert(await cx() !== x1, "arrow key did not pan");
    // Ctrl + wheel zooms about the pointer
    const box = await page.locator("#svgwrap svg").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.down("Control"); await page.mouse.wheel(0, -100); await page.keyboard.up("Control");
    assert(/Zoomed ×1\.9/.test(await page.textContent("#cap2d")), "Ctrl + wheel did not zoom: " + (await page.textContent("#cap2d")).slice(-140));
    // two-finger pinch (touch pointers) zooms about the midpoint; spreading the fingers zooms in
    const wb = await page.locator("#svgwrap").boundingBox(), mx = wb.x + wb.width / 2, my = wb.y + wb.height / 2;
    const zoomOf = async () => { const m = /Zoomed ×([0-9.]+)/.exec(await page.textContent("#cap2d")); return m ? Number(m[1]) : 1; };
    const z0 = await zoomOf();
    const touch = (type, id, x) => page.dispatchEvent("#svgwrap", type, { pointerId: id, pointerType: "touch", isPrimary: id === 11, button: 0, clientX: x, clientY: my, bubbles: true });
    await touch("pointerdown", 11, mx - 40); await touch("pointerdown", 12, mx + 40);
    await touch("pointermove", 11, mx - 80); await touch("pointermove", 12, mx + 80);
    await touch("pointerup", 11, mx - 80);
    const viewPinch = await page.innerHTML("#svgwrap");
    await touch("pointermove", 12, mx + 140);      // the finger left on the screen pans on
    await page.waitForFunction((h) => document.querySelector("#svgwrap").innerHTML !== h, viewPinch);
    await touch("pointerup", 12, mx + 140);
    const z1 = await zoomOf();
    assert(z1 > z0 * 1.5, "pinch did not zoom in: " + z0 + " -> " + z1);
    await page.click("#z2out");   // the pinch does not swallow the next click
    assert(await zoomOf() < z1, "zoom-out click after a pinch was ignored");
    // points can still be picked when zoomed
    const pick = await page.$$eval('#svgwrap [data-i]', (cs) => cs.map((c) => c.dataset.i).find((i) => i !== "-1"));
    await page.click('#svgwrap [data-i="' + pick + '"]');
    assert(await page.locator("#hlring").count() === 1, "click while zoomed did not select");
    // export keeps the zoomed view, in named layers
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#dlsvg")]);
    const svg = fs.readFileSync(await dl.path(), "utf8");
    for (const id of ["frame", "reference-phases", "data", "boundaries", "liquids", "uncertainty", "mixing", "fractionation", "sample", "labels", "legend"])
      assert(new RegExp('<g id="layer-' + id + '" inkscape:groupmode="layer"').test(svg), "layer missing: " + id);
    assert(/xmlns:inkscape=/.test(svg) && /clip-path=/.test(svg), "export lacks the namespace or the clip");
    await page.focus("#svgwrap");
    await page.keyboard.press("0");
    assert(await cx() === x0 && !/Zoomed/.test(await page.textContent("#cap2d")), "0 did not reset the view");
  });

  await test("O'Hara 1968 boundaries only in the olivine projection; version badge and What's new", async (page) => {
    await ready(page);
    await page.selectOption("#proj", "cmas_ol_CS_MS_A");
    await page.click('[data-tab="t2d"]');
    await page.click('[data-liq="ohara1968"]');
    await page.waitForFunction(() => document.querySelectorAll("#svgwrap polyline[stroke-opacity='0.75']").length === 23);
    await page.click('#pressChips [data-p="30 kb"]');                       // hide the 30 kb curves of Figs 4C and 9
    await page.waitForFunction(() => document.querySelectorAll("#svgwrap polyline[stroke-opacity='0.75']").length === 15);
    assert(/at 1 atm, 10 kb, 15 kb, 20 kb;/.test(await page.textContent("#cap2d")), "pressures not in caption");
    await page.click('#pressChips [data-p="30 kb"]');
    await page.waitForFunction(() => document.querySelectorAll("#svgwrap polyline[stroke-opacity='0.75']").length === 23);
    assert(/O'Hara \(1968\) Figs 4A/.test(await page.textContent("#cap2d")), "curve caption missing");
    await page.selectOption("#proj", "cmas_opx_M2S_C2S3_A2S3");
    await page.waitForFunction(() => document.querySelectorAll("#svgwrap polyline[stroke-opacity='0.75']").length === 17);
    assert(/Figs 5, 10/.test(await page.textContent("#cap2d")), "Fig 5 and 10 curves missing");
    const other = await page.$$eval("#proj option", (o) => o.map((x) => x.value)
      .find((v) => v !== "cmas_ol_CS_MS_A" && v !== "cmas_opx_M2S_C2S3_A2S3"));
    await page.selectOption("#proj", other);
    await page.waitForFunction(() => document.querySelectorAll("#svgwrap polyline[stroke-opacity='0.75']").length === 0);
    assert(/drawn only in his projections from olivine/.test(await page.textContent("#cap2d")), "mismatch note missing");
    const version = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
    assert((await page.textContent("#verBadge")) === "v" + version, "version badge wrong");
    await page.click("#verBadge");
    assert((await page.textContent("#newsBody")).includes("Version " + version + " (this version)"), "What's new missing");
    assert(await page.locator("#newsBody li").count() > 3, "release notes not rendered");
  });

  await test("works offline after the service worker installs (incl. QR code)", async (page, context) => {
    await ready(page);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();                                        // now controlled by the worker
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    const cache = await page.evaluate(async () => (await caches.keys()).join(","));
    const expected = /const CACHE = '([^']+)'/.exec(fs.readFileSync(path.join(ROOT, "app", "sw.js"), "utf8"))[1];
    assert(cache.includes(expected), "cache " + cache + " != " + expected);
    await context.setOffline(true);
    await page.reload();
    await page.waitForFunction(() => document.querySelector("#projout table"));
    await page.fill("#ox_MgO", "9");
    await page.click("#calc");
    await page.click("#btnShare");
    await page.click("#shQR");
    // qrcodejs draws a canvas, then swaps it for an <img>; wait for whichever
    // is visible (a "#qr canvas, #qr img" selector waits on the hidden canvas)
    await page.waitForFunction(() => [...document.querySelectorAll("#qr canvas, #qr img")]
      .some((n) => n.offsetWidth > 100 && n.offsetHeight > 100), null, { timeout: 10000 });
    await context.setOffline(false);
  });

  await browser.close();
  server.kill();
  const failed = results.filter((r) => !r[0]).length;
  console.log("\ne2e: " + (results.length - failed) + "/" + results.length + " workflows passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  if (server) server.kill();
  process.exit(1);
});
