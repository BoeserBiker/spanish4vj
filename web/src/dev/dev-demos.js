/**
 * Nur Entwicklung: die Einzel-Demos der Übungen (/?demo=mc, /?demo=fc) mit synthetischen Inhalten.
 * Aus main.js ausgelagert, damit dort nur noch der Start der App steht. Wird im Produktions-Build
 * nicht eingebunden.
 */
export function mountDevDemo(root, params) {
  const num = (key) => (params.get(key) === null ? undefined : Number(params.get(key)));
  const demo = params.get('demo');
  if (demo === 'mc') {
    // /?demo=mc, optional &seed=1
    return import('../exercises/mc-demo.js').then(({ mountMcDemo }) => {
      window.__mcDemo = mountMcDemo(root, { seed: num('seed') });
    });
  }
  if (demo === 'fc') {
    // /?demo=fc, optional &seed=1&gap=1&maxRepeats=3
    return import('../exercises/fc-demo.js').then(({ mountFcDemo }) => {
      window.__fcDemo = mountFcDemo(root, { seed: num('seed'), gap: num('gap'), maxRepeats: num('maxRepeats') });
    });
  }
  return Promise.resolve(null);
}
