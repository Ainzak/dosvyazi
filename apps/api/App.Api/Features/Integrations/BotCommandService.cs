using System.Text.Json;
using System.Text.RegularExpressions;
using App.Api.Features.Communities;
using App.Api.Features.Messages;
using App.Api.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Integrations;

public sealed record BotArgument(string Name, string Type, bool Required);
public sealed record BotCommandDefinition(string Name, string Description, BotArgument[] Arguments, bool PublicResponse);
public sealed record BotCommandRegistration(BotCommandDefinition[] Commands);
public sealed record BotCommandPolicy(Guid[] RoleIds, Guid[] ChannelIds);
public sealed record ManagedBotCommand(BotCommandDefinition Definition, BotCommandPolicy Policy);
public sealed record AvailableBotCommand(Guid BotId, string BotName, BotCommandDefinition Definition);
public sealed record BotInvocationRequest(Guid BotId, string Command, Guid RequestId, Dictionary<string, JsonElement> Arguments, Guid? SourceMessageId = null, long? SourceVersion = null);
public sealed record BotInvocation(Guid Id, string Command, string Status, DateTimeOffset ExpiresAt, string? Response, Guid? MessageId);
public sealed record BotEvent(Guid Id, Guid ChannelId, Guid CallerId, string Command, Dictionary<string, JsonElement> Arguments, DateTimeOffset ExpiresAt, Guid? SourceMessageId = null, long? SourceVersion = null);
public sealed record BotEventPage(BotEvent[] Items, Guid? NextCursor);

public sealed partial class BotCommandService(AppDbContext db, BotService bots, MessageService messages, BotStreams streams)
{
    [GeneratedRegex("^[\\p{Ll}\\p{Lo}\\p{N}_-]{1,32}$", RegexOptions.CultureInvariant)]
    private static partial Regex CommandName();

    private static CommunityFailure Missing() => new(404, "Bot command or invocation is unavailable.");
    private static CommunityFailure Invalid() => new(422, "Invalid bot command or arguments.");
    private static BotCommandDefinition Definition(BotCommand command) => JsonSerializer.Deserialize<BotCommandDefinition>(command.Definition)!;
    private static ManagedBotCommand Managed(BotCommand command) => new(Definition(command), new(command.RoleIds, command.ChannelIds));
    private static BotInvocation Dto(BotInteraction row)
    {
        var expires = row.CreatedAt.AddMinutes(15);
        return new(row.Id, row.CommandName, row.Response is not null ? "completed" : expires <= DateTimeOffset.UtcNow ? "expired" : "pending",
            expires, row.PublicResponse ? null : row.Response, row.MessageId);
    }

    internal static void ValidateRegistration(BotCommandRegistration request)
    {
        if (request.Commands is not { Length: <= 20 } || request.Commands.Any(c =>
            c is null || !ValidName(c.Name) || c.Description is not { Length: >= 1 and <= 100 } ||
            string.IsNullOrWhiteSpace(c.Description) || c.Description.Any(char.IsControl) ||
            c.Arguments is not { Length: <= 10 } || c.Arguments.Any(a => a is null || !ValidName(a.Name) || a.Type is not ("string" or "number" or "boolean")) ||
            c.Arguments.Select(a => a.Name).Distinct(StringComparer.Ordinal).Count() != c.Arguments.Length) ||
            request.Commands.Select(c => c.Name).Distinct(StringComparer.Ordinal).Count() != request.Commands.Length)
            throw Invalid();
    }

    internal async Task<BotCommandDefinition[]> RegisterAsync(BotActor actor, BotCommandRegistration request, CancellationToken ct)
    {
        ValidateRegistration(request);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await bots.LockCommunityAsync(actor.CommunityId, ct);
        var bot = await bots.RequireCurrentAsync(actor, ct);
        if (!bot.CommandsEnabled) throw Missing();
        if (bot.ApplicationId is Guid application && await db.BotApplications.AnyAsync(a => a.Id == application && a.CommandDefinitions != null, ct))
            throw new CommunityFailure(409, "This application manages commands for all its installations.");
        await SyncDefinitionsAsync(db, bot.Id, request.Commands, ct);
        bot.LastUsedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return request.Commands;
    }

    internal static async Task SyncDefinitionsAsync(AppDbContext db, Guid bot, BotCommandDefinition[] definitions, CancellationToken ct)
    {
        var existing = await db.BotCommands.Where(c => c.BotId == bot).ToDictionaryAsync(c => c.Name, ct);
        foreach (var definition in definitions)
        {
            if (!existing.Remove(definition.Name, out var command))
            {
                command = new() { BotId = bot, Name = definition.Name };
                db.BotCommands.Add(command);
            }
            command.Definition = JsonSerializer.Serialize(definition);
        }
        db.BotCommands.RemoveRange(existing.Values);
    }

