import { useEffect, useRef, useState } from 'react';
import { Shuffle } from 'lucide-react';
import { randomizeAvatarConfig, renderDeskCompanion, type ResolvedAvatarConfig } from '../studio/avatar-composer.js';
import { saveIdentity, wardrobe } from '../studio/identity.js';
import { renderIsoAvatarFrame } from '../studio/iso-avatars.js';
import type { StudioActorState } from '../studio/renderer.js';

const fields = [
  ['hair', 'Hair'], ['hair_color', 'Hair color'], ['skin', 'Skin tone'],
  ['outfit', 'Outfit'], ['outfit_colorway', 'Fabric'], ['accessory', 'Accessory'],
  ['quirk', 'Desk companion'],
] as const;

const control = 'mt-1 w-full rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-2 text-xs text-[var(--bh-text-primary)] focus:border-teal-400';
const button = 'rounded-md border border-[var(--bh-border-hairline)] px-3 py-2 text-xs hover:bg-white/10';

export function CrewPortrait({ avatar, large = false }: { avatar: ResolvedAvatarConfig; large?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scale = large ? 5 : 1;
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    renderIsoAvatarFrame(ctx, 13 * scale, 30 * scale, avatar, 'idle', 'SW', 0, scale);
    if (large) renderDeskCompanion(ctx, avatar.quirk, 103, 114, 4);
  }, [avatar, large, scale]);
  return <canvas ref={canvas} aria-hidden width={(large ? 30 : 26) * scale} height={34 * scale}
    className="shrink-0" style={{ imageRendering: 'pixelated' }} />;
}

export function CrewEditor({ actor, close }: { actor: StudioActorState; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(actor.displayName.slice(0, 28));
  const [avatar, setAvatar] = useState(actor.avatar);
  const [error, setError] = useState('');
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);

  function save(reset = false) {
    try {
      saveIdentity(actor.agentId, reset ? null : { displayName: name.trim(), avatar });
      close();
    } catch {
      setError('Could not save this character. Check browser storage permissions.');
    }
  }

  return (
    <dialog ref={dialog} onCancel={close} aria-labelledby="crew-editor-title"
      className="m-auto max-h-[92dvh] w-[min(94vw,540px)] overflow-auto rounded-xl border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-5 text-[var(--bh-text-primary)] shadow-2xl backdrop:bg-black/70">
      <form onSubmit={e => { e.preventDefault(); save(); }}>
        <h2 id="crew-editor-title" className="text-lg font-semibold">Edit character</h2>
        <p className="mt-1 truncate font-mono text-xs text-[var(--bh-text-muted)]">{actor.agentId}</p>
        <div className="my-4 grid gap-4 sm:grid-cols-[150px_1fr]">
          <div className="flex flex-col items-center justify-center rounded-lg bg-[radial-gradient(ellipse_at_center,#344856,#11151d)] py-2">
            <CrewPortrait avatar={avatar} large />
            <button type="button" className={button} onClick={() => setAvatar(randomizeAvatarConfig(Math.random, actor.departmentId))}>
              <Shuffle size={13} className="mr-2 inline" />Randomize
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs text-[var(--bh-text-secondary)]">
            <label className="col-span-2">Display name
              <input required value={name} maxLength={28} className={control} onChange={e => setName(e.target.value)} />
            </label>
            {fields.map(([key, label]) => (
              <label key={key} className={key === 'quirk' ? 'col-span-2' : ''}>{label}
                <select value={avatar[key]} className={control + ' capitalize'} onChange={e => {
                  const value = wardrobe[key].find(item => item === e.target.value);
                  if (value) setAvatar(prev => ({ ...prev, [key]: value }));
                }}>
                  {wardrobe[key].map(item => <option key={item} value={item}>{item.replaceAll('_', ' ')}</option>)}
                </select>
              </label>
            ))}
          </div>
        </div>
        <p className="text-xs text-[var(--bh-text-secondary)]">Saved in this browser across projects for this agent ID. The live session controls role and assignments.</p>
        {error && <p role="alert" className="mt-2 text-sm text-red-300">{error}</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className={button + ' mr-auto'} onClick={() => save(true)}>Restore defaults</button>
          <button type="button" className={button} onClick={close}>Cancel</button>
          <button disabled={!name.trim()} className="rounded-md bg-teal-300 px-3 py-2 text-xs font-semibold text-slate-950 disabled:opacity-40">Save character</button>
        </div>
      </form>
    </dialog>
  );
}
