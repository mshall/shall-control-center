import React from 'react';
import { createRoot } from 'react-dom/client';
import './theme.css';
import Demo from './Demo.jsx';

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <Demo />
  </React.StrictMode>,
);
