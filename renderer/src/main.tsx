import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import '../../src/web/styles.css';
import './styles/shell-v1.css';
import App from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
