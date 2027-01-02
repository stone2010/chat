import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { UpdateManager } from './components/UpdateManager';
import { PermissionGuard } from './components/PermissionGuard';
import { registerServiceWorker, startVersionAutoUpdate } from './lib/version';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <>
      <App />
      <UpdateManager />
      <PermissionGuard />
    </>
  </React.StrictMode>,
);

registerServiceWorker();
startVersionAutoUpdate();
