import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { guestHref, roomControls, type VoiceState } from '../../api/voice';
import { useI18n } from '../../i18n/LocaleContext';

type Room = { community: string; channel: string; refresh: () => void };
export type Destination = { id: string; name: string; canConnect: boolean };

export function MoveParticipant({ community, channel, refresh, identity, name, destinations }: Room & {
  identity: string; name: string; destinations: Destination[];
}) {
  const { t } = useI18n();
  const [target, setTarget] = useState('');
  const move = useMutation({
    mutationFn: () => roomControls(community, channel).move(identity.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'), target),
    onSuccess: refresh,
  });
  const choices = destinations.filter(d => d.id !== channel && d.canConnect);
  if (!choices.length) return null;
  return <div className="room-actions">
    <select value={target} aria-label={t('Move {value} to', { value: name })} onChange={e => setTarget(e.target.value)}>
      <option value="">{t('Move to…')}</option>
      {choices.map(d => <option key={d.id} value={d.id}>{d.id === community ? t(d.name) : d.name}</option>)}
    </select>
    {target && <button className="secondary-button" disabled={move.isPending} onClick={() => move.mutate()}>{t('Move muted')}</button>}
    {move.isError && <span role="alert">{t(move.error.message)}</span>}
  </div>;
}

export function RoomControls({ community, channel, user, state, refresh }: Room & { user: string; state: VoiceState }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const api = roomControls(community, channel);
  const guests = useQuery({ queryKey: ['voice-guests', user, community, channel], queryFn: api.guests,
    enabled: open && state.canInviteGuests, refetchInterval: 10000, gcTime: 0 });
  const capacity = useMutation({ mutationFn: api.capacity, onSuccess: refresh });
  const invite = useMutation({ mutationFn: api.invite, onSuccess: () => { void guests.refetch(); } });
  const revoke = useMutation({ mutationFn: api.revoke, onSuccess: () => { invite.reset(); void guests.refetch(); refresh(); } });
  const [copied, setCopied] = useState(false);
  const link = invite.data && location.origin + guestHref(community, channel) + '#' + invite.data.code;
  const error = capacity.error ?? invite.error ?? revoke.error ?? guests.error;
  return <details className="room-settings" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{t('Voice channel settings')}</summary>
    <div className="room-actions">
      <label>{t('Seat limit')} <select value={capacity.isPending ? capacity.variables : state.capacity}
        onChange={e => capacity.mutate(Number(e.target.value))} disabled={capacity.isPending}>
        {Array.from({ length: 16 }, (_, i) => <option key={i} disabled={i + 1 < Number(state.occupied)}>{i + 1}</option>)}
      </select></label>
    </div>
    {state.canInviteGuests && <>
      <p>{t('One account per link. Access ends one hour after creation. Guests can listen and speak without joining the community.')}</p>
      <div className="room-actions">
        <button className="secondary-button" disabled={invite.isPending} onClick={() => { setCopied(false); invite.mutate(); }}>{t('Create guest link')}</button>
        {link && <><input aria-label={t('Guest link')} readOnly value={link} onFocus={e => e.target.select()} />
          <button className="secondary-button" onClick={() => void navigator.clipboard.writeText(link).then(() => setCopied(true), () => setCopied(false))}>{t(copied ? 'Copied' : 'Copy link')}</button></>}
      </div>
      {guests.isLoading && <p role="status">{t('Loading…')}</p>}
      {guests.data?.map(pass => <div className="room-actions" key={pass.id}>
        <span>{pass.name ?? t('Unused link')} · {t('Until')} {new Date(pass.expiresAt).toLocaleTimeString()}</span>
        <button className="secondary-button" disabled={revoke.isPending} onClick={() => revoke.mutate(pass.id)}>{t('Revoke access')}</button>
      </div>)}
    </>}
    {error && <p role="alert">{t(error.message)}</p>}
  </details>;
}
