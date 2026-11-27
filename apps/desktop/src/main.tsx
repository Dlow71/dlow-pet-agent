import React from 'react';
import { createRoot } from 'react-dom/client';
import './i18n';
import './styles.css';
import { App } from './app';

document.documentElement.dataset.view =
  new URLSearchParams(location.search).get('view') ?? 'workbench';
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
