import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import App from './App';

describe('G1 Portal UI (LOT 3)', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.includes('/mock-dgsn/verify')) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                cnie: 'AB123456',
                status: 'VALID',
                nom: 'ALAMI',
                prenom: 'Youssef',
                date_naissance: '1988-04-12',
                sexe: 'M',
                message: 'Identité vérifiée auprès du simulateur DGSN.',
              }),
          });
        }
        if (url.includes('/consent')) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                ins: 'INS-MA-2026-88492014',
                care_allowed: true,
                ai_training_allowed: false,
                source: 'G1_FALLBACK',
                updated_by: 'TEST_USER',
                updated_at: new Date().toISOString(),
              }),
          });
        }
        if (url.includes('/merge/history')) {
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve([]),
          });
        }
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({}),
        });
      })
    );
  });

  it('renders brand and navigation tabs', () => {
    render(<App />);
    // Brand title appears at least once (navbar + possibly footer)
    expect(screen.getAllByText(/Maroc Smart Health Nation 2030/i).length).toBeGreaterThanOrEqual(1);
    // Tab buttons — text changed in redesign
    expect(screen.getByRole('button', { name: /Vue Réceptionniste/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Espace Citoyen/i })).toBeInTheDocument();
  });

  it('loads Receptionist view by default with DGSN simulator and Merge controls', () => {
    render(<App />);
    expect(screen.getByText(/Guichet d'Admission/i)).toBeInTheDocument();
    expect(screen.getByText(/Simulateur Tiers de Confiance DGSN/i)).toBeInTheDocument();
    // Redesign: title changed to "Cycle de Vie Identité"
    expect(screen.getByText(/Cycle de Vie Identité/i)).toBeInTheDocument();
    // Redesign: button text changed to "Vérifier"
    expect(screen.getByRole('button', { name: /Vérifier/i })).toBeInTheDocument();
  });

  it('affiche un seul onglet Inspecteur AMO dans la barre de navigation', () => {
    render(<App />);
    const onglet = screen.getByRole('button', { name: 'Inspecteur AMO' });
    fireEvent.click(onglet);
    expect(onglet.closest('header')?.textContent?.match(/Inspecteur AMO/g)).toHaveLength(1);
  });

  it('switches to Patient view when clicking Espace Citoyen tab', async () => {
    render(<App />);
    // Click the renamed tab (was "Vue Patient", now "Espace Citoyen")
    const patientTab = screen.getByRole('button', { name: /Espace Citoyen/i });
    fireEvent.click(patientTab);

    expect(screen.getByText(/Espace Citoyen & Assuré Social/i)).toBeInTheDocument();
    expect(screen.getByText(/Fiche d'Identité Sanitaire/i)).toBeInTheDocument();
    expect(screen.getByText(/Vos Droits & Consentements \(Loi 09-08\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Suivi des Remboursements AMO/i)).toBeInTheDocument();
  });
});
