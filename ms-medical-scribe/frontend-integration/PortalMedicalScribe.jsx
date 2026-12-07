import React, {useEffect, useState} from 'react';
import {createRoot} from 'react-dom/client';
import MedicalScribe from './MedicalScribe.jsx';

const params = new URLSearchParams(window.location.search);
const consultation = {patientIns: params.get('patientIns'), encounterId: params.get('encounterId')};

async function exchangeRequest(url, options = {}) {
  const headers = new Headers(options.headers);
  const token = sessionStorage.getItem('g5.accessToken');
  const hospital = sessionStorage.getItem('g5.activeHospitalId');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (hospital) headers.set('X-Active-Hospital-Id', hospital);
  if (consultation.patientIns) headers.set('X-Patient-Ins', consultation.patientIns);
  return fetch(url, {...options, headers}); // Preserve FormData, AbortSignal and PDF Response.
}

function ExchangeScribe() {
  const [context, setContext] = useState(null), [error, setError] = useState(''), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    setError('');
    exchangeRequest('/api/v1/scribe/exchange/context?' + new URLSearchParams(consultation), {signal: controller.signal})
      .then(async response => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(response.status === 404
          ? 'Activez SCRIBE_EXCHANGE_ENABLED=true dans le service Medical Scribe, puis redémarrez-le.'
          : body.detail || 'Impossible de vérifier la consultation auprès de Health Data Exchange.');
        setContext(body);
      }).catch(reason => { if (!controller.signal.aborted) setError(reason.message); else setError('Vérification du contexte interrompue ou trop longue. Réessayez.'); })
      .finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [attempt]);
  if (error) return <section className="scribe"><p role="alert" className="scribe-error">{error}</p><button onClick={() => setAttempt(value => value + 1)}>Réessayer</button></section>;
  if (!context) return <section className="scribe"><p role="status">Vérification de la consultation sélectionnée…</p></section>;
  return <MedicalScribe consultation={context} request={exchangeRequest} embedded/>;
}

createRoot(document.getElementById('root')).render(<ExchangeScribe/>);
