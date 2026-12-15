import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { ChevronRight } from 'lucide-react';
import type { UserProfile } from '../../api/accounts';
import { integrationManagerPermissions, type CommunityDetails } from '../../api/communities';
import { useI18n } from '../../i18n/LocaleContext';
import { initials } from '../../layout/workspaceNames';
import { SettingsFrame } from '../settings/SettingsFrame';
import { EmojiManager } from '../messages/Completeness';
import { AccessPanel } from './AccessPanel';
import { ConfigurationExport, RightsPanel } from './AdministrationPanel';
import { CommunityMembers } from './CommunitiesPage';
import { AuditPanel } from './AuditPanel';
import { BotIntegrations } from './BotIntegrations';
import { InvitePeople } from './InvitePeople';
import './communitySettings.css';

const titles = {
  settings: 'Overview', emoji: 'Custom emoji', invites: 'Invitations',
  roles: 'Roles', channels: 'Channels and categories', rights: 'My permissions',
  members: 'Members', audit: 'Moderation audit', integrations: 'Integrations', template: 'Community template',
};
type Section = keyof typeof titles;
type Props = { community: CommunityDetails; user: UserProfile; interrupted: boolean };

function sections(community: CommunityDetails) {
  const permissions = Number(community.permissions);
  const manage = (permissions & 96) === 96;
  const groups: { label: string; items: Section[] }[] = [
    { label: 'Community', items: ['settings', 'emoji'] },
    { label: 'Access', items: manage ? ['roles', 'channels', 'rights'] : ['rights'] },
  ];
  if (permissions & 128) groups[0]!.items.push('invites');
  if (permissions & (64 | 512 | 1024)) {
    groups.push({ label: 'Moderation', items: permissions & 64 ? ['members', 'audit'] : ['members'] });
  }
  if ((permissions & integrationManagerPermissions) === integrationManagerPermissions) {
    groups.push({ label: 'Applications', items: ['integrations'] });
  }
  if (community.role === 'Owner') groups.push({ label: 'Owner', items: ['template'] });
  return groups;
}

export function CommunitySettings({ community, user, interrupted }: Props) {
  const { t } = useI18n();
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const target = params.has('changePlan') ? 'integrations' : location.hash.replace(/^#community-/, '');
  const requested = Object.hasOwn(titles, target) ? target as Section : null;
  const [selected, setSelected] = useState(requested);
  const [previous, setPrevious] = useState(requested);
  const [list, setList] = useState(requested === 'settings');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const roleBack = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const discard = useRef<HTMLDialogElement>(null);
  const groups = sections(community);
  const available = groups.flatMap(group => group.items);
  const canEdit = available.includes('roles');
  const section = selected && available.includes(selected) ? selected : 'settings';
  const editing = section === 'roles' || section === 'channels';
  const unsaved = canEdit && dirty;
  const open = !!requested || unsaved || busy;
  if (requested !== previous) {
    setPrevious(requested);
    if (!unsaved && !busy) {
      setSelected(requested);
      setList(requested === 'settings');
    }
  }
  if (!canEdit && (dirty || busy)) {
    setDirty(false);
    setBusy(false);
  }
  useEffect(() => {
    if (!requested && (unsaved || busy)) {
      navigate({ ...location, hash: '#community-settings' }, { state: { communityOverlay: true } });
      if (!busy) discard.current?.showModal();
    }
  }, [requested, unsaved, busy, location, navigate]);
  useEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    const trigger = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (trigger instanceof HTMLElement && trigger.isConnected && trigger !== document.body) trigger.focus();
      else document.querySelector<HTMLElement>('.community-menu-trigger')?.focus();
    };
  }, [open]);
  function back() {
    if (section === 'roles' && roleBack.current) roleBack.current.click();
    else setList(true);
  }
  function close() {
    if (busy) return;
    if (unsaved) { discard.current?.showModal(); return; }
    exit();
  }
  function exit() {
    setDirty(false);
    discard.current?.close();
    if (location.state?.communityOverlay) navigate(-1);
    else {
      params.delete('changePlan');
      navigate({ pathname: location.pathname, search: params.toString(), hash: '' }, { replace: true });
    }
  }
  function choose(next: Section) {
    setSelected(next);
    setList(false);
  }
  if (!open) return null;
  return <dialog ref={dialog} className="settings-window community-settings" aria-label={t('Community settings')}
    data-view={list ? 'list' : 'page'} onCancel={event => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      if (section === 'roles' && !list && roleBack.current) roleBack.current.click();
      else close();
    }}>
    <SettingsFrame busy={busy} title={t(titles[section])} back={back} close={close} navigation={<>
      <div className="community-identity"><span className="workspace-avatar">{initials(community.name)}</span><strong>{community.name}</strong></div>
      {groups.map(group => <div key={group.label} className="settings-nav-group"><h2>{t(group.label)}</h2>
        {group.items.map(item => <button key={item} type="button" className="settings-nav-item"
          aria-current={section === item ? 'page' : undefined} onClick={() => choose(item)}>{t(titles[item])}</button>)}
      </div>)}
    </>}>
      {section !== selected && <p role="alert">{t('This section is unavailable.')}</p>}
      {interrupted && <p role="alert">{t('Connection interrupted. Saved data may be out of date.')}</p>}
      {unsaved && !editing && <button className="settings-notice" onClick={() => choose('roles')}>{t('Unsaved access changes')}</button>}
      {section === 'settings' && <>
        <div className="settings-account"><span className="workspace-avatar">{initials(community.name)}</span>
          <div><strong>{community.name}</strong><p>{community.memberCount} {community.memberCount === 1 ? t('member') : t('members')} · {t(community.role)}</p></div>
        </div>
        <div className="community-shortcuts">{available.filter(item => ['roles','channels','invites','members','rights'].includes(item)).map(item =>
          <button key={item} onClick={() => choose(item)}>{t(titles[item])}<ChevronRight size={18} /></button>)}</div>
      </>}
      <fieldset className="community-content" disabled={interrupted}>
        {section === 'emoji' && <EmojiManager community={community.id} user={user.id} canManage={!!(Number(community.permissions) & 64)} />}
        {section === 'invites' && <InvitePeople inline community={community.id} user={user.id} />}
        {section === 'rights' && <RightsPanel community={community} user={user.id} />}
        {section === 'members' && <CommunityMembers community={community} user={user} />}
        {section === 'audit' && <AuditPanel community={community.id} user={user.id} />}
        {section === 'integrations' && <BotIntegrations community={community} user={user.id} />}
        {section === 'template' && <ConfigurationExport community={community.id} />}
        {canEdit && (editing || dirty || busy) && <div hidden={!editing}>
          <AccessPanel roleBack={roleBack} community={community.id} user={user.id} channels={section === 'channels'} onDirty={setDirty} onBusy={setBusy} />
        </div>}
      </fieldset>
    </SettingsFrame>
    <dialog ref={discard} className="management-dialog" aria-labelledby="discard-access">
      <h2 id="discard-access">{t('Discard unsaved access changes?')}</h2>
      <p>{t('Closing the editor discards your unsaved permission changes.')}</p>
      <div className="settings-actions"><button className="secondary-button" onClick={() => discard.current?.close()}>{t('Cancel')}</button>
        <button className="secondary-button danger-button" onClick={exit}>{t('Discard and close')}</button></div>
    </dialog>
  </dialog>;
}
