import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 28,
            gap: 12,
            textAlign: 'center',
            background: 'var(--bg)',
            color: 'var(--fg)',
          }}
        >
          <div style={{ fontSize: 16, fontWeight: 700 }}>图库页面发生意外错误</div>
          <pre
            style={{
              maxWidth: 640,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              fontSize: 12,
              padding: 12,
              borderRadius: 8,
              background: 'var(--bg-elev)',
              border: '1px solid var(--border)',
              color: 'var(--red)',
              textAlign: 'left',
            }}
          >
            {this.state.error.message}
          </pre>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => this.setState({ error: null })}
            >
              恢复界面
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => window.location.reload()}
            >
              强制重载页面
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </React.StrictMode>,
  );
}
