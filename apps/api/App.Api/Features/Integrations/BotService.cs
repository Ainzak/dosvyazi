using System.ComponentModel.DataAnnotations;
using System.Globalization;
using System.Security.Cryptography;
using App.Api.Features.Communities;
using App.Api.Features.Messages;
using App.Api.Features.Navigation;
using App.Api.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Integrations;

public sealed record BotSettings(Guid RoleId, Guid[] ChannelIds, bool ReadStructure, bool SendMessages,
    bool PlanChanges = false, bool ApplyChanges = false, Guid[]? AutomaticCategoryIds = null, bool CommandsEnabled = false);
public sealed record CreateBotRequest(Guid RequestId, [Required, StringLength(40, MinimumLength = 2)] string Name, [Required] BotSettings Settings);
public sealed record BotDto(Guid Id, string Name, BotSettings Settings, DateTimeOffset ExpiresAt, DateTimeOffset? LastUsedAt, bool Disabled, Guid? ApplicationId = null);
public sealed record BotCredential(BotDto Bot, string? Token);
public sealed record BotPostRequest([Required, StringLength(4000, MinimumLength = 1)] string Content, BotCard? Card = null);
public sealed record BotStructure(string Revision, BotCategory[] Categories, BotChannel[] Channels, bool CanCreateAtRoot = false);
public sealed record BotCategory(Guid Id, string Name, bool CanCreate);
public sealed record BotChannel(Guid Id, string Name, string Kind, Guid? CategoryId);
internal sealed record BotActor(Guid Id, Guid CommunityId, int TokenVersion, int ApplicationVersion = 0, Guid? GrantId = null);

public sealed partial class BotService(AppDbContext db, IntegrationAvailability availability)
{
    private static CommunityFailure Missing() => new(404, "Integration or channel is unavailable.");
    private static BotDto Dto(BotInstallation bot) => new(bot.Id, bot.Name,
        new(bot.RoleId, bot.ChannelIds, bot.ReadStructure, bot.SendMessages, bot.PlanChanges, bot.ApplyChanges, bot.AutomaticCategoryIds, bot.CommandsEnabled),
        bot.ExpiresAt, bot.LastUsedAt, bot.DisabledAt.HasValue, bot.ApplicationId);

    internal async Task<Community> LockCommunityAsync(Guid id, CancellationToken ct)
    {
        if (!availability.Allows(id)) throw Missing();
        return await db.Communities.FromSqlInterpolated($"SELECT * FROM \"Communities\" WHERE \"Id\" = {id} FOR UPDATE")
            .SingleOrDefaultAsync(ct) ?? throw Missing();
    }

    internal async Task<Community> RequireOwnerAsync(Guid community, Guid user, CancellationToken ct)
    {
        var row = await LockCommunityAsync(community, ct);
        if (row.OwnerId != user || !await db.Memberships.AnyAsync(m => m.CommunityId == community && m.UserId == user && m.Status == "Active", ct))
            throw Missing();
        return row;
    }

    internal const int AdministratorPermissions = ChannelAccess.ManageRoles | ChannelAccess.ManageChannels;

    internal async Task<(Community Community, int Permissions, int Rank)> RequireManagerAsync(Guid community, Guid user, CancellationToken ct)
    {
        var row = await LockCommunityAsync(community, ct);
        var (permissions, rank) = await ChannelAccess.BaseAsync(db, community, user, ct);
        if ((permissions & AdministratorPermissions) != AdministratorPermissions) throw Missing();
        return (row, permissions, rank);
    }

