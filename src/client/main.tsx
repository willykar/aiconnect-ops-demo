// Entry point for the Gateway Ops Console React application.

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AiConnect } from '@tensorpass/aiconnect';
import { AiConnectProvider } from '@tensorpass/aiconnect-react';
import '@tensorpass/aiconnect-react/styles.css';
import { App } from './App.tsx';
import './styles.css';

const client = new AiConnect();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AiConnectProvider client={client}>
      <App />
    </AiConnectProvider>
  </StrictMode>,
);
