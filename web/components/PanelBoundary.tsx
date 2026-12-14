'use client';

import { Component, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  /** What failed, named the way the page names it */
  title?: string;
}

/**
 * Keeps one broken panel (a chart, the sidebar, the map) from blanking the rest of the page:
 * it shows a reload message in its place and logs the error.
 */
export default class PanelBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error('Panel failed to render:', error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="panel-error" role="alert">
        <p className="panel-error-title">Something went wrong — reload</p>
        <p className="panel-error-body">
          {this.props.title ?? 'This part of the page'} couldn&apos;t be shown. The rest of the page still works.
        </p>
        <button type="button" className="panel-error-reload" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}
