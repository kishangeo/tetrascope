/* TetraScope boot guard. Author: Kishan Tiwari.
 * Loaded before the deferred scripts. If one of them fails to download, or
 * the start-up throws, say so on the page instead of leaving a half-built
 * workbench; ui.js sets window.tetrascopeReady when start-up has finished. */
(function () {
  "use strict";
  var shown = false;
  function fail() {
    if (shown || window.tetrascopeReady) return;
    shown = true;
    function show() {
      var d = document.createElement("div");
      d.className = "bootfail"; d.setAttribute("role", "alert");
      d.textContent = "TetraScope did not load completely (a file failed to download). ";
      var b = document.createElement("button");
      b.className = "btn sm"; b.textContent = "Reload";
      b.addEventListener("click", function () { location.reload(); });
      d.appendChild(b);
      document.body.insertBefore(d, document.body.firstChild);
    }
    if (document.body) show(); else document.addEventListener("DOMContentLoaded", show);
  }
  // capture phase: a script's load error does not bubble
  window.addEventListener("error", function (e) {
    var t = e.target;
    if (t && t.tagName === "SCRIPT") fail();          // a file did not arrive
    else if (t === window && !window.tetrascopeReady) fail();   // start-up threw
  }, true);
})();
