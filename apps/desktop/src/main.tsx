import React from 'react';
import { createRoot } from 'react-dom/client';
import './i18n';
import 'katex/dist/katex.min.css';
import '../../../vendor/pi-web/upstream.css';
import './theme.css';
import './styles.css';
import './components/chat-markdown.css';
import { I18nProvider } from 'pi-web/components';
import { App } from './app';
import { initializeAppearance } from './appearance';
import './components/motion.css';
import './components/workbench.css';

initializeAppearance();
document.documentElement.dataset.view =
  new URLSearchParams(location.search).get('view') ?? 'workbench';
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </React.StrictMode>,
);
