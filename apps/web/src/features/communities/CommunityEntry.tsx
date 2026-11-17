import { useQuery } from '@tanstack/react-query';
import { Navigate, useParams } from 'react-router';
import { communityKeys, getCommunity } from '../../api/communities';
import { useSession } from '../accounts/useSession';
import { useI18n } from '../../i18n/LocaleContext';
import { lastChannelKey } from '../../layout/workspaceNames';

function savedChannel(community: string) {
  try { return localStorage.getItem(lastChannelKey(community)); } catch { return null; }
}

/** Rail target: like Discord, opening a community lands in its last (or first) text channel. */
export function CommunityEntry() {
  const { t } = useI18n(); const { id = '' } = useParams(); const session = useSession(); const user = session.data;
  const community = useQuery({ queryKey: [...communityKeys(user?.id ?? '', id), 'details'], queryFn: ({ signal }) => getCommunity(id, signal), enabled: !!user && !!id });
  if (session.isPending || (user && community.isPending)) return <p role="status">{t('Loading community…')}</p>;
  const text = community.data?.channels.filter(item => item.kind !== 'Forum') ?? [];
  const last = savedChannel(id);
  const target = text.find(item => item.id === last) ?? text[0];
  return <Navigate replace to={target ? `/communities/${id}/channels/${target.id}` : `/communities/${id}`} />;
}
