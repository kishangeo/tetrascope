/* TetraScope - PNG resolution metadata.
 * Author: Kishan Tiwari
 *
 * withDpi(arrayBuffer, dpi) -> Uint8Array: the PNG with a pHYs chunk after
 * IHDR, so Word, Illustrator and journals read the intended physical size.
 * No DOM access: testable in Node. */
(function (root) {
  "use strict";
  /* PNG files carry their resolution in a pHYs chunk (pixels per metre);
     without it Word and journals assume 72 or 96 dpi. */
  var CRC_TABLE = (function () {
    var t = [];
    for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(bytes) {
    var c = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function withDpi(buf, dpi) {
    var src = new Uint8Array(buf), ppm = Math.round(dpi / 0.0254);
    var chunk = new Uint8Array(21), dv = new DataView(chunk.buffer);
    dv.setUint32(0, 9); chunk.set([0x70, 0x48, 0x59, 0x73], 4);      // length 9, "pHYs"
    dv.setUint32(8, ppm); dv.setUint32(12, ppm); chunk[16] = 1;      // x, y, unit = metre
    dv.setUint32(17, crc32(chunk.subarray(4, 17)));
    var at = 8 + 25;                                                   // signature + IHDR chunk
    var out = new Uint8Array(src.length + 21);
    out.set(src.subarray(0, at)); out.set(chunk, at); out.set(src.subarray(at), at + 21);
    return out;
  }

  var api = { withDpi: withDpi, crc32: crc32 };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.OharaPNG = api;
})(this);
