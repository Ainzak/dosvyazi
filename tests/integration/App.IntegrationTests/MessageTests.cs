using System.Net;
using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using App.Api.Features.Accounts;
using App.Api.Features.Communities;
using App.Api.Features.Messages;
using App.Api.Infrastructure.Persistence;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;

namespace App.IntegrationTests;

[Trait("Category", "PostgreSQL")]
public sealed class MessageTests(AccountsDatabase database) : IClassFixture<AccountsDatabase>
{
    private FoundationFactory Factory() => new(connection: database.Connection, permitLimit: 120);
    private static async Task<HttpResponseMessage> Upload(HttpClient client, string path, Guid id, string name = "notes.txt", byte[]? bytes = null, bool csrf = true, bool voice = false)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, path + (voice ? "/voice-messages" : "/attachments"));
        if (csrf) request.Headers.Add("X-CSRF-TOKEN", (await client.GetFromJsonAsync<CsrfResponse>("/api/v1/account/csrf"))!.RequestToken);
        var body = new MultipartFormDataContent(); body.Add(new StringContent(id.ToString()), "clientMessageId");
        body.Add(new ByteArrayContent(bytes ?? "Synthetic attachment content"u8.ToArray()), "file", name);
        request.Content = body;
        return await client.SendAsync(request);
    }

    [Fact]
    public async Task ChatTools_public_votes_and_scheduled_delivery_recheck_channel_access()
    {
        await using var host = Factory(); using var owner = await User(host); using var member = await User(host);
        var community = await Create(owner); await Join(owner, member, community);
        var path = $"/api/v1/chat-tools/channels/{community.Id}/{community.Channels[0].Id}";
        var poll = new CreatePollRequest(Guid.NewGuid(), "Time?", ["Now", "Later"], true);
        var id = await (await Command(owner.Client, path + "/polls", poll)).EnsureSuccessStatusCode().Content.ReadFromJsonAsync<Guid>();
        var url = path + "/polls/" + id;
        (await Command(member.Client, url + "/vote", new VoteRequest(1), "PUT")).EnsureSuccessStatusCode();
        Assert.Equal(member.Profile.DisplayName, Assert.Single((await owner.Client.GetFromJsonAsync<PollResult>(url))!.Voters![1]));
        var schedule = new ScheduleRequest(Guid.NewGuid(), "Reminder", DateTimeOffset.UtcNow.AddHours(1));
        var item = (await (await Command(member.Client, path + "/scheduled", schedule)).EnsureSuccessStatusCode().Content.ReadFromJsonAsync<ScheduledItem>())!;
        (await Command(owner.Client, $"/api/v1/communities/{community.Id}/members/{member.Profile.Id}/ban", new { Banned = true }, "PUT")).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.NotFound, (await member.Client.GetAsync(url)).StatusCode);
        await using var scope = host.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var row = db.Set<ScheduledMessage>().Where(x => x.Id == item.Id);
        await row.ExecuteUpdateAsync(u => u.SetProperty(x => x.DueAt, DateTimeOffset.UtcNow.AddMinutes(-1)));
        await scope.ServiceProvider.GetRequiredService<ChatTools>().DeliverNext(default);
        Assert.Equal("Failed", (await row.SingleAsync()).Status);
        Assert.False(await db.Messages.AnyAsync(x => x.ClientMessageId == item.Id));
    }

    [Fact]
    public async Task AttachmentsAreIdempotentPersistedAndProtectedAfterBanDeletionAndRestart()
    {
        await using var host = Factory(); using var owner = await User(host); using var member = await User(host); using var outsider = await User(host);
        var community = await Create(owner); await Join(owner, member, community); var path = PathFor(community); var id = Guid.NewGuid();
        var replies = await Task.WhenAll(Upload(owner.Client, path, id), Upload(owner.Client, path, id));
        foreach (var reply in replies) Assert.Equal(HttpStatusCode.Created, reply.StatusCode);
        var message = (await replies[0].Content.ReadFromJsonAsync<MessageDto>())!;
        Assert.Equal(message.Attachment, (await replies[1].Content.ReadFromJsonAsync<MessageDto>())!.Attachment);
        foreach (var reply in replies) reply.Dispose();
        var url = path + "/attachments/" + message.Attachment!.Id;
        using var anonymous = host.CreateClient();
        Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.GetAsync(url)).StatusCode);
        using var download = await member.Client.GetAsync(url);
        Assert.Equal(HttpStatusCode.OK, download.StatusCode); Assert.Equal("application/octet-stream", download.Content.Headers.ContentType!.MediaType);
        Assert.Equal("attachment", download.Content.Headers.ContentDisposition!.DispositionType);
        Assert.Equal("nosniff", download.Headers.GetValues("X-Content-Type-Options").Single());
        Assert.Equal("Synthetic attachment content", await download.Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.NotFound, (await outsider.Client.GetAsync(url)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await Upload(outsider.Client, path, Guid.NewGuid())).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await Upload(owner.Client, path, id, bytes: "Changed bytes"u8.ToArray())).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await Command(owner.Client, path + "/messages", new { ClientMessageId = id, Content = "Changed text" })).StatusCode);
        using var edited = await Command(owner.Client, path + $"/messages/{message.Id}", new { ClientRequestId = Guid.NewGuid(), ExpectedVersion = "1", Content = "Attachment caption" }, "PUT");
        Assert.Equal(HttpStatusCode.OK, edited.StatusCode);
        Assert.Equal(message.Attachment, (await edited.Content.ReadFromJsonAsync<MessageCommandResult>())!.Current.Attachment);
        await using (var restarted = Factory())
        {
            using var client = restarted.CreateClient(new WebApplicationFactoryClientOptions { HandleCookies = false }); client.DefaultRequestHeaders.Add("Cookie", owner.Cookie);
            Assert.Equal(HttpStatusCode.OK, (await client.GetAsync(url)).StatusCode);
            Assert.Single((await owner.Client.GetFromJsonAsync<MessageSnapshot>(path + "/messages"))!.Messages);
            Assert.All((await owner.Client.GetFromJsonAsync<CatchUpPage>(path + "/events?after=0"))!.Events, e => Assert.Equal(message.Attachment, e.Payload!.Attachment));
        }
        Assert.Equal(HttpStatusCode.OK, (await Command(owner.Client, $"/api/v1/communities/{community.Id}/members/{member.Profile.Id}/ban", new { Banned = true }, "PUT")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await member.Client.GetAsync(url)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Command(owner.Client, path + $"/messages/{message.Id}/delete", new { ClientRequestId = Guid.NewGuid(), ExpectedVersion = "2" })).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await owner.Client.GetAsync(url)).StatusCode);
        using var scope = host.Services.CreateScope(); var db = scope.ServiceProvider.GetRequiredService<AppDbContext>(); var store = scope.ServiceProvider.GetRequiredService<AttachmentStore>();
        await AttachmentCleanup.PurgeAsync(db, store, default); await AttachmentCleanup.PurgeAsync(db, store, default);
        Assert.True((await db.MessageAttachments.SingleAsync(a => a.Id == Guid.Parse(message.Attachment.Id))).Purged);
        Assert.Throws<FileNotFoundException>(() => store.Open(Guid.Parse(message.Attachment.Id)));
    }

    [Fact]
    public async Task VoiceMessagesArePrivatePayloadBoundAndUseExistingDeletionAndRecovery()
    {
        await using var host = Factory(); using var owner = await User(host); using var member = await User(host); using var outsider = await User(host);
        var community = await Create(owner); await Join(owner, member, community); var path = PathFor(community); var id = Guid.NewGuid();
        var bytes = VoiceMessageMediaTests.Recording(10, declaredDuration: double.PositiveInfinity);
        var results = await Task.WhenAll(Upload(owner.Client, path, id, bytes: bytes, voice: true), Upload(owner.Client, path, id, bytes: bytes, voice: true));
        foreach (var result in results) Assert.Equal(HttpStatusCode.Created, result.StatusCode);
        var message = (await results[0].Content.ReadFromJsonAsync<MessageDto>())!;
        Assert.Equal(message.Id, (await results[1].Content.ReadFromJsonAsync<MessageDto>())!.Id); foreach (var result in results) result.Dispose();
        Assert.Equal("Voice", message.Attachment!.Kind); Assert.Equal("audio/webm;codecs=opus", message.Attachment.ContentType); Assert.Equal(200, message.Attachment.DurationMs);
        var url = path + "/attachments/" + message.Attachment.Id;
        using var response = await member.Client.GetAsync(url); Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(200, VoiceMessageMedia.Validate(await response.Content.ReadAsByteArrayAsync()).DurationMs);
        Assert.Equal(HttpStatusCode.NotFound, (await outsider.Client.GetAsync(url)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await Upload(outsider.Client, path, Guid.NewGuid(), bytes: bytes, voice: true)).StatusCode);
        // Different raw duration metadata must conflict even when normalization would yield identical stored audio.
        Assert.Equal(HttpStatusCode.Conflict, (await Upload(owner.Client, path, id, bytes: VoiceMessageMediaTests.Recording(10, declaredDuration: 1), voice: true)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await Upload(owner.Client, path, id)).StatusCode);
        Assert.Single((await owner.Client.GetFromJsonAsync<MessageSnapshot>(path + "/messages"))!.Messages);
        Assert.Equal(message.Attachment, (await owner.Client.GetFromJsonAsync<CatchUpPage>(path + "/events?after=0"))!.Events.Single().Payload!.Attachment);
        await using (var restarted = Factory())
        {
            using var copied = restarted.CreateClient(new WebApplicationFactoryClientOptions { HandleCookies = false }); copied.DefaultRequestHeaders.Add("Cookie", owner.Cookie);
            var persisted = (await copied.GetFromJsonAsync<MessageSnapshot>(path + "/messages"))!.Messages.Single(); Assert.Equal(message.Attachment, persisted.Attachment);
            using var stored = await copied.GetAsync(url); Assert.Equal(HttpStatusCode.OK, stored.StatusCode); Assert.Equal(200, VoiceMessageMedia.Validate(await stored.Content.ReadAsByteArrayAsync()).DurationMs);
        }
        Assert.Equal(HttpStatusCode.OK, (await Command(owner.Client, $"/api/v1/communities/{community.Id}/members/{member.Profile.Id}/ban", new { Banned = true }, "PUT")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await member.Client.GetAsync(url)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Command(owner.Client, path + $"/messages/{message.Id}/delete", new { ClientRequestId = Guid.NewGuid(), ExpectedVersion = "1" })).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await owner.Client.GetAsync(url)).StatusCode);
        using var scope = host.Services.CreateScope(); var db = scope.ServiceProvider.GetRequiredService<AppDbContext>(); var files = scope.ServiceProvider.GetRequiredService<AttachmentStore>();
        await AttachmentCleanup.PurgeAsync(db, files, default);
        Assert.True((await db.MessageAttachments.SingleAsync(item => item.Id == Guid.Parse(message.Attachment.Id))).Purged);
    }

    [Fact]
    public async Task InvalidVoiceMediaCsrfAndReadOnlyPermissionsDoNotPublish()
    {
        await using var host = Factory(); using var owner = await User(host); using var member = await User(host);
        var community = await Create(owner); await Join(owner, member, community); var path = PathFor(community); var valid = VoiceMessageMediaTests.Recording(10);
        Assert.Equal(HttpStatusCode.BadRequest, (await Upload(owner.Client, path, Guid.NewGuid(), bytes: valid, csrf: false, voice: true)).StatusCode);
        foreach (var bytes in new[] { VoiceMessageMediaTests.Recording(3001), VoiceMessageMediaTests.Recording(1, "V_VP8", 1), new byte[32] })
            Assert.Equal(HttpStatusCode.UnprocessableEntity, (await Upload(owner.Client, path, Guid.NewGuid(), bytes: bytes, voice: true)).StatusCode);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, (await Upload(owner.Client, path, Guid.NewGuid(), bytes: new byte[VoiceMessageMedia.MaxBytes + 1], voice: true)).StatusCode);
        var policy = (await owner.Client.GetFromJsonAsync<AccessPolicy>($"/api/v1/communities/{community.Id}/access"))!;
        policy = policy with { ChannelRules = [new(Guid.Parse(community.Channels[0].Id), Guid.Parse(community.Id), 0, ChannelAccess.Send)] };
        Assert.Equal(HttpStatusCode.OK, (await Command(owner.Client, $"/api/v1/communities/{community.Id}/access", new SaveAccessRequest(Guid.NewGuid(), policy), "PUT")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await Upload(member.Client, path, Guid.NewGuid(), bytes: valid, voice: true)).StatusCode);
        Assert.Empty((await owner.Client.GetFromJsonAsync<MessageSnapshot>(path + "/messages"))!.Messages);
    }

    [Fact]
    public async Task InvalidAttachmentsAndMissingCsrfDoNotCreateMessages()
    {
        await using var host = Factory(); using var owner = await User(host); var community = await Create(owner); var path = PathFor(community);
        Assert.Equal(HttpStatusCode.BadRequest, (await Upload(owner.Client, path, Guid.NewGuid(), csrf: false)).StatusCode);
        foreach (var name in new[] { "bad.svg", "fake.png", "../escape.txt", "folder\\escape.txt" })
            Assert.Equal(HttpStatusCode.UnprocessableEntity, (await Upload(owner.Client, path, Guid.NewGuid(), name)).StatusCode);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, (await Upload(owner.Client, path, Guid.NewGuid(), bytes: new byte[AttachmentStore.MaxBytes + 1])).StatusCode);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, (await Upload(owner.Client, path, Guid.NewGuid(), bytes: [])).StatusCode);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, (await Upload(owner.Client, path, Guid.NewGuid(), bytes: new byte[] { 255, 255 })).StatusCode);
        Assert.Empty((await owner.Client.GetFromJsonAsync<MessageSnapshot>(path + "/messages"))!.Messages);
    }

    [Fact]
    public async Task AttachmentQuotaRejectsWithoutPublishing()
    {
        await using var host = new FoundationFactory(connection: database.Connection, fileQuota: 1);
        using var owner = await User(host); var community = await Create(owner);
        Assert.Equal(HttpStatusCode.Conflict, (await Upload(owner.Client, PathFor(community), Guid.NewGuid())).StatusCode);
        Assert.Empty((await owner.Client.GetFromJsonAsync<MessageSnapshot>(PathFor(community) + "/messages"))!.Messages);
    }

    [Fact]
    public async Task UnavailableAttachmentStorageFailsWithoutPublishing()
    {
        var root = Path.GetFullPath("../../../../../..", AppContext.BaseDirectory);
        var blocked = Path.Combine(root, ".local", "artifacts", $"blocked-file-storage-{Guid.NewGuid():N}.txt");
        await File.WriteAllTextAsync(blocked, "Synthetic blocked storage path");
        await using var host = new FoundationFactory(connection: database.Connection, fileRoot: blocked);
        using var owner = await User(host); var community = await Create(owner);
        using var response = await Upload(owner.Client, PathFor(community), Guid.NewGuid());
        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.DoesNotContain(blocked, await response.Content.ReadAsStringAsync());
        Assert.Empty((await owner.Client.GetFromJsonAsync<MessageSnapshot>(PathFor(community) + "/messages"))!.Messages);
    }

    [Fact]
    public async Task AttachmentDownloadsFollowPrivateChannelAndReadOnlyPermissionChanges()
    {
        await using var host = Factory(); using var owner = await User(host); using var member = await User(host);
        var community = await Create(owner); await Join(owner, member, community); var path = PathFor(community);
        using var upload = await Upload(owner.Client, path, Guid.NewGuid());
        var message = (await upload.Content.ReadFromJsonAsync<MessageDto>())!;
        var url = path + "/attachments/" + message.Attachment!.Id;
        var policy = (await owner.Client.GetFromJsonAsync<AccessPolicy>($"/api/v1/communities/{community.Id}/access"))!;
        using var readOnly = await Command(owner.Client, $"/api/v1/communities/{community.Id}/access", new SaveAccessRequest(Guid.NewGuid(), policy with { Roles = policy.Roles.Select(r => r with { Grants = ChannelAccess.View }).ToArray() }), "PUT");
        Assert.Equal(HttpStatusCode.OK, readOnly.StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await member.Client.GetAsync(url)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await Upload(member.Client, path, Guid.NewGuid())).StatusCode);
        policy = (await owner.Client.GetFromJsonAsync<AccessPolicy>($"/api/v1/communities/{community.Id}/access"))!;
        using var privatePolicy = await Command(owner.Client, $"/api/v1/communities/{community.Id}/access", new SaveAccessRequest(Guid.NewGuid(), policy with { Roles = policy.Roles.Select(r => r with { Grants = 0 }).ToArray() }), "PUT");
        Assert.Equal(HttpStatusCode.OK, privatePolicy.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await member.Client.GetAsync(url)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await Upload(member.Client, path, Guid.NewGuid())).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await owner.Client.GetAsync(url)).StatusCode);
    }
    private sealed record Person(HttpClient Client, UserProfile Profile, string Cookie) : IDisposable { public void Dispose() => Client.Dispose(); }
    private static async Task<HttpResponseMessage> Command(HttpClient client, string path, object? body = null, string method = "POST")
    {
        var csrf = (await client.GetFromJsonAsync<CsrfResponse>("/api/v1/account/csrf"))!;
        using var request = new HttpRequestMessage(new HttpMethod(method), path);
        request.Headers.Add("X-CSRF-TOKEN", csrf.RequestToken);
        if (body is not null) request.Content = JsonContent.Create(body);
        return await client.SendAsync(request);
    }
    private static async Task<Person> User(FoundationFactory factory)
    {
        var client = factory.CreateClient();
        using var response = await Command(client, "/api/v1/account/register", new { Email = $"messages-{Guid.NewGuid():N}@example.test", Password = "Synthetic message passphrase 42", DisplayName = "Message tester" });
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return new(client, (await response.Content.ReadFromJsonAsync<UserProfile>())!, response.Headers.GetValues("Set-Cookie").Single(value => value.StartsWith("dosvyazi.session=", StringComparison.Ordinal)).Split(';')[0]);
    }
    private static async Task<CommunityDetails> Create(Person owner)
    {
        using var response = await Command(owner.Client, "/api/v1/communities", new { ClientRequestId = Guid.NewGuid(), Name = "Message test community" });
        return (await response.Content.ReadFromJsonAsync<CommunityDetails>())!;
    }
    private static string PathFor(CommunityDetails community) => $"/api/v1/communities/{community.Id}/channels/{community.Channels[0].Id}";
    private static async Task Join(Person owner, Person member, CommunityDetails community)
    {
        using var response = await Command(owner.Client, $"/api/v1/communities/{community.Id}/invites", new { ClientRequestId = Guid.NewGuid(), LifetimeHours = 24, MaxUses = 10 });
        var invite = (await response.Content.ReadFromJsonAsync<CreatedInvite>())!;
        using var join = await Command(member.Client, "/api/v1/communities/join", new { invite.Code });
        Assert.Equal(HttpStatusCode.OK, join.StatusCode);
    }
    private static async Task<MessageDto> Send(Person user, CommunityDetails community, string text, Guid? clientId = null)
    {
        using var response = await Command(user.Client, PathFor(community) + "/messages", new { ClientMessageId = clientId ?? Guid.NewGuid(), Content = text });
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<MessageDto>())!;
    }
    private async Task Publish(FoundationFactory factory, CommunityDetails community)
    {
        using var scope = factory.Services.CreateScope();
        var context = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var ids = await context.OutboxEntries.Where(item => item.Event.ChannelId == Guid.Parse(community.Channels[0].Id)).Select(item => item.Id).ToArrayAsync();
        var publisher = scope.ServiceProvider.GetRequiredService<EventPublisher>();
        foreach (var id in ids) { context.ChangeTracker.Clear(); await publisher.PublishAsync(id, CancellationToken.None); }
    }

    [Fact]
    public async Task ConcurrentRetriesAcrossHostsAreAtomicAndPayloadBound()
    {
        await using var first = Factory();
        await using var second = Factory();
        using var owner = await User(first);
        var community = await Create(owner);
        using var replayClient = second.CreateClient();
        replayClient.DefaultRequestHeaders.Add("Cookie", owner.Cookie);
        using var replay = new Person(replayClient, owner.Profile, owner.Cookie);
        var id = Guid.NewGuid();
        var results = await Task.WhenAll(Send(owner, community, "Exact retry\n<script>safe text</script>", id), Send(replay, community, "Exact retry\n<script>safe text</script>", id));
        Assert.Equal(results[0], results[1]);
        Assert.Equal("1", results[0].Sequence);
        using var conflict = await Command(owner.Client, PathFor(community) + "/messages", new { ClientMessageId = id, Content = "Changed" });
        Assert.Equal(HttpStatusCode.Conflict, conflict.StatusCode);
        using var scope = first.Services.CreateScope();
        var context = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var channel = Guid.Parse(community.Channels[0].Id);
        Assert.Equal(1, await context.Messages.CountAsync(item => item.ChannelId == channel));
        Assert.Equal(1, await context.ChannelEvents.CountAsync(item => item.ChannelId == channel));
        Assert.Equal(1, await context.OutboxEntries.CountAsync(item => item.Event.ChannelId == channel));
        Assert.Equal(1, (await context.TextChannels.SingleAsync(item => item.Id == channel)).LastSequence);
    }

    [Fact]
    public async Task TwoAuthorsShareOrderedHistoryButThirdAndCrossCommunityIdsAreDenied()
    {
        await using var factory = Factory();
        using var owner = await User(factory); using var member = await User(factory); using var outsider = await User(factory);
        var community = await Create(owner); await Join(owner, member, community);
        var other = await Create(outsider);
        var id = Guid.NewGuid();
        var sent = await Task.WhenAll(Send(owner, community, "Owner text", id), Send(member, community, "Member text", id));
        Assert.Equal(new[] { "1", "2" }, sent.Select(item => item.Sequence).Order().ToArray());
        var history = (await member.Client.GetFromJsonAsync<MessageSnapshot>(PathFor(community) + "/messages"))!;
        Assert.Equal(2, history.Messages.Length); Assert.Equal("2", history.Watermark);
        Assert.Equal(HttpStatusCode.NotFound, (await outsider.Client.GetAsync(PathFor(community) + "/messages")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await outsider.Client.GetAsync(PathFor(community) + "/events?after=0")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await Command(outsider.Client, PathFor(community) + "/messages", new { ClientMessageId = Guid.NewGuid(), Content = "Spoof" })).StatusCode);
        var foreign = $"/api/v1/communities/{community.Id}/channels/{other.Channels[0].Id}/messages";
        Assert.Equal(HttpStatusCode.NotFound, (await owner.Client.GetAsync(foreign)).StatusCode);
        using var anonymous = factory.CreateClient();
        Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.GetAsync(PathFor(community) + "/messages")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await owner.Client.PostAsJsonAsync(PathFor(community) + "/messages", new { ClientMessageId = Guid.NewGuid(), Content = "Without CSRF" })).StatusCode);
        foreach (var text in new[] { " ", new string('x', 4001), "bad\u0001text" })
            Assert.Equal(HttpStatusCode.BadRequest, (await Command(owner.Client, PathFor(community) + "/messages", new { ClientMessageId = Guid.NewGuid(), Content = text })).StatusCode);
    }

    [Fact]
    public async Task KeysetPagesAndJournalCatchUpHaveConsistentWatermarksAndExpiredCursorReset()
    {
        await using var factory = Factory(); using var owner = await User(factory); var community = await Create(owner);
        using (var scope = factory.Services.CreateScope())
        {
            var service = scope.ServiceProvider.GetRequiredService<MessageService>();
            var context = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            for (var i = 0; i < 105; i++)
            {
                context.ChangeTracker.Clear();
                await service.SendAsync(Guid.Parse(community.Id), Guid.Parse(community.Channels[0].Id), Guid.Parse(owner.Profile.Id), new(Guid.NewGuid(), $"Page {i}"), CancellationToken.None);
            }
        }
        var latest = (await owner.Client.GetFromJsonAsync<MessageSnapshot>(PathFor(community) + "/messages"))!;
        Assert.Equal(50, latest.Messages.Length); Assert.Equal("56", latest.Messages[0].Sequence); Assert.Equal("105", latest.Watermark); Assert.True(latest.HasOlder);
        var older = (await owner.Client.GetFromJsonAsync<MessageSnapshot>(PathFor(community) + "/messages?before=56"))!;
        Assert.Equal("6", older.Messages[0].Sequence); Assert.Equal("55", older.Messages[^1].Sequence);
        var page = (await owner.Client.GetFromJsonAsync<CatchUpPage>(PathFor(community) + "/events?after=0"))!;
        Assert.Equal(100, page.Events.Length); Assert.True(page.HasMore); Assert.Equal("100", page.NextSequence); Assert.Equal("105", page.Watermark);
        var tail = (await owner.Client.GetFromJsonAsync<CatchUpPage>(PathFor(community) + "/events?after=100"))!;
        Assert.Equal(5, tail.Events.Length); Assert.False(tail.HasMore); Assert.All(tail.Events, item => { Assert.Equal(1, item.SchemaVersion); Assert.Equal("message.created", item.Kind); Assert.Equal(item.Sequence, Assert.IsType<MessageDto>(item.Payload).Sequence); });
        foreach (var cursor in new[] { "-1", "106", "nonsense", "9223372036854775808" })
            Assert.Equal(HttpStatusCode.BadRequest, (await owner.Client.GetAsync(PathFor(community) + $"/events?after={cursor}")).StatusCode);
        using var finalScope = factory.Services.CreateScope();
        await finalScope.ServiceProvider.GetRequiredService<AppDbContext>().ChannelEvents.Where(item => item.ChannelId == Guid.Parse(community.Channels[0].Id) && item.Sequence == 100)
            .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.CreatedAt, DateTimeOffset.UtcNow.AddDays(-8)));
        Assert.Equal(HttpStatusCode.Conflict, (await owner.Client.GetAsync(PathFor(community) + "/events?after=100")).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await owner.Client.GetAsync(PathFor(community) + "/events?after=0")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await owner.Client.GetAsync(PathFor(community) + "/messages")).StatusCode);
    }

    [Fact]
    public async Task RestartRecoversMessagesAndUnpublishedOutboxWithoutDuplicateCommands()
    {
        string cookie; CommunityDetails community; MessageDto message; var id = Guid.NewGuid();
        await using (var first = Factory())
        {
            using var owner = await User(first); community = await Create(owner); cookie = owner.Cookie;
            message = await Send(owner, community, "Survives restart", id);
        }
        await using var restarted = Factory();
        using var replay = restarted.CreateClient(); replay.DefaultRequestHeaders.Add("Cookie", cookie);
        using var response = await Command(replay, PathFor(community) + "/messages", new { ClientMessageId = id, Content = "Survives restart" });
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.Equal(message, await response.Content.ReadFromJsonAsync<MessageDto>());
        var catchUp = (await replay.GetFromJsonAsync<CatchUpPage>(PathFor(community) + "/events?after=0"))!;
        Assert.Equal(message, Assert.Single(catchUp.Events).Payload);
        await Publish(restarted, community); await Publish(restarted, community);
        using var scope = restarted.Services.CreateScope(); var context = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.NotNull((await context.OutboxEntries.SingleAsync(item => item.Event.ChannelId == Guid.Parse(community.Channels[0].Id))).PublishedAt);
    }

    private sealed class FailingProxy : IClientProxy
    {
        public Task SendCoreAsync(string method, object?[] args, CancellationToken cancellationToken = default) => throw new IOException("Synthetic publication failure");
    }
    private sealed class ProxyClients(IClientProxy proxy) : IHubClients
    {
        public IClientProxy All => proxy;
        public IClientProxy AllExcept(IReadOnlyList<string> excludedConnectionIds) => proxy;
        public IClientProxy Client(string connectionId) => proxy;
        public IClientProxy Clients(IReadOnlyList<string> connectionIds) => proxy;
        public IClientProxy Group(string groupName) => proxy;
        public IClientProxy GroupExcept(string groupName, IReadOnlyList<string> excludedConnectionIds) => proxy;
        public IClientProxy Groups(IReadOnlyList<string> groupNames) => proxy;
        public IClientProxy User(string userId) => proxy;
        public IClientProxy Users(IReadOnlyList<string> userIds) => proxy;
    }
    private sealed class FailingHub : IHubContext<MessagesHub>
    {
        public IHubClients Clients { get; } = new ProxyClients(new FailingProxy());
        public IGroupManager Groups => throw new NotSupportedException();
    }

    [Fact]
    public async Task PublicationFailureLeavesDurableEntryForRetry()
    {
        await using var factory = Factory(); using var owner = await User(factory); var community = await Create(owner);
        await Send(owner, community, "Persisted before publication failure");
        using var scope = factory.Services.CreateScope(); var context = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var userId = Guid.Parse(owner.Profile.Id);
        var session = await context.Sessions.Include(item => item.User).SingleAsync(item => item.UserId == userId);
        var connections = factory.Services.GetRequiredService<MessageConnections>();
        Assert.True(connections.Add(new("synthetic-routing-id", userId, session.Id, session.User.SecurityStamp!, Guid.Parse(community.Id), Guid.Parse(community.Channels[0].Id), () => { })));
        var entry = await context.OutboxEntries.SingleAsync(item => item.Event.ChannelId == Guid.Parse(community.Channels[0].Id));
        var failing = new EventPublisher(context, connections, new FailingHub());
        await Assert.ThrowsAsync<IOException>(() => failing.PublishAsync(entry.Id, CancellationToken.None));
        context.ChangeTracker.Clear();
        Assert.Null((await context.OutboxEntries.SingleAsync(item => item.Id == entry.Id)).PublishedAt);
        Assert.Single(await context.Messages.Where(item => item.ChannelId == Guid.Parse(community.Channels[0].Id)).ToArrayAsync());
        await Publish(factory, community);
        context.ChangeTracker.Clear();
        Assert.NotNull((await context.OutboxEntries.SingleAsync(item => item.Id == entry.Id)).PublishedAt);
        connections.Remove("synthetic-routing-id");
    }

    private static async Task Frame(WebSocket socket, object value) => await socket.SendAsync(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(value) + "\u001e"), WebSocketMessageType.Text, true, CancellationToken.None);
    private static async Task<JsonElement> Receive(WebSocket socket)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(8));
        var bytes = new byte[8192];
        var result = await socket.ReceiveAsync(bytes, timeout.Token);
        Assert.Equal(WebSocketMessageType.Text, result.MessageType);
        return JsonDocument.Parse(Encoding.UTF8.GetString(bytes, 0, result.Count).Split('\u001e')[0]).RootElement.Clone();
    }
    private static async Task<WebSocket> Connect(FoundationFactory factory, Person user)
    {
        var client = factory.Server.CreateWebSocketClient();
        client.ConfigureRequest = request => { request.Headers.Origin = "http://localhost"; request.Headers.Cookie = user.Cookie; };
        var socket = await client.ConnectAsync(new Uri("ws://localhost/hubs/messages"), CancellationToken.None);
        await Frame(socket, new { protocol = "json", version = 1 });
        var handshake = await Receive(socket); Assert.False(handshake.TryGetProperty("error", out _));
        return socket;
    }
    private static Task Subscribe(WebSocket socket, CommunityDetails community) => Frame(socket, new { type = 1, invocationId = "1", target = "Subscribe", arguments = new[] { community.Id, community.Channels[0].Id } });

    [Fact]
    public async Task EditsKeepCreationOrderRecoverCurrentContentAndDeletesNeverReplayBodies()
    {
        await using var factory = Factory(); using var owner = await User(factory); using var member = await User(factory); var c = await Create(owner); await Join(owner, member, c);
        var original = await Send(member, c, "Original content must be cleared"); await Send(owner, c, "Second message");
        var root = PathFor(c) + $"/messages/{original.Id}";
        var request = new EditMessageRequest(Guid.NewGuid(), "1", "Current edited content");
        Assert.Equal(HttpStatusCode.Forbidden, (await Command(owner.Client, root, request, "PUT")).StatusCode);
        using var edited = await Command(member.Client, root, request, "PUT"); Assert.Equal(HttpStatusCode.OK, edited.StatusCode);
        var change = (await edited.Content.ReadFromJsonAsync<MessageCommandResult>())!; Assert.Equal("2", change.AppliedVersion); Assert.Equal("1", change.Current.Sequence);
        using var retry = await Command(member.Client, root, request, "PUT"); Assert.Equal(change, await retry.Content.ReadFromJsonAsync<MessageCommandResult>());
        Assert.Equal(HttpStatusCode.Conflict, (await Command(member.Client, root, request with { Content = "Changed retry" }, "PUT")).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await Command(member.Client, root, new EditMessageRequest(Guid.NewGuid(), "1", "Stale draft"), "PUT")).StatusCode);
        var history = (await member.Client.GetFromJsonAsync<MessageSnapshot>(PathFor(c) + "/messages"))!; Assert.Equal("3", history.Watermark); Assert.Equal(original.Id, history.Messages[0].Id);
        var events = (await member.Client.GetFromJsonAsync<CatchUpPage>(PathFor(c) + "/events?after=0"))!;
        Assert.Equal(new[] { "1", "2", "3" }, events.Events.Select(e => e.Sequence));
        Assert.Equal("Current edited content", events.Events[0].Payload!.Content); Assert.Equal("message.edited", events.Events[2].Kind);
        var deleteRequest = new DeleteMessageRequest(Guid.NewGuid(), "2");
        Assert.Equal(HttpStatusCode.OK, (await Command(owner.Client, root + "/delete", deleteRequest)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Command(owner.Client, root + "/delete", deleteRequest)).StatusCode);
        events = (await member.Client.GetFromJsonAsync<CatchUpPage>(PathFor(c) + "/events?after=0"))!;
        Assert.Equal(4, events.Events.Length); Assert.All(events.Events.Where(e => e.MessageId == original.Id), e => { Assert.Null(e.Payload); Assert.Equal("message.deleted", e.Kind); });
        Assert.Single((await member.Client.GetFromJsonAsync<MessageSnapshot>(PathFor(c) + "/messages"))!.Messages);
        Assert.Equal(HttpStatusCode.Conflict, (await Command(member.Client, root, new EditMessageRequest(Guid.NewGuid(), "3", "Cannot restore"), "PUT")).StatusCode);
        using var sendRetry = await Command(member.Client, PathFor(c) + "/messages", new SendMessageRequest(Guid.Parse(original.ClientMessageId), "Original content must be cleared"));
        Assert.Equal(HttpStatusCode.Created, sendRetry.StatusCode); Assert.True((await sendRetry.Content.ReadFromJsonAsync<MessageDto>())!.Deleted);
        using var scope = factory.Services.CreateScope(); var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.Equal("", (await db.Messages.SingleAsync(m => m.Id == Guid.Parse(original.Id))).Content);
        Assert.Equal(2, await db.MessageCommands.CountAsync(command => command.MessageId == Guid.Parse(original.Id)));
        var audit = (await owner.Client.GetFromJsonAsync<AuditDto[]>($"/api/v1/communities/{c.Id}/audit"))!; Assert.Single(audit, a => a.Action == "message.deleted");
        Assert.DoesNotContain("Original content", System.Text.Json.JsonSerializer.Serialize(audit));
    }

    [Fact]
    public async Task ConcurrentEditsHaveOneWinnerAndHiddenChannelsDenyModeration()
    {
        await using var factory = Factory(); using var owner = await User(factory); using var member = await User(factory); var c = await Create(owner); await Join(owner, member, c);
        var message = await Send(member, c, "Concurrent edit"); var path = PathFor(c) + $"/messages/{message.Id}";
        using var peer = factory.CreateClient(); peer.DefaultRequestHeaders.Add("Cookie", member.Cookie);
        var responses = await Task.WhenAll(Command(member.Client, path, new EditMessageRequest(Guid.NewGuid(), "1", "First"), "PUT"), Command(peer, path, new EditMessageRequest(Guid.NewGuid(), "1", "Second"), "PUT"));
        Assert.Single(responses, r => r.StatusCode == HttpStatusCode.OK); Assert.Single(responses, r => r.StatusCode == HttpStatusCode.Conflict);
        var root = $"/api/v1/communities/{c.Id}"; var policy = (await owner.Client.GetFromJsonAsync<AccessPolicy>(root + "/access"))!;
        Assert.Equal(HttpStatusCode.OK, (await Command(owner.Client, root + "/access", new SaveAccessRequest(Guid.NewGuid(), policy with { Roles = [new(Guid.Parse(c.Id), "everyone", ChannelAccess.ManageMessages, 0)] }), "PUT")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await Command(member.Client, path + "/delete", new DeleteMessageRequest(Guid.NewGuid(), "2"))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await Command(member.Client, path, new EditMessageRequest(Guid.NewGuid(), "2", "Hidden edit"), "PUT")).StatusCode);
    }

    [Fact]
    public async Task PolicyRevocationDeniesNewHubSubscriptionsAndAbortsExistingBeforePublication()
    {
        await using var factory = Factory(); using var owner = await User(factory); using var member = await User(factory);
        var community = await Create(owner); await Join(owner, member, community);
        using var socket = await Connect(factory, member); await Subscribe(socket, community); Assert.False((await Receive(socket)).TryGetProperty("error", out _));
        await Send(owner, community, "Queued before text policy revocation");
        var root = $"/api/v1/communities/{community.Id}";
        var policy = (await owner.Client.GetFromJsonAsync<AccessPolicy>(root + "/access"))!;
        using var revoked = await Command(owner.Client, root + "/access", new SaveAccessRequest(Guid.NewGuid(), policy with { Roles = [new(Guid.Parse(community.Id), "everyone", 0)] }), "PUT");
        Assert.Equal(HttpStatusCode.OK, revoked.StatusCode);
        using var denied = await Connect(factory, member); await Subscribe(denied, community); Assert.True((await Receive(denied)).TryGetProperty("error", out _));
        await Publish(factory, community);
        Assert.Empty(factory.Services.GetRequiredService<MessageConnections>().All());
        Assert.Equal(HttpStatusCode.NotFound, (await member.Client.GetAsync(PathFor(community) + "/events?after=0")).StatusCode);
    }

    [Fact]
    public async Task RealHubAuthorizesSubscriptionsAndPublishesOnlyContentFreeHints()
    {
        await using var factory = Factory(); using var owner = await User(factory); using var member = await User(factory); using var outsider = await User(factory);
        var community = await Create(owner); await Join(owner, member, community);
        using var denied = await Connect(factory, outsider); await Subscribe(denied, community);
        Assert.True((await Receive(denied)).TryGetProperty("error", out _));
        using var socket = await Connect(factory, member); await Subscribe(socket, community);
        Assert.False((await Receive(socket)).TryGetProperty("error", out _));
        var message = await Send(owner, community, "Private body must never enter a hint");
        await Publish(factory, community);
        var notification = await Receive(socket);
        Assert.Equal("ChannelChanged", notification.GetProperty("target").GetString());
        var hint = notification.GetProperty("arguments")[0];
        Assert.Equal(message.Sequence, hint.GetProperty("sequence").GetString());
        Assert.False(hint.TryGetProperty("payload", out _)); Assert.DoesNotContain(message.Content, notification.ToString());
        Assert.Equal(message, Assert.Single((await member.Client.GetFromJsonAsync<CatchUpPage>(PathFor(community) + "/events?after=0"))!.Events).Payload);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task BanOrLogoutRemovesExistingSubscriptionsBeforeFurtherPublication(bool logout)
    {
        await using var factory = Factory(); using var owner = await User(factory); using var member = await User(factory);
        var community = await Create(owner); await Join(owner, member, community);
        using var socket = await Connect(factory, member); await Subscribe(socket, community); await Receive(socket);
        await Send(owner, community, "Pending publication");
        if (logout) { using var response = await Command(member.Client, "/api/v1/account/logout"); Assert.True(response.IsSuccessStatusCode); }
        else { using var response = await Command(owner.Client, $"/api/v1/communities/{community.Id}/members/{member.Profile.Id}/ban", new { Banned = true }, "PUT"); Assert.True(response.IsSuccessStatusCode); }
        await Publish(factory, community);
        Assert.Empty(factory.Services.GetRequiredService<MessageConnections>().All());
        Assert.Equal(logout ? HttpStatusCode.Unauthorized : HttpStatusCode.NotFound, (await member.Client.GetAsync(PathFor(community) + "/events?after=0")).StatusCode);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("https://foreign.example")]
    public async Task HubRequiresExplicitSameOriginForAllTransports(string? origin)
    {
        await using var factory = Factory(); using var owner = await User(factory);
        using var request = new HttpRequestMessage(HttpMethod.Post, "/hubs/messages/negotiate?negotiateVersion=1");
        if (origin is not null) request.Headers.Add("Origin", origin);
        Assert.Equal(HttpStatusCode.Forbidden, (await owner.Client.SendAsync(request)).StatusCode);
        using var get = new HttpRequestMessage(HttpMethod.Get, "/hubs/messages");
        if (origin is not null) get.Headers.Add("Origin", origin);
        Assert.Equal(HttpStatusCode.Forbidden, (await owner.Client.SendAsync(get)).StatusCode);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task MessageWaitingBehindBanOrPolicyChangeRereadsAccessAndPersistsNothing(bool policyChange)
    {
        await using var factory = Factory(); using var owner = await User(factory); using var member = await User(factory);
        var community = await Create(owner); await Join(owner, member, community);
        var token = (await member.Client.GetFromJsonAsync<CsrfResponse>("/api/v1/account/csrf"))!.RequestToken;
        await using var blocker = new NpgsqlConnection(database.Connection); await blocker.OpenAsync(); await using var transaction = await blocker.BeginTransactionAsync();
        await using (var command = new NpgsqlCommand("SELECT 1 FROM \"Communities\" WHERE \"Id\"=@community FOR UPDATE", blocker, transaction))
        { command.Parameters.AddWithValue("community", Guid.Parse(community.Id)); await command.ExecuteScalarAsync(); }
        await using (var command = new NpgsqlCommand(policyChange ? "UPDATE \"CommunityRoles\" SET \"Grants\"=0 WHERE \"CommunityId\"=@community" : "UPDATE \"Memberships\" SET \"Status\"='Banned' WHERE \"CommunityId\"=@community AND \"UserId\"=@user", blocker, transaction))
        { command.Parameters.AddWithValue("community", Guid.Parse(community.Id)); command.Parameters.AddWithValue("user", Guid.Parse(member.Profile.Id)); await command.ExecuteNonQueryAsync(); }
        using var request = new HttpRequestMessage(HttpMethod.Post, PathFor(community) + "/messages") { Content = JsonContent.Create(new { ClientMessageId = Guid.NewGuid(), Content = "Must not persist" }) }; request.Headers.Add("X-CSRF-TOKEN", token);
        var pending = member.Client.SendAsync(request);
        var waiting = false;
        for (var i = 0; i < 30 && !waiting; i++)
        {
            await using var probe = new NpgsqlCommand("SELECT pg_stat_clear_snapshot(); SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND wait_event_type='Lock' AND query LIKE '%Communities%' AND query LIKE '%FOR UPDATE%')", blocker, transaction);
            await using var reader = await probe.ExecuteReaderAsync(); await reader.NextResultAsync(); await reader.ReadAsync(); waiting = reader.GetBoolean(0);
            if (!waiting) await Task.Delay(25);
        }
        Assert.True(waiting); await transaction.CommitAsync();
        using var response = await pending; Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        using var scope = factory.Services.CreateScope(); var context = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.False(await context.Messages.AnyAsync(item => item.ChannelId == Guid.Parse(community.Channels[0].Id)));
        Assert.False(await context.ChannelEvents.AnyAsync(item => item.ChannelId == Guid.Parse(community.Channels[0].Id)));
    }
}
