import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, callApi, mutateApi, readJson } from '../../api/http';
import type { components } from '../../api/schema';
import { useI18n } from '../../i18n/LocaleContext';
import sdk from '../../../../../sdk/bot/dosvyazi.ts?raw';
import sample from '../../../../../sdk/bot/ping.ts?raw';

type Summary = components['schemas']['DeveloperSummary'];
type App = components['schemas']['BotApplicationDto'];
type Command = components['schemas']['BotCommandDefinition'];
type Draft = { revision: string; commands: Command[]; index: number; definition: Command; remove: boolean };

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function Quickstart() {
  const { t } = useI18n();
  return <details className="integration-card developer-guide">
    <summary>{t('Run your first bot with /ping')}</summary>
    <ol>
      <li>{t('Create an application with slash commands enabled. Save its key privately.')}</li>
      <li>{t('Open its developer tools, add the /ping example and publish. Install it in a community and select a text channel.')}</li>
      <li>{t('Save both TypeScript files in one directory. Use Node.js 22.22 or 24+. Set DOSVYAZI_APP_KEY in the process environment. Never paste the key into chat or source code.')}</li>
      <li>{t('Set DOSVYAZI_URL to this origin, run the sample and invoke /ping in the selected channel. Expect a private Pong! reply.')}</li>
    </ol>
    <pre>{'DOSVYAZI_URL=' + window.location.origin + '\nnode ping.ts'}</pre>
    <div className="integration-actions">
      <button className="secondary-button" onClick={() => download('dosvyazi.ts', sdk)}>dosvyazi.ts</button>
      <button className="secondary-button" onClick={() => download('ping.ts', sample)}>ping.ts</button>
      <a className="about-link" href="/bot-api.openapi.json" download>{t('Download OpenAPI examples')}</a>
    </div>
  </details>;
}

function CommandEditor({ draft, update, busy, stale, save, cancel, canSend }: {
  draft: Draft; update: (draft: Draft) => void; busy: boolean; stale: boolean; save: () => void; cancel: () => void; canSend: boolean;
}) {
  const { t } = useI18n();
  const cmd = draft.definition;
  const patch = (change: Partial<Command>) => update({ ...draft, definition: { ...cmd, ...change } });
  const argument = (index: number, change: Partial<Command['arguments'][number]>) =>
    patch({ arguments: cmd.arguments.map((arg, i) => i === index ? { ...arg, ...change } : arg) });
  return <form className="integration-form" onSubmit={e => { e.preventDefault(); if (!stale && !busy) save(); }}>
    {draft.remove ? <p>{t('Remove /{name} from every installation? Its channel and role rules will be removed.', { name: cmd.name })}</p> :
      <fieldset disabled={busy}>
        <label>{t('Command name without slash')}<input required maxLength={32} readOnly={draft.index >= 0} value={cmd.name}
          onChange={event => patch({ name: event.target.value })} /></label>
        <label>{t('Command description')}<input required maxLength={100} value={cmd.description}
          onChange={event => patch({ description: event.target.value })} /></label>
        {cmd.arguments.map((arg, i) => <fieldset className="developer-argument" key={i}>
          <legend>{t('Argument {value}', { value: i + 1 })}</legend>
          <label>{t('Argument name')}<input required maxLength={32} value={arg.name} onChange={e => argument(i, { name: e.target.value })} /></label>
          <label>{t('Argument type')}<select value={arg.type} onChange={e => argument(i, { type: e.target.value })}>
            <option value="string">{t('Text')}</option><option value="number">{t('Number')}</option><option value="boolean">{t('Yes or no')}</option>
          </select></label>
          <label><input type="checkbox" checked={arg.required} onChange={e => argument(i, { required: e.target.checked })} />{t('Required argument')}</label>
          <button type="button" className="secondary-button" onClick={() => patch({ arguments: cmd.arguments.filter((_, n) => n !== i) })}>{t('Remove argument')}</button>
        </fieldset>)}
        <button type="button" className="secondary-button" disabled={cmd.arguments.length >= 10}
          onClick={() => patch({ arguments: [...cmd.arguments, { name: '', type: 'string', required: true }] })}>{t('Add argument')}</button>
        <label><input type="checkbox" checked={cmd.publicResponse} disabled={!canSend && !cmd.publicResponse}
          onChange={e => patch({ publicResponse: e.target.checked })} />{t('Post the reply in the channel')}</label>
        <p className="field-hint">{t('Use lowercase letters, digits, hyphens or underscores for names. Replies are private by default.')}</p>
      </fieldset>}
    {stale && <p role="alert">{t('Commands changed. Reload the current commands before publishing.')}</p>}
    <div className="integration-actions">
      <button className="primary-button" disabled={busy || stale}>{t(draft.remove ? 'Confirm removal' : 'Publish to all installations')}</button>
      <button className="secondary-button" type="button" disabled={busy} onClick={cancel}>{t('Cancel')}</button>
    </div>
  </form>;
}

