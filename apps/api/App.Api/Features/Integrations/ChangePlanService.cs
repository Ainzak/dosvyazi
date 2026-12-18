using System.Globalization;
using System.Text.Json;
using App.Api.Features.Communities;
using App.Api.Features.Voice;
using App.Api.Features.Gatherings;
using App.Api.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace App.Api.Features.Integrations;

public sealed record StructureOperation(string Op, string? Name, string? Kind, Guid? ResourceId, Guid? CategoryId, string? Ref, string? ParentRef, Guid? RoleId = null, string? RoleRef = null, string? TargetRef = null, string? Permission = null, string? Decision = null,
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)] GatheringProposal? Gathering = null);
public sealed record StructurePlanRequest(string BaseRevision, StructureOperation[] Operations);
public sealed record PlanReviewRequest(bool Approve, Guid[]? Invitees = null, Guid? RollbackOf = null);
public sealed record StructureChange(string Op, Guid ResourceId, string Kind, string? PreviousName, string Name,
    Guid? PreviousCategoryId, Guid? CategoryId, string? PreviousCategory, string? Category,
    int GainVisibility = 0, int LoseVisibility = 0, RoleRuleChange? Rule = null, ReviewedGathering? Gathering = null, Guid? RollbackOf = null);
public sealed record StructurePlanDto(Guid Id, Guid BotId, string BaseRevision, DateTimeOffset ExpiresAt, string Status,
    StructureChange[] Changes, string ReviewPath, string? AppliedRevision);

public sealed partial class ChangePlanService(AppDbContext db, BotService bots, IOptions<VoiceOptions> voiceOptions, GatheringService gatherings)
{
    private const int Manage = ChannelAccess.View | ChannelAccess.ManageChannels;
    private static CommunityFailure Invalid() => new(422, "Choose valid operations, names and destinations.");
    private static CommunityFailure Missing() => new(404, "Change plan or resource is unavailable.");
    private static CommunityFailure Stale() => new(409, "Community access or structure changed. Create a new plan.");
    private static string Revision(long value) => value.ToString(CultureInfo.InvariantCulture);
    private static StructureChange[] ReadChanges(BotChangePlan plan) => JsonSerializer.Deserialize<StructureChange[]>(plan.Changes)!;
    private static StructurePlanDto Dto(BotChangePlan plan) => new(plan.Id, plan.BotId, Revision(plan.Revision), plan.ExpiresAt,
        plan.AppliedRevision.HasValue ? "applied" : plan.Rejected ? "rejected" : plan.ReviewerId.HasValue ? "approved" : "pending",
        ReadChanges(plan), $"/communities/{plan.CommunityId}?changePlan={plan.Id}#community-integrations",
        plan.AppliedRevision is long applied ? Revision(applied) : null);

