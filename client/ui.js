/* Slider fill and the gear popover. Load after main.js so restored settings are already in the inputs. */
(function () {
  Array.prototype.forEach.call(document.querySelectorAll(".b-slider"), function (s) {
    function fill() { s.style.setProperty("--pct", (s.value - s.min) / (s.max - s.min) * 100 + "%"); }
    s.addEventListener("input", fill);
    fill();
  });
  var btn = document.getElementById("pathsBtn"), pop = document.getElementById("pathsPop");
  function setOpen(open) { btn.setAttribute("aria-expanded", String(open)); pop.classList.toggle("is-open", open); }
  btn.addEventListener("click", function () { setOpen(!pop.classList.contains("is-open")); });
  document.getElementById("pathsClose").addEventListener("click", function () { setOpen(false); btn.focus(); });
  document.addEventListener("mousedown", function (e) { if (!pop.contains(e.target) && !btn.contains(e.target)) setOpen(false); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && pop.classList.contains("is-open")) { setOpen(false); btn.focus(); } });
})();
