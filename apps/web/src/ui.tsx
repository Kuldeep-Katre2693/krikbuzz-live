import { Component, type ReactNode } from 'react';
import { AlertCircle, ArrowUpRight } from 'lucide-react';

export function PanelHeading({ id, icon, title, detail, action }: {
  id: string; icon?: ReactNode; title: string; detail?: string; action?: ReactNode;
}) {
  return <header className="panel-heading">
    {icon && <span className="panel-icon" aria-hidden="true">{icon}</span>}
    <div><h2 id={id}>{title}</h2>{detail && <p>{detail}</p>}</div>
    {action && <div className="heading-action">{action}</div>}
  </header>;
}

export function Notice({ children, retry, error = false }: { children: ReactNode; retry?: () => void; error?: boolean }) {
  return <div className={error ? 'notice notice-error' : 'notice'} role={error ? 'alert' : undefined}>
    {error && <AlertCircle size={17} aria-hidden="true" />}<span>{children}</span>
    {retry && <button className="text-button" onClick={retry}>Retry</button>}
  </div>;
}

export function Loading({ label }: { label: string }) {
  return <div className="skeleton" role="status"><span className="sr-only">{label}</span><span /><span /><span /></div>;
}

export function SignInPrompt({ action, onSignIn }: { action: string; onSignIn?: () => void }) {
  return <div className="sign-in-prompt">
    <span>{onSignIn ? action : 'This action requires a fan account.'}</span>
    {onSignIn && <button className="button button-secondary" onClick={onSignIn}>Sign in <ArrowUpRight size={15} aria-hidden="true" /></button>}
  </div>;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <main className="shell failure">
      <h1>Krikbuzz Live</h1><Notice error>The match centre hit an unexpected error.</Notice>
      <button className="button button-primary" onClick={() => location.reload()}>Reload match centre</button>
    </main>;
  }
}
