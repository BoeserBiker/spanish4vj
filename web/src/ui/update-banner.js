/**
 * Update-Hinweis „Neue Version verfügbar“ (Design: Banner wie der Installationshinweis).
 * Bleibt sichtbar, bis der Nutzer aktualisiert oder „Später“ wählt.
 *
 * @param {Document} doc
 * @param {{ onApply: () => void }} o
 * @returns {HTMLElement}
 */
export function showUpdateBanner(doc, { onApply }) {
  doc.getElementById('s4vj-update')?.remove();
  const el = doc.createElement('div');
  el.id = 's4vj-update';
  el.className = 'banner banner--update';
  el.setAttribute('role', 'status');
  const text = doc.createElement('span');
  text.textContent = 'Neue Version der App verfügbar.';
  const apply = doc.createElement('button');
  apply.type = 'button';
  apply.textContent = 'Jetzt aktualisieren';
  apply.addEventListener('click', () => {
    apply.disabled = true;
    apply.textContent = 'Wird aktualisiert …';
    onApply();
  });
  const later = doc.createElement('button');
  later.type = 'button';
  later.className = 'button--quiet';
  later.textContent = 'Später';
  later.addEventListener('click', () => el.remove());
  el.append(text, apply, later);
  doc.body.prepend(el);
  return el;
}
