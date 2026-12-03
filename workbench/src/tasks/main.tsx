import React from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlowProvider } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { TaskApp } from './TaskApp';
import './tasks.css';
createRoot(document.getElementById('root')!).render(<React.StrictMode><ReactFlowProvider><TaskApp /></ReactFlowProvider></React.StrictMode>);
