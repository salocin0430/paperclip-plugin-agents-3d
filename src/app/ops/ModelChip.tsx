// Model chip in the agent panel's sticky header: shows which Claude model the agent runs on and, for a
// signed-in owner, lets him change it (explicit confirmation, optimistic, rolled back on error). The write is
// `api.setAgentModel` = PATCH /agents/:id { adapterConfig: { model } } (server-side merge: only the model changes).
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { getOps } from './api';
import { canWrite, useOps } from './state';
import { MAIN_MODELS, MORE_MODELS, modelLabel, sameModel, type ModelOption } from './models';
import { useStore } from '../state/store';
import { flags } from '../util/env';

/** Optimistic / just-confirmed model per agent, shown until the snapshot catches up. */
const useModelOverride = create<{ by: Record<string, string> }>(() => ({ by: {} }));
const setOverride = (agentId: string, model: string | null) =>
  useModelOverride.setState((s) => {
    const by = { ...s.by };
    if (model === null) delete by[agentId];
    else by[agentId] = model;
    return { by };
  });

/** Model the app should show for an agent right now. */
export function currentModel(agentId: string, snapshotModel: string | null | undefined): string | null {
  return useModelOverride.getState().by[agentId] ?? snapshotModel ?? null;
}

/** Shared by the chip and Luna: optimistic update, rollback + server message on failure. Throws on failure. */
export async function applyModel(agentId: string, from: string | null, to: string): Promise<void> {
  setOverride(agentId, to);
  try {
    const res = await (await getOps()).setAgentModel(agentId, to);
    // The server's answer is the truth (it is what will be used from the next run).
    setOverride(agentId, res.model ?? to);
  } catch (e) {
    if (from) setOverride(agentId, from);
    else setOverride(agentId, null);
    throw e;
  }
}

export default function ModelChip({ agentId, agentName, snapshotModel }: { agentId: string; agentName: string; snapshotModel: string | null }) {
  const write = useOps(canWrite);
  const auth = useOps((s) => s.auth);
  const override = useModelOverride((s) => s.by[agentId]);
  const [server, setServer] = useState<string | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(false);
  const [pick, setPick] = useState<ModelOption | null>(null);
  const [busy, setBusy] = useState(false);

  // Signed in: read the authoritative value from Paperclip (the snapshot may lag a few seconds).
  useEffect(() => {
    setServer(undefined);
    setOpen(false);
    setPick(null);
    if (auth !== 'in') return;
    let alive = true;
    getOps().then((api) => api.agent(agentId)).then((a) => alive && setServer(a.model), () => {});
    return () => { alive = false; };
  }, [agentId, auth]);
  // Drop the override once the snapshot shows the same value.
  useEffect(() => {
    if (override && !busy && sameModel(override, snapshotModel)) setOverride(agentId, null);
  }, [override, snapshotModel, busy, agentId]);

  if (flags.readonly) return null;
  const cur = override ?? (server !== undefined ? server : snapshotModel) ?? null;
  const label = modelLabel(cur);
  if (!write) {
    return (
      <span className="chip model ro" data-model={cur ?? ''} title={auth === 'out' ? 'Inicia sesión en Paperclip para cambiar el modelo' : cur ?? ''}>
        <i /> {label}
      </span>
    );
  }

  const confirm = async () => {
    if (!pick) return;
    const from = cur;
    setBusy(true);
    try {
      await applyModel(agentId, from, pick.id);
      useOps.getState().notify(`${agentName} usará ${pick.label} desde su próxima ejecución`);
      setOpen(false);
      setPick(null);
    } catch (e) {
      useOps.getState().notify(`No se cambió el modelo: ${e instanceof Error ? e.message : 'error desconocido'}`, true);
    } finally {
      setBusy(false);
    }
  };

  const inMain = MAIN_MODELS.some((m) => sameModel(m.id, cur));
  const extra: ModelOption[] = cur && !inMain ? [{ id: cur, label: modelLabel(cur) }] : [];
  const row = (m: ModelOption, note?: string) => {
    const on = sameModel(m.id, cur);
    return (
      <button key={`${note ?? ''}${m.id}`} role="menuitemradio" aria-checked={on} className={`mp-row${on ? ' on' : ''}`} disabled={busy}
        onClick={() => (on ? setPick(null) : setPick(m))}>
        <span className="mp-check">{on ? '✓' : ''}</span>
        <span className="mp-name">{m.label}{note ? <em> · {note}</em> : null}</span>
        <code>{m.id}</code>
      </button>
    );
  };

  return (
    <>
      <button className={`chip model${open ? ' open' : ''}`} data-model={cur ?? ''} aria-haspopup="menu" aria-expanded={open} title={`Modelo: ${cur ?? 'predeterminado'} (toca para cambiar)`}
        onClick={() => { setOpen(!open); setPick(null); }}>
        <i /> {label} <b aria-hidden>▾</b>
      </button>
      {open && (
        <div className="model-picker" role="menu" aria-label={`Modelo de ${agentName}`}>
          {pick ? (
            <div className="confirm mp-confirm" role="alertdialog" aria-label="Confirmar cambio de modelo">
              <span>Cambiar el modelo de {agentName} de {label} a {pick.label} — aplica desde su próxima ejecución</span>
              <code className="mp-ids">{cur ?? '(predeterminado)'} → {pick.id}</code>
              <button className="btn-primary" disabled={busy} onClick={confirm}>{busy ? 'Cambiando…' : 'Cambiar modelo'}</button>
              <button className="btn-soft" disabled={busy} onClick={() => setPick(null)}>Cancelar</button>
            </div>
          ) : (
            <>
              {extra.map((m) => row(m, 'actual'))}
              {MAIN_MODELS.map((m) => row(m))}
              <button className="link mp-more" onClick={() => setMore(!more)}>{more ? 'Menos' : 'Más'}</button>
              {more && MORE_MODELS.filter((m) => !extra.some((x) => x.id === m.id)).map((m) => row(m))}
            </>
          )}
        </div>
      )}
    </>
  );
}

/** For Luna: the model the agent will use, as the panel would show it. */
export function modelOf(agentId: string): string | null {
  const a = useStore.getState().data?.agentById.get(agentId);
  return currentModel(agentId, a?.model ?? null);
}