    public async Task<ManagedBotCommand[]> ManageAsync(Guid community, Guid id, Guid user, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var (_, permissions, rank) = await bots.RequireManagerAsync(community, user, ct);
        var bot = await db.BotInstallations.AsNoTracking().SingleOrDefaultAsync(b => b.Id == id && b.CommunityId == community && b.DisabledAt == null && b.CommandsEnabled, ct) ?? throw Missing();
        await bots.RequireDelegationAsync(user, permissions, rank, bot, ct);
        var commands = await db.BotCommands.Where(c => c.BotId == id).OrderBy(c => c.Name).ToArrayAsync(ct);
        await tx.CommitAsync(ct);
        return commands.Select(Managed).ToArray();
    }

    public async Task<ManagedBotCommand> SetPolicyAsync(Guid community, Guid id, string name, Guid user, BotCommandPolicy policy, CancellationToken ct)
    {
        if (!ValidName(name) || policy.RoleIds is not { Length: <= 20 } || policy.ChannelIds is not { Length: <= 50 } ||
            policy.RoleIds.Distinct().Count() != policy.RoleIds.Length || policy.ChannelIds.Distinct().Count() != policy.ChannelIds.Length) throw Invalid();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var (_, permissions, rank) = await bots.RequireManagerAsync(community, user, ct);
        var bot = await db.BotInstallations.SingleOrDefaultAsync(b => b.Id == id && b.CommunityId == community && b.DisabledAt == null && b.CommandsEnabled, ct) ?? throw Missing();
        await bots.RequireDelegationAsync(user, permissions, rank, bot, ct);
        if (policy.ChannelIds.Except(bot.ChannelIds).Any() ||
            await db.CommunityRoles.CountAsync(r => r.CommunityId == community && policy.RoleIds.Contains(r.Id), ct) != policy.RoleIds.Length) throw Invalid();
        var command = await db.BotCommands.SingleOrDefaultAsync(c => c.BotId == id && c.Name == name, ct) ?? throw Missing();
        command.RoleIds = policy.RoleIds;
        command.ChannelIds = policy.ChannelIds;
        CommunityAudit.Add(db, community, user, "bot.command-permissions", id, id);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Managed(command);
    }

    private static bool ValidName(string? value) => value is { Length: >= 1 and <= 32 } && CommandName().IsMatch(value);

    public async Task<AvailableBotCommand[]> AvailableAsync(Guid community, Guid channel, Guid user, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await bots.LockCommunityAsync(community, ct);
        var text = await messages.LockAuthorizedAsync(community, channel, user, ct);
        if (text.Kind != "Text" || !(await ChannelAccess.ResolveAsync(db, community, text, user, ct)).Send) return [];
        var roles = await MemberRolesAsync(community, user, ct);
        var installations = await db.BotInstallations.Where(b => b.CommunityId == community && b.DisabledAt == null && b.CommandsEnabled &&
            b.ExpiresAt > DateTimeOffset.UtcNow && b.ChannelIds.Contains(channel)).ToArrayAsync(ct);
        var result = new List<AvailableBotCommand>();
        foreach (var bot in installations)
        {
            if (!await BotMayUseChannelAsync(bot, text, ct)) continue;
            var commands = await db.BotCommands.Where(c => c.BotId == bot.Id).ToArrayAsync(ct);
            result.AddRange(commands.Where(c => Allowed(c, channel, roles)).Select(c => new AvailableBotCommand(bot.Id, bot.Name, Definition(c))));
        }
        await tx.CommitAsync(ct);
        return result.OrderBy(c => c.Definition.Name).ThenBy(c => c.BotName).ThenBy(c => c.BotId).ToArray();
    }

