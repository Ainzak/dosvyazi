using App.Api.Features.Communities;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Integrations;

public sealed record BotRoleList(CommunityRole[] Roles);
public sealed record RoleAccess(Guid RoleId, Guid ChannelId, EffectiveChannelAccess Effective, int BaseGrants,
    ResourceRule[] Category, ResourceRule[] Channel);
public sealed record RoleRuleChange(Guid RoleId, string Role, string Permission, string Before, string After, int Bit);

public sealed partial class ChangePlanService
{
    private static CommunityFailure Forbidden() => new(403, "The bot needs a higher role with Manage Roles and Manage Channels.");

    private async Task<CommunityRole[]> RolesAsync(BotInstallation bot, CancellationToken ct)
    {
        if (!bot.ReadStructure) throw Forbidden();
        var roles = await db.CommunityRoles.AsNoTracking().Where(r => r.CommunityId == bot.CommunityId).OrderByDescending(r => r.Rank).ToArrayAsync(ct);
        var access = await ChannelAccess.ResolveRolesAsync(db, bot.CommunityId, Guid.Empty, null, false, [bot.RoleId], ct);
        if (!access.Has(Manage | ChannelAccess.ManageRoles)) throw Forbidden();
        return roles;
    }

    internal async Task<BotRoleList> ListRolesAsync(BotActor actor, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await bots.LockCommunityAsync(actor.CommunityId, ct);
        return new(await RolesAsync(await bots.RequireCurrentAsync(actor, ct), ct));
    }

    internal async Task<RoleAccess> ExplainAsync(BotActor actor, Guid roleId, Guid channelId, CancellationToken ct)
    {
        var id = actor.CommunityId;
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await bots.LockCommunityAsync(id, ct);
        var bot = await bots.RequireCurrentAsync(actor, ct);
        var roles = await RolesAsync(bot, ct);
        if (!roles.Any(r => r.Id == roleId)) throw Missing();
        var channel = await db.TextChannels.Where(c => c.CommunityId == id && c.Id == channelId && c.ParentChannelId == null)
            .Select(c => new BotChannel(c.Id, c.Name, c.Kind, c.CategoryId)).SingleOrDefaultAsync(ct)
            ?? await db.VoiceRooms.Where(c => c.CommunityId == id && c.ChannelId == channelId && c.TemporaryEndsAt == null)
                .Select(c => new BotChannel(c.ChannelId, c.Name, "Voice", c.CategoryId)).SingleOrDefaultAsync(ct) ?? throw Missing();
        var voice = channel.Kind == "Voice";
        await RequireManageAsync(id, bot.RoleId, channelId, channel.CategoryId, voice, ct);
        var effective = await ChannelAccess.ResolveRolesAsync(db, id, channelId, channel.CategoryId, voice, [roleId], ct);
        var grants = roles.Where(r => r.Id == roleId || r.Id == id).Aggregate(0, (v, r) => v | r.Grants);
        var category = await db.CategoryRoleRules.Where(r => r.CommunityId == id && r.CategoryId == channel.CategoryId && (r.RoleId == roleId || r.RoleId == id))
            .Select(r => new ResourceRule(r.CategoryId, r.RoleId, r.Allow, r.Deny)).ToArrayAsync(ct);
        var rules = voice ? await db.VoiceRoleRules.Where(r => r.CommunityId == id && r.ChannelId == channelId && (r.RoleId == roleId || r.RoleId == id))
            .Select(r => new ResourceRule(channelId, r.RoleId, r.Allow, r.Deny)).ToArrayAsync(ct)
            : await db.ChannelRoleRules.Where(r => r.CommunityId == id && r.ChannelId == channelId && (r.RoleId == roleId || r.RoleId == id))
            .Select(r => new ResourceRule(channelId, r.RoleId, r.Allow, r.Deny)).ToArrayAsync(ct);
        return new(roleId, channelId, effective, grants, category, rules);
    }

