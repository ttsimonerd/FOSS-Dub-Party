import { createRoot } from 'react-dom/client';
import '@fontsource/anton/400.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/800.css';
import './styles.css';
import { App } from './App';
import { applyReducedMotion, applyTheme, loadReducedMotion, loadTheme } from './lib/util';

// Apply the saved look before the first paint.
applyTheme(loadTheme());
applyReducedMotion(loadReducedMotion());

createRoot(document.getElementById('root')!).render(<App />);
