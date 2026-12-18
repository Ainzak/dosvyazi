import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useI18n } from '../../i18n/LocaleContext';
import { callApi, mutateApi, readJson } from '../../api/http';
import { communityKeys } from '../../api/communities';
import type { components } from '../../api/schema';

type Plan = components['schemas']['StructurePlanDto'];

const operations: Record<string, string> = {
  createGathering: 'Create gathering', createRole: 'Create role', setRule: 'Change role rule', createCategory: 'Create category', renameCategory: 'Rename category', createChannel: 'Create channel',
  renameChannel: 'Rename channel', moveChannel: 'Move channel',
};

function GatheringDetails({ event }: { event: components['schemas']['ReviewedGathering'] }) {
  const { t } = useI18n();
  const p = event.proposal;
  return <div className="integration-stack">
    <p>{p.localStart.replace('T', ' ')} · {p.timeZoneId}{p.game && ' · ' + p.game}</p>
    {p.description && <p className="plan-description">{p.description}</p>}
    <strong>{t('Invitees: {value}', { value: event.invitees.length })}</strong>
    <ul className="safety-results">{event.invitees.map(member => <li key={member.id}>
      <strong>{member.name}</strong> <small>{member.id}</small>
    </li>)}</ul>
    <p>{p.voiceRoom ? t('Temporary room for confirmed participants') : t('No voice room')}</p>
    <p>{p.reminderMinutes ? t('Your reminder: {value} min before the start', { value: p.reminderMinutes }) : t('No organizer reminder')}</p>
    <p className="field-hint">{t('You will be the organizer. The bot can send invitations only after your approval and a separate apply request.')}</p>
  </div>;
}

export function BotPlanReview({ community, user, requested, bots }: { bots: components['schemas']['BotDto'][]; community: string; user: string; requested: string | null }) {
  const { t, locale } = useI18n();
  const cache = useQueryClient();
  const key = [...communityKeys(user, community), 'integration-plans'];
  const path = `/api/v1/communities/${community}/integrations/change-plans`;
  const plans = useQuery({ queryKey: key, queryFn: ({ signal }) => callApi(path, { signal }).then(readJson<Plan[]>), refetchInterval: 5000 });
  const review = useMutation({
    mutationFn: ({ plan, approve }: { plan: Plan; approve: boolean }) => mutateApi<Plan>(`${path}/${plan.id}/review`, 'PUT', {
      approve, invitees: plan.changes[0]?.gathering?.invitees.map(person => person.id), rollbackOf: plan.changes[0]?.rollbackOf,
    }),
    onSuccess: async () => { await cache.invalidateQueries({ queryKey: key }); },
  });
  const ordered = plans.data?.slice().sort((left, right) => Number(right.id === requested) - Number(left.id === requested));
  return <section aria-label={t('Bot change plans')}>
    <h3>{t('Bot change plans')}</h3>
    {plans.isPending && <p role="status">{t('Loading change plans…')}</p>}
    {(plans.error || review.error) && <p role="alert">{t((plans.error ?? review.error)!.message)}</p>}
    {requested && ordered && !ordered.some(plan => plan.id === requested) && <p>{t('Change plan or resource is unavailable.')}</p>}
    {ordered?.length === 0 && <p>{t('No recent change plans.')}</p>}
    {ordered?.map(plan => <details className="integration-card reviewed-plan" key={plan.id} open={plan.id === requested || undefined}>
      <summary>{t(plan.status)} · {plan.changes[0]?.name} · {plan.changes.length}</summary>
      <p className="field-hint">{bots.find(b => b.id === plan.botId)?.name ?? t('Bot')} · {plan.id} · {t('Expires')} {new Date(plan.expiresAt).toLocaleTimeString(locale)}</p>
      {plan.changes[0]?.rollbackOf && <p><strong>{t('Rollback of plan')}</strong> · {plan.changes[0].rollbackOf}</p>}
      {plan.status === 'applied' && plan.changes.every(c => ['renameCategory', 'renameChannel', 'moveChannel', 'setRule'].includes(c.op)) &&
        <p>{t('Ask the same integration to prepare a rollback with this plan ID. Review the reverse changes before approval.')}</p>}
      {plan.changes.some(c => c.rule) && <p className="field-hint">{t('Denials override allowances. Other roles may still have access. Verify permissions after applying.')}</p>}
      <ol>{plan.changes.map((change, index) => <li key={`${change.resourceId}-${index}`}>
        <strong>{t(operations[change.op] ?? change.op)} · {change.name}</strong> <span>({t(change.kind)})</span>
        {change.gathering && <GatheringDetails event={change.gathering} />}
        {change.rule && <p>{change.rule.role} · {t(change.rule.permission)} · {t(change.rule.before)} → {t(change.rule.after)}</p>}
        {change.previousName && change.previousName !== change.name && <p>{t('Previous name')} · {change.previousName}</p>}
        {(change.op === 'moveChannel' || change.op === 'createChannel') &&
          <p>{change.op === 'moveChannel' && <>{change.previousCategory ?? t('Community root')} → </>}{change.category ?? t('Community root')}</p>}
        {!plan.changes.some(c => c.rule?.permission === 'view') && (change.op === 'moveChannel' || change.op === 'createChannel') &&
          <p>{t('Members gaining access: {value}', { value: change.gainVisibility ?? 0 })} · {t('Members losing access: {value}', { value: change.loseVisibility ?? 0 })}</p>}
      </li>)}</ol>
      {plan.status === 'pending' && <div className="integration-actions">
        <button className="primary-button" disabled={review.isPending} onClick={() => review.mutate({ plan, approve: true })}>{t(plan.changes[0]?.gathering ? 'Approve invitations' : plan.changes[0]?.rollbackOf ? 'Approve rollback' : 'Approve plan')}</button>
        <button className="secondary-button" disabled={review.isPending} onClick={() => review.mutate({ plan, approve: false })}>{t('Reject plan')}</button>
      </div>}
    </details>)}
  </section>;
}
