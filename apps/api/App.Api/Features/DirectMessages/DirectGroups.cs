using System.Security.Claims;
using App.Api.Features.Communities;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.DirectMessages;

public sealed partial class DirectService
{
    private IQueryable<DirectConversation> Visible(Guid user) => db.DirectConversations.AsNoTracking().Where(c =>
        c.LowerUserId == user || c.UpperUserId == user || c.Members.Any(m => m.UserId == user));

    internal async Task<DirectConversation> LockGroup(Guid id, Guid user, CancellationToken ct)
    {
        var group = await db.DirectConversations.FromSqlInterpolated($"SELECT * FROM \"DirectConversations\" WHERE \"Id\" = {id} AND \"GroupName\" IS NOT NULL FOR UPDATE")
            .SingleOrDefaultAsync(ct) ?? throw Missing();
        // Membership can change while waiting for the group lock.
        if (!await db.Set<DirectGroupMember>().AnyAsync(m => m.ConversationId == id && m.UserId == user, ct)) throw Missing();
        return group;
    }

    // Group sends may create notifications referencing other accounts. Keep foreign key reads compatible.
    internal async Task LockParticipants(Guid[] ids, CancellationToken ct)
    {
        var accounts = await db.Users.FromSqlInterpolated($"SELECT * FROM \"AspNetUsers\" WHERE \"Id\" = ANY({ids}) ORDER BY \"Id\" FOR NO KEY UPDATE").ToArrayAsync(ct);
        if (accounts.Length != ids.Length) throw Missing();
    }

    private async Task<Guid?> Receipt(Guid actor, Guid request, string hash, CancellationToken ct)
    {
        var previous = await db.DirectCommands.SingleOrDefaultAsync(c => c.UserId == actor && c.ClientRequestId == request, ct);
        if (previous != null && previous.Hash != hash) throw new CommunityFailure(409, "This request ID was used for another conversation change.");
        return previous?.ConversationId;
    }

    private async Task CheckContacts(Guid[] members, Guid[] added, CancellationToken ct)
    {
        if (await db.UserBlocks.AnyAsync(b => members.Contains(b.UserId) && members.Contains(b.BlockedUserId) &&
            (added.Contains(b.UserId) || added.Contains(b.BlockedUserId)), ct))
            throw new CommunityFailure(403, "Someone cannot be added to this group.");
    }

    public async Task<DirectConversationDto> CreateGroupAsync(CreateDirectGroup request, ClaimsPrincipal principal, CancellationToken ct)
    {
        var actor = Actor(principal);
        var name = request.Name.Trim();
        var ids = request.UserIds.Append(actor).Order().ToArray();
        if (request.ClientRequestId == Guid.Empty || name.Length is < 1 or > 80 || name.Any(char.IsControl) ||
            ids.Length is < 3 or > 16 || ids.Contains(Guid.Empty) || ids.Distinct().Count() != ids.Length)
            throw new CommunityFailure(400, "Choose a group name and 2–15 different people.");
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await LockParticipants(ids, ct);
        await SessionAsync(principal, ct);
        var hash = Hash(new { action = "group.create", name, ids });
        if (await Receipt(actor, request.ClientRequestId, hash, ct) is Guid existing)
            return await Dto(await LockGroup(existing, actor, ct), actor, ct);
        await CheckContacts(ids, ids, ct);
        var group = new DirectConversation { Id = Guid.NewGuid(), GroupName = name, GroupOwnerId = actor, UpdatedAt = Now() };
        foreach (var id in ids) group.Members.Add(new() { UserId = id, JoinedAt = group.UpdatedAt });
        db.DirectConversations.Add(group);
        db.DirectCommands.Add(new() { UserId = actor, ClientRequestId = request.ClientRequestId, ConversationId = group.Id, Hash = hash });
        db.DirectEvents.Add(new() { Id = Guid.NewGuid(), ConversationId = group.Id, Sequence = 0, Kind = "conversation.created", CreatedAt = group.UpdatedAt });
        await db.SaveChangesAsync(ct);
        var result = await Dto(group, actor, ct);
        await tx.CommitAsync(ct);
        return result;
    }

    public async Task<bool> ChangeGroupAsync(Guid id, ChangeDirectGroup request, ClaimsPrincipal principal, CancellationToken ct)
    {
        var actor = Actor(principal);
        var target = request.UserId;
        if (request.ClientRequestId == Guid.Empty || target == Guid.Empty) throw new CommunityFailure(400, "Use a request ID.");
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await LockParticipants(actor == target ? [actor] : [actor, target], ct);
        await SessionAsync(principal, ct);
        var hash = Hash(new { action = "group.member", id, target, request.Remove });
        if (await Receipt(actor, request.ClientRequestId, hash, ct) != null) return true;
        var group = await LockGroup(id, actor, ct);
        if (actor != group.GroupOwnerId && !(request.Remove && actor == target))
            throw new CommunityFailure(403, "Only the group owner can manage members.");
        var members = await db.Set<DirectGroupMember>().Where(m => m.ConversationId == id)
            .OrderBy(m => m.JoinedAt).ThenBy(m => m.UserId).ToArrayAsync(ct);
        var member = members.SingleOrDefault(m => m.UserId == target);
        if (request.Remove)
        {
            if (member == null) throw Missing();
            db.Remove(member);
            // Revoke the media identity in the same transaction, even if the user is later added again.
            var active = db.Set<DirectCall>().Where(c => c.ConversationId == id && c.Status == "Active");
            await db.Set<DirectCallMember>().Where(m => m.UserId == target && active.Any(c => c.Id == m.CallId)).ExecuteDeleteAsync(ct);
            await active.ExecuteUpdateAsync(u => u.SetProperty(c => c.NextCheckAt, DateTimeOffset.UtcNow), ct);
            if (target == group.GroupOwnerId && members.Length > 1)
                group.GroupOwnerId = members.First(m => m.UserId != target).UserId;
        }
        else
        {
            if (member != null) throw new CommunityFailure(409, "Already in this group.");
            if (members.Length >= 16) throw new CommunityFailure(409, "This group is full.");
            await CheckContacts(members.Select(m => m.UserId).Append(target).ToArray(), [target], ct);
            db.Add(new DirectGroupMember { ConversationId = id, UserId = target, JoinedAt = Now() });
        }
        Event(group, "members.changed", null);
        db.DirectCommands.Add(new() { UserId = actor, ClientRequestId = request.ClientRequestId, ConversationId = id, Hash = hash });
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return true;
    }
}
