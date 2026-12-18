using App.Api.Features.Communities;
using App.Api.Features.Voice;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Gatherings;

public sealed record GatheringRoomRequest(Guid ClientRequestId, string ExpectedVersion, string Action, Guid? CheckId);

public sealed partial class GatheringService
{
    public async Task<GatheringDto> Room(Guid community, Guid id, Guid user, GatheringRoomRequest request, bool admission, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var g = await Authorized(community, id, user, ct, request.Action != "ready");
        var hash = Hash(new { room = id, request });
        if (await Prior(community, user, request.ClientRequestId, hash, ct) == null)
        {
            Scheduled(g);
            if (request.Action != "ready") Version(g, request.ExpectedVersion);
            switch (request.Action)
            {
                case "enable":
                    if (g.VoiceEnabled) throw new CommunityFailure(409, "Voice room already enabled.");
                    var access = await ChannelAccess.BaseAsync(db, community, user, ct);
                    if ((access.Permissions & ChannelAccess.ManageChannels) == 0)
                        throw new CommunityFailure(403, "Manage Channels is required.");
                    EnableRoom(g, admission);
                    break;
                case "check":
                    g.ReadyCheckId = Guid.NewGuid();
                    break;
                case "ready":
                    if (g.ReadyCheckId == null || request.CheckId != g.ReadyCheckId)
                        throw new CommunityFailure(409, "This ready check has changed.");
                    var invite = g.Invites.SingleOrDefault(i => i.UserId == user && i.Active && i.State == "Accepted" && i.HasSeat);
                    if (invite == null) throw new CommunityFailure(403, "Only confirmed participants can respond.");
                    invite.ReadyFor = g.ReadyCheckId;
                    break;
                default: throw new CommunityFailure(422, "Unknown gathering action.");
            }
            Command(g, user, request.ClientRequestId, hash);
            g.Version++;
            if (request.Action == "ready")
                db.GatheringEvents.Add(new() { Id = Guid.NewGuid(), GatheringId = id, CommunityId = community, Version = g.Version, RemovedUsersJson = "[]" });
            else Changed(g, user, request.Action == "check" ? "ready" : "room");
            await db.SaveChangesAsync(ct);
        }
        var result = await Dto(g, user, ct);
        await tx.CommitAsync(ct);
        return result;
    }

    private void EnableRoom(Gathering g, bool admission)
    {
        g.VoiceEnabled = true;
        db.VoiceRooms.Add(new VoiceRoomBinding {
            Id = Guid.NewGuid(), CommunityId = g.CommunityId, ChannelId = g.Id, GatheringId = g.Id,
            AdmissionProtected = admission, Name = RoomName(g), TemporaryStartsAt = g.StartAt.AddMinutes(-10),
            TemporaryEndsAt = DateTimeOffset.MaxValue, NextCheckAt = g.StartAt.AddMinutes(-10)
        });
    }

    private static string RoomName(Gathering g) => new(g.Title.EnumerateRunes().Take(40).SelectMany(r => r.ToString()).ToArray());

    private async Task SyncRoom(Gathering g, CancellationToken ct)
    {
        if (!g.VoiceEnabled) return;
        var room = await db.VoiceRooms.SingleAsync(r => r.GatheringId == g.Id && r.CommunityId == g.CommunityId, ct);
        if (g.Status == "Scheduled")
        {
            room.Name = RoomName(g);
            room.TemporaryStartsAt = g.StartAt.AddMinutes(-10);
            room.NextCheckAt = room.TemporaryStartsAt > clock.GetUtcNow() ? room.TemporaryStartsAt.Value : clock.GetUtcNow();
        }
        else
        {
            room.TemporaryEndsAt = clock.GetUtcNow().AddMinutes(5);
            room.NextCheckAt = clock.GetUtcNow();
            if (room.TemporaryStartsAt > room.NextCheckAt) room.TemporaryStartsAt = room.NextCheckAt;
        }
    }
}