    internal async Task<bool> CanDelegateAsync(Guid community, Guid user, int permissions, int rank, BotSettings settings, CancellationToken ct)
    {
        if (rank == int.MaxValue) return true;
        if (settings.ReadStructure || settings.PlanChanges || settings.ApplyChanges ||
            settings.AutomaticCategoryIds is { Length: > 0 } || settings.ChannelIds is not { Length: <= 50 })
            return false;
        if (!await db.CommunityRoles.AsNoTracking().AnyAsync(r => r.CommunityId == community && r.Id == settings.RoleId &&
            r.Rank < rank && (r.Grants & ~permissions) == 0, ct)) return false;
        var channels = await db.TextChannels.AsNoTracking().Where(c => c.CommunityId == community && c.Kind == "Text" &&
            settings.ChannelIds.Contains(c.Id)).ToArrayAsync(ct);
        if (channels.Length != settings.ChannelIds.Length) return false;
        var needed = settings.SendMessages ? ChannelAccess.View | ChannelAccess.Send : ChannelAccess.View;
        foreach (var channel in channels)
            if (!(await ChannelAccess.ResolveAsync(db, community, channel, user, ct)).Has(needed)) return false;
        return true;
    }

    internal async Task RequireDelegationAsync(Guid community, Guid user, int permissions, int rank, BotSettings settings, CancellationToken ct)
    {
        if (!await CanDelegateAsync(community, user, permissions, rank, settings, ct))
            throw new CommunityFailure(403, "You can manage bots only within your role and channel permissions.");
    }

    internal Task RequireDelegationAsync(Guid user, int permissions, int rank, BotInstallation bot, CancellationToken ct) =>
        RequireDelegationAsync(bot.CommunityId, user, permissions, rank, Dto(bot).Settings, ct);

    internal async Task SetSettingsAsync(BotInstallation bot, BotSettings settings, CancellationToken ct)
    {
        var channels = settings.ChannelIds;
        if (channels is null || channels.Length > 50 || channels.Distinct().Count() != channels.Length ||
            !await db.CommunityRoles.AnyAsync(r => r.CommunityId == bot.CommunityId && r.Id == settings.RoleId, ct) ||
            await db.TextChannels.CountAsync(c => c.CommunityId == bot.CommunityId && c.Kind == "Text" && channels.Contains(c.Id), ct) != channels.Length)
            throw new CommunityFailure(422, "Choose a role and up to 50 text channels from this community.");
        if (bot.ApplicationId is Guid applicationId)
        {
            var app = await db.BotApplications.AsNoTracking().SingleAsync(a => a.Id == applicationId, ct);
            if (settings.PlanChanges || settings.ApplyChanges || settings.ReadStructure && !app.ReadStructure ||
                settings.SendMessages && !app.SendMessages || settings.CommandsEnabled && !app.CommandsEnabled)
                throw new CommunityFailure(422, "Choose permissions requested by the application.");
        }
        bot.RoleId = settings.RoleId;
        bot.ChannelIds = channels.Order().ToArray();
        bot.ReadStructure = settings.ReadStructure;
        bot.SendMessages = settings.SendMessages;
        bot.CommandsEnabled = settings.CommandsEnabled;
        var categories = settings.AutomaticCategoryIds ?? [];
        if ((settings.PlanChanges && !settings.ReadStructure) || (settings.ApplyChanges && !settings.PlanChanges) || (categories.Length > 0 && !settings.ApplyChanges) ||
            categories.Length > 20 || categories.Distinct().Count() != categories.Length ||
            await db.Categories.CountAsync(c => c.CommunityId == bot.CommunityId && categories.Contains(c.Id), ct) != categories.Length)
            throw new CommunityFailure(422, "Choose valid automatic categories and enable both planning and applying changes.");
        bot.PlanChanges = settings.PlanChanges;
        bot.ApplyChanges = settings.ApplyChanges;
        bot.AutomaticCategoryIds = categories.Order().ToArray();
    }

    private static string IssueToken(BotInstallation bot)
    {
        var token = $"{bot.Id:D}.{Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32))}";
        bot.TokenHash = BotAuthentication.Hash(token);
        bot.ExpiresAt = DateTimeOffset.UtcNow.AddDays(90);
        return token;
    }

    public async Task<BotDto[]> ListAsync(Guid community, Guid user, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var (_, permissions, rank) = await RequireManagerAsync(community, user, ct);
        var bots = await db.BotInstallations.AsNoTracking().Where(b => b.CommunityId == community).OrderBy(b => b.Name).ThenBy(b => b.Id).ToArrayAsync(ct);
        var visible = new List<BotDto>(bots.Length);
        foreach (var bot in bots)
            if (await CanDelegateAsync(community, user, permissions, rank, Dto(bot).Settings, ct)) visible.Add(Dto(bot));
        await tx.CommitAsync(ct);
        return visible.ToArray();
    }

