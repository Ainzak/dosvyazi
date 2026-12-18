import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { callApi, mutateApi, readJson } from '../../api/http';
import { communityKeys } from '../../api/communities';
import type { components } from '../../api/schema';
import { useI18n } from '../../i18n/LocaleContext';

type Limits = components['schemas']['BotLimits'];
type View = components['schemas']['RolePreview'];
const rights = ['send', 'connect', 'speak', 'screen', 'camera'] as const;
type Right = typeof rights[number];

export function AdministrationSafety({ community, user, roles }: {
  community: string; user: string; roles: components['schemas']['RolePolicy'][];
}) {
  const { t } = useI18n();
  const cache = useQueryClient();
  const [role, select] = useState('');
  const [open, expand] = useState(false);
  const [check, choose] = useState<Right | ''>('');
  const [allow, setAllow] = useState(false);
  const path = '/api/v1/communities/' + community + '/integrations';
  const base = [...communityKeys(user, community), 'integration-safety'];
  const key = [...base, 'limits'];
  const limits = useQuery({ queryKey: key, enabled: open, retry: false,
    queryFn: ({ signal }) => callApi(path + '/limits', { signal }).then(readJson<Limits>) });
  const save = useMutation({
    mutationFn: (body: Limits) => mutateApi<Limits>(path + '/limits', 'PUT', body),
    onSuccess: result => cache.setQueryData(key, result),
  });
  const selected = roles.some(item => item.id === role) ? role : '';
  const view = useQuery({ queryKey: [...base, 'view', selected], enabled: !!selected && open, retry: false,
    queryFn: ({ signal }) => callApi(path + '/roles/' + selected + '/preview', { signal }).then(readJson<View>) });
  const violations = (view.data?.channels ?? []).filter(c => check && (check === 'send' ? c.kind !== 'Voice' : c.kind === 'Voice') && c[check] !== allow);
  return <details className="integration-card admin-safety" onToggle={event => expand(event.currentTarget.open)}>
    <summary>{t('Role preview and spam controls')}</summary>
    {open && <div className="integration-stack">
      <div className="integration-form">
        <h3>{t('View as a role')}</h3>
        <p className="field-hint">{t('Shows channels visible to everyone plus one role. Members with additional roles may have different access.')}</p>
        <label>{t('Preview role')}<select value={selected} onChange={event => { select(event.target.value); choose(''); }}>
          <option value="">{t('Choose a role')}</option>
          {roles.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        {selected && <>
          <button type="button" className="secondary-button" disabled={view.isFetching} onClick={() => void view.refetch()}>{t('Refresh preview')}</button>
          {view.isFetching ? <p role="status">{t('Checking permissions…')}</p> : view.error ? <p role="alert">{t(view.error.message)}</p> : view.data &&
            (view.data.channels.length === 0 ? <p>{t('No channels visible to this role.')}</p> : <>
              <div className="safety-controls">
                <label>{t('Check permission')}<select value={check} onChange={event => choose(event.target.value as Right | '')}>
                  <option value="">{t('Show all rights')}</option>
                  {rights.map(bit => <option key={bit} value={bit}>{t(bit)}</option>)}
                </select></label>
                {check && <label>{t('Expected access')}<select value={String(allow)} onChange={event => setAllow(event.target.value === 'true')}>
                  <option value="false">{t('deny')}</option><option value="true">{t('allow')}</option>
                </select></label>}
              </div>
              {check && <p role="status">{t('Mismatches in visible channels: {value}', { value: violations.length })}</p>}
              <ul className="safety-results">{view.data.channels.map(c => <li key={c.id}>
                <strong>{c.name}</strong> · {t(c.kind)} · {rights.filter(bit => c[bit]).map(bit => t(bit)).join(', ') || t('View only')}
                {violations.includes(c) && <strong className="safety-mismatch"> · {t('Check this channel')}</strong>}
              </li>)}</ul>
            </>)}
        </>}
      </div>
      <h3>{t('Spam controls')}</h3>
      <p className="field-hint">{t('Limits apply separately to each bot across all channels. Leave blank for server defaults. Retries do not count twice.')}</p>
      {limits.isPending && <p role="status">{t('Loading integrations…')}</p>}
      {limits.error && <><p role="alert">{t(limits.error.message)}</p><button className="secondary-button" onClick={() => void limits.refetch()}>{t('Try again')}</button></>}
      {limits.data && !limits.error && <form className="integration-form" onChange={() => save.reset()} onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const value = (name: string) => data.get(name) ? Number(data.get(name)) : null;
        save.mutate({ messagesPerMinute: value('messages'), plansPerHour: value('plans') });
      }}>
        <fieldset className="safety-controls" disabled={save.isPending}>
          <label>{t('Messages per minute')}<input type="number" name="messages" min={1} max={120} defaultValue={limits.data.messagesPerMinute ?? ''} placeholder="1–120" /></label>
          <label>{t('Plans per hour')}<input type="number" name="plans" min={1} max={250} defaultValue={limits.data.plansPerHour ?? ''} placeholder="1–250" /></label>
        </fieldset>
        <button className="primary-button" disabled={save.isPending}>{t('Save limits')}</button>
        {save.error && <p role="alert">{t(save.error.message)}</p>}
        {save.isSuccess && <p role="status">{t('Limits saved.')}</p>}
      </form>}
    </div>}
  </details>;
}
