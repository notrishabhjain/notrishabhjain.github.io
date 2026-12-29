/* Home only: the officer can restore what the AI grouped. Everything else is assets/rj/ui.js */
(function () {
  var d = document, demo = d.querySelector('[data-demo]'); if (!demo) return;
  var row = demo.querySelector('.dup'), tag = row.querySelector('.tag'), note = row.querySelector('small'), out = demo.querySelector('.demo-r');
  var btn = d.createElement('button'); btn.type = 'button'; btn.className = 'tag'; tag.replaceWith(btn);
  var first = { note: note.textContent, out: out.innerHTML }, restored = false;
  function draw() {
    row.classList.toggle('dup', !restored);
    btn.textContent = restored ? 'Group again' : 'Restore';
    btn.setAttribute('aria-label', (restored ? 'Group again: ' : 'Restore for examination: ') + row.querySelector('b').textContent);
    note.textContent = restored ? 'Restored by the officer' : first.note;
    out.innerHTML = restored ? '<b>3 to examine, 1 flagged, 0 deleted</b>You overruled the AI. That is the point.' : first.out;
  }
  btn.addEventListener('click', function () { restored = !restored; draw(); });
  draw();
})();