    internal async Task<StructurePlanDto> PreviewAsync(BotActor actor, Guid requestId, StructurePlanRequest request, CancellationToken ct)
    {
        if (requestId == Guid.Empty || request.Operations is not { Length: >= 1 and <= 25 } || request.Operations.Any(operation => operation is null))
            throw Invalid();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var community = await bots.LockCommunityAsync(actor.CommunityId, ct);
        var bot = await bots.RequireCurrentAsync(actor, ct);
        if (!bot.ReadStructure || !bot.PlanChanges) throw new CommunityFailure(403, "The integration cannot plan changes.");
        var hash = BotAuthentication.Hash(JsonSerializer.Serialize(request));
        var prior = await db.BotChangePlans.SingleOrDefaultAsync(p => p.BotId == bot.Id && p.RequestId == requestId, ct);
        if (prior is not null)
        {
            if (prior.McpGrantId != actor.GrantId || prior.RequestHash != hash) throw new CommunityFailure(409, "The idempotency key was used for a different plan.");
            if (prior.ExpiresAt <= DateTimeOffset.UtcNow || community.PolicyVersion != prior.Revision) throw Stale();
            return Dto(prior);
        }
        if (request.BaseRevision != Revision(community.PolicyVersion)) throw Stale();
        var now = DateTimeOffset.UtcNow;
        await db.BotChangePlans.Where(p => p.CommunityId == community.Id && p.ExpiresAt < now.AddDays(-1)).ExecuteDeleteAsync(ct);
        if (await db.BotChangePlans.CountAsync(p => p.CommunityId == community.Id, ct) >= 250)
            throw new CommunityFailure(429, "This community has too many recent change plans.");
        if (community.BotPlansPerHour is int limit &&
            await db.BotChangePlans.CountAsync(p => p.BotId == bot.Id && p.ExpiresAt > now.AddMinutes(-45), ct) >= limit)
            throw new CommunityFailure(429, "This bot has reached its hourly plan limit.");
        var changes = request.Operations switch
        {
            [{ Op: "createGathering", Gathering: { } proposal }] =>
                new[] { await PreviewGatheringAsync(community, bot, proposal, ct) },
            [{ Op: "rollback", ResourceId: Guid source, Gathering: null }] => await InverseAsync(community, bot, actor, source, ct),
            _ when request.Operations.Any(o => o.Gathering != null) => throw Invalid(),
            _ => await NormalizeAsync(community, bot, request.Operations, ct),
        };
        var plan = new BotChangePlan
        {
            Id = Guid.NewGuid(), BotId = bot.Id, CommunityId = community.Id, RequestId = requestId, McpGrantId = actor.GrantId,
            Revision = community.PolicyVersion, RequestHash = hash, Changes = JsonSerializer.Serialize(changes), ExpiresAt = now.AddMinutes(15),
        };
        db.BotChangePlans.Add(plan);
        if (changes[0].RollbackOf.HasValue)
            CommunityAudit.Add(db, community.Id, community.OwnerId, "bot.rollback-proposed", plan.Id, bot.Id);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Dto(plan);
    }

    public async Task<StructurePlanDto[]> ListAsync(Guid community, Guid user, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await bots.RequireOwnerAsync(community, user, ct);
        var now = DateTimeOffset.UtcNow;
        var plans = await db.BotChangePlans.AsNoTracking().Where(p => p.CommunityId == community && p.ExpiresAt > now)
            .OrderByDescending(p => p.ExpiresAt).Take(100).ToArrayAsync(ct);
        await tx.CommitAsync(ct);
        return plans.Select(Dto).ToArray();
    }

    public async Task<StructurePlanDto> ReviewAsync(Guid community, Guid planId, Guid user, PlanReviewRequest review, CancellationToken ct)
    {
        var approve = review.Approve;
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var current = await bots.RequireOwnerAsync(community, user, ct);
        var plan = await FindPlanAsync(community, planId, ct);
        if (plan.AppliedRevision.HasValue || plan.Rejected || plan.ReviewerId.HasValue) throw new CommunityFailure(409, "This plan was already reviewed.");
        if (plan.ExpiresAt <= DateTimeOffset.UtcNow || plan.Revision != current.PolicyVersion) throw Stale();
        if (approve && !await db.BotInstallations.AnyAsync(b => b.Id == plan.BotId && b.DisabledAt == null && b.ApplyChanges, ct))
            throw Missing();
        if (approve)
        {
            var change = ReadChanges(plan)[0];
            // Older clients showing only structural changes cannot authorize invitations or an inverse plan.
            if (change.RollbackOf != review.RollbackOf) throw Stale();
            if (change.Gathering is { } gathering)
            {
                if (review.Invitees == null || !review.Invitees.SequenceEqual(gathering.Invitees.Select(x => x.Id)))
                    throw new CommunityFailure(409, "Review the invitation list before approval.");
                await CheckInviteesAsync(current, gathering, ct);
            }
        }
        plan.ReviewerId = user;
        plan.Rejected = !approve;
        CommunityAudit.Add(db, community, user, approve ? "bot.plan-approved" : "bot.plan-rejected", plan.Id, plan.BotId);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Dto(plan);
    }

