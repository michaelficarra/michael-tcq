import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.tsx';
import { ErrorBoundary, ErrorPage } from './components/ErrorBoundary.tsx';
import { reportUncaughtErrors, trackErrorsOnceLoaded } from './lib/reportError.js';
import { applyTheme, getTheme } from './lib/theme.js';

reportUncaughtErrors();
// Not in development, as the SDK wraps `console`, and the browser would then
// name the SDK's file as the source of every message.
if (import.meta.env.PROD) trackErrorsOnceLoaded();

// Apply the stored theme preference before React renders, to avoid a flash of
// light content. The PreferencesProvider applies the very same functions once
// it mounts.
applyTheme(getTheme());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary fallback={<ErrorPage />}>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
