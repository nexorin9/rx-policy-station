import React from 'react';
import ReactDOM from 'react-dom/client';
import { AppRouter } from './router';
import './styles.css';

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('#root element missing in index.html');
}

ReactDOM.createRoot(rootEl).render(
  <React.StrictMode>
    <AppRouter />
  </React.StrictMode>,
);