    internal async Task<StructurePlanDto> ApplyAsync(BotActor actor, Guid planId, Guid requestId, CancellationToken ct)
    {
        if (requestId == Guid.Empty) throw Invalid();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var community = await bots.LockCommunityAsync(actor.CommunityId, ct);
        var bot = await bots.RequireCurrentAsync(actor, ct);
        if (!bot.ReadStructure || !bot.PlanChanges || !bot.ApplyChanges) throw new CommunityFailure(403, "The integration cannot apply changes.");
        var plan = await FindPlanAsync(community.Id, planId, ct);
        if (plan.BotId != bot.Id || plan.McpGrantId != actor.GrantId) throw Missing();
        if (plan.Rejected || plan.ExpiresAt <= DateTimeOffset.UtcNow) throw Stale();
        if (plan.AppliedRevision.HasValue)
        {
            if (plan.ApplyRequestId != requestId) throw new CommunityFailure(409, "This plan is already applied.");
            return Dto(plan);
        }
        if (await db.BotChangePlans.AnyAsync(p => p.BotId == bot.Id && p.ApplyRequestId == requestId, ct))
            throw new CommunityFailure(409, "The idempotency key was used for a different plan.");
        if (plan.Revision != community.PolicyVersion) throw Stale();
        var changes = ReadChanges(plan);
        var automatic = changes.All(c => c.Op == "createChannel" && c.CategoryId is Guid category && bot.AutomaticCategoryIds.Contains(category));
        if (!automatic && plan.ReviewerId != community.OwnerId)
            throw new CommunityFailure(409, "The owner must approve this plan in Dosvyazi.");

        if (changes.Any(c => c.Op is "createRole" or "setRule"))
        {
            var current = await RolesAsync(bot, ct);
            var rank = current.Single(r => r.Id == bot.RoleId).Rank;
            if (rank <= 1 || changes.Any(c => c.Rule != null && current.Any(r => r.Id == c.Rule.RoleId && r.Rank >= rank))) throw Forbidden();
        }
        if (changes[0].Gathering is { } gathering)
        {
            await ApplyGatheringAsync(community, bot, changes[0].ResourceId, gathering, ct);
            CommunityAudit.Add(db, community.Id, community.OwnerId, "bot.gathering-created", changes[0].ResourceId, bot.Id);
        }
        else
        {
            foreach (var change in changes)
            {
                await ApplyChangeAsync(community, change, ct);
                // Write in plan order while retaining a single transaction, including unique-name checks.
                await db.SaveChangesAsync(ct);
                CommunityAudit.Add(db, community.Id, plan.ReviewerId ?? community.OwnerId, $"bot.structure.{change.Op}", change.ResourceId, bot.Id);
            }
        }
        if (changes.Any(c => c.Kind == "Voice" && c.Op == "moveChannel" || c.Rule != null && c.Kind is ("Voice" or "Category")))
            await RefreshVoiceAccessAsync(community.Id, ct);
        if (changes[0].Gathering == null) community.PolicyVersion = checked(community.PolicyVersion + 1);
        CommunityAudit.Add(db, community.Id, community.OwnerId, changes[0].RollbackOf.HasValue ? "bot.rollback-applied" : "bot.plan-applied", plan.Id, bot.Id);
        plan.ApplyRequestId = requestId;
        plan.AppliedRevision = community.PolicyVersion;
        bot.LastUsedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Dto(plan);
    }

    private async Task<BotChangePlan> FindPlanAsync(Guid community, Guid planId, CancellationToken ct) =>
        await db.BotChangePlans.SingleOrDefaultAsync(p => p.CommunityId == community && p.Id == planId, ct) ?? throw Missing();

