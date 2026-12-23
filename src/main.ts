import './style.css';
import { App } from './app';
import { loadConfig } from './config';

const root = document.getElementById('app')!;
loadConfig().then((cfg) => new App(root, cfg.googleClientId, cfg).start());

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* オフライン対応なしで続ける */ });
  });
}
