import { AdministrationSafety } from './AdministrationSafety';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { canAssignBotRole, communityKeys, getAccess } from '../../api/communities';
import type { ChannelSummary, CommunityDetails } from '../../api/communities';
import { callApi, mutateApi, readJson } from '../../api/http';
import type { components } from '../../api/schema';
import { useI18n } from '../../i18n/LocaleContext';
import { useSearchParams } from 'react-router';
import { BotPlanReview } from './BotPlanReview';
import { BotCommandPermissions } from './BotCommandPermissions';
import { McpGrants } from './McpGrants';

type Bot = components['schemas']['BotDto'];
type Credential = components['schemas']['BotCredential'];
type Settings = components['schemas']['BotSettings'];
type Role = components['schemas']['RolePolicy'];
type Category = components['schemas']['CategoryPolicy'];

function BotForm({ bot, roles, channels, categories, busy, owner, save }: {
  bot?: Bot; roles: Role[]; channels: ChannelSummary[]; categories: Category[]; busy: boolean; owner: boolean;
  save: (name: string, settings: Settings, requestId: string) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [settings, setSettings] = useState<Settings>(bot?.settings ?? {
    roleId: roles[0]?.id ?? '', channelIds: [], readStructure: owner, sendMessages: true, planChanges: false, applyChanges: false, commandsEnabled: false,
  });
  const update = (values: Partial<Settings>) => {
    setSettings(current => ({ ...current, ...values }));
    setRequestId(crypto.randomUUID());
  };
  return <form className="integration-form" onSubmit={event => { event.preventDefault(); save(name.trim(), settings, requestId); }}>
    <fieldset disabled={busy || roles.length === 0}>
      {!bot && <label>{t('Bot name')}<input required minLength={2} maxLength={40} value={name} onChange={event => { setName(event.target.value); setRequestId(crypto.randomUUID()); }} /></label>}
      <label>{t('Bot role')}<select required value={settings.roleId} onChange={event => update({ roleId: event.target.value })}>
        {!roles.some(role => role.id === settings.roleId) && <option value="">{t('Choose a role')}</option>}
        {roles.map(role => <option value={role.id} key={role.id}>{role.name}</option>)}
      </select></label>
      {owner && <label><input type="checkbox" checked={settings.readStructure} onChange={event => update(event.target.checked ? { readStructure: true } :
        { readStructure: false, planChanges: false, applyChanges: false, automaticCategoryIds: [] })} />{t('Read community structure')}</label>}
      <label><input type="checkbox" checked={settings.sendMessages} onChange={event => update({ sendMessages: event.target.checked })} />{t('Send messages')}</label>
      <label><input type="checkbox" checked={settings.commandsEnabled} onChange={event => update({ commandsEnabled: event.target.checked })} />{t('Accept slash commands')}</label>
      <fieldset><legend>{t('Allowed text channels')}</legend>{channels.map(channel => <label key={channel.id}>
        <input type="checkbox" checked={settings.channelIds.includes(channel.id)}
          onChange={event => update({ channelIds: event.target.checked ? [...settings.channelIds, channel.id] : settings.channelIds.filter(id => id !== channel.id) })} />
        {channel.name}
      </label>)}</fieldset>
      {owner && !bot?.applicationId && <><label><input type="checkbox" checked={settings.planChanges ?? false}
        onChange={event => update(event.target.checked ? { planChanges: true, readStructure: true } :
          { planChanges: false, applyChanges: false, automaticCategoryIds: [] })} />{t('Plan structure changes and gatherings')}</label>
      <label><input type="checkbox" disabled={!settings.planChanges} checked={settings.applyChanges ?? false}
        onChange={event => update({ applyChanges: event.target.checked, automaticCategoryIds: [] })} />{t('Apply structure changes and gatherings')}</label>
      {settings.planChanges && <p className="field-hint">{t('A bot with role and channel management rights can match exact member names or IDs for gathering proposals. Invitations and rollbacks always need owner approval.')}</p>}
      {settings.applyChanges && categories.length > 0 && <fieldset><legend>{t('Categories for automatic channel creation')}</legend>
        {categories.map(category => <label key={category.id}><input type="checkbox" checked={settings.automaticCategoryIds?.includes(category.id) ?? false}
          onChange={event => update({ automaticCategoryIds: event.target.checked ? [...(settings.automaticCategoryIds ?? []), category.id] :
            settings.automaticCategoryIds?.filter(id => id !== category.id) ?? [] })} />{category.name}</label>)}
      </fieldset>}</>}
      <button className="secondary-button" type="submit">{t(bot ? 'Save bot permissions' : 'Create bot')}</button>
    </fieldset>
  </form>;
}

function IncomingWebhook({ path, channels, copy }: { path: string; channels: ChannelSummary[]; copy: (value: string) => Promise<void> }) {
  const { t } = useI18n();
  const issue = useMutation({
    gcTime: 0,
    mutationFn: (id: string) => mutateApi<{ token: string }>(path + '/webhooks/' + id, 'POST'),
  });
  const url = window.location.origin + '/api/integrations/v1/webhooks';
  return <details onToggle={event => { if (!event.currentTarget.open) issue.reset(); }}>
    <summary>{t('Incoming webhook')}</summary>
    <form className="integration-form" onSubmit={event => {
      event.preventDefault();
      issue.mutate(String(new FormData(event.currentTarget).get('channel')));
    }}>
      <p>{t('A webhook can only post text to one channel. Replacing the bot key revokes all its webhooks.')}</p>
      <label>{t('Destination channel')}<select name="channel" disabled={issue.isPending} onChange={() => issue.reset()}>
        {channels.map(channel => <option value={channel.id} key={channel.id}>{channel.name}</option>)}
      </select></label>
      <button className="secondary-button" disabled={issue.isPending || !channels.length}>{t('Create webhook key')}</button>
      {issue.error && <p role="alert">{t(issue.error.message)}</p>}
      {issue.data && <>
        <label>POST<input readOnly value={url} /></label>
        <label>{t('Webhook key')}<input readOnly autoComplete="off" value={issue.data.token} /></label>
        <pre>{'Authorization: Bearer <token>\nIdempotency-Key: <UUID>\nContent-Type: application/json\n\n{"content":"Hello!"}'}</pre>
        <div className="integration-actions">
          <button type="button" className="secondary-button" onClick={() => void copy(issue.data.token)}>{t('Copy webhook key')}</button>
          <button type="button" className="secondary-button" onClick={() => issue.reset()}>{t('Hide key')}</button>
        </div>
      </>}
    </form>
  </details>;
}

export function BotIntegrations({ community: details, user }: { community: CommunityDetails; user: string }) {
  const { id: community, channels } = details;
  const owner = details.role === 'Owner';
  const { t, locale } = useI18n();
  const cache = useQueryClient();
  const [search] = useSearchParams();
  const requested = search.get('changePlan');
  const [token, setToken] = useState('');
  const [notice, setNotice] = useState('');
  const [createVersion, setCreateVersion] = useState(0);
  const [example, setExample] = useState('');
  const [testRequest, setTestRequest] = useState(() => crypto.randomUUID());
  const key = [...communityKeys(user, community), 'integrations'];
  const path = `/api/v1/communities/${community}/integrations`;
  const list = useQuery({ queryKey: key, queryFn: ({ signal }) => callApi(path, { signal }).then(readJson<Bot[]>), retry: false });
  const policy = useQuery({ queryKey: [...communityKeys(user, community), 'access'], queryFn: ({ signal }) => getAccess(community, signal), enabled: !!list.data });
  const change = useMutation({
    gcTime: 0,
    mutationFn: ({ suffix, method, body }: { suffix: string; method: string; body?: unknown }) => mutateApi<Credential>(path + suffix, method, body),
    onSuccess: async (response, request) => {
      if (request.method === 'PUT') {
        await cache.cancelQueries({ queryKey: key, exact: true });
        cache.setQueryData<Bot[]>(key, bots => bots?.map(bot => bot.id === response.bot.id ? response.bot : bot));
      }
      if (response.token) setToken(response.token);
      if (request.suffix === '') {
        setCreateVersion(current => current + 1);
        if (!response.token) setNotice('Bot already created. Replace its key if you did not receive it.');
      }
      await cache.invalidateQueries({ queryKey: key });
    },
  });
  const test = useMutation({
    mutationFn: ({ id, channelId }: { id: string; channelId: string }) =>
      mutateApi(`${path}/${id}/test-message`, 'POST', { channelId, requestId: testRequest, content: t('This is a test message from your Dosvyazi bot.') }),
    onSuccess: async () => { setTestRequest(crypto.randomUUID()); setNotice('Test message sent.'); await cache.invalidateQueries({ queryKey: key }); },
  });
  const textChannels = channels.filter(channel => channel.kind === 'Text');
  const roles = policy.data?.roles.filter(role => canAssignBotRole(role, details)) ?? [];
  const busy = change.isPending || test.isPending;
  function sendTest(event: FormEvent<HTMLFormElement>, id: string) {
    event.preventDefault();
    setNotice('');
    test.mutate({ id, channelId: String(new FormData(event.currentTarget).get('channel')) });
  }
  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); setNotice('Copied.'); }
    catch { setNotice('Copy failed. Select and copy the text manually.'); }
  }

  return <section className="about-panel access-panel integration-panel" id="community-integrations">
    <div className="integration-stack" id="integration-editor">
      {(list.isPending || (list.data && policy.isPending)) && <p role="status">{t('Loading integrations…')}</p>}
      {(list.error || policy.error) && <p role="alert">{t((list.error ?? policy.error)!.message)}</p>}
      {(change.error || test.error) && <p role="alert">{t((change.error ?? test.error)!.message)}</p>}
      {notice && <p role="status">{t(notice)}</p>}
      {token && <div className="integration-form"><label>{t('Copy this key now. It is shown once.')}<input readOnly value={token} autoComplete="off" /></label>
        <div className="integration-actions"><button className="secondary-button" onClick={() => void copy(token)}>{t('Copy bot key')}</button>
          <button className="secondary-button" onClick={() => setToken('')}>{t('Hide key')}</button></div>
      </div>}
      {example && <pre>{example}</pre>}
      {list.data && policy.data && !list.isError && !policy.isError && <>
        <h3>{t('Installed bots')}</h3>
        {list.data.length === 0 && <p>{t('No bots are installed.')}</p>}
        <ul className="integration-stack integration-bot-list">{list.data.map(bot => <li className="integration-card integration-stack" key={bot.id} aria-label={bot.name}>
          <h3>{bot.name} · {t('Bot')}</h3>
          {bot.disabled ? <p>{t('Disabled')}</p> : <>
            {bot.applicationId ? <p>{t('Installed bot application')}</p> :
              <p>{t('Key expires')} <time dateTime={bot.expiresAt}>{new Date(bot.expiresAt).toLocaleString(locale)}</time></p>}
            <p>{t('Last used')} {bot.lastUsedAt ? <time dateTime={bot.lastUsedAt}>{new Date(bot.lastUsedAt).toLocaleString(locale)}</time> : t('Never')}</p>
            <p>{t('Current bot role: {value}', { value: policy.data?.roles.find(role => role.id === bot.settings.roleId)?.name ?? t('Unavailable') })}</p>
            <details><summary>{t('Change bot role and permissions')}</summary>
              <BotForm key={bot.settings.roleId} bot={bot} roles={roles} categories={policy.data!.categories} channels={textChannels} busy={busy} owner={owner}
                save={(_, settings) => change.mutate({ suffix: `/${bot.id}`, method: 'PUT', body: settings })} />
              {change.isSuccess && change.variables.method === 'PUT' && change.variables.suffix === `/${bot.id}` &&
                <p role="status">{t('Bot role and permissions saved.')}</p>}
            </details>
            {!bot.applicationId && bot.settings.sendMessages && <IncomingWebhook key={bot.expiresAt + bot.settings.channelIds.join()}
              path={path + '/' + bot.id} copy={copy} channels={textChannels.filter(channel => bot.settings.channelIds.includes(channel.id))} />}
            {bot.settings.commandsEnabled && <BotCommandPermissions community={community} user={user} bot={bot.id} roles={policy.data!.roles}
              channels={textChannels.filter(channel => bot.settings.channelIds.includes(channel.id))} />}
            <div className="integration-actions">
              {!bot.applicationId && <button className="secondary-button" disabled={busy} onClick={() => { setToken(''); change.mutate({ suffix: `/${bot.id}/rotate`, method: 'POST' }); }}>{t('Replace bot key')}</button>}
              <button className="secondary-button danger-button" disabled={busy} onClick={() => { setToken(''); change.mutate({ suffix: `/${bot.id}`, method: 'DELETE' }); }}>{t('Disable bot')}</button>
            </div>
            {bot.settings.sendMessages && bot.settings.channelIds.some(id => textChannels.some(channel => channel.id === id)) &&
              <form className="integration-form" onSubmit={event => sendTest(event, bot.id)}>
                <label>{t('Test channel')}<select name="channel" disabled={busy}>{textChannels.filter(channel => bot.settings.channelIds.includes(channel.id)).map(channel => <option key={channel.id} value={channel.id}>{channel.name}</option>)}</select></label>
                <div className="integration-actions"><button className="secondary-button" type="submit" disabled={busy}>{t('Send test message')}</button>
                <button className="secondary-button" type="button" onClick={event => {
                  const form = event.currentTarget.form;
                  const channel = form && new FormData(form).get('channel');
                  if (typeof channel !== 'string') return;
                  const command = `curl -X POST '${location.origin}/api/integrations/v1/channels/${channel}/messages' -H "Authorization: Bearer $DOSVYAZI_BOT_TOKEN" -H 'Idempotency-Key: ${crypto.randomUUID()}' -H 'Content-Type: application/json' -d '{"content":"Hello from my bot"}'`;
                  setExample(command); void copy(command);
                }}>{t('Copy request example')}</button></div>
              </form>}
          </>}
        </li>)}</ul>
        <details className="integration-card">
          <summary>{t('Create a private bot')}</summary>
          <BotForm key={createVersion} roles={roles} categories={policy.data.categories} channels={textChannels} busy={busy} owner={owner}
            save={(name, settings, requestId) => { setToken(''); setNotice(''); change.mutate({ suffix: '', method: 'POST', body: { name, settings, requestId } }); }} />
        </details>
        {owner && <><AdministrationSafety key={community} community={community} user={user} roles={policy.data.roles} />
          <BotPlanReview bots={list.data} community={community} user={user} requested={requested} />
          <McpGrants community={community} user={user} /></>}
      </>}
    </div>
  </section>;
}
