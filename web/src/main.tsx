import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { registerSW } from 'virtual:pwa-register';
import './styles/index.css';
import { installTranslations } from './lib/i18n';
import { installModalA11y } from './lib/modalA11y';

registerSW({ immediate: true });
installTranslations();
installModalA11y();

// NOTE: /share/<id> never reaches the SPA — the server renders it (SEO/OG SSR).

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
