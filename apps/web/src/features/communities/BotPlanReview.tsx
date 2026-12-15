import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useI18n } from '../../i18n/LocaleContext';
import { callApi, mutateApi, readJson } from '../../api/http';
import { communityKeys } from '../../api/communities';
import type { components } from '../../api/schema';

type Plan = components['schemas']['StructurePlanDto'];

const operations: Record<string, string> = {
  createRole: 'Create role', setRule: 'Change role rule', createCategory: 'Create category', renameCategory: 'Rename category', createChannel: 'Create channel',
  renameChannel: 'Rename channel', moveChannel: 'Move channel',
};

export function BotPlanReview({ community, user, requested }: { community: string; user: string; requested: string | null }) {
  const { t } = useI18n();
  const cache = useQueryClient();
  const key = [...communityKeys(user, community), 'integration-plans'];
  const path = `/api/v1/communities/${community}/integrations/change-plans`;
  const plans = useQuery({ queryKey: key, queryFn: ({ signal }) => callApi(path, { signal }).then(readJson<Plan[]>), refetchInterval: 5000 });
  const review = useMutation({
    mutationFn: ({ id, approve }: { id: string; approve: boolean }) => mutateApi<Plan>(`${path}/${id}/review`, 'PUT', { approve }),
    onSuccess: async () => { await cache.invalidateQueries({ queryKey: key }); },
  });
  const ordered = plans.data?.slice().sort((left, right) => Number(right.id === requested) - Number(left.id === requested));
  return <section aria-label={t('Bot change plans')}>
    <h3>{t('Bot change plans')}</h3>
    {plans.isPending && <p role="status">{t('Loading change plans…')}</p>}
    {(plans.error || review.error) && <p role="alert">{t((plans.error ?? review.error)!.message)}</p>}
    {requested && ordered && !ordered.some(plan => plan.id === requested) && <p>{t('Change plan or resource is unavailable.')}</p>}
    {ordered?.length === 0 && <p>{t('No recent change plans.')}</p>}
    {ordered?.map(plan => <details key={plan.id} open={plan.id === requested || undefined}>
      <summary>{t(plan.status)} · {plan.changes[0]?.name} · {plan.changes.length}</summary>
      {plan.changes.some(c => c.rule) && <p className="field-hint">{t('Denials override allowances. Other roles may still have access. Verify permissions after applying.')}</p>}
      <ol>{plan.changes.map((change, index) => <li key={`${change.resourceId}-${index}`}>
        <strong>{t(operations[change.op] ?? change.op)} · {change.name}</strong> <span>({t(change.kind)})</span>
        {change.rule && <p>{change.rule.role} · {t(change.rule.permission)} · {t(change.rule.before)} → {t(change.rule.after)}</p>}
        {change.previousName && change.previousName !== change.name && <p>{t('Previous name')} · {change.previousName}</p>}
        {(change.op === 'moveChannel' || change.op === 'createChannel') &&
          <p>{change.op === 'moveChannel' && <>{change.previousCategory ?? t('Community root')} → </>}{change.category ?? t('Community root')}</p>}
        {!plan.changes.some(c => c.rule?.permission === 'view') && (change.op === 'moveChannel' || change.op === 'createChannel') &&
          <p>{t('Members gaining access: {value}', { value: change.gainVisibility ?? 0 })} · {t('Members losing access: {value}', { value: change.loseVisibility ?? 0 })}</p>}
      </li>)}</ol>
      {plan.status === 'pending' && <>
        <button className="primary-button" disabled={review.isPending} onClick={() => review.mutate({ id: plan.id, approve: true })}>{t('Approve plan')}</button>
        <button className="secondary-button" disabled={review.isPending} onClick={() => review.mutate({ id: plan.id, approve: false })}>{t('Reject plan')}</button>
      </>}
    </details>)}
  </section>;
}
