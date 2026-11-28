import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { StoreProvider } from './shared/store/appStore.jsx';
import './style.css';
import 'katex/dist/katex.min.css';

const api = window.yanstudy;

class ErrorBoundary extends React.Component {
  state = { error: false };
  static getDerivedStateFromError() {
    return { error: true };
  }
  render() {
    return this.state.error ? (
      <main className="fatal">
        <h1>界面暂时无法显示</h1>
        <p>已保存的记录仍保留在本地。请重新打开应用。</p>
        <button onClick={() => location.reload()}>重新加载</button>
      </main>
    ) : (
      this.props.children
    );
  }
}
createRoot(document.getElementById('root')).render(
  <ErrorBoundary>
    <StoreProvider api={api}>
      <App />
    </StoreProvider>
  </ErrorBoundary>,
);
