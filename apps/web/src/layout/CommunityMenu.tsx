import { useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, ChevronDown, LogOut, PlusCircle, Settings, ShieldCheck, UserPlus, X } from 'lucide-react';
import type { CommunityDetails } from '../api/communities';
import { communityKeys, communityListKey, leaveCommunity } from '../api/communities';
import { InvitePeople } from '../features/communities/InvitePeople';
import { CreateChannel } from '../features/communities/CreateChannel';
import { useI18n } from '../i18n/LocaleContext';

const invitePermission = 128;
const managePermissions = 96;

/** The community name opens Discord-style community actions, keeping them out of the channel list. */
export function CommunityMenu({ community, user }: { community: CommunityDetails; user: string }) {
  const { t } = useI18n(); const id = useId(); const navigate = useNavigate(); const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<'invite' | 'channel' | null>(null);
  const root = useRef<HTMLDivElement>(null); const trigger = useRef<HTMLButtonElement>(null); const confirm = useRef<HTMLDialogElement>(null);
  const permissions = Number(community.permissions);
  const owner = community.role === 'Owner';
  const key = communityKeys(user, community.id);
  const leave = useMutation({ mutationFn: () => leaveCommunity(community.id), onSuccess: async () => {
    confirm.current?.close();
    await cache.cancelQueries({ queryKey: key }); cache.removeQueries({ queryKey: key });
    await cache.invalidateQueries({ queryKey: communityListKey(user) }); navigate('/communities');
  } });
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  const close = () => setOpen(false);
  const choose = (next: 'invite' | 'channel') => { setOpen(false); setDialog(next); };
  return <div ref={root} className="community-menu" onKeyDown={event => {
    if (event.key === 'Escape' && open) { event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
  }}>
    <button ref={trigger} type="button" className="community-menu-trigger" aria-expanded={open} aria-controls={id} title={t('Community menu')} onClick={() => setOpen(!open)}>
      <strong>{community.name}</strong>{open ? <X size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}</button>
    {open && <div id={id} className="community-menu-panel" role="group" aria-label={t('Community menu')}>
      {(permissions & invitePermission) !== 0 && <button type="button" className="accent" onClick={() => choose('invite')}><UserPlus size={16} aria-hidden="true" />{t('Invite people')}</button>}
      <Link to="#community-settings" state={{ communityOverlay: true }} onClick={close}><Settings size={16} aria-hidden="true" />{t('Community settings')}</Link>
      {(permissions & managePermissions) === managePermissions && <button type="button" onClick={() => choose('channel')}><PlusCircle size={16} aria-hidden="true" />{t('Create channel')}</button>}
      <Link to={`/communities/${community.id}/gatherings`} onClick={close}><CalendarPlus size={16} aria-hidden="true" />{t('Plan a gathering')}</Link>
      <Link to="#community-rights" state={{ communityOverlay: true }} onClick={close}><ShieldCheck size={16} aria-hidden="true" />{t('My permissions')}</Link>
      {!owner && <><hr /><button type="button" className="danger" onClick={() => { setOpen(false); leave.reset(); confirm.current?.showModal(); }}><LogOut size={16} aria-hidden="true" />{t('Leave community')}</button></>}
    </div>}
    {dialog === 'invite' && (permissions & invitePermission) !== 0 && <InvitePeople key={community.id} community={community.id} user={user} open onClose={() => { setDialog(null); trigger.current?.focus(); }} />}
    {(permissions & managePermissions) === managePermissions && <CreateChannel key={`${community.id}:create`} community={community.id} user={user} open={dialog === 'channel'} onClose={() => { setDialog(null); trigger.current?.focus(); }} />}
    {!owner && <dialog ref={confirm} className="management-dialog" aria-labelledby={`${id}-leave`} onClose={() => trigger.current?.focus()}>
      <h2 id={`${id}-leave`}>{t('Leave {value}?', { value: community.name })}</h2>
      <p>{t('You will lose access to its channels until someone invites you again.')}</p>
      {leave.isError && <p role="alert">{t(leave.error.message)}</p>}
      <div className="settings-actions"><button type="button" className="secondary-button" onClick={() => confirm.current?.close()}>{t('Cancel')}</button>
        <button type="button" className="secondary-button danger-button" disabled={leave.isPending} onClick={() => leave.mutate()}>{t('Leave community')}</button></div>
    </dialog>}
  </div>;
}
