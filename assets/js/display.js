/* The Display panel: light or dark, colour, text size, spacing and reading help. One file for the portfolio and Tailor.
   The part, its look and its memory are the design system's ("Look and reading settings"); this puts it in a sheet,
   adds light and dark, and keeps the browser's own bar in the page's colour. Load it before rj/ui.js. */
(function () {
  var d = document, root = d.documentElement, KEY = root.getAttribute('data-theme-key') || 'rj-theme';
  function group(title, pref, list) {
    return '<fieldset class="rj-field"><legend>' + title + '</legend><div class="rj-options">' + list.map(function (o) {
      return '<label><input type="radio" name="display-' + pref + '" value="' + o[0] + '" ' + (pref === 'theme' ? 'data-theme-pick' : 'data-pref="' + pref + '"') + '>' + (o[2] ? '<i class="rj-dot-' + o[2] + '"></i>' : '') + o[1] + '</label>';
    }).join('') + '</div></fieldset>';
  }
  function turn(title, pref, value) { return '<label class="rj-switch"><span>' + title + '</span><input type="checkbox" role="switch" value="' + value + '" data-pref="' + pref + '"></label>'; }
  var box = d.createElement('dialog'); box.className = 'rj-sheet display'; box.id = 'display'; box.setAttribute('aria-labelledby', 'display-h');
  box.innerHTML = '<button class="rj-grab" type="button" aria-label="Make the panel taller or smaller"></button><header><h2 id="display-h">Display</h2><button class="rj-icon-btn" type="button" data-close aria-label="Close"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></header>' +
    '<form class="rj-sheet-body rj-stack rj-prefs">' +
    group('Light or dark', 'theme', [['light', 'Light'], ['dark', 'Dark']]) +
    group('Colour', 'colour', [['', 'Plum', 'plum'], ['indigo', 'Indigo', 'indigo'], ['blue', 'Blue', 'blue'], ['teal', 'Teal', 'teal'], ['green', 'Green', 'green'], ['graphite', 'Graphite', 'graphite']]) +
    group('Text size', 'text', [['small', 'Small'], ['', 'Medium'], ['large', 'Large'], ['xlarge', 'Extra large']]) +
    group('Spacing', 'space', [['', 'Compact'], ['roomy', 'Roomy']]) +
    '<fieldset class="rj-field"><legend>Reading help</legend><div>' + turn('More space between letters and lines', 'spacing', 'wide') + turn('Stronger contrast', 'contrast', 'more') + turn('Underline every link', 'links', 'line') + turn('No movement', 'motion', 'off') + '</div></fieldset>' +
    '<p class="rj-hint">Kept in this browser only.</p><button class="rj-btn" type="button" data-reset>Back to the usual look</button></form>';
  d.body.appendChild(box);

  var bar = d.querySelector('meta[name="theme-color"]');
  function follow() {
    var t = root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    box.querySelectorAll('[data-theme-pick]').forEach(function (x) { x.checked = x.value === t; });
    if (bar) bar.content = getComputedStyle(root).getPropertyValue(bar.getAttribute('data-from') || '--rj-bg').trim();
  }
  function theme(t) { root.setAttribute('data-theme', t); try { localStorage.setItem(KEY, t); } catch (e) { /* private mode */ } }
  box.addEventListener('change', function (e) { if (e.target.hasAttribute('data-theme-pick')) theme(e.target.value); });
  box.addEventListener('click', function (e) { if (e.target.closest('[data-reset]')) theme('light'); });
  box.addEventListener('submit', function (e) { e.preventDefault(); });
  new MutationObserver(follow).observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-colour'] });
  follow();
})();