    public async Task<BotInvocation> InvokeAsync(Guid community, Guid channel, Guid user, BotInvocationRequest request, CancellationToken ct)
    {
        if (request.SourceMessageId.HasValue != request.SourceVersion.HasValue || request.RequestId == Guid.Empty || request.Arguments is not { Count: <= 10 } || !ValidName(request.Command)) throw Invalid();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await bots.LockCommunityAsync(community, ct);
        var text = await messages.LockAuthorizedAsync(community, channel, user, ct);
        if (!(await ChannelAccess.ResolveAsync(db, community, text, user, ct)).Send) throw Missing();
        var bot = await db.BotInstallations.SingleOrDefaultAsync(b => b.Id == request.BotId && b.CommunityId == community &&
            b.DisabledAt == null && b.CommandsEnabled && b.ExpiresAt > DateTimeOffset.UtcNow, ct) ?? throw Missing();
        var command = await db.BotCommands.SingleOrDefaultAsync(c => c.BotId == bot.Id && c.Name == request.Command, ct) ?? throw Missing();
        if (!Allowed(command, channel, await MemberRolesAsync(community, user, ct)) || !await BotMayUseChannelAsync(bot, text, ct)) throw Missing();
        var definition = Definition(command);
        if (request.Arguments.Keys.Except(definition.Arguments.Select(a => a.Name), StringComparer.Ordinal).Any() ||
            definition.Arguments.Any(a => request.Arguments.TryGetValue(a.Name, out var value) ? !Matches(a.Type, value) : a.Required)) throw Invalid();
        if (request.SourceMessageId is Guid source)
        {
            var card = await db.Messages.Where(m => m.Id == source && m.ChannelId == channel && m.BotInstallationId == bot.Id &&
                !m.Deleted && m.Version == request.SourceVersion).Select(m => m.BotCardJson).SingleOrDefaultAsync(ct) ?? throw Missing();
            var action = JsonSerializer.Deserialize<BotCard>(card)!.Actions.SingleOrDefault(a => a.Command == command.Name) ?? throw Missing();
            foreach (var (key, choices) in action.Choices ?? [])
                if (request.Arguments.TryGetValue(key, out var value) && (value.ValueKind != JsonValueKind.String || !choices.Contains(value.GetString()))) throw Invalid();
        }
        var arguments = JsonSerializer.Serialize(new SortedDictionary<string, JsonElement>(request.Arguments, StringComparer.Ordinal));
        var existing = await db.BotInteractions.SingleOrDefaultAsync(i => i.BotId == bot.Id && i.CallerId == user && i.RequestId == request.RequestId, ct);
        if (existing is not null)
        {
            if (existing.SourceMessageId != request.SourceMessageId || existing.SourceVersion != request.SourceVersion || existing.ChannelId != channel || existing.CommandName != command.Name || !JsonElement.DeepEquals(JsonSerializer.Deserialize<JsonElement>(existing.Arguments), JsonSerializer.Deserialize<JsonElement>(arguments)))
                throw new CommunityFailure(409, "The request ID was used for a different command.");
            return Dto(existing);
        }
        var limit = DateTimeOffset.UtcNow.AddHours(-24);
        await db.BotInteractions.Where(i => i.BotId == bot.Id && i.CreatedAt < limit).ExecuteDeleteAsync(ct);
        if (await db.BotInteractions.CountAsync(i => i.BotId == bot.Id, ct) >= 2000)
            throw new CommunityFailure(429, "The bot command queue is full.");
        var row = new BotInteraction { SourceMessageId = request.SourceMessageId, SourceVersion = request.SourceVersion, Id = Guid.NewGuid(), BotId = bot.Id, ChannelId = channel, CallerId = user, RequestId = request.RequestId,
            CreatedAt = DateTimeOffset.UtcNow, CommandName = command.Name, Arguments = arguments, PublicResponse = definition.PublicResponse };
        db.BotInteractions.Add(row);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        streams.Notify(bot.Id);
        return Dto(row);
    }

    public async Task<BotInvocation> StatusAsync(Guid community, Guid channel, Guid user, Guid invocation, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await bots.LockCommunityAsync(community, ct);
        await messages.LockAuthorizedAsync(community, channel, user, ct);
        var since = DateTimeOffset.UtcNow.AddHours(-24);
        var row = await db.BotInteractions.AsNoTracking().SingleOrDefaultAsync(i => i.Id == invocation && i.ChannelId == channel && i.CallerId == user && i.CreatedAt >= since, ct) ?? throw Missing();
        await tx.CommitAsync(ct);
        return Dto(row);
    }

