using System.Net;
using System.Net.Http.Json;
using App.Api.Features.DirectMessages;
using App.Api.Features.Voice;
using App.Api.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace App.IntegrationTests;

public sealed partial class VoiceTests
{
    [Fact]
    public async Task GroupCallRemovalRevokesOnlyOneIdentityAndRequiresExplicitParticipation()
    {
        await using var host = Factory(new FakeVoice { Signed = true }, true);
        using var a = host.CreateClient(); using var b = host.CreateClient();
        using var c = host.CreateClient(); using var stranger = host.CreateClient();
        await Register(a); var peer = await Register(b); var third = await Register(c); await Register(stranger);
        var group = (await (await Send(a, "/api/v1/direct-messages/groups", new CreateDirectGroup(Guid.NewGuid(), "Group",
            [Guid.Parse(peer.Id), Guid.Parse(third.Id)]))).Content.ReadFromJsonAsync<DirectConversationDto>())!;
        var request = Guid.NewGuid();
        var call = await Ring(a, group.Id, request);
        Assert.True(call.Group);
        Assert.Equal(call.Id, (await Ring(a, group.Id, request)).Id);
        Assert.Equal(HttpStatusCode.Conflict, (await Send(b, "/api/v1/direct-calls/conversation/" + group.Id, new StartCallRequest(Guid.NewGuid()))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await Send(stranger, CallPath(call, "/accept"))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await Send(b, CallPath(call, "/join"), new JoinVoiceRequest(Guid.NewGuid()))).StatusCode);
        const string inbox = "/api/v1/direct-calls";
        Assert.True(Assert.Single((await b.GetFromJsonAsync<DirectCallDto[]>(inbox))!).Notify);
        Assert.Empty((await stranger.GetFromJsonAsync<DirectCallDto[]>(inbox))!);
        (await Send(b, CallPath(call, "/end"))).EnsureSuccessStatusCode();
        Assert.False(Assert.Single((await b.GetFromJsonAsync<DirectCallDto[]>(inbox))!).Notify);
        var owner = await CallGrant(a, call);
        foreach (var client in new[] { b, b, c }) (await Send(client, CallPath(call, "/accept"))).EnsureSuccessStatusCode();
        var kept = await CallGrant(b, call);
        var removed = await CallGrant(c, call);
        Assert.Equal(3, (await a.GetFromJsonAsync<DirectCallDto>(CallPath(call)))!.Participants);
        Assert.True(Assert.Single((await b.GetFromJsonAsync<DirectCallDto[]>(inbox))!).CanJoin);
        Assert.Equal(HttpStatusCode.OK, await CallAdmission(c, removed.Token));
        (await Send(a, "/api/v1/direct-messages/" + group.Id + "/members",
            new ChangeDirectGroup(Guid.NewGuid(), Guid.Parse(third.Id), true))).EnsureSuccessStatusCode();
        Assert.Empty((await c.GetFromJsonAsync<DirectCallDto[]>(inbox))!);
        Assert.Equal(HttpStatusCode.Unauthorized, await CallAdmission(c, removed.Token));
        Assert.Equal(HttpStatusCode.NotFound, (await c.GetAsync(CallPath(call, "/state"))).StatusCode);
        await ReconcileCall(host, call.Id);
        Assert.Equal(HttpStatusCode.OK, await CallAdmission(a, owner.Token));
        Assert.Equal(HttpStatusCode.OK, await CallAdmission(b, kept.Token));
        (await Send(a, CallPath(call, "/end"))).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.Unauthorized, await CallAdmission(a, owner.Token));
        Assert.Equal(HttpStatusCode.OK, await CallAdmission(b, kept.Token));
        (await Send(b, CallPath(call, "/end"))).EnsureSuccessStatusCode();
        Assert.Equal("Ended", (await a.GetFromJsonAsync<DirectCallDto>(CallPath(call)))!.Status);
        Assert.Empty((await b.GetFromJsonAsync<MissedCallDto[]>("/api/v1/direct-calls/missed"))!);
    }

    [Fact]
    public async Task PersonalCallHistoryIsPrivateAndExcludesDeclinedAndCancelledCalls()
    {
        await using var host = Factory(new FakeVoice { Signed = true }, true);
        using var a = host.CreateClient(); using var b = host.CreateClient(); using var outsider = host.CreateClient();
        await Register(a); var peer = await Register(b); await Register(outsider);
        var conversation = await Conversation(a, peer.Id);
        foreach (var client in new[] { a, b })
            (await Send(client, CallPath(await Ring(a, conversation), "/end"))).EnsureSuccessStatusCode();
        var missed = await Ring(a, conversation);
        using var scope = host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        await db.Set<DirectCall>().Where(c => c.Id == Guid.Parse(missed.Id))
            .ExecuteUpdateAsync(set => set.SetProperty(c => c.RingUntil, DateTimeOffset.UtcNow.AddSeconds(-1)));
        await ReconcileCall(host, missed.Id);
        const string url = "/api/v1/direct-calls/missed";
        Assert.Equal(Guid.Parse(missed.Id), Assert.Single((await b.GetFromJsonAsync<MissedCallDto[]>(url))!).Id);
        Assert.Empty((await a.GetFromJsonAsync<MissedCallDto[]>(url))!);
        Assert.Empty((await outsider.GetFromJsonAsync<MissedCallDto[]>(url))!);
    }
}
