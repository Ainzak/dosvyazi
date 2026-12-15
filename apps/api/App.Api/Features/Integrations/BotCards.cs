using System.Text.Json;
using App.Api.Features.Communities;
using App.Api.Features.Messages;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Integrations;

public sealed record BotAction(string Label, string Command, Dictionary<string, string[]>? Choices = null);
public sealed record BotCard(string Title, BotAction[] Actions, string? Description = null);
public sealed record BotMessageEdit(long ExpectedVersion, string Content, BotCard? Card = null);

public sealed partial class BotService
{
    private async Task<string?> ValidateCardAsync(BotInstallation bot, BotCard? card, CancellationToken ct)
    {
        if (card == null) return null;
        static CommunityFailure Invalid() => new(422, "Invalid card or command.");
        static bool Label(string? s, int max) => !string.IsNullOrWhiteSpace(s) && s.Length <= max && !s.Any(char.IsControl);
        if (!Label(card.Title, 100) || card.Description is { Length: > 500 } || card.Actions is not { Length: <= 5 }
            || card.Actions.Any(a => a == null || !Label(a.Label, 48) || !Label(a.Command, 32))
            || card.Actions.DistinctBy(a => a.Command).Count() != card.Actions.Length) throw Invalid();
        if (card.Actions.Length > 0 && !bot.CommandsEnabled) throw Invalid();
        foreach (var action in card.Actions)
        {
            var command = await db.BotCommands.SingleOrDefaultAsync(c => c.BotId == bot.Id && c.Name == action.Command, ct) ?? throw Invalid();
            var arguments = JsonSerializer.Deserialize<BotCommandDefinition>(command.Definition)!.Arguments;
            foreach (var (key, values) in action.Choices ?? [])
                if (!arguments.Any(a => a.Name == key && a.Type == "string") || values is not { Length: >= 1 and <= 20 } ||
                    values.Any(v => !Label(v, 64)) || values.Distinct().Count() != values.Length) throw Invalid();
        }
        var json = JsonSerializer.Serialize(card);
        if (json.Length > 8192) throw Invalid();
        return json;
    }

    internal async Task<MessageDto> EditAsync(BotActor actor, Guid channel, Guid id, BotMessageEdit request, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(request.Content) || request.Content.Length > 4000 ||
            request.Content.Any(c => char.IsControl(c) && c is not '\n' and not '\r' and not '\t'))
            throw new CommunityFailure(422, "Invalid message.");
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await LockCommunityAsync(actor.CommunityId, ct);
        var bot = await RequireCurrentAsync(actor, ct);
        if (!bot.SendMessages || !bot.ChannelIds.Contains(channel)) throw Missing();
        var text = await db.TextChannels.FromSqlInterpolated($"SELECT * FROM \"TextChannels\" WHERE \"Id\" = {channel} AND \"CommunityId\" = {actor.CommunityId} FOR UPDATE")
            .SingleOrDefaultAsync(ct) ?? throw Missing();
        if (text.Kind != "Text" || !(await ChannelAccess.ResolveRolesAsync(db, actor.CommunityId, channel, text.CategoryId, false, [bot.RoleId], ct)).Send) throw Missing();
        var message = await db.Messages.SingleOrDefaultAsync(m => m.ChannelId == channel && m.Id == id && m.BotInstallationId == bot.Id && !m.Deleted, ct) ?? throw Missing();
        var card = await ValidateCardAsync(bot, request.Card, ct);
        if (message.Version != request.ExpectedVersion)
        {
            if (request.ExpectedVersion == message.Version - 1 && message.Content == request.Content && message.BotCardJson == card)
                return MessageService.Dto(message);
            throw new CommunityFailure(409, "Message changed.");
        }
        message.Content = request.Content;
        message.BotCardJson = card;
        message.Version++;
        message.UpdatedAt = DateTimeOffset.UtcNow;
        var change = new ChannelEvent { Id = Guid.NewGuid(), Message = message, ChannelId = channel, Sequence = checked(++text.LastSequence),
            Kind = "message.edited", CreatedAt = message.UpdatedAt.Value };
        db.ChannelEvents.Add(change);
        db.OutboxEntries.Add(new OutboxEntry { Id = Guid.NewGuid(), Event = change });
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return MessageService.Dto(message);
    }
}
