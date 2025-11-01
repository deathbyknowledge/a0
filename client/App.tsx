import { Routes, Route, Link, useLocation } from 'react-router-dom';
import SocietyView from './pages/SocietyView';
import BusConsole from './pages/BusConsole';
import ConversationExplorer from './pages/ConversationExplorer';
import AgentInspector from './pages/AgentInspector';
import Timeline from './pages/Timeline';
import ProgramManager from './pages/ProgramManager';
import Contradictions from './pages/Contradictions';

function App() {
  const location = useLocation();

  return (
    <div className="app">
      <nav className="navbar">
        <div className="nav-brand">Agent Workbench</div>
        <div className="nav-links">
          <Link to="/" className={location.pathname === '/' ? 'active' : ''}>
            Society
          </Link>
          <Link to="/bus" className={location.pathname === '/bus' ? 'active' : ''}>
            Bus Console
          </Link>
          <Link to="/contradictions" className={location.pathname === '/contradictions' ? 'active' : ''}>
            Contradictions
          </Link>
          <Link to="/timeline" className={location.pathname === '/timeline' ? 'active' : ''}>
            Timeline
          </Link>
          <Link to="/manager" className={location.pathname === '/manager' ? 'active' : ''}>
            Program Manager
          </Link>
        </div>
      </nav>

      <main className="main-content">
        <Routes>
          <Route path="/" element={<SocietyView />} />
          <Route path="/bus" element={<BusConsole />} />
          <Route path="/contradictions" element={<Contradictions />} />
          <Route path="/conversation/:id" element={<ConversationExplorer />} />
          <Route path="/agent/:id" element={<AgentInspector />} />
          <Route path="/timeline" element={<Timeline />} />
          <Route path="/manager" element={<ProgramManager />} />
        </Routes>
      </main>
    </div>
  );
}

export default App;

