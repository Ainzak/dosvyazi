using App.Api.Features.Communities;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Integrations;

public sealed record BotLimits(int? MessagesPerMinute, int? PlansPerHour);
public sealed record VisibleResource(Guid Id, string Name, string Kind, bool Send, bool Connect, bool Speak, bool Camera, bool Screen);
public sealed record RolePreview(string Revision, Guid RoleId, VisibleResource[] Channels);

public sealed partial class ChangePlanService
{
    public async Task<BotLimits> LimitsAsync(Guid community, Guid user, BotLimits? update, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var scope = await bots.RequireOwnerAsync(community, user, ct);
        if (update != null)
        {
            if (update.MessagesPerMinute is < 1 or > 120 || update.PlansPerHour is < 1 or > 250)
                throw new CommunityFailure(422, "Choose 1–120 messages and 1–250 plans, or leave limits blank.");
            if (scope.BotMessagesPerMinute != update.MessagesPerMinute || scope.BotPlansPerHour != update.PlansPerHour)
            {
                scope.BotMessagesPerMinute = update.MessagesPerMinute;
                scope.BotPlansPerHour = update.PlansPerHour;
                CommunityAudit.Add(db, community, user, "bot.limits-updated", community);
                await db.SaveChangesAsync(ct);
            }
        }
        await tx.CommitAsync(ct);
        return new(scope.BotMessagesPerMinute, scope.BotPlansPerHour);
    }

    public async Task<RolePreview> OwnerViewAsync(Guid community, Guid user, Guid role, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var scope = await bots.RequireOwnerAsync(community, user, ct);
        return await RoleViewAsync(scope, role, null, ct);
    }

    internal async Task<RolePreview> BotViewAsync(BotActor actor, Guid role, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var scope = await bots.LockCommunityAsync(actor.CommunityId, ct);
        var bot = await bots.RequireCurrentAsync(actor, ct);
        await RolesAsync(bot, ct);
        return await RoleViewAsync(scope, role, bot.RoleId, ct);
    }

    // Bulk load a bounded policy snapshot. Never include threads, temporary rooms or an inaccessible parent name.
    private async Task<RolePreview> RoleViewAsync(Community scope, Guid role, Guid? observer, CancellationToken ct)
    {
        var id = scope.Id;
        Guid[] selected = [id, role, observer ?? role];
        var roles = await db.CommunityRoles.AsNoTracking().Where(r => r.CommunityId == id && selected.Contains(r.Id)).ToArrayAsync(ct);
        if (!roles.Any(r => r.Id == role)) throw Missing();
        var categories = await db.CategoryRoleRules.Where(r => r.CommunityId == id && selected.Contains(r.RoleId))
            .Select(r => new ResourceRule(r.CategoryId, r.RoleId, r.Allow, r.Deny)).ToArrayAsync(ct);
        var text = await db.ChannelRoleRules.Where(r => r.CommunityId == id && selected.Contains(r.RoleId))
            .Select(r => new ResourceRule(r.ChannelId, r.RoleId, r.Allow, r.Deny)).ToArrayAsync(ct);
        var voice = await db.VoiceRoleRules.Where(r => r.CommunityId == id && selected.Contains(r.RoleId))
            .Select(r => new ResourceRule(r.ChannelId, r.RoleId, r.Allow, r.Deny)).ToArrayAsync(ct);
        var channels = await db.TextChannels.Where(c => c.CommunityId == id && c.ParentChannelId == null)
            .Select(c => new BotChannel(c.Id, c.Name, c.Kind, c.CategoryId)).ToListAsync(ct);
        channels.AddRange(await db.VoiceRooms.Where(c => c.CommunityId == id && c.TemporaryEndsAt == null)
            .Select(c => new BotChannel(c.ChannelId, c.Name, "Voice", c.CategoryId)).ToArrayAsync(ct));
        var result = new List<VisibleResource>();
        foreach (var channel in channels.OrderBy(c => c.Name).ThenBy(c => c.Id))
        {
            var audio = channel.Kind == "Voice";
            EffectiveChannelAccess For(Guid who) => ChannelAccess.Evaluate(
                roles.Where(r => r.Id == id || r.Id == who).ToArray(),
                categories.Where(r => r.ResourceId == channel.CategoryId && (r.RoleId == id || r.RoleId == who)).ToArray(),
                (audio ? voice : text).Where(r => r.ResourceId == channel.Id && (r.RoleId == id || r.RoleId == who)).ToArray(), audio);
            var view = For(role);
            if (!view.View || observer.HasValue && !For(observer.Value).View) continue;
            result.Add(new(channel.Id, channel.Name, channel.Kind, !audio && view.Send, audio && view.Connect,
                audio && view.Speak, audio && view.UseCamera, audio && view.ShareScreen));
        }
        return new(Revision(scope.PolicyVersion), role, result.ToArray());
    }

    private async Task<StructureChange[]> InverseAsync(Community scope, BotInstallation bot, BotActor actor, Guid sourceId, CancellationToken ct)
    {
        var plan = await FindPlanAsync(scope.Id, sourceId, ct);
        if (plan.BotId != bot.Id || plan.McpGrantId != actor.GrantId) throw Missing();
        if (plan.AppliedRevision != scope.PolicyVersion) throw Stale();
        var changes = ReadChanges(plan);
        if (changes.Any(c => c.Op is not ("renameCategory" or "renameChannel" or "moveChannel" or "setRule")))
            throw new CommunityFailure(422, "Only renames, moves and permission rules can be rolled back.");
        var reverse = changes.Reverse().Select(c => new StructureOperation(c.Op,
            c.Op.StartsWith("rename", StringComparison.Ordinal) ? c.PreviousName : null, null, c.ResourceId,
            c.Op == "moveChannel" ? c.PreviousCategoryId : null, null, null,
            RoleId: c.Rule?.RoleId, Permission: c.Rule?.Permission, Decision: c.Rule?.Before)).ToArray();
        var normalized = await NormalizeAsync(scope, bot, reverse, ct);
        return normalized.Select(c => c with { RollbackOf = plan.Id }).ToArray();
    }
}
