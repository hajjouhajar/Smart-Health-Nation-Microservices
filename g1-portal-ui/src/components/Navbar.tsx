import React from 'react';
import { Activity, ClipboardList, User, ShieldCheck } from 'lucide-react';
import { RequestActor } from '../api';

export type PortalView = 'receptionist' | 'patient' | 'investigator';

interface Props {
  activeView: PortalView;
  onSelectView: (view: PortalView) => void;
  actor: RequestActor;
  onChangeActor: (actor: RequestActor) => void;
}

export const Navbar: React.FC<Props> = ({ activeView, onSelectView, actor, onChangeActor }) => {
  return (
    <header className="navbar">
      <div className="nav-container">

        <div className="nav-brand">
          <div className="brand-icon">
            <Activity size={20} strokeWidth={2.5} />
          </div>
          <div>
            <div className="brand-title">Smart Health Nation</div>
            <div className="brand-sub">Portail National · Identité INS &amp; AMO</div>
          </div>
        </div>

        <nav className="nav-tabs">
          <button
            className={`tab-btn ${activeView === 'receptionist' ? 'active' : ''}`}
            onClick={() => { onSelectView('receptionist'); onChangeActor({ role: 'RECEPTIONNISTE', id: 'rec-rabat-01' }); }}
          >
            <ClipboardList size={15} />
            Vue Réceptionniste
          </button>
          <button
            className={`tab-btn ${activeView === 'patient' ? 'active' : ''}`}
            onClick={() => { onSelectView('patient'); onChangeActor({ role: 'PATIENT', id: 'pat-alami', ins: 'INS-MA-2026-88492014' }); }}
          >
            <User size={15} />
            Espace Citoyen
          </button>
          <button
            className={`tab-btn ${activeView === 'investigator' ? 'active' : ''}`}
            onClick={() => onSelectView('investigator')}
          >
            <ShieldCheck size={15} />
            Inspecteur AMO
          </button>
        </nav>

        {activeView !== 'investigator' && (
          <div className="nav-actor">
            <span className="actor-badge">
              <ShieldCheck size={14} />
              <strong>{actor.role}</strong>
              <span>{actor.id}</span>
            </span>
          </div>
        )}

      </div>
    </header>
  );
};
