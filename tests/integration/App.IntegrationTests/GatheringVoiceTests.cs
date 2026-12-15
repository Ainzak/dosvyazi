using System.Net;
using System.Net.Http.Json;
using App.Api.Features.Gatherings;
using App.Api.Features.Voice;
using App.Api.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace App.IntegrationTests;

public sealed partial class VoiceTests
{
    [Fact]
    public async Task GatheringRoomGraceOnlyWarnsActiveLeasesAndExpires()
    {
        var voice = new FakeVoice();
        await using var host = Factory(voice);
        using var owner = host.CreateClient();
        using var guest = host.CreateClient();
        var organizer = await Register(owner);
        var participant = await Register(guest);
        var community = await Create(owner);
        await AddMember(owner, guest, community);
        var id = Guid.NewGuid();
        var root = $"/api/v1/communities/{community}/gatherings/{id}";
        var channel = Path(community, $"/channels/{id}");
        using var scope = host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        db.Gatherings.Add(new Gathering {
            Id = id, CommunityId = Guid.Parse(community), OrganizerId = Guid.Parse(organizer.Id),
            Title = "Practice", LocalStart = "2026-01-01T10:00", TimeZoneId = "UTC", StartAt = DateTimeOffset.UtcNow.AddMinutes(-1),
            CreatedAt = DateTimeOffset.UtcNow.AddHours(-1),
            Invites = [new() { UserId = Guid.Parse(participant.Id), Active = true, State = "Accepted", HasSeat = true }]
        });
        await db.SaveChangesAsync();
        var enable = new GatheringRoomRequest(Guid.NewGuid(), "1", "enable", null);
        Assert.Equal(HttpStatusCode.Forbidden, (await Send(guest, root + "/room", enable)).StatusCode);
        (await Send(owner, root + "/room", enable)).EnsureSuccessStatusCode();
        (await Send(owner, root + "/room", enable)).EnsureSuccessStatusCode();
        var join = await Send(guest, channel + "/join", new JoinVoiceRequest(Guid.NewGuid()));
        join.EnsureSuccessStatusCode();
        var lease = (await join.Content.ReadFromJsonAsync<VoiceJoinDto>())!.LeaseId;
        var before = DateTimeOffset.UtcNow;
        (await Send(owner, root + "/status", new GatheringStatusRequest(Guid.NewGuid(), "2", "Completed"), "PUT")).EnsureSuccessStatusCode();
        var state = await guest.GetFromJsonAsync<VoiceStateDto>(channel + "?leaseId=" + lease);
        Assert.InRange(state!.ClosingAt!.Value, before.AddSeconds(299), DateTimeOffset.UtcNow.AddMinutes(5));
        Assert.Null((await guest.GetFromJsonAsync<VoiceStateDto>(channel))!.ClosingAt);
        Assert.Equal(HttpStatusCode.NotFound, (await owner.GetAsync(channel)).StatusCode);
        await db.VoiceRooms.Where(r => r.ChannelId == id).ExecuteUpdateAsync(set => set.SetProperty(r => r.TemporaryEndsAt, DateTimeOffset.UtcNow.AddSeconds(-1)));
        await Reconcile(host, id.ToString());
        Assert.False(await db.VoiceLeases.AnyAsync(l => l.ChannelId == id && l.Active));
        Assert.NotEmpty(voice.Deleted);
        Assert.Equal(HttpStatusCode.NotFound, (await guest.GetAsync(channel)).StatusCode);
    }
}