export function DeveloperTools({ app, user }: { app: App; user: string }) {
  const { t, locale } = useI18n();
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [copied, setCopied] = useState<string>('');
  const key = ['private', user, 'bot-applications', app.id, 'dashboard'];
  const root = '/api/v1/bot-applications/' + app.id;
  const install = '/bot-applications/' + app.id + '/install';
  const query = useQuery({ queryKey: key, enabled: open, retry: false,
    queryFn: ({ signal }) => callApi(root + '/dashboard', { signal }).then(readJson<Summary>) });
  const publish = useMutation({
    mutationFn: (edit: Draft) => {
      const commands = [...edit.commands];
      if (edit.index === -1) commands.push(edit.definition);
      else if (edit.remove) commands.splice(edit.index, 1);
      else commands[edit.index] = edit.definition;
      return mutateApi<Command[]>(root + '/commands', 'PUT', { revision: edit.revision, commands });
    },
    onSuccess: async () => { setDraft(null); await cache.invalidateQueries({ queryKey: key }); },
    onError: error => { if (error instanceof ApiError && error.status === 409) void query.refetch(); },
  });
  const summary = query.data;
  function edit(definition: Command, index = -1, remove = false) {
    if (!summary) return;
    publish.reset();
    setDraft({ commands: summary.commands, revision: summary.revision, definition, index, remove });
  }
  async function copy() {
    try { await navigator.clipboard.writeText(location.origin + install); setCopied('Copied.'); }
    catch { setCopied('Copy failed. Select and copy the text manually.'); }
  }
  return <>
    <div className="integration-actions">
      <Link to={install} className="primary-button">{t('Install bot')}</Link>
      <button className="secondary-button" onClick={() => void copy()}>{t('Copy installation link')}</button>
      {copied && <span role="status">{t(copied)}</span>}
    </div>
    <details className="developer-tools" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>{t('Developer tools')}</summary>
      {open && <>
        {query.isPending && <p role="status">{t('Loading integrations…')}</p>}
        {query.isError && <p role="alert">{t(query.error.message)}</p>}
        <button className="secondary-button" disabled={query.isFetching} onClick={() => void query.refetch()}>{t('Refresh usage')}</button>
        {summary && !query.isError && <>
          <div className="developer-stats">{[
            ['Active installations', summary.installations], ['Invocations', summary.invocations],
            ['Answered', summary.answered], ['Expired', summary.expired],
          ].map(([label, count]) => <div key={label}><strong>{count}</strong><span>{t(String(label))}</span></div>)}</div>
          <p className="field-hint">{t('Commands in the last 24 hours across active installations.')} {t('Key expires')} {new Date(summary.keyExpiresAt).toLocaleString(locale)}</p>
          {app.capabilities.commandsEnabled && <>
            <h3>{t('Application commands')}</h3>
            {!summary.commands.length && <p>{t('No application commands published.')}</p>}
            {summary.commands.map((cmd, i) => <div key={cmd.name} className="developer-command">
              <strong>/{cmd.name}</strong> · {cmd.description}
              <div className="integration-actions">
                <button className="secondary-button" disabled={!!draft || publish.isPending} onClick={() => edit(cmd, i)}>{t('Edit command')}</button>
                <button className="secondary-button" disabled={!!draft || publish.isPending} onClick={() => edit(cmd, i, true)}>{t('Remove command')}</button>
              </div>
            </div>)}
            {!draft && summary.commands.length < 20 && <div className="integration-actions">
              <button className="secondary-button" disabled={publish.isPending}
                onClick={() => edit({ name: '', description: '', arguments: [], publicResponse: false })}>{t('New command')}</button>
              {!summary.commands.some(cmd => cmd.name === 'ping') &&
                <button className="secondary-button" disabled={publish.isPending} onClick={() => edit({ name: 'ping', description: t('Check the bot'), arguments: [], publicResponse: false })}>{t('Add /ping example')}</button>}
            </div>}
            {draft && <>
              <p>{t('Publishing replaces per-installation commands. Keep existing names to retain their permission rules.')}</p>
              <CommandEditor draft={draft} busy={publish.isPending} stale={draft.revision !== summary.revision}
                canSend={app.capabilities.sendMessages} update={setDraft} save={() => publish.mutate(draft)}
                cancel={() => { setDraft(null); publish.reset(); }} />
            </>}
            {publish.error && <p role="alert">{t(publish.error.message)}</p>}
            {publish.isSuccess && <p role="status">{t('Commands published.')}</p>}
          </>}
          <h3>{t('Recent API failures')}</h3>
          <p className="field-hint">{t('Last 10 authenticated failures retained in memory for up to 24 hours. Restarting the API clears them.')}</p>
          {!summary.failures.length && <p>{t('No recent failures recorded.')}</p>}
          {summary.failures.map((item, index) => <p key={index}><time dateTime={item.at}>{new Date(item.at).toLocaleString(locale)}</time> · {item.operation} · HTTP {item.status}</p>)}
        </>}
      </>}
    </details>
  </>;
}
