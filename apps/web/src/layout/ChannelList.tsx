import { useState, useSyncExternalStore } from 'react';
import { NavLink } from 'react-router';
import { ChevronDown, ChevronRight, Hash, HeadphoneOff, MessageSquare, MicOff, Volume2 } from 'lucide-react';
import type { CommunityDetails } from '../api/communities';
import { voiceHref } from '../api/voice';
import { forumHref } from '../api/forums';
import { CreateChannel } from '../features/communities/CreateChannel';
import { UnreadBadge } from '../features/messages/Completeness';
import { useVoiceClient } from '../features/voice/VoiceContext';
import { enterVoiceChannel } from '../features/voice/enterVoiceChannel';
import { orderedVoiceMembers } from '../features/voice/participantOrder';
import { useI18n } from '../i18n/LocaleContext';
import { initials } from './workspaceNames';

type Text = CommunityDetails['channels'][number];
type Voice = NonNullable<CommunityDetails['voiceChannels']>[number];
type Group = { key: string; name: string; text: Text[]; voice: Voice[]; create?: 'Text' | 'Voice' };

const collapsedKey = (community: string) => `dosvyazi-collapsed-categories:${community}`;
function savedCollapsed(community: string): string[] {
  try { const value: unknown = JSON.parse(localStorage.getItem(collapsedKey(community)) ?? '[]'); return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []; }
  catch { return []; }
}

/** Discord-style grouping: uncategorized text, uncategorized voice, then each named category. */
function groups(community: CommunityDetails): Group[] {
  const result: Group[] = [
    { key: ':text', name: 'Text channels', text: community.channels.filter(item => !item.categoryName), voice: [], create: 'Text' },
    { key: ':voice', name: 'Voice channels', text: [], voice: (community.voiceChannels ?? []).filter(item => !item.categoryName), create: 'Voice' },
  ];
  const named = new Map<string, Group>();
  for (const item of community.channels) if (item.categoryName) (named.get(item.categoryName) ?? named.set(item.categoryName, { key: item.categoryName, name: item.categoryName, text: [], voice: [] }).get(item.categoryName)!).text.push(item);
  for (const item of community.voiceChannels ?? []) if (item.categoryName) (named.get(item.categoryName) ?? named.set(item.categoryName, { key: item.categoryName, name: item.categoryName, text: [], voice: [] }).get(item.categoryName)!).voice.push(item);
  return [...result, ...[...named.values()].sort((a, b) => a.name.localeCompare(b.name))];
}

export function ChannelList({ community, user }: { community: CommunityDetails; user: string }) {
  const { t } = useI18n();
  const client = useVoiceClient();
  const voice = useSyncExternalStore(client.subscribe, client.snapshot);
  const [collapsed, setCollapsed] = useState(() => savedCollapsed(community.id));
  const manage = (Number(community.permissions) & 96) === 96;
  const toggle = (key: string) => {
    const next = collapsed.includes(key) ? collapsed.filter(item => item !== key) : [...collapsed, key];
    setCollapsed(next);
    try { localStorage.setItem(collapsedKey(community.id), JSON.stringify(next)); } catch { /* Collapsing still works for this page. */ }
  };
  const voiceName = (item: Voice) => item.id === community.id ? t(item.name) : item.name;
  const people = (item: Voice) => {
    const here = voice.community === community.id && voice.channel === item.id;
    // Live SFU state for your own room; active-lease names for every other room you can see.
    if (here && voice.status === 'Connected' && voice.participants.length > 0) return orderedVoiceMembers(voice.participants).map(member => {
      const own = member.identity === voice.identity;
      return { key: member.identity, name: member.displayName, speaking: voice.speakers.includes(member.identity), muted: own ? voice.muted : voice.microphones[member.identity] === 'muted', deafened: own && voice.deafened, live: voice.videos.some(video => video.identity === member.identity && video.source === 'screen') };
    });
    return (item.members ?? []).map(member => ({ key: member.userId, name: member.displayName, speaking: false, muted: false, deafened: false, live: false }));
  };
  return <nav className="workspace-links channel-nav" aria-label={t('Community channels')}>
    {groups(community).map(group => {
      const isCollapsed = collapsed.includes(group.key);
      const empty = group.text.length === 0 && group.voice.length === 0;
      if (empty && (!group.create || (group.create === 'Voice' && !manage))) return null;
      const createKind = group.create;
      return <section key={group.key} className="channel-group">
        <div className="channel-heading"><h2><button type="button" className="channel-category" aria-expanded={!isCollapsed} onClick={() => toggle(group.key)}>
          {isCollapsed ? <ChevronRight size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}{group.create ? t(group.name) : group.name}</button></h2>
          {manage && createKind && <CreateChannel key={`${community.id}:${createKind}`} community={community.id} user={user} kind={createKind} />}</div>
        {!isCollapsed && <>
          {group.text.map(item => <NavLink key={item.id} to={item.kind === 'Forum' ? forumHref(community.id, item.id) : `/communities/${community.id}/channels/${item.id}`}>
            {item.kind === 'Forum' ? <MessageSquare size={18} aria-hidden="true" /> : <Hash size={18} aria-hidden="true" />}<span>{item.name}</span>
            {item.kind !== 'Forum' && <UnreadBadge user={user} community={community.id} channel={item.id} />}</NavLink>)}
          {group.voice.map(item => {
            const list = people(item);
            const here = voice.community === community.id && voice.channel === item.id;
            return <div key={item.id} className="voice-channel-entry">
              <NavLink to={voiceHref(community.id, item.id)} end className={({ isActive }) => [isActive ? 'active' : '', here ? 'is-connected' : ''].join(' ').trim()} onClick={event => {
                if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0 || !item.canConnect) return;
                void enterVoiceChannel(client, community.id, item.id, `${community.name} · ${voiceName(item)}`);
              }}><Volume2 size={18} aria-hidden="true" /><span>{voiceName(item)}</span>
                {list.length === 0 && Number(item.participants) > 0 && <small aria-hidden="true" title={t('Active voice sessions: {value}', { value: item.participants })}>{item.participants}</small>}</NavLink>
              {list.length > 0 && <ul className="voice-channel-members" aria-label={t('In {value}', { value: voiceName(item) })}>
                {list.map(person => <li key={person.key} className={person.speaking ? 'is-speaking' : undefined}>
                  <span className="workspace-avatar" aria-hidden="true">{initials(person.name)}</span><span className="voice-member-name">{person.name}</span>{person.live && <span className="voice-live-badge">{t('LIVE')}</span>}
                  {person.speaking && <span className="sr-only">{t('Speaking')}</span>}
                  {person.deafened ? <HeadphoneOff size={14} aria-label={t('Deafened')} /> : person.muted ? <MicOff size={14} aria-label={t('Microphone muted')} /> : null}</li>)}
              </ul>}
            </div>;
          })}
          {empty && <p className="field-hint channel-empty">{t(group.create === 'Voice' ? 'No voice channels yet.' : 'No accessible text channels.')}</p>}
        </>}
      </section>;
    })}
  </nav>;
}
