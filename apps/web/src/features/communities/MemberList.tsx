import { Avatar } from '../accounts/ProfileImages';
import { useGamingMode } from '../games/gamingMode';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Volume2 } from 'lucide-react';
import type { CommunityDetails } from '../../api/communities';
import type { UserProfile } from '../../api/accounts';
import { members, navigationKeys } from '../../api/navigation';
import { useI18n } from '../../i18n/LocaleContext';
import { initials } from '../../layout/workspaceNames';
import { useGameActivity } from '../games/useGameActivity';

/** Right-hand list of everyone who can see this channel, grouped like Discord's member list. */
export function MemberList({ community, channel, user }: { community: CommunityDetails; channel: string; user: UserProfile }) {
  const { t } = useI18n();
  const { background } = useGamingMode();
  const query = useQuery({ queryKey: [...navigationKeys(user.id), 'member-list', channel], queryFn: ({ signal }) => members({ kind: 'channel', container: channel, user: user.id }, '', signal), refetchInterval: background ? false : 60_000 });
  const inVoice = new Set(community.voiceChannels?.flatMap(room => room.members?.map(member => member.userId) ?? []));
  const everyone = query.data ? [...query.data, { id: user.id, name: user.displayName }].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)) : [];
  const activity = useGameActivity(user.id, everyone.map(person => person.id));
  const games = new Map((activity.isError ? [] : activity.data ?? []).map(item => [item.userId, item.game.title]));
  const groups = [
    { name: t('Owner'), people: everyone.filter(person => person.id === community.ownerId) },
    { name: t('Members'), people: everyone.filter(person => person.id !== community.ownerId) },
  ].filter(group => group.people.length > 0);
  return <aside className="member-list" aria-label={t('Member list')}>
    {query.isPending && <p role="status" className="field-hint">{t('Loading members…')}</p>}
    {query.isError && <p role="alert" className="field-hint">{t('Could not load members.')} <button type="button" className="link-button" onClick={() => void query.refetch()}>{t('Try again')}</button></p>}
    {groups.map(group => <section key={group.name}><h2>{group.name} — {group.people.length}</h2><ul>
      {group.people.map(person => <li key={person.id}><Link to={person.id === user.id ? '/account' : `/profiles/${person.id}`}>
        <span className="workspace-avatar" aria-hidden="true"><Avatar id={person.id}>{initials(person.name)}</Avatar></span><span className="member-name">{person.name}{person.id === user.id ? t(' · You') : ''}
          {games.has(person.id) && <small className="member-game" title={t('Playing {game}', { game: games.get(person.id)! })}>{t('Playing {game}', { game: games.get(person.id)! })}</small>}</span>
        {inVoice.has(person.id) && <Volume2 size={16} aria-label={t('In voice')} />}</Link></li>)}
    </ul></section>)}
    {query.data && query.data.length >= 100 && <p className="field-hint">{t('Showing the first 100 members.')}</p>}
  </aside>;
}