    public async Task<BotCredential> CreateAsync(Guid community, Guid user, CreateBotRequest request, CancellationToken ct)
    {
        var name = request.Name.Trim();
        if (request.RequestId == Guid.Empty || name.Length < 2 || name.Any(char.IsControl))
            throw new CommunityFailure(422, "Use a request ID and a bot name of 2–40 characters.");
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var (_, permissions, rank) = await RequireManagerAsync(community, user, ct);
        await RequireDelegationAsync(community, user, permissions, rank, request.Settings, ct);
        var existing = await db.BotInstallations.SingleOrDefaultAsync(b => b.CommunityId == community && b.RequestId == request.RequestId, ct);
        if (existing is not null)
        {
            await RequireDelegationAsync(user, permissions, rank, existing, ct);
            if (existing.Name != name || request.Settings.ChannelIds is null ||
                !existing.ChannelIds.SequenceEqual(request.Settings.ChannelIds.Order()) || existing.RoleId != request.Settings.RoleId ||
                existing.ReadStructure != request.Settings.ReadStructure || existing.SendMessages != request.Settings.SendMessages ||
                existing.PlanChanges != request.Settings.PlanChanges || existing.ApplyChanges != request.Settings.ApplyChanges ||
                existing.CommandsEnabled != request.Settings.CommandsEnabled ||
                !existing.AutomaticCategoryIds.SequenceEqual((request.Settings.AutomaticCategoryIds ?? []).Order()))
                throw new CommunityFailure(409, "This request ID was already used with different settings.");
            return new(Dto(existing), null);
        }
        if (await db.BotInstallations.CountAsync(b => b.CommunityId == community, ct) >= 100)
            throw new CommunityFailure(409, "This community has reached its integration limit.");
        var bot = new BotInstallation { Id = Guid.NewGuid(), CommunityId = community, RequestId = request.RequestId, Name = name };
        await SetSettingsAsync(bot, request.Settings, ct);
        var token = IssueToken(bot);
        db.BotInstallations.Add(bot);
        CommunityAudit.Add(db, community, user, "bot.created", bot.Id);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return new(Dto(bot), token);
    }

    public async Task<BotCredential> UpdateAsync(Guid community, Guid id, Guid user, string action, BotSettings? settings, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var (scope, permissions, rank) = await RequireManagerAsync(community, user, ct);
        var bot = await db.BotInstallations.SingleOrDefaultAsync(b => b.CommunityId == community && b.Id == id, ct) ?? throw Missing();
        await RequireDelegationAsync(user, permissions, rank, bot, ct);
        if (bot.DisabledAt.HasValue)
        {
            if (action == "disabled") return new(Dto(bot), null);
            throw Missing();
        }
        string? token = null;
        switch (action)
        {
            case "settings":
                await RequireDelegationAsync(community, user, permissions, rank, settings!, ct);
                await SetSettingsAsync(bot, settings!, ct);
                scope.PolicyVersion = checked(scope.PolicyVersion + 1);
                break;
            case "rotated":
                if (bot.ApplicationId.HasValue) throw new CommunityFailure(409, "The application operator manages this bot's key.");
                bot.TokenVersion = checked(bot.TokenVersion + 1);
                token = IssueToken(bot);
                break;
            case "disabled":
                bot.DisabledAt = DateTimeOffset.UtcNow;
                bot.TokenHash = "";
                break;
            default: throw new ArgumentOutOfRangeException(nameof(action));
        }
        CommunityAudit.Add(db, community, user, $"bot.{action}", bot.Id);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return new(Dto(bot), token);
    }

