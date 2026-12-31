import { useState } from 'react';
import { BrowserRouter, HashRouter, Link, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { ArrowRight, ArrowUpRight, CalendarClock, LogOut, MessagesSquare, RotateCcw, Sparkles } from 'lucide-react';
import { AuthContext } from '../context/AuthContext';
import Home from '../pages/Home';
import Settings from '../pages/Settings';
import { demoNames, getDemoUser, resetDemo } from './mailbox';
import { logo, standalone } from './mode';
import illustration from './letter.svg';

function Welcome() {
  return <main className="demo-welcome">
    <div className="demo-page">
      <header>
        <span className="wordmark"><img src={logo} width="40" height="40" alt="" />Numo</span>
        {!standalone && <a href="/login">Sign in with phone <ArrowUpRight size={16} /></a>}
      </header>
      <section className="demo-hero">
        <div>
          <div className="demo-kicker"><span /> Interactive demo</div>
          <h1>Email that<br /> feels like <em>chat.</em></h1>
          <p>Step into Aarav’s inbox. Reply to a teammate, find a receipt, or ask Yana to plan a follow-up.</p>
          <Link className="demo-login" to="/inbox">Demo login <ArrowRight size={20} /></Link>
          <small>No signup or OTP. All mail stays in this tab.</small>
        </div>
        <img className="demo-letter" src={illustration} alt="" />
      </section>
      <footer>{([
        [MessagesSquare, 'Chat-style inbox', 'Keep replies and files together.'],
        [Sparkles, 'Ask Yana', 'Try summaries and receipt totals.'],
        [CalendarClock, 'Scheduled mail', 'Choose when your reply goes out.'],
      ] as const).map(([Icon, title, text]) => <div key={title}>
        <Icon size={23} /><div><strong>{title}</strong><p>{text}</p></div>
      </div>)}</footer>
    </div>
  </main>;
}

function Workspace({ settings = false }: { settings?: boolean }) {
  const navigate = useNavigate();
  const [version, setVersion] = useState(0);
  const [user, setUser] = useState(getDemoUser);
  function clear() {
    resetDemo();
    try { sessionStorage.removeItem('numo_demo_names'); } catch { /* Storage is optional. */ }
  }
  function reset() {
    if (!window.confirm('Restore the sample inbox and discard your demo changes?')) return;
    clear();
    setUser(getDemoUser());
    setVersion(v => v + 1);
    navigate('/inbox', { replace: true });
  }
  function exit() {
    clear();
    navigate('/', { replace: true });
  }
  return <AuthContext.Provider value={{ user, token: null, isLoading: false, setUser: () => setUser(getDemoUser()), logout: exit, signIn: () => {} }}>
    <div className="demo-workspace">
      <div className="demo-bar">
        <strong>Demo</strong><span>Mail stays in this tab</span>
        <button onClick={reset} title="Restore the sample inbox"><RotateCcw size={14} /> Reset</button>
        <button onClick={exit}><LogOut size={14} /> Exit demo</button>
      </div>
      {settings ? <Settings /> : <Home key={version} initialNames={demoNames} />}
    </div>
  </AuthContext.Provider>;
}

export default function DemoApp() {
  const Router = standalone ? HashRouter : BrowserRouter;
  return <Router basename={standalone ? '/' : '/demo'}><Routes>
    <Route path="/" element={<Welcome />} />
    <Route path="/inbox" element={<Workspace />} />
    <Route path="/ask" element={<Workspace />} />
    <Route path="/settings" element={<Workspace settings />} />
    <Route path="*" element={<Navigate to="/" replace />} />
  </Routes></Router>;
}