    private async Task<StructureChange[]> NormalizeAsync(Community community, BotInstallation bot, StructureOperation[] operations, CancellationToken ct)
    {
        var id = community.Id;
        var categories = await db.Categories.AsNoTracking().Where(c => c.CommunityId == id).ToDictionaryAsync(c => c.Id, c => c.Name, ct);
        var channels = await db.TextChannels.AsNoTracking().Where(c => c.CommunityId == id && c.ParentChannelId == null)
            .Select(c => new BotChannel(c.Id, c.Name, c.Kind, c.CategoryId)).ToDictionaryAsync(c => c.Id, ct);
        var voice = await db.VoiceRooms.AsNoTracking().Where(c => c.CommunityId == id && c.TemporaryEndsAt == null)
            .Select(c => new BotChannel(c.ChannelId, c.Name, "Voice", c.CategoryId)).ToArrayAsync(ct);
        foreach (var item in voice) channels.Add(item.Id, item);

        var newCategories = new HashSet<Guid>();
        var aliases = new Dictionary<string, Guid>(StringComparer.Ordinal);
        var result = new List<StructureChange>();
        var roles = operations.Any(o => o.Op is "createRole" or "setRule") ? (await RolesAsync(bot, ct)).ToDictionary(r => r.Id) : null;
        var roleRefs = new Dictionary<string, Guid>();
        var targets = new Dictionary<string, Guid>();
        foreach (var op in operations)
        {
            var name = op.Name?.Trim();
            if (op.Op == "createRole")
            {
                if (name is not { Length: >= 1 and <= 40 } || name.Any(char.IsControl) || roles!.Count >= 20 ||
                    roles.Values.Any(r => string.Equals(r.Name, name, StringComparison.OrdinalIgnoreCase))) throw Invalid();
                if (roles[bot.RoleId].Rank <= 1) throw Forbidden();
                var roleId = Guid.NewGuid();
                if (op.Ref != null && (op.Ref.Length is < 1 or > 32 || !roleRefs.TryAdd(op.Ref, roleId))) throw Invalid();
                roles.Add(roleId, new() { Id = roleId, Name = name, Rank = 1, CommunityId = id });
                result.Add(new(op.Op, roleId, "Role", null, name, null, null, null, null));
                continue;
            }
            if (op.Op == "setRule")
            {
                if ((op.ResourceId == null) == (op.TargetRef == null) || (op.RoleId == null) == (op.RoleRef == null)) throw Invalid();
                var resource = op.ResourceId ?? targets.GetValueOrDefault(op.TargetRef!);
                var role = roles!.GetValueOrDefault(op.RoleId ?? roleRefs.GetValueOrDefault(op.RoleRef!)) ?? throw Missing();
                if (role.Id == id || role.Rank >= roles![bot.RoleId].Rank) throw Forbidden();
                var channel = channels.GetValueOrDefault(resource);
                var label = channel?.Name ?? categories.GetValueOrDefault(resource) ?? throw Missing();
                var type = channel?.Kind ?? "Category";
                var rule = await PlanRuleAsync(bot, op, role, resource, type, channel?.CategoryId, ct);
                if (result.Any(c => c.ResourceId == resource && c.Rule?.RoleId == role.Id && c.Rule.Bit == rule.Bit)) throw Invalid();
                result.Add(new(op.Op, resource, type, null, label, null, null, null, null, Rule: rule));
                continue;
            }
            if (op.Op != "moveChannel" && (name is not { Length: >= 1 and <= 80 } || name.Any(char.IsControl))) throw Invalid();
            var category = op.CategoryId;
            if (op.ParentRef is not null)
            {
                if (category.HasValue || !aliases.TryGetValue(op.ParentRef, out var parent)) throw Invalid();
                category = parent;
            }
            if (op.Op is "createCategory" or "renameCategory")
            {
                var creating = op.Op == "createCategory";
                if (category.HasValue || op.Kind is not null || (creating ? op.ResourceId.HasValue : op.Ref is not null)) throw Invalid();
                var target = creating ? Guid.NewGuid() : op.ResourceId ?? throw Invalid();
                var previous = creating ? null : categories.GetValueOrDefault(target) ?? throw Missing();
                await RequireManageAsync(id, bot.RoleId, Guid.Empty, creating || newCategories.Contains(target) ? null : target, false, ct);
                if ((creating && categories.Count >= 20) || categories.Any(c => c.Key != target && c.Value == name)) throw Invalid();
                if (creating)
                {
                    newCategories.Add(target);
                    if (op.Ref is not null && (op.Ref.Length is < 1 or > 32 || !aliases.TryAdd(op.Ref, target) || !targets.TryAdd(op.Ref, target))) throw Invalid();
                }
                categories[target] = name!;
                result.Add(new(op.Op, target, "Category", previous, name!, null, null, null, null));
                continue;
            }
            if (op.Op is not ("createChannel" or "renameChannel" or "moveChannel") || op.Ref is not null && op.Op != "createChannel") throw Invalid();
            var create = op.Op == "createChannel";
            var moving = op.Op == "moveChannel";
            if (create ? op.ResourceId.HasValue || op.Kind is not ("Text" or "Voice") :
                !op.ResourceId.HasValue || op.Kind is not null || (moving ? op.Name is not null : category.HasValue)) throw Invalid();
            var channelId = create ? Guid.NewGuid() : op.ResourceId!.Value;
            if (op.Ref != null && (op.Ref.Length is < 1 or > 32 || !targets.TryAdd(op.Ref, channelId))) throw Invalid();
            var old = create ? null : channels.GetValueOrDefault(channelId) ?? throw Missing();
            var kind = create ? op.Kind! : old!.Kind;
            var destination = create || moving ? category : old!.CategoryId;
            if (destination is Guid destinationId && !categories.ContainsKey(destinationId)) throw Missing();
            var isVoice = kind == "Voice";
            if (old is not null)
                await RequireManageAsync(id, bot.RoleId, channelId, old.CategoryId, isVoice, ct);
            await RequireManageAsync(id, bot.RoleId, create ? Guid.Empty : channelId, destination, isVoice, ct);
            if (moving)
            {
                await RequireManageAsync(id, bot.RoleId, Guid.Empty, old!.CategoryId, isVoice, ct);
                await RequireManageAsync(id, bot.RoleId, Guid.Empty, destination, isVoice, ct);
            }
            if (moving) name = old!.Name;
            if ((create && channels.Values.Count(c => (c.Kind == "Voice") == isVoice) >= 50) ||
                channels.Values.Any(c => c.Id != channelId && (c.Kind == "Voice") == isVoice && c.Name == name)) throw Invalid();
            channels[channelId] = new(channelId, name!, kind, destination);
            var impact = create || (moving && old!.CategoryId != destination)
                ? await VisibilityAsync(community, channelId, isVoice, old?.CategoryId, destination, create, ct) : (0, 0);
            result.Add(new(op.Op, channelId, kind, old?.Name, name!, old?.CategoryId, destination,
                old?.CategoryId is Guid source ? categories[source] : null, destination is Guid dest ? categories[dest] : null,
                impact.Item1, impact.Item2));
        }
        return result.ToArray();
    }