    internal async Task<BotEventPage> EventsAsync(BotActor actor, Guid? after, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await bots.LockCommunityAsync(actor.CommunityId, ct);
        var bot = await bots.RequireCurrentAsync(actor, ct);
        if (!bot.CommandsEnabled) throw Missing();
        var since = DateTimeOffset.UtcNow.AddHours(-24);
        long sequence = 0;
        if (after.HasValue)
            sequence = await db.BotInteractions.Where(i => i.BotId == bot.Id && i.Id == after && i.CreatedAt >= since)
                .Select(i => (long?)i.Sequence).SingleOrDefaultAsync(ct) ?? throw new CommunityFailure(410, "The event cursor has expired.");
        var rows = await db.BotInteractions.AsNoTracking().Where(i => i.BotId == bot.Id && i.Sequence > sequence && i.CreatedAt >= since)
            .OrderBy(i => i.Sequence).Take(50).ToArrayAsync(ct);
        var responseDeadline = DateTimeOffset.UtcNow.AddMinutes(-15);
        IntegrationMetrics.ObserveQueue(await db.BotInteractions.CountAsync(i => i.BotId == bot.Id && i.CreatedAt > responseDeadline && i.Response == null, ct));
        var events = new List<BotEvent>();
        foreach (var row in rows)
        {
            if (row.CreatedAt.AddMinutes(15) <= DateTimeOffset.UtcNow || row.Response is not null || !await MayDeliverAsync(bot, row, ct)) continue;
            events.Add(new(row.Id, row.ChannelId, row.CallerId, row.CommandName, JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(row.Arguments)!, row.CreatedAt.AddMinutes(15), row.SourceMessageId, row.SourceVersion));
        }
        await tx.CommitAsync(ct);
        return new(events.ToArray(), rows.LastOrDefault()?.Id ?? after);
    }

    internal async Task<BotInvocation> RespondAsync(BotActor actor, Guid id, string content, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(content) || content.Length > 4000 || content.Any(c => char.IsControl(c) && c is not '\n' and not '\r' and not '\t')) throw Invalid();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await bots.LockCommunityAsync(actor.CommunityId, ct);
        var bot = await bots.RequireCurrentAsync(actor, ct);
        if (!bot.CommandsEnabled) throw Missing();
        var row = await db.BotInteractions.SingleOrDefaultAsync(i => i.BotId == bot.Id && i.Id == id, ct) ?? throw Missing();
        if (!await MayDeliverAsync(bot, row, ct)) throw Missing();
        if (row.Response is not null)
        {
            if (row.Response != content) throw new CommunityFailure(409, "The bot already answered this invocation.");
            return Dto(row);
        }
        if (row.CreatedAt.AddMinutes(15) <= DateTimeOffset.UtcNow) throw new CommunityFailure(410, "The bot invocation has expired.");
        if (row.PublicResponse) row.MessageId = (await bots.PostLockedAsync(bot, row.ChannelId, row.Id, content, ct)).Id;
        row.Response = content;
        bot.LastUsedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Dto(row);
    }

    private async Task<bool> MayDeliverAsync(BotInstallation bot, BotInteraction row, CancellationToken ct)
    {
        var channel = await db.TextChannels.AsNoTracking().SingleOrDefaultAsync(c => c.CommunityId == bot.CommunityId && c.Id == row.ChannelId, ct);
        if (channel is null || !await BotMayUseChannelAsync(bot, channel, ct) ||
            !(await ChannelAccess.ResolveAsync(db, bot.CommunityId, channel, row.CallerId, ct)).Send) return false;
        var command = await db.BotCommands.AsNoTracking().SingleOrDefaultAsync(c => c.BotId == bot.Id && c.Name == row.CommandName, ct);
        return command is not null && Allowed(command, row.ChannelId, await MemberRolesAsync(bot.CommunityId, row.CallerId, ct));
    }

    private async Task<bool> BotMayUseChannelAsync(BotInstallation bot, TextChannel channel, CancellationToken ct) =>
        channel.Kind == "Text" && bot.ChannelIds.Contains(channel.Id) &&
        await db.CommunityRoles.AnyAsync(r => r.Id == bot.RoleId && r.CommunityId == bot.CommunityId, ct) &&
        (await ChannelAccess.ResolveRolesAsync(db, bot.CommunityId, channel.Id, channel.CategoryId, false, [bot.RoleId], ct)).View;

    private static bool Allowed(BotCommand command, Guid channel, Guid[] roles) =>
        (command.ChannelIds.Length == 0 || command.ChannelIds.Contains(channel)) &&
        (command.RoleIds.Length == 0 || command.RoleIds.Intersect(roles).Any());

    private Task<Guid[]> MemberRolesAsync(Guid community, Guid user, CancellationToken ct) =>
        db.MemberRoles.Where(r => r.CommunityId == community && r.UserId == user).Select(r => r.RoleId)
            .Union(db.CommunityRoles.Where(r => r.Id == community).Select(r => r.Id)).ToArrayAsync(ct);

    private static bool Matches(string type, JsonElement value) => type switch
    {
        "string" => value.ValueKind == JsonValueKind.String && value.GetString()!.Length <= 1000,
        "number" => value.ValueKind == JsonValueKind.Number && value.TryGetDouble(out var number) && double.IsFinite(number),
        "boolean" => value.ValueKind is JsonValueKind.True or JsonValueKind.False,
        _ => false,
    };
}
