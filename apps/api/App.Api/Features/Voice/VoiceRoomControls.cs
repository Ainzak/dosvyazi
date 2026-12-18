using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using App.Api.Features.Communities;
using App.Api.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Voice;

public sealed partial class VoiceService
{
    private static bool Manager(EffectiveChannelAccess access) => access.Speak && access.Has(ChannelAccess.ManageChannels | ChannelAccess.ManageInvites);
    private bool Protected(VoiceRoomBinding room) => options.Value.AdmissionRequired && room.AdmissionProtected && room.TemporaryEndsAt is null;

    internal static async Task<EffectiveChannelAccess> RoomAccessAsync(AppDbContext db, Guid community, Guid channel, Guid user, CancellationToken ct)
    {
        var access = await ChannelAccess.VoiceAsync(db, community, channel, user, ct);
        if (access.Connect || !await db.Set<VoicePass>().AnyAsync(p => p.ChannelId == channel && p.UserId == user && p.ExpiresAt > DateTimeOffset.UtcNow, ct))
            return access;
        if (!await db.VoiceRooms.AnyAsync(r => r.CommunityId == community && r.ChannelId == channel && r.AdmissionProtected && r.TemporaryEndsAt == null, ct) ||
            await db.Memberships.AnyAsync(m => m.CommunityId == community && m.UserId == user && m.Status == "Banned", ct)) return access;
        return new(ChannelAccess.View | ChannelAccess.ConnectVoice | ChannelAccess.SpeakVoice, null, null);
    }

    private async Task<int> OccupiedAsync(Guid channel, CancellationToken ct) =>
        await database.VoiceLeases.CountAsync(l => (l.ChannelId == channel && l.Active) ||
            (l.MoveTo == channel && l.MoveUntil > DateTimeOffset.UtcNow), ct);

    private async Task<(VoiceRoomBinding Room, Guid Actor)> ManageAsync(Guid community, Guid channel, ClaimsPrincipal principal, CancellationToken ct, bool guests = true)
    {
        var session = await SessionAsync(principal, ct);
        var access = await AuthorizeAsync(community, session.User, ct, channelId: channel);
        if (!access.Has(ChannelAccess.ManageChannels) || (guests && !Manager(access))) throw new CommunityFailure(403, "Room management denied.");
        var room = await database.VoiceRooms.SingleAsync(r => r.ChannelId == channel && r.CommunityId == community, ct);
        if (room.TemporaryEndsAt != null || (guests && !Protected(room))) throw Missing();
        return (room, session.User);
    }

    public async Task<bool> CapacityAsync(Guid community, Guid channel, CapacityRequest request, ClaimsPrincipal principal, CancellationToken ct)
    {
        await using var tx = await database.Database.BeginTransactionAsync(ct);
        var (room, actor) = await ManageAsync(community, channel, principal, ct, false);
        if (request.Capacity is < 1 or > 16) throw new CommunityFailure(400, "Choose between 1 and 16 seats.");
        if (request.Capacity < await OccupiedAsync(channel, ct)) throw new CommunityFailure(409, "Some seats are already taken.");
        if (room.Capacity != request.Capacity)
        {
            room.Capacity = request.Capacity;
            CommunityAudit.Add(database, community, actor, "voice.capacity", channel);
            await database.SaveChangesAsync(ct);
        }
        await tx.CommitAsync(ct);
        return true;
    }