    private async Task<RoleRuleChange> PlanRuleAsync(BotInstallation bot, StructureOperation op, CommunityRole role,
        Guid resource, string kind, Guid? category, CancellationToken ct)
    {
        var id = bot.CommunityId;
        var bit = op.Permission switch {
            "view" => ChannelAccess.View,
            "send" when kind != "Voice" => ChannelAccess.Send,
            "connect" when kind is "Voice" or "Category" => ChannelAccess.ConnectVoice,
            "speak" when kind is "Voice" or "Category" => ChannelAccess.SpeakVoice,
            "camera" when kind is "Voice" or "Category" => ChannelAccess.UseCamera,
            "screen" when kind is "Voice" or "Category" => ChannelAccess.ShareScreen,
            _ => throw Invalid()
        };
        if (op.Decision is not ("allow" or "deny" or "inherit")) throw Invalid();
        var permissions = await ChannelAccess.ResolveRolesAsync(db, id, kind == "Category" ? Guid.Empty : resource,
            kind == "Category" ? resource : category, kind == "Voice", [bot.RoleId], ct);
        if (!permissions.View) throw Missing();
        if (!permissions.Has(Manage | bit)) throw Forbidden();
        if ((role.Grants & ~permissions.Permissions) != 0) throw Forbidden();
        var rid = role.Id;
        ResourceRule? old = kind switch {
            "Category" => await db.CategoryRoleRules.Where(r => r.CommunityId == id && r.RoleId == rid && r.CategoryId == resource)
                .Select(r => new ResourceRule(resource, rid, r.Allow, r.Deny)).SingleOrDefaultAsync(ct),
            "Voice" => await db.VoiceRoleRules.Where(r => r.CommunityId == id && r.RoleId == rid && r.ChannelId == resource)
                .Select(r => new ResourceRule(resource, rid, r.Allow, r.Deny)).SingleOrDefaultAsync(ct),
            _ => await db.ChannelRoleRules.Where(r => r.CommunityId == id && r.RoleId == rid && r.ChannelId == resource)
                .Select(r => new ResourceRule(resource, rid, r.Allow, r.Deny)).SingleOrDefaultAsync(ct)
        };
        var before = old == null ? "inherit" : (old.Deny & bit) != 0 ? "deny" : (old.Allow & bit) != 0 ? "allow" : "inherit";
        return new(rid, role.Name, op.Permission!, before, op.Decision, bit);
    }

    private async Task ApplyRuleAsync(Guid id, StructureChange change, RoleRuleChange rule, CancellationToken ct)
    {
        var resource = change.ResourceId;
        var role = rule.RoleId;
        int Update(int value, string decision) => (value & ~rule.Bit) | (rule.After == decision ? rule.Bit : 0);
        if (change.Kind == "Category")
        {
            var row = await db.CategoryRoleRules.SingleOrDefaultAsync(r => r.CommunityId == id && r.RoleId == role && r.CategoryId == resource, ct)
                ?? db.CategoryRoleRules.Add(new() { CommunityId = id, CategoryId = resource, RoleId = role }).Entity;
            row.Allow = Update(row.Allow, "allow"); row.Deny = Update(row.Deny, "deny");
            if ((row.Allow | row.Deny) == 0) db.Remove(row);
        }
        else if (change.Kind == "Voice")
        {
            var row = await db.VoiceRoleRules.SingleOrDefaultAsync(r => r.CommunityId == id && r.RoleId == role && r.ChannelId == resource, ct)
                ?? db.VoiceRoleRules.Add(new() { CommunityId = id, ChannelId = resource, RoleId = role }).Entity;
            row.Allow = Update(row.Allow, "allow"); row.Deny = Update(row.Deny, "deny");
            if ((row.Allow | row.Deny) == 0) db.Remove(row);
        }
        else
        {
            var row = await db.ChannelRoleRules.SingleOrDefaultAsync(r => r.CommunityId == id && r.RoleId == role && r.ChannelId == resource, ct)
                ?? db.ChannelRoleRules.Add(new() { CommunityId = id, ChannelId = resource, RoleId = role }).Entity;
            row.Allow = Update(row.Allow, "allow"); row.Deny = Update(row.Deny, "deny");
            if ((row.Allow | row.Deny) == 0) db.Remove(row);
        }
    }
}
