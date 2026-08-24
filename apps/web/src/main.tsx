import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

// Fonts are bundled, not fetched from a CDN: LANDROP has to look right on a
// LAN with no internet, which is one of the situations it exists for.
import '@fontsource/archivo/500.css';
import '@fontsource/archivo/600.css';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';

import './styles/tokens.css';
import './styles/base.css';
import './styles/app.css';
// Last: it is a material layer over the finished layout, scoped entirely to
// [data-theme^='glass'], so the drafting themes never see any of it.
import './styles/glass.css';

import { App } from './App.tsx';

const root = document.getElementById('root');
if (!root) throw new Error('#root is missing from index.html');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
