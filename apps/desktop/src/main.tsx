import React from 'react';
import { createRoot } from 'react-dom/client';
import './i18n';
import 'katex/dist/katex.min.css';
import '@fontsource-variable/inter';
import '@fontsource-variable/noto-sans-sc';
import '@fontsource-variable/jetbrains-mono';
import '../../../vendor/pi-web/upstream.css';
import './theme.css';
import './styles.css';
import './components/chat-markdown.css';
import { I18nProvider } from 'pi-web/components';
import { App } from './app';
import { initializeAppearance } from './appearance';
import './components/motion.css';
import './components/workbench.css';
import './components/tide-atelier.css';
import './components/window-chrome.css';
import './components/sidebar-refinement.css';
import './components/window-toolbar.css';
import { initializeWindowChrome } from './window-chrome';

initializeAppearance();
document.documentElement.dataset.view =
  new URLSearchParams(location.search).get('view') ?? 'workbench';
initializeWindowChrome();
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <div className="native-window-titlebar" aria-hidden="true" />
    <I18nProvider>
      <App />
    </I18nProvider>
  </React.StrictMode>,
);
