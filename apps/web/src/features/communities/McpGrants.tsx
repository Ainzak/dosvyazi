import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { communityKeys } from '../../api/communities';
import { callApi, mutateApi, readJson } from '../../api/http';
import { useI18n } from '../../i18n/LocaleContext';
import type { components } from '../../api/schema';

export function McpGrants({ community, user }: { community: string; user: string }) {
  const { t, locale } = useI18n();
  const cache = useQueryClient();
  const key = [...communityKeys(user, community), 'mcp-grants'];
  const path = `/api/v1/communities/${community}/integrations/mcp-grants`;
  const grants = useQuery({ queryKey: key, queryFn: ({ signal }) => callApi(path, { signal }).then(readJson<components['schemas']['McpGrantDto'][]>), retry: false });
  const revoke = useMutation({
    mutationFn: (id: string) => mutateApi<void>(`${path}/${id}`, 'DELETE'),
    onSuccess: async () => { await cache.invalidateQueries({ queryKey: key }); },
  });
  if (!grants.data?.length && !grants.error) return null;
  return <section aria-label={t('Connected AI clients')}>
    <h3>{t('Connected AI clients')}</h3>
    {(grants.error || revoke.error) && <p role="alert">{t((grants.error ?? revoke.error)!.message)}</p>}
    <ul>{grants.data?.map(grant => <li key={grant.id}><strong>{grant.clientName}</strong>
      <span> · {t('Key expires')} <time dateTime={grant.expiresAt}>{new Date(grant.expiresAt).toLocaleString(locale)}</time></span>
      <button type="button" className="secondary-button" disabled={revoke.isPending} onClick={() => revoke.mutate(grant.id)}>{t('Disconnect AI client')}</button>
    </li>)}</ul>
  </section>;
}
