import './index.css'
import { StrictMode } from 'react'

import { createRoot } from 'react-dom/client'
import Root from './Root.jsx'

// HashRouter, not BrowserRouter (used inside Root): this app is also packaged
// with Electron, which loads dist/index.html over file:// in production.
// History-API routes break there, and on any static host without rewrite
// rules. Hash routes work in both and still give real URLs, deep links and a
// working back button.
createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
