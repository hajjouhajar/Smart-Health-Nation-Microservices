import { useState } from 'react';
import { RequestActor } from './api';
import { Navbar, type PortalView } from './components/Navbar';
import { InvestigatorView } from './components/InvestigatorView';
import { PatientView } from './components/PatientView';
import { ReceptionistView } from './components/ReceptionistView';
import { Activity } from 'lucide-react';

export function App() {
  const [activeView, setActiveView] = useState<PortalView>(
    window.location.pathname === '/inspecteur-amo' ? 'investigator' : 'receptionist',
  );
  const [actor, setActor] = useState<RequestActor>({
    role: 'RECEPTIONNISTE',
    id: 'rec-rabat-01',
  });

  return (
    <div className="app-root">
      <Navbar
        activeView={activeView}
        onSelectView={setActiveView}
        actor={actor}
        onChangeActor={setActor}
      />

      <main className="main-content">
        {activeView === 'receptionist' ? (
          <ReceptionistView actor={actor} />
        ) : activeView === 'patient' ? <PatientView actor={actor} /> : <InvestigatorView />}
      </main>

      <footer className="footer">
        <div className="footer-brand">
          <Activity size={16} />
          <strong>Maroc Smart Health Nation 2030</strong>
          <span style={{ opacity: 0.5 }}>—</span>
          <span>Portail Identité Nationale de Santé &amp; Assurance Maladie</span>
        </div>
        <div className="footer-info">
          Plateforme Nationale de Santé Numérique · Données sécurisées (Loi 09-08)
        </div>
      </footer>
    </div>
  );
}

export default App;
