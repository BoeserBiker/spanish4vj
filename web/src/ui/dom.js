/** Kleiner DOM-Helfer für die App-Shell. Inhalte nur per textContent/Text-Knoten, nie als HTML. */
export function h(doc, tag, props = {}, ...children) {
  const el = doc.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) el.append(child);
  return el;
}

/** Profilfarben = Design-Token-Namen (tokens.css). Reihenfolge = Vorschlag für neue Profile. */
export const PROFILE_COLORS = Object.freeze([
  { id: 'terracotta', label: 'Terrakotta' },
  { id: 'azulejo', label: 'Azulejo-Blau' },
  { id: 'olive', label: 'Olive' },
  { id: 'safran', label: 'Safran' },
]);

export const colorClass = (color) => (PROFILE_COLORS.some((c) => c.id === color) ? color : 'terracotta');

/** Anfangsbuchstabe als Monogramm. */
export const monogramOf = (profile) => (profile.monogram || [...String(profile.displayName).trim()][0] || '?').toLocaleUpperCase('de');

/** Profil-Siegel (Monogramm auf Profilfarbe). Dekorativ: der Name steht immer daneben. */
export function avatar(doc, profile) {
  return h(doc, 'span', { class: `avatar avatar--${colorClass(profile.color)}`, 'aria-hidden': 'true', text: monogramOf(profile) });
}
