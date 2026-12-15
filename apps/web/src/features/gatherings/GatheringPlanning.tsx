import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { callApi, mutateApi, readJson } from '../../api/http';
import type { Gathering } from '../../api/gatherings';
import { gatheringKeys } from '../../api/gatherings';
import { useI18n } from '../../i18n/LocaleContext';

type Games = { games: string[] };

export function InvitationPreferences({ user, community }: { user: string; community: string }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const key = [...gatheringKeys(user, community), 'invitation-games'];
  const path = '/api/v1/communities/' + community + '/gatherings/invitation-games';
  const query = useQuery({ queryKey: key, enabled: open, queryFn: ({ signal }) => callApi(path, { signal }).then(readJson<Games>) });
  const save = useMutation({
    mutationFn: (games: string[]) => mutateApi<Games>(path, 'PUT', { games }),
    onSuccess: data => { client.setQueryData(key, data); setText(null); },
  });
  return <details className="gathering-surface" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('Games I want invitations for')}</summary>
    {open && (query.isError ? <><p role="alert">{t(query.error.message)}</p>
      <button className="secondary-button" onClick={() => void query.refetch()}>{t('Try again')}</button></> :
      !query.data ? <p role="status">{t('Loading…')}</p> : <form className="gathering-form" onSubmit={event => {
        event.preventDefault();
        if (text !== null && !save.isPending) save.mutate(text.split('\n').map(s => s.trim()).filter(Boolean));
      }}>
        <p className="field-hint">{t('Members of this community can see you as a match for these games. Clear the list to opt out.')}</p>
        <label>{t('One game per line, up to 20')}<textarea rows={3} value={text ?? query.data.games.join('\n')} disabled={save.isPending}
          onChange={event => { setText(event.target.value); save.reset(); }} /></label>
        <button className="secondary-button" disabled={text === null || save.isPending}>{t('Save invitation preferences')}</button>
        {save.error && <p role="alert">{t(save.error.message)}</p>}
        {save.isSuccess && <p role="status">{t('Invitation preferences saved.')}</p>}
      </form>)}
  </details>;
}

type Positions = NonNullable<Gathering['positions']>;
export function TeamLineup({ gathering: g, busy, save }: {
  gathering: Gathering; busy: boolean; save: (positions: Positions, version: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<{ positions: Positions; version: string } | null>(null);
  const positions = g.positions ?? [];
  const players = [{ userId: g.organizerId, name: g.organizerName }, ...g.invites.filter(i => i.currentMember && i.place === 'Confirmed')];
  const editable = g.canManage && g.status === 'Scheduled';
  const stale = draft && draft.version !== g.version;
  if (!editable && !positions.length) return null;
  return <section className="gathering-team">
    <h3>{t('Team positions')}</h3>
    {positions.length > 0 && <ul>{positions.map((p, index) => <li key={index}><strong>{p.name}</strong> · {players.find(a => a.userId === p.userId)?.name ?? t('Open position')}</li>)}</ul>}
    {editable && (!draft ? <button className="secondary-button" disabled={busy}
      onClick={() => setDraft({ positions, version: g.version })}>{t('Edit team positions')}</button> :
      <form className="gathering-form" onSubmit={event => {
        event.preventDefault();
        if (!stale && !busy) void save(draft.positions, draft.version).then(() => setDraft(null)).catch(() => { /* Parent displays errors. */ });
      }}>
        <p className="field-hint">{t('Choose confirmed players or leave positions open. Moving a player to reserve frees their position.')}</p>
        {draft.positions.map((p, index) => {
          const update = (patch: Partial<Positions[number]>) => setDraft({ ...draft, positions: draft.positions.map((item, i) => i === index ? { ...item, ...patch } : item) });
          return <div key={index} className="gathering-team-row">
            <label>{t('Position {value}', { value: index + 1 })}<input required maxLength={40} value={p.name} disabled={busy} onChange={e => update({ name: e.target.value })} /></label>
            <label>{t('Player {value}', { value: index + 1 })}<select value={p.userId ?? ''} disabled={busy} onChange={e => update({ userId: e.target.value || null })}>
              <option value="">{t('Open position')}</option>
              {players.map(a => <option value={a.userId} key={a.userId} disabled={draft.positions.some((item, i) => i !== index && a.userId === item.userId)}>{a.name}</option>)}
            </select></label>
            <button type="button" className="secondary-button" disabled={busy} onClick={() => setDraft({ ...draft, positions: draft.positions.filter((_, i) => i !== index) })}>{t('Remove')}</button>
          </div>;
        })}
        {stale && <p role="alert">{t('The gathering changed. Reopen the lineup to review it.')}</p>}
        <div className="gathering-actions">
          <button type="button" className="secondary-button" disabled={busy || draft.positions.length >= Number(g.capacity ?? 51)}
            onClick={() => setDraft({ ...draft, positions: [...draft.positions, { name: '', userId: null }] })}>{t('Add position')}</button>
          <button className="primary-button" disabled={busy || !!stale}>{t('Save lineup')}</button>
          <button type="button" className="secondary-button" disabled={busy} onClick={() => setDraft(null)}>{t('Cancel')}</button>
        </div>
      </form>)}
  </section>;
}
