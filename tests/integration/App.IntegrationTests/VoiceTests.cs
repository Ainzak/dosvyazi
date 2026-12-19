using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using App.Api.Features.Accounts;
using App.Api.Features.Communities;
using App.Api.Features.Voice;
using App.Api.Infrastructure.Persistence;
using Livekit.Server.Sdk.Dotnet;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;

namespace App.IntegrationTests;

[Trait("Category", "PostgreSQL")]
public sealed partial class VoiceTests(AccountsDatabase storage) : IClassFixture<AccountsDatabase>
{
    private const string Secret = "synthetic_test_secret_32_characters_minimum";
    private FoundationFactory Factory(FakeVoice voice, bool admission = false) => new(connection: storage.Connection, voice: voice, protectedVoice: admission);
    private static string Path(string community, string suffix = "") => $"/api/v1/communities/{community}/voice{suffix}";
    private static async Task<HttpResponseMessage> Send(HttpClient client, string path, object? body = null, string method = "POST")
    {
        var csrf = (await client.GetFromJsonAsync<CsrfResponse>("/api/v1/account/csrf"))!.RequestToken;
        using var request = new HttpRequestMessage(new HttpMethod(method), path);
        request.Headers.Add("X-CSRF-TOKEN", csrf);
        if (body is not null) request.Content = JsonContent.Create(body);
        return await client.SendAsync(request);
    }
    private static async Task<UserProfile> Register(HttpClient client)
    {
        using var response = await Send(client, "/api/v1/account/register", new { Email = $"voice-{Guid.NewGuid():N}@example.test", Password = "Synthetic voice passphrase 42", DisplayName = "Voice member" });
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<UserProfile>())!;
    }
    private static async Task<string> Create(HttpClient client)
    {
        using var response = await Send(client, "/api/v1/communities", new { ClientRequestId = Guid.NewGuid(), Name = "Voice test" });
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<CommunityDetails>())!.Id;
    }
    private static async Task AddMember(HttpClient owner, HttpClient member, string community)
    {
        using var invite = await Send(owner, $"/api/v1/communities/{community}/invites", new { ClientRequestId = Guid.NewGuid(), LifetimeHours = 24, MaxUses = 3 });
        var code = (await invite.Content.ReadFromJsonAsync<CreatedInvite>())!.Code;
        Assert.Equal(HttpStatusCode.OK, (await Send(member, "/api/v1/communities/join", new { Code = code })).StatusCode);
    }
    private static async Task<VoiceJoinDto> Grant(HttpClient client, string community)
    {
        using var response = await Send(client, Path(community, "/join"), new JoinVoiceRequest(Guid.NewGuid()));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<VoiceJoinDto>())!;
    }
    private static async Task Reconcile(FoundationFactory host, string community)
    {
        using var scope = host.Services.CreateScope();
        await scope.ServiceProvider.GetRequiredService<VoiceReconciler>().ReconcileAsync(Guid.Parse(community), default);
    }

    [Fact]
    public async Task SoundboardRequiresAdminForChangesAndCurrentSpeakingLeaseForPlays()
    {
        var voice = new FakeVoice();
        await using var host = Factory(voice);
        using var owner = host.CreateClient(); using var member = host.CreateClient(); using var outside = host.CreateClient();
        await Register(owner); await Register(member); await Register(outside);
        var community = await Create(owner); await AddMember(owner, member, community);
        var path = Path(community, "/soundboard");
        async Task<HttpResponseMessage> Add(HttpClient client, int size)
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, path + "/clips");
            request.Headers.Add("X-CSRF-TOKEN", (await client.GetFromJsonAsync<CsrfResponse>("/api/v1/account/csrf"))!.RequestToken);
            request.Content = new MultipartFormDataContent { { new StringContent("Chime"), "name" }, { new ByteArrayContent(new byte[size]), "audio", "sound.pcm" } };
            return await client.SendAsync(request);
        }
        Assert.Equal(HttpStatusCode.Forbidden, (await Add(member, 4800)).StatusCode);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, (await Add(owner, 240002)).StatusCode);
        var item = (await (await Add(owner, 4800)).EnsureSuccessStatusCode().Content.ReadFromJsonAsync<SoundItem>())!;
        Assert.Equal(item, await (await Add(owner, 4800)).Content.ReadFromJsonAsync<SoundItem>());
        Assert.False((await member.GetFromJsonAsync<SoundList>(path))!.CanManage);
        var file = path + "/" + item.Id;
        Assert.Equal(HttpStatusCode.NotFound, (await outside.GetAsync(file)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await Send(member, file, null, "DELETE")).StatusCode);
        var grant = await Grant(member, community);
        var cmd = new SoundboardRequest(Guid.Parse(grant.LeaseId), item.Id.ToString("N"));
        Assert.Equal(HttpStatusCode.Conflict, (await Send(owner, path, cmd)).StatusCode);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, (await Send(member, path, cmd with { Sound = "unlisted" })).StatusCode);
        voice.Actual.Add(new(grant.Identity, true, 0));
        Assert.Equal(HttpStatusCode.OK, (await Send(member, path, cmd)).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await Send(member, path, cmd)).StatusCode);
        (await Send(owner, file, null, "DELETE")).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.NotFound, (await member.GetAsync(file)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await Send(member, path, cmd)).StatusCode);
    }

    [Fact]
    public async Task PasswordResetRevokesVoiceLeaseAndRequestsDurableTransition()
    {
        await using var host = Factory(new FakeVoice()); using var client = host.CreateClient();
        var profile = await Register(client); var community = await Create(client); var grant = await Grant(client, community);
        using var preview = await Send(client, "/api/v1/account/forgot-password", new { profile.Email });
        var code = (await preview.Content.ReadFromJsonAsync<PasswordRecoveryResponse>())!.DevelopmentLink!.Split("&code=", StringSplitOptions.None)[1];
        using var reset = await Send(client, "/api/v1/account/reset-password", new { profile.Email, Code = code, Password = "Changed voice passphrase 42" });
        Assert.Equal(HttpStatusCode.NoContent, reset.StatusCode);
        using var scope = host.Services.CreateScope(); var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.False((await db.VoiceLeases.SingleAsync(l => l.Id == Guid.Parse(grant.LeaseId))).Active);
        Assert.Equal("Pending", (await db.VoiceRooms.SingleAsync(r => r.CommunityId == Guid.Parse(community))).Status);
        Assert.False(await db.Sessions.AnyAsync(s => s.UserId == Guid.Parse(profile.Id) && s.RevokedAt == null));
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync(Path(community))).StatusCode);
    }

    [Fact]
    public async Task GrantsAreMemberOnlyCsrfProtectedIdempotentAndBoundToCommunity()
    {
        var voice = new FakeVoice();
        await using var host = Factory(voice);
        using var owner = host.CreateClient(); using var outsider = host.CreateClient(); using var anonymous = host.CreateClient();
        var profile = await Register(owner); await Register(outsider);
        var community = await Create(owner); var other = await Create(owner);
        Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.GetAsync(Path(community))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await outsider.GetAsync(Path(community))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await Send(outsider, Path(community, "/join"), new JoinVoiceRequest(Guid.NewGuid()))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await owner.PostAsJsonAsync(Path(community, "/join"), new JoinVoiceRequest(Guid.NewGuid()))).StatusCode);
        var request = new JoinVoiceRequest(Guid.NewGuid());
        var results = await Task.WhenAll(Send(owner, Path(community, "/join"), request), Send(owner, Path(community, "/join"), request));
        foreach (var result in results) Assert.Equal(HttpStatusCode.OK, result.StatusCode);
        var first = (await results[0].Content.ReadFromJsonAsync<VoiceJoinDto>())!;
        Assert.Equal(first, await results[1].Content.ReadFromJsonAsync<VoiceJoinDto>());
        Assert.Equal(HttpStatusCode.Conflict, (await Send(owner, Path(other, "/join"), request)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await Send(owner, Path(other, "/join"), new JoinVoiceRequest(Guid.NewGuid()))).StatusCode);
        using var scope = host.Services.CreateScope(); var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.Equal(1, await db.VoiceLeases.CountAsync(item => item.UserId == Guid.Parse(profile.Id) && item.Active));
        var saved = await db.VoiceGrantRequests.SingleAsync(item => item.ClientRequestId == request.ClientRequestId);
        Assert.DoesNotContain(first.Token, saved.ProtectedToken);
        saved.ExpiresAt = DateTimeOffset.UtcNow.AddSeconds(-1); await db.SaveChangesAsync();
        using var stale = await Send(owner, Path(community, "/join"), request);
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        Assert.Contains("voice_join_stale", await stale.Content.ReadAsStringAsync());
        foreach (var result in results) result.Dispose();
    }

    [Theory]
    [InlineData("ban")]
    [InlineData("leave")]
    [InlineData("logout")]
    public async Task RevocationPersistsFreezeAndSurvivesControlFailureAndHostRestart(string action)
    {
        var voice = new FakeVoice();
        await using var host = Factory(voice);
        using var owner = host.CreateClient(); using var member = host.CreateClient();
        await Register(owner); var profile = await Register(member);
        var community = await Create(owner); await AddMember(owner, member, community);
        var grant = await Grant(member, community);
        var mutation = action switch
        {
            "ban" => await Send(owner, $"/api/v1/communities/{community}/members/{profile.Id}/ban", new { Banned = true }, "PUT"),
            "leave" => await Send(member, $"/api/v1/communities/{community}/leave"),
            _ => await Send(member, "/api/v1/account/logout"),
        };
        Assert.True(mutation.IsSuccessStatusCode);
        var pending = (await owner.GetFromJsonAsync<VoiceStateDto>(Path(community)))!;
        Assert.Equal("Pending", pending.Status); Assert.NotNull(pending.OperationId); Assert.Null(pending.CompletedAt);
        Assert.Equal(HttpStatusCode.Conflict, (await Send(owner, Path(community, "/join"), new JoinVoiceRequest(Guid.NewGuid()))).StatusCode);
        voice.Fail = true; await Reconcile(host, community);
        pending = (await owner.GetFromJsonAsync<VoiceStateDto>(Path(community)))!;
        Assert.Equal("Pending", pending.Status); Assert.True(pending.ControlUnavailable); Assert.Equal("1", pending.Generation);
        await using var restarted = Factory(voice);
        voice.Fail = false; await Reconcile(restarted, community);
        var completed = (await owner.GetFromJsonAsync<VoiceStateDto>(Path(community)))!;
        Assert.Equal("Ready", completed.Status); Assert.Equal("2", completed.Generation);
        Assert.Equal(pending.OperationId, completed.OperationId); Assert.NotNull(completed.CompletedAt);
        var next = await Grant(owner, community); Assert.NotEqual(grant.Identity, next.Identity);
        await Reconcile(restarted, community);
        Assert.Equal("2", (await owner.GetFromJsonAsync<VoiceStateDto>(Path(community)))!.Generation);
        using var scope = restarted.Services.CreateScope(); var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.False((await db.VoiceLeases.SingleAsync(item => item.Id == Guid.Parse(grant.LeaseId))).Active);
        var retired = await db.RetiredVoiceRooms.SingleAsync(item => item.CommunityId == Guid.Parse(community));
        Assert.Contains(new VoiceRoom(retired.RoomId, retired.Generation).Name, voice.Deleted);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task VoluntaryLeaveKeepsOtherLeasesAndRemovesOnlyDepartedIdentityAcrossControlRetry(bool failControl)
    {
        var voice = new FakeVoice(); await using var host = Factory(voice);
        using var owner = host.CreateClient(); using var member = host.CreateClient(); using var peer = host.CreateClient();
        await Register(owner); await Register(member); await Register(peer);
        var community = await Create(owner); await AddMember(owner, member, community); await AddMember(owner, peer, community);
        var first = await Grant(owner, community); var departing = await Grant(member, community); var remaining = await Grant(peer, community);
        voice.Actual.Add(new(departing.Identity, true, 1));
        var leave = new VoiceLeaseRequest(Guid.Parse(departing.LeaseId));
        Assert.Equal(HttpStatusCode.OK, (await Send(member, Path(community, "/leave"), leave)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Send(member, Path(community, "/leave"), leave)).StatusCode);
        Assert.Equal("Ready", (await owner.GetFromJsonAsync<VoiceStateDto>(Path(community)))!.Status);
        voice.Fail = failControl; await Reconcile(host, community);
        var state = (await owner.GetFromJsonAsync<VoiceStateDto>(Path(community)))!;
        Assert.Equal("1", state.Generation); Assert.Equal("Ready", state.Status); Assert.Equal(failControl, state.ControlUnavailable);
        voice.Fail = false; await Reconcile(host, community);
        Assert.Contains(Guid.Parse(departing.LeaseId), voice.Removed);
        // Replaying the old SFU identity is removed again, without rotating peers.
        voice.Actual.Add(new(departing.Identity, true, 1)); await Reconcile(host, community);
        Assert.Equal(2, voice.Removed.Count(id => id == Guid.Parse(departing.LeaseId)));
        Assert.Empty(voice.Deleted);
        Assert.Equal(HttpStatusCode.Conflict, (await Send(member, Path(community, "/heartbeat"), leave)).StatusCode);
        foreach (var item in new[] { (owner, first), (peer, remaining) })
            Assert.Equal(HttpStatusCode.OK, (await Send(item.Item1, Path(community, "/heartbeat"), new VoiceLeaseRequest(Guid.Parse(item.Item2.LeaseId)))).StatusCode);
        var fresh = await Grant(member, community); Assert.NotEqual(departing.Identity, fresh.Identity); Assert.Equal("1", fresh.Generation);
        await Send(member, Path(community, "/leave"), leave);
        Assert.Equal(HttpStatusCode.OK, (await Send(member, Path(community, "/heartbeat"), new VoiceLeaseRequest(Guid.Parse(fresh.LeaseId)))).StatusCode);
    }

    [Theory]
    [InlineData("ban")]
    [InlineData("logout")]
    public async Task DepartedIdentityReplayAfterAccessRevocationStillFreezesAndRotates(string action)
    {
        var voice = new FakeVoice(); await using var host = Factory(voice);
        using var owner = host.CreateClient(); using var member = host.CreateClient();
        await Register(owner); var profile = await Register(member); var community = await Create(owner); await AddMember(owner, member, community);
        var grant = await Grant(member, community);
        await Send(member, Path(community, "/leave"), new VoiceLeaseRequest(Guid.Parse(grant.LeaseId)));
        using var mutation = action == "ban"
            ? await Send(owner, $"/api/v1/communities/{community}/members/{profile.Id}/ban", new { Banned = true }, "PUT")
            : await Send(member, "/api/v1/account/logout");
        Assert.True(mutation.IsSuccessStatusCode);
        voice.Actual.Add(new(grant.Identity, true, 1)); await Reconcile(host, community);
        Assert.Equal("Pending", (await owner.GetFromJsonAsync<VoiceStateDto>(Path(community)))!.Status);
        Assert.Empty(voice.Removed);
        await Reconcile(host, community);
        Assert.Equal("2", (await owner.GetFromJsonAsync<VoiceStateDto>(Path(community)))!.Generation);
        Assert.NotEmpty(voice.Deleted);
    }

    [Fact]
    public async Task OldLeaveAndOldWebhookCannotClearNewLeaseAndForgedOrAlteredWebhookIsDenied()
    {
        var voice = new FakeVoice(); await using var host = Factory(voice);
        using var client = host.CreateClient(); await Register(client); var community = await Create(client);
        var old = await Grant(client, community);
        Assert.Equal(HttpStatusCode.OK, (await Send(client, Path(community, "/leave"), new VoiceLeaseRequest(Guid.Parse(old.LeaseId)))).StatusCode);
        await Reconcile(host, community); var current = await Grant(client, community);
        await Send(client, Path(community, "/leave"), new VoiceLeaseRequest(Guid.Parse(old.LeaseId)));
        using var scope = host.Services.CreateScope(); var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var room = await db.VoiceRooms.SingleAsync(item => item.CommunityId == Guid.Parse(community));
        var body = $"{{\"id\":\"{Guid.NewGuid():N}\",\"event\":\"participant_left\",\"room\":{{\"name\":\"{new VoiceRoom(room.Id, 1).Name}\"}},\"participant\":{{\"identity\":\"{old.Identity}\"}}}}";
        var jwt = new AccessToken("test_key", Secret).WithSha256(Convert.ToBase64String(SHA256.HashData(Encoding.UTF8.GetBytes(body)))).ToJwt();
        async Task<HttpStatusCode> Webhook(string content, string token)
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, "/api/v1/voice/webhook") { Content = new StringContent(content, Encoding.UTF8, "application/json") };
            request.Headers.TryAddWithoutValidation("Authorization", token);
            return (await client.SendAsync(request)).StatusCode;
        }
        Assert.Equal(HttpStatusCode.Unauthorized, await Webhook(body, "forged"));
        Assert.Equal(HttpStatusCode.Unauthorized, await Webhook(body + " ", jwt));
        Assert.Equal(HttpStatusCode.OK, await Webhook(body, jwt)); Assert.Equal(HttpStatusCode.OK, await Webhook(body, jwt));
        db.ChangeTracker.Clear();
        Assert.True((await db.VoiceLeases.SingleAsync(item => item.Id == Guid.Parse(current.LeaseId))).Active);
        Assert.Equal("Ready", (await db.VoiceRooms.SingleAsync(item => item.CommunityId == Guid.Parse(community))).Status);
    }

    [Fact]
    public async Task MembershipForeignKeyCanCompleteWhileVoiceGrantWaitsForCommunity()
    {
        await using var host = Factory(new FakeVoice());
        using var owner = host.CreateClient(); using var member = host.CreateClient();
        await Register(owner); var profile = await Register(member); var community = await Create(owner);
        await using var connection = new NpgsqlConnection(storage.Connection); await connection.OpenAsync();
        await using var transaction = await connection.BeginTransactionAsync();
        await using (var locked = new NpgsqlCommand("SELECT \"Id\" FROM \"Communities\" WHERE \"Id\" = @id FOR UPDATE", connection, transaction))
        {
            locked.Parameters.AddWithValue("id", Guid.Parse(community)); await locked.ExecuteScalarAsync();
        }
        // Reproduce invitation membership insertion racing the first voice join:
        // community writer -> account FK versus account writer -> community.
        var command = new JoinVoiceRequest(Guid.NewGuid());
        var waiting = Send(member, Path(community, "/join"), command);
        var observed = false;
        for (var attempt = 0; attempt < 100 && !observed; attempt++)
        {
            await using var clear = new NpgsqlCommand("SELECT pg_stat_clear_snapshot()", connection, transaction); await clear.ExecuteNonQueryAsync();
            await using var probe = new NpgsqlCommand("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE @blocker = ANY(pg_blocking_pids(pid)) AND wait_event_type = 'Lock' AND query LIKE '%Communities%FOR UPDATE%')", connection, transaction);
            probe.Parameters.AddWithValue("blocker", connection.ProcessID);
            observed = (bool)(await probe.ExecuteScalarAsync())!;
            if (!observed) await Task.Delay(20);
        }
        Assert.True(observed, "Voice join must be waiting on this community transaction.");
        Assert.False(waiting.IsCompleted);
        await using (var insert = new NpgsqlCommand("INSERT INTO \"Memberships\" (\"CommunityId\", \"UserId\", \"JoinedAt\", \"Status\") VALUES (@community, @user, @joined, 'Active')", connection, transaction))
        {
            insert.Parameters.AddWithValue("community", Guid.Parse(community));
            insert.Parameters.AddWithValue("user", Guid.Parse(profile.Id));
            insert.Parameters.AddWithValue("joined", DateTimeOffset.UtcNow);
            await insert.ExecuteNonQueryAsync();
        }
        await transaction.CommitAsync();
        using var result = await waiting.WaitAsync(TimeSpan.FromSeconds(10));
        Assert.Equal(HttpStatusCode.OK, result.StatusCode);
        var grant = (await result.Content.ReadFromJsonAsync<VoiceJoinDto>())!;
        using var retry = await Send(member, Path(community, "/join"), command);
        Assert.Equal(HttpStatusCode.OK, retry.StatusCode);
        Assert.Equal(grant, await retry.Content.ReadFromJsonAsync<VoiceJoinDto>());
    }

    [Fact]
    public async Task WaitingGrantRechecksBanAfterWriterLock()
    {
        var voice = new FakeVoice(); await using var host = Factory(voice);
        using var owner = host.CreateClient(); using var member = host.CreateClient();
        await Register(owner); var profile = await Register(member); var community = await Create(owner); await AddMember(owner, member, community);
        await using var connection = new NpgsqlConnection(storage.Connection); await connection.OpenAsync();
        await using var transaction = await connection.BeginTransactionAsync();
        await using var locked = new NpgsqlCommand("SELECT \"Id\" FROM \"Communities\" WHERE \"Id\" = @id FOR UPDATE", connection, transaction);
        locked.Parameters.AddWithValue("id", Guid.Parse(community)); await locked.ExecuteScalarAsync();
        var waiting = Send(member, Path(community, "/join"), new JoinVoiceRequest(Guid.NewGuid()));
        bool observed = false;
        for (var attempt = 0; attempt < 100 && !observed; attempt++)
        {
            await using var clear = new NpgsqlCommand("SELECT pg_stat_clear_snapshot()", connection, transaction); await clear.ExecuteNonQueryAsync();
            await using var probe = new NpgsqlCommand("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%Communities%FOR UPDATE%')", connection, transaction);
            observed = (bool)(await probe.ExecuteScalarAsync())!;
            if (!observed) await Task.Delay(20);
        }
        Assert.True(observed);
        await using var ban = new NpgsqlCommand("UPDATE \"Memberships\" SET \"Status\" = 'Banned' WHERE \"CommunityId\" = @id AND \"UserId\" = @user", connection, transaction);
        ban.Parameters.AddWithValue("id", Guid.Parse(community)); ban.Parameters.AddWithValue("user", Guid.Parse(profile.Id));
        await ban.ExecuteNonQueryAsync(); await transaction.CommitAsync();
        Assert.Equal(HttpStatusCode.NotFound, (await waiting).StatusCode);
        using var scope = host.Services.CreateScope(); Assert.False(await scope.ServiceProvider.GetRequiredService<AppDbContext>().VoiceLeases.AnyAsync(item => item.UserId == Guid.Parse(profile.Id)));
    }

    [Fact]
    public async Task ExpiredLeaseClosesBeforeControlWithoutRotatingPeersAndUnknownIdentityStillRotates()
    {
        var voice = new FakeVoice(); await using var host = Factory(voice);
        using var client = host.CreateClient(); await Register(client); var community = await Create(client); var grant = await Grant(client, community);
        using (var scope = host.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            await db.VoiceLeases.Where(item => item.Id == Guid.Parse(grant.LeaseId)).ExecuteUpdateAsync(setters => setters.SetProperty(item => item.ExpiresAt, DateTimeOffset.UtcNow.AddSeconds(-1)));
        }
        Assert.Equal(HttpStatusCode.Conflict, (await Send(client, Path(community, "/heartbeat"), new VoiceLeaseRequest(Guid.Parse(grant.LeaseId)))).StatusCode);
        voice.Actual.Add(new(grant.Identity, true, 1));
        voice.Fail = true; await Reconcile(host, community);
        var unavailable = (await client.GetFromJsonAsync<VoiceStateDto>(Path(community)))!;
        Assert.Equal("Ready", unavailable.Status); Assert.True(unavailable.ControlUnavailable);
        using (var scope = host.Services.CreateScope())
            Assert.False((await scope.ServiceProvider.GetRequiredService<AppDbContext>().VoiceLeases.SingleAsync(item => item.Id == Guid.Parse(grant.LeaseId))).Active);
        voice.Fail = false; await Reconcile(host, community); await Grant(client, community);
        Assert.Contains(Guid.Parse(grant.LeaseId), voice.Removed); Assert.Empty(voice.Deleted);
        voice.Unknown = true; await Reconcile(host, community);
        Assert.Equal("Pending", (await client.GetFromJsonAsync<VoiceStateDto>(Path(community)))!.Status);
        voice.Unknown = false; await Reconcile(host, community);
        Assert.Equal("2", (await client.GetFromJsonAsync<VoiceStateDto>(Path(community)))!.Generation);
    }

    [Fact]
    public async Task TwoHostsSerializeAccountJoinsAndCopiedSessionCannotOutliveLogout()
    {
        var voice = new FakeVoice(); await using var first = Factory(voice); await using var second = Factory(voice);
        using var client = first.CreateClient(); var user = await Register(client);
        var community = await Create(client); var other = await Create(client);
        using var login = await Send(client, "/api/v1/account/login", new { user.Email, Password = "Synthetic voice passphrase 42" });
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        var cookie = login.Headers.GetValues("Set-Cookie").First(value => value.StartsWith("dosvyazi.session=", StringComparison.Ordinal)).Split(';')[0];
        using var copy = second.CreateClient(); copy.DefaultRequestHeaders.Add("Cookie", cookie);
        var results = await Task.WhenAll(Send(client, Path(community, "/join"), new JoinVoiceRequest(Guid.NewGuid())),
            Send(copy, Path(other, "/join"), new JoinVoiceRequest(Guid.NewGuid())));
        Assert.Single(results, item => item.StatusCode == HttpStatusCode.OK); Assert.Single(results, item => item.StatusCode == HttpStatusCode.Conflict);
        Assert.Equal(HttpStatusCode.NoContent, (await Send(client, "/api/v1/account/logout")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await copy.GetAsync(Path(community))).StatusCode);
        using var scope = second.Services.CreateScope(); var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.False(await db.VoiceLeases.AnyAsync(item => item.UserId == Guid.Parse(user.Id) && item.Active));
        Assert.Single(await db.VoiceRooms.Where(item => item.Status == "Pending" && (item.CommunityId == Guid.Parse(community) || item.CommunityId == Guid.Parse(other))).ToArrayAsync());
        foreach (var response in results) response.Dispose();
    }

    [Fact]
    public async Task SpeakRevocationPersistsFreezeAcrossFailureAndRestartThenIssuesListenerGrant()
    {
        var voice = new FakeVoice(); await using var host = Factory(voice);
        using var owner = host.CreateClient(); using var member = host.CreateClient(); await Register(owner); await Register(member);
        var community = await Create(owner); await AddMember(owner, member, community); var grant = await Grant(member, community);
        var root = $"/api/v1/communities/{community}/access";
        var policy = (await owner.GetFromJsonAsync<AccessPolicy>(root))!;
        policy = policy with { VoiceRules = [new(Guid.Parse(community), Guid.Parse(community), 0, ChannelAccess.SpeakVoice)] };
        Assert.Equal(HttpStatusCode.OK, (await Send(owner, root, new SaveAccessRequest(Guid.NewGuid(), policy), "PUT")).StatusCode);
        voice.Fail = true; await Reconcile(host, community);
        var pending = (await member.GetFromJsonAsync<VoiceStateDto>(Path(community)))!; Assert.Equal("Pending", pending.Status); Assert.False(pending.CanSpeak); Assert.True(pending.ControlUnavailable);
        Assert.Equal(HttpStatusCode.Conflict, (await Send(member, Path(community, "/join"), new JoinVoiceRequest(Guid.NewGuid()))).StatusCode);
        await using var restarted = Factory(voice); await Reconcile(restarted, community);
        Assert.Equal(pending.OperationId, (await owner.GetFromJsonAsync<VoiceStateDto>(Path(community)))!.OperationId);
        voice.Fail = false; await Reconcile(restarted, community);
        var listener = await Grant(member, community); Assert.False(listener.CanSpeak); Assert.False(listener.CanShareScreen); Assert.False(listener.CanUseCamera); Assert.False(voice.LastCanSpeak); Assert.Equal("2", listener.Generation); Assert.NotEqual(grant.LeaseId, listener.LeaseId);
        policy = (await owner.GetFromJsonAsync<AccessPolicy>(root))!;
        Assert.Equal(HttpStatusCode.OK, (await Send(owner, root, new SaveAccessRequest(Guid.NewGuid(), policy with { VoiceRules = [new(Guid.Parse(community), Guid.Parse(community), 0, ChannelAccess.ConnectVoice)] }), "PUT")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await Send(member, Path(community, "/join"), new JoinVoiceRequest(Guid.NewGuid()))).StatusCode);
        await Reconcile(host, community);
        Assert.False((await member.GetFromJsonAsync<VoiceStateDto>(Path(community)))!.CanConnect);
        using var scope = host.Services.CreateScope(); Assert.False(await scope.ServiceProvider.GetRequiredService<AppDbContext>().VoiceLeases.AnyAsync(l => l.Id == Guid.Parse(listener.LeaseId) && l.Active));
    }

    [Fact]
    public async Task VoiceCategoryDenialWinsAndPrivateVoiceDoesNotHideTextCommunity()
    {
        var voice = new FakeVoice(); await using var host = Factory(voice); using var owner = host.CreateClient(); using var member = host.CreateClient(); await Register(owner); await Register(member);
        var community = await Create(owner); await AddMember(owner, member, community); var root = $"/api/v1/communities/{community}/access";
        var policy = (await owner.GetFromJsonAsync<AccessPolicy>(root))!; var category = Guid.NewGuid();
        policy = policy with { Categories = [new(category, "Voice policy")], VoiceCategoryId = category, CategoryRules = [new(category, Guid.Parse(community), 0, ChannelAccess.SpeakVoice)], VoiceRules = [new(Guid.Parse(community), Guid.Parse(community), ChannelAccess.SpeakVoice, 0)] };
        Assert.Equal(HttpStatusCode.OK, (await Send(owner, root, new SaveAccessRequest(Guid.NewGuid(), policy), "PUT")).StatusCode);
        Assert.False((await Grant(member, community)).CanSpeak);
        policy = (await owner.GetFromJsonAsync<AccessPolicy>(root))!;
        Assert.Equal(HttpStatusCode.OK, (await Send(owner, root, new SaveAccessRequest(Guid.NewGuid(), policy with { CategoryRules = [new(category, Guid.Parse(community), 0, ChannelAccess.View)] }), "PUT")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await member.GetAsync(Path(community))).StatusCode);
        var details = (await member.GetFromJsonAsync<CommunityDetails>($"/api/v1/communities/{community}"))!; Assert.False(details.CanViewVoice); Assert.Single(details.Channels);
        Assert.Equal(HttpStatusCode.OK, (await owner.GetAsync(Path(community))).StatusCode);
    }

    [Fact]
    public async Task VoiceModerationIsPermissionCheckedAndOldLeaseRetryCannotDisconnectNewLease()
    {
        var voice = new FakeVoice(); await using var host = Factory(voice); using var owner = host.CreateClient(); using var member = host.CreateClient(); await Register(owner); await Register(member);
        var community = await Create(owner); await AddMember(owner, member, community); var grant = await Grant(member, community); var command = new VoiceLeaseRequest(Guid.Parse(grant.LeaseId));
        Assert.Equal(HttpStatusCode.Forbidden, (await Send(member, Path(community, "/disconnect"), command)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Send(owner, Path(community, "/disconnect"), command)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Send(owner, Path(community, "/disconnect"), command)).StatusCode);
        Assert.True((await member.GetFromJsonAsync<VoiceStateDto>(Path(community, $"?leaseId={grant.LeaseId}")))!.DisconnectedByModerator);
        Assert.False((await owner.GetFromJsonAsync<VoiceStateDto>(Path(community, $"?leaseId={grant.LeaseId}")))!.DisconnectedByModerator);
        Assert.False((await member.GetFromJsonAsync<VoiceStateDto>(Path(community, $"?leaseId={Guid.NewGuid()}")))!.DisconnectedByModerator);
        await Reconcile(host, community); var fresh = await Grant(member, community);
        Assert.True((await member.GetFromJsonAsync<VoiceStateDto>(Path(community, $"?leaseId={grant.LeaseId}")))!.DisconnectedByModerator);
        Assert.False((await member.GetFromJsonAsync<VoiceStateDto>(Path(community, $"?leaseId={fresh.LeaseId}")))!.DisconnectedByModerator);
        Assert.Equal(HttpStatusCode.OK, (await Send(owner, Path(community, "/disconnect"), command)).StatusCode);
        using var scope = host.Services.CreateScope(); Assert.True(await scope.ServiceProvider.GetRequiredService<AppDbContext>().VoiceLeases.AnyAsync(l => l.Id == Guid.Parse(fresh.LeaseId) && l.Active));
        Assert.Single((await owner.GetFromJsonAsync<AuditDto[]>($"/api/v1/communities/{community}/audit"))!, a => a.Action == "voice.disconnected");
        var other = await Create(member);
        Assert.False((await member.GetFromJsonAsync<VoiceStateDto>(Path(other, $"?leaseId={grant.LeaseId}")))!.DisconnectedByModerator);
    }

    [Theory]
    [InlineData(ChannelAccess.ShareScreen)]
    [InlineData(ChannelAccess.UseCamera)]
    public async Task MediaRevocationFreezesOldGrantsAndKeepsOtherSourcesScoped(int denied)
    {
        var voice = new FakeVoice(); await using var host = Factory(voice);
        using var owner = host.CreateClient(); using var member = host.CreateClient(); await Register(owner); await Register(member);
        var community = await Create(owner); await AddMember(owner, member, community);
        var request = new JoinVoiceRequest(Guid.NewGuid());
        var original = (await (await Send(member, Path(community, "/join"), request)).Content.ReadFromJsonAsync<VoiceJoinDto>())!;
        Assert.True(original.CanSpeak); Assert.True(original.CanShareScreen); Assert.True(original.CanUseCamera);
        var root = $"/api/v1/communities/{community}/access";
        var policy = (await owner.GetFromJsonAsync<AccessPolicy>(root))!;
        policy = policy with { VoiceRules = [new(Guid.Parse(community), Guid.Parse(community), 0, denied)] };
        Assert.Equal(HttpStatusCode.OK, (await Send(owner, root, new SaveAccessRequest(Guid.NewGuid(), policy), "PUT")).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await Send(member, Path(community, "/join"), request)).StatusCode);
        voice.Fail = true; await Reconcile(host, community);
        var pending = (await member.GetFromJsonAsync<VoiceStateDto>(Path(community)))!;
        Assert.Equal("Pending", pending.Status); Assert.True(pending.ControlUnavailable);
        Assert.Equal(denied != ChannelAccess.ShareScreen, pending.CanShareScreen);
        Assert.Equal(denied != ChannelAccess.UseCamera, pending.CanUseCamera);
        await using var restarted = Factory(voice); voice.Fail = false; await Reconcile(restarted, community);
        var grant = await Grant(member, community);
        Assert.True(grant.CanSpeak); Assert.NotEqual(original.Generation, grant.Generation); Assert.NotEqual(original.LeaseId, grant.LeaseId);
        Assert.Equal(denied != ChannelAccess.ShareScreen, grant.CanShareScreen);
        Assert.Equal(denied != ChannelAccess.UseCamera, grant.CanUseCamera);
        Assert.Equal(grant.CanShareScreen, voice.LastCanShareScreen); Assert.Equal(grant.CanUseCamera, voice.LastCanUseCamera);
        Assert.Equal(HttpStatusCode.Conflict, (await Send(member, Path(community, "/join"), request)).StatusCode);
        // An explicit category denial still wins over a voice-level allow.
        policy = (await owner.GetFromJsonAsync<AccessPolicy>(root))!; var category = Guid.NewGuid();
        policy = policy with { Categories = [new(category, "Media policy")], VoiceCategoryId = category,
            CategoryRules = [new(category, Guid.Parse(community), 0, ChannelAccess.ShareScreen | ChannelAccess.UseCamera)],
            VoiceRules = [new(Guid.Parse(community), Guid.Parse(community), ChannelAccess.ShareScreen | ChannelAccess.UseCamera, 0)] };
        Assert.Equal(HttpStatusCode.OK, (await Send(owner, root, new SaveAccessRequest(Guid.NewGuid(), policy), "PUT")).StatusCode);
        await Reconcile(host, community); grant = await Grant(member, community);
        Assert.False(grant.CanShareScreen); Assert.False(grant.CanUseCamera); Assert.True(grant.CanSpeak);
        var ownerState = (await owner.GetFromJsonAsync<VoiceStateDto>(Path(community)))!;
        Assert.True(ownerState.CanShareScreen); Assert.True(ownerState.CanUseCamera);
    }

    private sealed class FakeVoice : IVoiceGateway
    {
        public bool Signed { get; set; }
        public bool Fail { get; set; }
        public bool Unknown { get; set; }
        public bool LastCanSpeak { get; set; }
        public bool LastCanShareScreen { get; set; }
        public bool LastCanUseCamera { get; set; }
        public List<string> Deleted { get; } = [];
        public List<VoiceParticipant> Actual { get; } = [];
        public List<Guid> Removed { get; } = [];
        public VoiceGrant CreateGrant(VoiceRoom room, Guid identity, bool canSpeak, bool canShareScreen = false, bool canUseCamera = false) { LastCanSpeak = canSpeak; LastCanShareScreen = canShareScreen; LastCanUseCamera = canUseCamera; if (Signed) { using var http = new HttpClient(); return new LiveKitGateway(http, new Uri("http://127.0.0.1:7880"), "test_key", Secret).CreateGrant(room, identity, canSpeak, canShareScreen, canUseCamera); } return new($"synthetic-{room.Name}-{identity:N}", DateTimeOffset.FromUnixTimeSeconds(DateTimeOffset.UtcNow.ToUnixTimeSeconds() + 60)); }
        private Task Check() => Fail ? Task.FromException(new VoiceGatewayException()) : Task.CompletedTask;
        public Task SendSoundAsync(VoiceRoom room, Guid identity, string sound, CancellationToken ct) => Check();
        public Task CreateRoomAsync(VoiceRoom room, CancellationToken ct) => Check();
        public async Task DeleteRoomAsync(VoiceRoom room, CancellationToken ct) { await Check(); Deleted.Add(room.Name); }
        public async Task<IReadOnlyList<VoiceParticipant>> ParticipantsAsync(VoiceRoom room, CancellationToken ct) { await Check(); return Unknown ? [new("unknown", true, 1)] : Actual.ToArray(); }
        public async Task RemoveParticipantAsync(VoiceRoom room, Guid identity, CancellationToken ct) { await Check(); Removed.Add(identity); Actual.RemoveAll(item => item.Identity == identity.ToString("N")); }
        public Task RestrictSpeakingAsync(VoiceRoom room, Guid identity, CancellationToken ct) => Check();
    }
}
