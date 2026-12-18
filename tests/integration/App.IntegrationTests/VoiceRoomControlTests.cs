using System.Net;
using System.Net.Http.Json;
using App.Api.Features.Voice;
using App.Api.Features.Communities;
using App.Api.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace App.IntegrationTests;

public sealed partial class VoiceTests
{
    [Fact]
    public async Task Guest_pass_is_single_account_scoped_revocable_and_respects_capacity()
    {
        await using var host = Factory(new FakeVoice(), true);
        using var owner = host.CreateClient();
        using var guest = host.CreateClient();
        using var outsider = host.CreateClient();
        await Register(owner); await Register(guest); await Register(outsider);
        var id = await Create(owner);
        var root = Path(id);
        Assert.Equal(HttpStatusCode.NotFound, (await guest.GetAsync(root)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Send(owner, root + "/capacity", new CapacityRequest(17))).StatusCode);
        (await Send(owner, root + "/capacity", new CapacityRequest(1))).EnsureSuccessStatusCode();
        var code = await (await Send(owner, root + "/guests/invite")).Content.ReadFromJsonAsync<VoiceCode>();
        (await Send(guest, root + "/guests/redeem", code)).EnsureSuccessStatusCode();
        (await Send(guest, root + "/guests/redeem", code)).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.NotFound, (await Send(outsider, root + "/guests/redeem", code)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await Send(guest, root + "/capacity", new CapacityRequest(3))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await guest.GetAsync("/api/v1/communities/" + id)).StatusCode);
        var grant = await Grant(guest, id);
        Assert.True(grant.CanSpeak);
        Assert.False(grant.CanShareScreen);
        Assert.Equal(HttpStatusCode.Conflict, (await Send(owner, root + "/join", new JoinVoiceRequest(Guid.NewGuid()))).StatusCode);
        var pass = Assert.Single((await owner.GetFromJsonAsync<VoicePassInfo[]>(root + "/guests"))!);
        (await Send(owner, root + "/guests/" + pass.Id, method: "DELETE")).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.NotFound, (await guest.GetAsync(root)).StatusCode);
        await Reconcile(host, id);
        await Grant(owner, id);
    }

    [Fact]
    public async Task Hidden_channel_guest_access_expires_without_changing_member_roles()
    {
        await using var host = Factory(new FakeVoice(), true);
        using var owner = host.CreateClient(); using var member = host.CreateClient();
        await Register(owner); await Register(member);
        var id = await Create(owner);
        await AddMember(owner, member, id);
        var root = $"/api/v1/communities/{id}/access";
        var policy = (await owner.GetFromJsonAsync<AccessPolicy>(root))!;
        policy = policy with { VoiceRules = [new(Guid.Parse(id), Guid.Parse(id), 0, ChannelAccess.View)] };
        (await Send(owner, root, new SaveAccessRequest(Guid.NewGuid(), policy), "PUT")).EnsureSuccessStatusCode();
        await Reconcile(host, id);
        Assert.Equal(HttpStatusCode.NotFound, (await member.GetAsync(Path(id))).StatusCode);
        var code = await (await Send(owner, Path(id, "/guests/invite"))).Content.ReadFromJsonAsync<VoiceCode>();
        (await Send(member, Path(id, "/guests/redeem"), code)).EnsureSuccessStatusCode();
        await Grant(member, id);
        Assert.Equal(HttpStatusCode.Forbidden, (await member.GetAsync(Path(id, "/guests"))).StatusCode);
        using var scope = host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        await db.Set<VoicePass>().Where(p => p.ChannelId == Guid.Parse(id)).ExecuteUpdateAsync(p =>
            p.SetProperty(item => item.ExpiresAt, DateTimeOffset.UtcNow.AddSeconds(-1)));
        await Reconcile(host, id);
        Assert.Equal(HttpStatusCode.NotFound, (await member.GetAsync(Path(id))).StatusCode);
        Assert.False(await db.VoiceLeases.AnyAsync(l => l.ChannelId == Guid.Parse(id) && l.Active));
    }

    [Fact]
    public async Task Move_reserves_a_seat_and_preserves_other_leases()
    {
        await using var host = Factory(new FakeVoice(), true);
        using var owner = host.CreateClient(); using var member = host.CreateClient();
        await Register(owner); await Register(member);
        var id = await Create(owner);
        await AddMember(owner, member, id);
        var peer = await Grant(owner, id); var participant = await Grant(member, id);
        using var scope = host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var next = Guid.NewGuid();
        db.VoiceRooms.Add(new VoiceRoomBinding { Id = Guid.NewGuid(), ChannelId = next, CommunityId = Guid.Parse(id),
            Name = "Destination", Capacity = 1, AdmissionProtected = true });
        await db.SaveChangesAsync();
        var move = new MoveVoiceRequest(Guid.Parse(participant.LeaseId), next);
        Assert.Equal(HttpStatusCode.Forbidden, (await Send(member, Path(id, "/move"), move)).StatusCode);
        (await Send(owner, Path(id, "/move"), move)).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.NotFound, (await Send(owner, Path(id, "/move"), move)).StatusCode);
        var state = await member.GetFromJsonAsync<VoiceStateDto>(Path(id, "?leaseId=" + participant.LeaseId));
        Assert.Equal(next, state!.Move!.Id);
        Assert.Equal(peer.LeaseId, (await owner.GetFromJsonAsync<VoiceStateDto>(Path(id)))!.MyLeaseId);
        (await Send(member, Path(id, "/channels/" + next + "/join"), new JoinVoiceRequest(Guid.NewGuid()))).EnsureSuccessStatusCode();
        Assert.Equal(1, (await owner.GetFromJsonAsync<VoiceStateDto>(Path(id, "/channels/" + next)))!.Occupied);
        Assert.True(await db.VoiceLeases.AnyAsync(l => l.Id == Guid.Parse(peer.LeaseId) && l.Active));
    }
}