    private static string Digest(string code) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(code)));

    public async Task<VoiceCode> InviteAsync(Guid community, Guid channel, ClaimsPrincipal principal, CancellationToken ct)
    {
        await using var tx = await database.Database.BeginTransactionAsync(ct);
        var (_, actor) = await ManageAsync(community, channel, principal, ct);
        var passes = database.Set<VoicePass>().Where(p => p.ChannelId == channel);
        await passes.Where(p => p.ExpiresAt <= DateTimeOffset.UtcNow).ExecuteDeleteAsync(ct);
        if (await passes.CountAsync(ct) >= 16) throw new CommunityFailure(409, "Revoke an existing guest link first.");
        var code = Convert.ToHexString(RandomNumberGenerator.GetBytes(24));
        database.Add(new VoicePass { ChannelId = channel, Digest = Digest(code), ExpiresAt = DateTimeOffset.UtcNow.AddHours(1) });
        CommunityAudit.Add(database, community, actor, "voice.invited", channel);
        await database.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return new(code);
    }

    public async Task<VoicePassInfo[]> GuestsAsync(Guid community, Guid channel, ClaimsPrincipal principal, CancellationToken ct)
    {
        await using var tx = await database.Database.BeginTransactionAsync(ct);
        await ManageAsync(community, channel, principal, ct);
        var guests = await database.Set<VoicePass>().Where(p => p.ChannelId == channel && p.ExpiresAt > DateTimeOffset.UtcNow)
            .OrderBy(p => p.ExpiresAt).Select(p => new VoicePassInfo(p.Id, database.Users.Where(u => u.Id == p.UserId)
                .Select(u => u.DisplayName).FirstOrDefault(), p.ExpiresAt)).ToArrayAsync(ct);
        await tx.CommitAsync(ct);
        return guests;
    }

    public async Task<bool> RedeemAsync(Guid community, Guid channel, VoiceCode request, ClaimsPrincipal principal, CancellationToken ct)
    {
        await using var tx = await database.Database.BeginTransactionAsync(ct);
        var session = await SessionAsync(principal, ct);
        await LockAsync(community, ct);
        var room = await database.VoiceRooms.SingleOrDefaultAsync(r => r.CommunityId == community && r.ChannelId == channel, ct);
        if (room == null || !Protected(room) || request.Code.Length != 48 ||
            await database.Memberships.AnyAsync(m => m.CommunityId == community && m.UserId == session.User && m.Status == "Banned", ct)) throw Missing();
        var digest = Digest(request.Code);
        var pass = await database.Set<VoicePass>().SingleOrDefaultAsync(p => p.ChannelId == channel && p.Digest == digest && p.ExpiresAt > DateTimeOffset.UtcNow, ct) ?? throw Missing();
        if (pass.UserId != null && pass.UserId != session.User) throw Missing();
        if (pass.UserId == null)
        {
            if ((await ChannelAccess.VoiceAsync(database, community, channel, session.User, ct)).Connect)
                throw new CommunityFailure(409, "You already have access to this voice channel.");
            if (await database.Set<VoicePass>().AnyAsync(p => p.ChannelId == channel && p.UserId == session.User && p.ExpiresAt > DateTimeOffset.UtcNow, ct))
                throw new CommunityFailure(409, "You already have access to this voice channel.");
            pass.UserId = session.User;
            CommunityAudit.Add(database, community, session.User, "voice.redeemed", channel);
            await database.SaveChangesAsync(ct);
        }
        await tx.CommitAsync(ct);
        return true;
    }

    public async Task<bool> RevokeAsync(Guid community, Guid channel, Guid passId, ClaimsPrincipal principal, CancellationToken ct)
    {
        await using var tx = await database.Database.BeginTransactionAsync(ct);
        var (room, actor) = await ManageAsync(community, channel, principal, ct);
        var pass = await database.Set<VoicePass>().SingleOrDefaultAsync(p => p.ChannelId == channel && p.Id == passId, ct) ?? throw Missing();
        database.Remove(pass);
        room.NextCheckAt = DateTimeOffset.UtcNow;
        CommunityAudit.Add(database, community, actor, "voice.revoked", channel);
        await database.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return true;
    }

    public async Task<bool> MoveAsync(Guid community, Guid channel, MoveVoiceRequest request, ClaimsPrincipal principal, CancellationToken ct)
    {
        await using var tx = await database.Database.BeginTransactionAsync(ct);
        var session = await SessionAsync(principal, ct);
        var access = await AuthorizeAsync(community, session.User, ct, channelId: channel);
        if (!access.Has(ChannelAccess.ModerateVoice)) throw new CommunityFailure(403, "ModerateVoice is required.");
        var destination = request.Destination;
        var source = await database.VoiceRooms.SingleAsync(r => r.ChannelId == channel, ct);
        var room = await database.VoiceRooms.SingleOrDefaultAsync(r => r.CommunityId == community && r.ChannelId == destination, ct);
        if (channel == destination || room == null || !Protected(source) || !Protected(room)) throw Missing();
        var moderator = await ChannelAccess.VoiceAsync(database, community, destination, session.User, ct);
        if (!moderator.Connect || !moderator.Has(ChannelAccess.ModerateVoice)) throw Missing();
        var lease = await database.VoiceLeases.SingleOrDefaultAsync(l => l.Id == request.LeaseId && l.ChannelId == channel && l.Active &&
            l.ExpiresAt > DateTimeOffset.UtcNow && l.Generation == source.Generation, ct) ?? throw Missing();
        var actor = await ChannelAccess.BaseAsync(database, community, session.User, ct);
        var target = await ChannelAccess.BaseAsync(database, community, lease.UserId, ct);
        if (lease.UserId == session.User || target.Rank >= actor.Rank ||
            !(await RoomAccessAsync(database, community, destination, lease.UserId, ct)).Connect)
            throw new CommunityFailure(403, "Cannot move this participant to that room.");
        if (room.Status != "Ready" || source.Status != "Ready" || source.AdmissionAttempt != null || room.ControlUnavailable)
            throw new CommunityFailure(409, "Voice access is updating. Wait for the transition to complete.");
        if (await OccupiedAsync(destination, ct) >= room.Capacity) throw new CommunityFailure(409, "This voice room is full.");
        lease.Active = false;
        lease.DisconnectedByModerator = true;
        lease.MoveTo = destination;
        lease.MoveUntil = DateTimeOffset.UtcNow.AddSeconds(30);
        VoiceTransitions.ScheduleRemoval(source);
        CommunityAudit.Add(database, community, session.User, "voice.moved", lease.UserId);
        await database.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return true;
    }
}
