import { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { Plus } from 'lucide-react';
import { communityKeys, getAccess, saveAccess } from '../../api/communities';
import type { AccessPolicy } from '../../api/communities';
import { voiceHref } from '../../api/voice';
import { useI18n } from '../../i18n/LocaleContext';

/** Without `open`, renders a "+" button for a fixed kind; with `open`, a menu controls the dialog and the kind can be chosen. */
export function CreateChannel({ community, user, kind: fixed, open: requested, onClose }: { community: string; user: string; kind?: 'Text' | 'Voice'; open?: boolean; onClose?: () => void }) {
  const { t } = useI18n(); const id = useId(); const navigate = useNavigate(); const cache = useQueryClient();
  const [chosen, setChosen] = useState<'Text' | 'Voice'>('Text'); const kind = fixed ?? chosen;
  const label = t(kind === 'Voice' ? 'Create voice channel' : 'Create text channel');
  const dialog = useRef<HTMLDialogElement>(null), trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false), [name, setName] = useState('');
  const request = useRef<{ body: string; request: string; channel: string } | null>(null);
  const policy = useQuery({ queryKey: [...communityKeys(user, community), 'creation-policy'], queryFn: ({ signal }) => getAccess(community, signal), enabled: open, staleTime: 0 });
  const create = useMutation({ mutationFn: async (initial: AccessPolicy) => {
    const body = JSON.stringify({ initial, name: name.trim() });
    if (request.current?.body !== body) request.current = { body, request: crypto.randomUUID(), channel: crypto.randomUUID() };
    const command = request.current;
    const channel = { id: command.channel, name: name.trim(), categoryId: null };
    const updated = kind === 'Voice'
      ? { ...initial, voiceChannels: [...initial.voiceChannels ?? [], channel] }
      : { ...initial, channels: [...initial.channels, { ...channel, kind: 'Text' }] };
    await saveAccess(community, command.request, updated);
    return command.channel;
  }, onSuccess: async channel => {
    await cache.invalidateQueries({ queryKey: communityKeys(user, community) });
    dialog.current?.close();
    navigate(kind === 'Voice' ? voiceHref(community, channel) : `/communities/${community}/channels/${channel}`);
  } });
  useEffect(() => { if (requested && !dialog.current?.open) { create.reset(); setName(''); setOpen(true); dialog.current?.showModal(); } }, [requested]); // eslint-disable-line react-hooks/exhaustive-deps
  return <>{requested === undefined && <button ref={trigger} className="icon-button channel-add-button" aria-label={label} title={label} aria-haspopup="dialog" onClick={() => { create.reset(); setName(''); setOpen(true); dialog.current?.showModal(); }}><Plus size={16} aria-hidden="true" /></button>}
    <dialog ref={dialog} className="management-dialog channel-create-dialog" aria-labelledby={`${id}-title`} onCancel={event => { if (create.isPending) event.preventDefault(); }} onClose={() => { setOpen(false); trigger.current?.focus(); onClose?.(); }}>
      <h2 id={`${id}-title`}>{fixed ? label : t('Create channel')}</h2>{!fixed && <fieldset className="channel-kind" disabled={create.isPending}><legend>{t('Channel type')}</legend>
        {(['Text', 'Voice'] as const).map(option => <label key={option}><input type="radio" name={`${id}-kind`} checked={chosen === option} onChange={() => setChosen(option)} />{t(option === 'Voice' ? 'Voice channel' : 'Text channel')}</label>)}</fieldset>}<p className="field-hint">{t('Members inherit community permissions. Change detailed access rules in community settings.')}</p>
      {policy.isPending && <p role="status">{t('Loading…')}</p>}
      {policy.error && <p role="alert">{t(policy.error.message)}</p>}
      <form onSubmit={event => { event.preventDefault(); if (policy.data && !policy.isFetching && !create.isPending) create.mutate(policy.data); }}>
        <label htmlFor={`${id}-name`}>{t('Channel name')}</label><input id={`${id}-name`} value={name} onChange={event => setName(event.target.value)} minLength={1} maxLength={80} required disabled={create.isPending} />
        {create.error && <p role="alert">{t(create.error.message)}</p>}
        <div className="settings-actions"><button className="primary-button" disabled={!policy.data || policy.isError || policy.isFetching || create.isPending || !name.trim()}>{create.isPending ? t('Creating…') : label}</button><button type="button" className="secondary-button" disabled={create.isPending} onClick={() => dialog.current?.close()}>{t('Cancel')}</button></div>
      </form>{(create.isError || policy.isError) && <button className="secondary-button" disabled={policy.isFetching} onClick={() => { create.reset(); void policy.refetch(); }}>{t('Reload access')}</button>}
    </dialog></>;
}
