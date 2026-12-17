import { DeveloperTools, Quickstart } from './DeveloperPortal';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { callApi, mutateApi, readJson } from '../../api/http';
import { canAssignBotRole, getAccess, getCommunity, communityKeys } from '../../api/communities';
import type { CommunitySummary } from '../../api/communities';
import type { components } from '../../api/schema';
import { useI18n } from '../../i18n/LocaleContext';
import { AccountGate } from './CommunitiesPage';

type Application = components['schemas']['BotApplicationDto'];
type Credential = components['schemas']['ApplicationCredential'];
type Capabilities = components['schemas']['AppCapabilities'];
const root = '/api/v1/bot-applications';
const capabilities = { readStructure: 'Read community structure', sendMessages: 'Send messages', commandsEnabled: 'Accept slash commands' } as const;

function DeveloperApplications({ user }: { user: string }) {
  const { t } = useI18n();
  const cache = useQueryClient();
  const [credential, showCredential] = useState('');
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const key = ['private', user, 'bot-applications'];
  const apps = useQuery({ queryKey: key, queryFn: ({ signal }) => callApi(root, { signal }).then(readJson<Application[]>), retry: false });
  const change = useMutation({
    gcTime: 0,
    mutationFn: ({ suffix, body }: { suffix: string; body?: unknown }) => mutateApi<Credential>(root + suffix, 'POST', body),
    onSuccess: async (result, request) => {
      showCredential(result.token ?? '');
      if (!request.suffix) setRequestId(crypto.randomUUID());
      await cache.invalidateQueries({ queryKey: key });
    },
  });
  return <section className="about-panel access-panel integration-panel developer-portal">
    <h1>{t('Bot applications')}</h1>
    <p>{t('Create a bot application and share its installation link with community admins.')}</p>
    <Quickstart />
    {apps.isPending && <p role="status">{t('Loading integrations…')}</p>}
    {(apps.error || change.error) && <p role="alert">{t((apps.error ?? change.error)!.message)}</p>}
    {credential && <div className="integration-form"><label>{t('Copy this key now. It is shown once.')}<input value={credential} readOnly autoComplete="off" /></label>
      <button className="secondary-button" onClick={() => showCredential('')}>{t('Hide key')}</button></div>}
    {apps.data && <form key={requestId} className="integration-form" onChange={() => change.reset()} onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      showCredential('');
      change.mutate({ suffix: '', body: { requestId, name: form.get('name'), description: form.get('description'),
        capabilities: { readStructure: form.has('readStructure'), sendMessages: form.has('sendMessages'), commandsEnabled: form.has('commandsEnabled') } } });
    }}>
      <fieldset disabled={change.isPending}>
        <label>{t('Bot name')}<input name="name" required minLength={2} maxLength={40} /></label>
        <label>{t('Description')}<textarea name="description" required maxLength={180} /></label>
        {Object.entries(capabilities).map(([name, label]) => <label key={name}><input type="checkbox" name={name} />{t(label)}</label>)}
        <button className="primary-button">{t('Create application')}</button>
      </fieldset>
    </form>}
    <ul className="integration-stack integration-bot-list">{apps.data?.map(app => <li key={app.id} className="integration-card integration-form"><h2>{app.name}</h2><p>{app.description}</p>
      <label>{t('Installation link')}<input readOnly value={`${location.origin}/bot-applications/${app.id}/install`} /></label>
      <DeveloperTools app={app} user={user} />
      <button className="secondary-button" disabled={change.isPending} onClick={() => { showCredential(''); change.mutate({ suffix: `/${app.id}/rotate` }); }}>{t('Replace application key')}</button>
    </li>)}</ul>
  </section>;
}

