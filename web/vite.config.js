import { defineConfig } from 'vite';

// Basis-Pfad: lokal '/', für GitHub Pages per Umgebungsvariable setzen,
// z. B. S4VJ_BASE=/spanish4vj/ npm run build  (Repo-Name noch offen, siehe README).
const base = process.env.S4VJ_BASE || '/';

export default defineConfig({
  base,
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false, // Commit-Schutz P8: keine Sourcemaps im Produktivbuild
  },
  define: {
    // appBuildId: im CI durch Git-Commit-Hash ersetzen (Konzept §4.3)
    __APP_BUILD_ID__: JSON.stringify(process.env.S4VJ_BUILD_ID || 'dev'),
  },
  server: { port: 5173 },
  preview: { port: 4173 },
});
