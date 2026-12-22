import './styles/app.css';
import { renderAppShell } from './ui/app-shell.js';

const root = document.getElementById('app');

renderAppShell(root).catch((error) => {
  console.error(error);
  root.textContent = 'Fehler beim Start der App.';
});

// Service-Worker-Registrierung folgt im Offline-Task (t_97f15c34).