    internal async Task<BotInstallation> RequireCurrentAsync(BotActor actor, CancellationToken ct, bool ownerTest = false)
    {
        var bot = await db.BotInstallations.SingleOrDefaultAsync(b => b.CommunityId == actor.CommunityId && b.Id == actor.Id, ct);
        if (bot is null || bot.DisabledAt.HasValue ||
            (actor.GrantId is null && (bot.TokenVersion != actor.TokenVersion || bot.ExpiresAt <= DateTimeOffset.UtcNow)))
            throw new CommunityFailure(401, "Invalid integration credential.");
        if (actor.GrantId is Guid grantId && (bot.ApplicationId.HasValue ||
            !await db.McpGrants.AnyAsync(g => g.Id == grantId && g.BotId == bot.Id && g.CommunityId == bot.CommunityId &&
                g.RevokedAt == null && g.ExpiresAt > DateTimeOffset.UtcNow &&
                db.Users.Any(u => u.Id == g.UserId && u.SecurityStamp == g.SecurityStamp) &&
                db.Communities.Any(c => c.Id == g.CommunityId && c.OwnerId == g.UserId) &&
                db.Memberships.Any(m => m.CommunityId == g.CommunityId && m.UserId == g.UserId && m.Status == "Active"), ct)))
            throw new CommunityFailure(401, "Invalid integration credential.");
        if (bot.ApplicationId is Guid applicationId && !ownerTest &&
            !await db.BotApplications.AnyAsync(a => a.Id == applicationId && a.TokenVersion == actor.ApplicationVersion && a.ExpiresAt > DateTimeOffset.UtcNow, ct))
            throw new CommunityFailure(401, "Invalid integration credential.");
        if (!await db.CommunityRoles.AnyAsync(r => r.CommunityId == bot.CommunityId && r.Id == bot.RoleId, ct))
            throw new CommunityFailure(403, "The integration role is unavailable.");
        return bot;
    }

    internal async Task<BotStructure> StructureAsync(BotActor actor, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var community = await LockCommunityAsync(actor.CommunityId, ct);
        var bot = await RequireCurrentAsync(actor, ct);
        if (!bot.ReadStructure) throw new CommunityFailure(403, "The integration cannot read community structure.");
        var visible = new List<BotChannel>();
        var channels = await db.TextChannels.AsNoTracking().Where(c => c.CommunityId == community.Id && c.ParentChannelId == null).OrderBy(c => c.Name).ThenBy(c => c.Id)
            .Select(c => new BotChannel(c.Id, c.Name, c.Kind, c.CategoryId)).ToArrayAsync(ct);
        var voice = await db.VoiceRooms.AsNoTracking().Where(c => c.CommunityId == community.Id && c.TemporaryEndsAt == null).OrderBy(c => c.Name).ThenBy(c => c.ChannelId)
            .Select(c => new BotChannel(c.ChannelId, c.Name, "Voice", c.CategoryId)).ToArrayAsync(ct);
        foreach (var channel in channels.Concat(voice))
            if ((await ChannelAccess.ResolveRolesAsync(db, community.Id, channel.Id, channel.CategoryId, channel.Kind == "Voice", [bot.RoleId], ct)).View)
                visible.Add(channel);
        var categoryIds = visible.Where(c => c.CategoryId.HasValue).Select(c => c.CategoryId!.Value).ToHashSet();
        var categories = new List<BotCategory>();
        foreach (var category in await db.Categories.AsNoTracking().Where(c => c.CommunityId == community.Id).OrderBy(c => c.Name).ThenBy(c => c.Id).ToArrayAsync(ct))
        {
            var access = await ChannelAccess.ResolveRolesAsync(db, community.Id, Guid.Empty, category.Id, false, [bot.RoleId], ct);
            if (access.View || categoryIds.Contains(category.Id))
                categories.Add(new(category.Id, category.Name, bot.PlanChanges && access.Has(ChannelAccess.View | ChannelAccess.ManageChannels)));
        }
        var root = await ChannelAccess.ResolveRolesAsync(db, community.Id, Guid.Empty, null, false, [bot.RoleId], ct);
        await MarkUsedAsync(bot, ct);
        await tx.CommitAsync(ct);
        return new(community.PolicyVersion.ToString(CultureInfo.InvariantCulture), categories.ToArray(), visible.ToArray(),
            bot.PlanChanges && root.Has(ChannelAccess.View | ChannelAccess.ManageChannels));
    }

