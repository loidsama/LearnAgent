import React from 'react';
import { createRoot } from 'react-dom/client';
import { FloatingApp } from './FloatingApp.jsx';
import { StoreProvider } from '../shared/store/appStore.jsx';
import '../style.css';
import './floating.css';
import 'katex/dist/katex.min.css';

const api = window.yanstudy;

createRoot(document.getElementById('root')).render(
  <StoreProvider api={api}>
    <FloatingApp />
  </StoreProvider>,
);
