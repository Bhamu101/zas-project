import { useEffect, useState } from 'react'
import { HashRouter } from 'react-router-dom'
import App from './App.jsx'
import LoginGate from './components/auth/LoginGate.jsx'
import Landing from './pages/Landing.jsx'

function isLanding() {
  const hash = window.location.hash
  return hash === '' || hash === '#' || hash === '#/welcome'
}

export default function Root() {
  const [landing, setLanding] = useState(isLanding)

  useEffect(() => {
    const onHashChange = () => setLanding(isLanding())
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  if (landing) return <Landing />

  return (
    <LoginGate>
      <HashRouter>
        <App />
      </HashRouter>
    </LoginGate>
  )
}