    internal async Task<MessageDto> PostAsync(BotActor? actor, Guid community, Guid id, Guid channel, Guid request, string content, Guid? owner, CancellationToken ct, BotCard? card = null)
    {
        if (request == Guid.Empty || string.IsNullOrWhiteSpace(content) || content.Length > 4000 ||
            content.Any(character => char.IsControl(character) && character is not '\n' and not '\r' and not '\t'))
            throw new CommunityFailure(400, "Use a UUID idempotency key and 1–4000 characters of text.");
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        if (owner is Guid user)
        {
            var (_, permissions, rank) = await RequireManagerAsync(community, user, ct);
            var existing = await db.BotInstallations.SingleOrDefaultAsync(b => b.CommunityId == community && b.Id == id, ct) ?? throw Missing();
            await RequireDelegationAsync(user, permissions, rank, existing, ct);
        }
        else await LockCommunityAsync(community, ct);
        if (actor is null)
        {
            var installation = await db.BotInstallations.SingleOrDefaultAsync(b => b.CommunityId == community && b.Id == id, ct) ?? throw Missing();
            actor = new(id, community, installation.TokenVersion);
        }
        var bot = await RequireCurrentAsync(actor, ct, owner.HasValue);
        var message = await PostLockedAsync(bot, channel, request, content, ct, card);
        await MarkUsedAsync(bot, ct);
        await tx.CommitAsync(ct);
        return MessageService.Dto(message);
    }

    internal async Task<Message> PostLockedAsync(BotInstallation bot, Guid channel, Guid request, string content, CancellationToken ct, BotCard? card = null)
    {
        var community = bot.CommunityId;
        if (!bot.SendMessages) throw new CommunityFailure(403, "The integration cannot send messages.");
        if (!bot.ChannelIds.Contains(channel)) throw Missing();
        var text = await db.TextChannels.FromSqlInterpolated($"SELECT * FROM \"TextChannels\" WHERE \"Id\" = {channel} AND \"CommunityId\" = {community} FOR UPDATE")
            .SingleOrDefaultAsync(ct) ?? throw Missing();
        if (text.Kind != "Text") throw Missing();
        var access = await ChannelAccess.ResolveRolesAsync(db, community, channel, text.CategoryId, false, [bot.RoleId], ct);
        if (!access.View) throw Missing();
        if (!access.Send) throw new CommunityFailure(403, "The integration cannot send messages in this channel.");
        var json = await ValidateCardAsync(bot, card, ct);
        var hash = BotAuthentication.Hash(json == null ? content : content + "\0" + json);
        var message = await db.Messages.SingleOrDefaultAsync(m => m.ChannelId == channel && m.BotInstallationId == bot.Id && m.ClientMessageId == request, ct);
        if (message is null)
        {
            var now = DateTimeOffset.UtcNow;
            var limit = await db.Communities.Where(c => c.Id == community).Select(c => c.BotMessagesPerMinute).SingleAsync(ct);
            if (limit.HasValue && await db.Messages.CountAsync(m => m.BotInstallationId == bot.Id && m.CreatedAt > now.AddMinutes(-1), ct) >= limit.Value)
                throw new CommunityFailure(429, "This bot has reached its message limit.");
            message = new Message
            {
                Id = Guid.NewGuid(), ChannelId = channel, BotInstallationId = bot.Id, BotAuthorName = bot.Name,
                ClientMessageId = request, Sequence = checked(++text.LastSequence), Content = content,
                BotCardJson = json, OriginalContentHash = hash, CreatedAt = now.AddTicks(-(now.Ticks % 10)),
            };
            await MessageNavigation.ChannelAsync(db, text, message, ct);
            MessageService.EnqueueCreated(db, message);
        }
        else if (message.OriginalContentHash != hash)
            throw new CommunityFailure(409, "This idempotency key was already used with different text.");
        return message;
    }

    private async Task MarkUsedAsync(BotInstallation bot, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        if (!bot.LastUsedAt.HasValue || bot.LastUsedAt < now.AddMinutes(-1)) bot.LastUsedAt = now;
        await db.SaveChangesAsync(ct);
    }
}
