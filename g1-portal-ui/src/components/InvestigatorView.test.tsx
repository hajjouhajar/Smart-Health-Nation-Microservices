import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { InvestigatorView } from './InvestigatorView';
import type { FraudCase } from '../api';

afterEach(() => {
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});

it('charge les dossiers avec le jeton et exige une justification avant de décider', async () => {
  window.sessionStorage.setItem('token', 'jeton-de-test');
  let dossier: FraudCase = {
    id: 'dossier-test', fse_id: 'FSE-TEST', statut: 'PENDING_REVIEW', montant: '105.00',
    cree_le: '2026-12-05T09:00:00Z', decide_le: null, decide_par: null, justification: null,
    evaluation: {
      motif: 'Acte à vérifier', dpi_statut: 'ABSENT', controles: { aiTrainingAllowed: true },
      scoring: { risk_score: .78, top_reasons: [
        { feature: 'ratio', libelle: 'Ratio TNR', valeur: 1.6666666666666667, impact: .12, source: 'SHAP' },
      ] },
    },
  };
  const backend = vi.fn(async (path: string, init?: RequestInit) => {
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer jeton-de-test' });
    if (path.endsWith('/decision')) {
      expect(JSON.parse(String(init?.body))).toEqual({ decision: 'APPROVED', justification: 'Acte confirmé.' });
      dossier = { ...dossier, statut: 'APPROVED', decide_par: '42',
        decide_le: '2026-12-05T11:00:00Z', justification: 'Acte confirmé.' };
      return Response.json(dossier);
    }
    return Response.json(path.includes(`statut=${dossier.statut}&`) ? [dossier] : []);
  });
  vi.stubGlobal('fetch', backend);
  render(<InvestigatorView />);

  const approuver = await screen.findByRole('button', { name: 'Approuver et ordonner le paiement' });
  expect(screen.getByText(/observé 1\.67/)).toBeInTheDocument();
  expect(approuver).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Justification obligatoire'), { target: { value: '  ' } });
  expect(approuver).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Justification obligatoire'), { target: { value: 'Acte confirmé.' } });
  fireEvent.click(approuver);
  await waitFor(() => expect(screen.getByText('Agent 42')).toBeInTheDocument());
  expect(screen.getByText('Acte confirmé.')).toBeInTheDocument();
});