    private async Task RequireManageAsync(Guid community, Guid role, Guid resource, Guid? category, bool voice, CancellationToken ct)
    {
        var access = await ChannelAccess.ResolveRolesAsync(db, community, resource, category, voice, [role], ct);
        if (!access.View) throw Missing();
        if (!access.Has(Manage)) throw new CommunityFailure(403, "The integration cannot manage an affected resource.");
    }

    private async Task<(int, int)> VisibilityAsync(Community community, Guid channel, bool voice, Guid? before, Guid? after, bool create, CancellationToken ct)
    {
        var id = community.Id;
        var everyone = await db.CommunityRoles.Where(r => r.Id == id).Select(r => r.Grants).SingleAsync(ct);
        var assignments = (await db.MemberRoles.Where(r => r.CommunityId == id).ToArrayAsync(ct)).ToLookup(r => r.UserId, r => r.RoleId);
        var grants = await db.CommunityRoles.Where(r => r.CommunityId == id).ToDictionaryAsync(r => r.Id, r => r.Grants, ct);
        var categories = await db.CategoryRoleRules.Where(r => r.CommunityId == id && (r.CategoryId == before || r.CategoryId == after)).ToArrayAsync(ct);
        var own = voice
            ? await db.VoiceRoleRules.Where(r => r.CommunityId == id && r.ChannelId == channel).Select(r => new ResourceRule(channel, r.RoleId, r.Allow, r.Deny)).ToArrayAsync(ct)
            : await db.ChannelRoleRules.Where(r => r.CommunityId == id && r.ChannelId == channel).Select(r => new ResourceRule(channel, r.RoleId, r.Allow, r.Deny)).ToArrayAsync(ct);
        var members = await db.Memberships.Where(m => m.CommunityId == id && m.Status == "Active" && m.UserId != community.OwnerId).Select(m => m.UserId).ToArrayAsync(ct);
        var gained = create ? 1 : 0;
        var lost = 0;
        foreach (var member in members)
        {
            var roles = assignments[member].Append(id).ToHashSet();
            var baseline = roles.Aggregate(everyone, (mask, role) => mask | grants.GetValueOrDefault(role));
            bool CanView(Guid? category)
            {
                var rules = own.Where(r => roles.Contains(r.RoleId)).Concat(categories
                    .Where(r => r.CategoryId == category && roles.Contains(r.RoleId)).Select(r => new ResourceRule(channel, r.RoleId, r.Allow, r.Deny)));
                return (rules.Aggregate(baseline, (mask, rule) => mask | rule.Allow) & ~rules.Aggregate(0, (mask, rule) => mask | rule.Deny) & ChannelAccess.View) != 0;
            }
            var earlier = !create && CanView(before);
            var later = CanView(after);
            if (!earlier && later) gained++;
            if (earlier && !later) lost++;
        }
        return (gained, lost);
    }