function InstallApplication({ id, user }: { id: string; user: string }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [community, select] = useState('');
  const app = useQuery({ queryKey: ['private', user, 'bot-install', id], queryFn: ({ signal }) => callApi(`${root}/${id}/install`, { signal }).then(readJson<Application>) });
  const communities = useQuery({ queryKey: ['private', user, 'bot-installable-communities'],
    queryFn: ({ signal }) => callApi(`${root}/installable-communities`, { signal }).then(readJson<CommunitySummary[]>) });
  const policy = useQuery({ queryKey: [...communityKeys(user, community), 'access'], queryFn: ({ signal }) => getAccess(community, signal), enabled: !!community });
  const details = useQuery({ queryKey: [...communityKeys(user, community), 'details'], queryFn: ({ signal }) => getCommunity(community, signal), enabled: !!community });
  const install = useMutation({
    mutationFn: (body: components['schemas']['InstallBotApplication']) => mutateApi(`${root}/${id}/install`, 'POST', body),
    onSuccess: () => navigate(`/communities/${community}#community-integrations`),
  });
  const error = app.error ?? communities.error ?? policy.error ?? details.error ?? install.error;
  const roles = details.data && policy.data?.roles.filter(role => canAssignBotRole(role, details.data!));
  const channels = details.data?.channels.filter(channel => channel.kind === 'Text' && (details.data?.role === 'Owner' || channel.canSend));
  const defaultChannel = channels?.find(channel => channel.name === 'general') ?? channels?.[0];
  return <section className="about-panel access-panel">
    <h1>{t('Install bot')}</h1>
    {(app.isPending || communities.isPending) && <p role="status">{t('Loading integrations…')}</p>}
    {error && <p role="alert">{t(error.message)}</p>}
    {app.data && communities.data && <>
      <h2>{app.data.name}</h2><p>{app.data.description}</p>
      {communities.data.length === 0 ? <p>{t('You need community management permissions to install a bot.')}</p> : <label className="integration-form">{t('Community')}
        <select value={community} onChange={event => select(event.target.value)} disabled={install.isPending}>
          <option value="">{t('Choose a community')}</option>
          {communities.data.map(space => <option key={space.id} value={space.id}>{space.name}</option>)}
        </select>
      </label>}
      {roles && channels && <form key={community} className="integration-form" onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        install.mutate({ communityId: community, roleId: String(form.get('role')), channelIds: form.getAll('channels').map(String),
          capabilities: { readStructure: form.has('readStructure'), sendMessages: form.has('sendMessages'), commandsEnabled: form.has('commandsEnabled') } });
      }}>
        {roles.length === 0 && <p role="status">{t('There are no roles you can assign to this bot.')}</p>}
        <fieldset disabled={install.isPending || roles.length === 0}>
          <label>{t('Bot role')}<select name="role" required defaultValue={roles.find(role => role.id === community)?.id ?? roles[0]?.id}>{roles.map(role => <option key={role.id} value={role.id}>{role.name}</option>)}</select></label>
          <fieldset><legend>{t('Requested permissions')}</legend>
            {Object.entries(capabilities).filter(([key]) => app.data!.capabilities[key as keyof Capabilities] &&
              (key !== 'readStructure' || details.data?.role === 'Owner'))
              .map(([name, label]) => <label key={name}><input type="checkbox" name={name} defaultChecked />{t(label)}</label>)}
          </fieldset>
          <fieldset><legend>{t('Allowed text channels')}</legend>
            {channels.map(channel => <label key={channel.id}>
              <input type="checkbox" name="channels" value={channel.id} defaultChecked={channel.id === defaultChannel?.id &&
                (app.data!.capabilities.commandsEnabled || app.data!.capabilities.sendMessages)} />{channel.name}</label>)}
          </fieldset>
          <button className="primary-button" type="submit">{t('Install bot')}</button>
        </fieldset>
      </form>}
    </>}
    <Link to="/communities">{t('Back to communities')}</Link>
  </section>;
}

export function BotApplicationsPage() {
  const { id } = useParams();
  return <AccountGate {...(id ? { returnTo: `/bot-applications/${id}/install` } : {})}>{user => id ? <InstallApplication key={`${user.id}:${id}`} id={id} user={user.id} /> :
    <DeveloperApplications key={user.id} user={user.id} />}</AccountGate>;
}
