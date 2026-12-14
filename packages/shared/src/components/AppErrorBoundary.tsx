import { Component, type ReactNode } from 'react';
import ErrorFallback from './AppErrorFallback';
import { errorMode, markAutoReload, sessionStore, type ErrorMode } from '../lib/chunkRecovery';

interface Props {
  children: ReactNode;
  resetKey?: string;
}

interface State {
  mode: ErrorMode | null;
}

const RELOAD_FALLBACK_MS = 5000;

export default class AppErrorBoundary extends Component<Props, State> {
  state: State = { mode: null };
  private fallbackTimer: ReturnType<typeof setTimeout> | undefined;

  static getDerivedStateFromError(error: unknown): State {
    return { mode: errorMode(error, sessionStore(), Date.now()) };
  }

  componentDidCatch() {
    if (this.state.mode !== 'reloading') return;
    if (!markAutoReload(sessionStore(), Date.now())) {
      this.setState({ mode: 'chunk' });
      return;
    }
    window.location.reload();
    this.fallbackTimer = setTimeout(() => this.setState({ mode: 'chunk' }), RELOAD_FALLBACK_MS);
  }

  componentDidUpdate(prev: Props) {
    if (prev.resetKey === this.props.resetKey || this.state.mode === null) return;
    clearTimeout(this.fallbackTimer);
    this.setState({ mode: null });
  }

  componentWillUnmount() {
    clearTimeout(this.fallbackTimer);
  }

  render() {
    return this.state.mode ? <ErrorFallback mode={this.state.mode} /> : this.props.children;
  }
}