    private async Task ApplyChangeAsync(Community community, StructureChange change, CancellationToken ct)
    {
        var id = community.Id;
        if (change.Rule is { } rule) await ApplyRuleAsync(id, change, rule, ct);
        else if (change.Op == "createRole") db.CommunityRoles.Add(new() { Id = change.ResourceId, CommunityId = id, Name = change.Name, Rank = 1 });
        else if (change.Kind == "Category")
        {
            if (change.Op == "createCategory") db.Categories.Add(new Category { Id = change.ResourceId, CommunityId = id, Name = change.Name });
            else (await db.Categories.SingleAsync(c => c.CommunityId == id && c.Id == change.ResourceId, ct)).Name = change.Name;
        }
        else if (change.Kind == "Voice")
        {
            var room = change.Op == "createChannel" ? new VoiceRoomBinding
            {
                Id = Guid.NewGuid(), CommunityId = id, ChannelId = change.ResourceId, AdmissionProtected = voiceOptions.Value.AdmissionRequired,
            } : await db.VoiceRooms.SingleAsync(c => c.CommunityId == id && c.ChannelId == change.ResourceId, ct);
            room.Name = change.Name;
            room.CategoryId = change.CategoryId;
            if (change.Op == "createChannel") db.VoiceRooms.Add(room);
            if (room.ChannelId == id) community.VoiceCategoryId = room.CategoryId;
        }
        else
        {
            var channel = change.Op == "createChannel" ? new TextChannel { CommunityId = id, Id = change.ResourceId, Kind = change.Kind }
                : await db.TextChannels.SingleAsync(c => c.CommunityId == id && c.Id == change.ResourceId, ct);
            channel.Name = change.Name;
            channel.CategoryId = change.CategoryId;
            if (change.Op == "createChannel") db.TextChannels.Add(channel);
        }
    }

    private async Task RefreshVoiceAccessAsync(Guid community, CancellationToken ct)
    {
        foreach (var lease in await db.VoiceLeases.Where(l => l.CommunityId == community && l.Active).ToArrayAsync(ct))
        {
            var access = await ChannelAccess.VoiceAsync(db, community, lease.ChannelId, lease.UserId, ct);
            if (!access.Connect || access.Speak != lease.CanSpeak || access.ShareScreen != lease.CanShareScreen || access.UseCamera != lease.CanUseCamera)
                await VoiceTransitions.RevokeMemberAsync(db, community, lease.UserId, ct, voiceOptions.Value.AdmissionRequired);
        }
    }
}
