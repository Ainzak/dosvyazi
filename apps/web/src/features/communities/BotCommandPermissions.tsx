import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { communityKeys } from '../../api/communities';
import { callApi, mutateApi, readJson } from '../../api/http';
import type { components } from '../../api/schema';
import { useI18n } from '../../i18n/LocaleContext';

type Managed = components['schemas']['ManagedBotCommand'];
type Policy = components['schemas']['BotCommandPolicy'];
type Choice = { id: string; name: string };

function CommandPolicy({ command, roles, channels, save, busy }: {
  command: Managed; roles: Choice[]; channels: Choice[]; save: (policy: Policy) => void; busy: boolean;
}) {
  const { t } = useI18n();
  const [policy, setPolicy] = useState(command.policy);
  return <details><summary>/{command.definition.name} · {command.definition.description}</summary>
    <form className="integration-form" onSubmit={event => { event.preventDefault(); save(policy); }}>
      <p className="field-hint">{t('An empty selection allows all eligible roles or channels.')}</p>
      {([['roleIds', 'Command roles', roles], ['channelIds', 'Command channels', channels]] as const).map(([key, label, choices]) =>
        <fieldset key={key} disabled={busy}><legend>{t(label)}</legend>{choices.map(choice => <label key={choice.id}>
          <input type="checkbox" checked={policy[key].includes(choice.id)} onChange={event => setPolicy(previous => ({
            ...previous, [key]: event.target.checked ? [...previous[key], choice.id] : previous[key].filter(id => id !== choice.id),
          }))} />{choice.name}
        </label>)}</fieldset>)}
      <button className="secondary-button" type="submit" disabled={busy}>{t('Save command permissions')}</button>
    </form>
  </details>;
}

export function BotCommandPermissions({ community, user, bot, roles, channels }: {
  community: string; user: string; bot: string; roles: Choice[]; channels: Choice[];
}) {
  const { t } = useI18n();
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const key = [...communityKeys(user, community), 'integration-commands', bot];
  const path = `/api/v1/communities/${community}/integrations/${bot}/commands`;
  const commands = useQuery({ queryKey: key, queryFn: ({ signal }) => callApi(path, { signal }).then(readJson<Managed[]>), enabled: open });
  const save = useMutation({
    mutationFn: ({ name, policy }: { name: string; policy: Policy }) => mutateApi<Managed>(`${path}/${encodeURIComponent(name)}`, 'PUT', policy),
    onSuccess: async () => { await cache.invalidateQueries({ queryKey: key }); },
  });
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('Bot commands')}</summary>
    {open && <>
      {commands.isPending && <p role="status">{t('Loading bot commands…')}</p>}
      {(commands.error || save.error) && <p role="alert">{t((commands.error ?? save.error)!.message)}</p>}
      {commands.data?.length === 0 && <p>{t('The bot has registered no commands yet.')}</p>}
      {commands.data?.map(command => <CommandPolicy key={command.definition.name} command={command} roles={roles} channels={channels}
        busy={save.isPending} save={policy => save.mutate({ name: command.definition.name, policy })} />)}
    </>}
  </details>;
}
