using System.Net;
using System.Net.Http.Json;
using App.Api.Features.Gatherings;

namespace App.IntegrationTests;

public sealed partial class GatheringTests
{
    [Fact]
    public async Task SeriesIsAtomicAndKeepsLocalTimeAcrossClockChanges()
    {
        await using var host = Factory();
        using var owner = host.CreateClient();
        using var member = host.CreateClient();
        await Register(owner);
        var profile = await Register(member);
        var community = await CreateCommunity(owner);
        await Join(owner, member, community);
        var root = Root(community);
        var sunday = new DateTime(DateTime.UtcNow.Year + 1, 3, 31);
        sunday = sunday.AddDays(-(int)sunday.DayOfWeek);
        var saturday = sunday.AddDays(-1).ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
        var plan = Plan(profile) with { LocalStart = saturday + "T02:30", TimeZoneId = "Europe/Berlin" };
        using var invalid = await Command(owner, root + "/series", new SeriesRequest(plan, 1, 2));
        Assert.Equal(HttpStatusCode.UnprocessableEntity, invalid.StatusCode);
        Assert.Empty((await owner.GetFromJsonAsync<GatheringList>(root))!.Items);
        var request = new SeriesRequest(plan with { LocalStart = saturday + "T18:00" }, 1, 2);
        var first = await Result(await Command(owner, root + "/series", request));
        Assert.Equal(first.Id, (await Result(await Command(owner, root + "/series", request))).Id);
        using var conflict = await Command(owner, root + "/series", request with { Count = 3 });
        Assert.Equal(HttpStatusCode.Conflict, conflict.StatusCode);
        var rows = (await member.GetFromJsonAsync<GatheringList>(root))!.Items.OrderBy(x => x.StartAt).ToArray();
        Assert.Equal(2, rows.Length);
        Assert.Equal(TimeSpan.FromHours(23), rows[1].StartAt - rows[0].StartAt);
        Assert.All(rows, g => Assert.EndsWith("T18:00", g.LocalStart));
    }

    [Fact]
    public async Task PositionsRequireConfirmedMembersAndCannotBeReplayedWithOtherPlayers()
    {
        await using var host = Factory();
        using var owner = host.CreateClient();
        using var member = host.CreateClient();
        using var outsider = host.CreateClient();
        await Register(owner);
        var profile = await Register(member);
        await Register(outsider);
        var community = await CreateCommunity(owner);
        await Join(owner, member, community);
        var g = await Result(await Command(owner, Root(community), Plan(profile)));
        var path = Root(community) + "/" + g.Id;
        var id = Guid.Parse(profile.Id);
        var request = new LineupRequest(Guid.NewGuid(), g.Version, [new("Support", id)]);
        using var denied = await Command(outsider, path + "/lineup", request, "PUT");
        Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
        using var forbidden = await Command(member, path + "/lineup", request, "PUT");
        Assert.Equal(HttpStatusCode.Forbidden, forbidden.StatusCode);
        g = await Result(await Command(owner, path + "/capacity", new CapacityRequest(Guid.NewGuid(), g.Version, 1), "PUT"));
        g = await Result(await Command(member, path + "/response", new GatheringResponseRequest(Guid.NewGuid(), 1, "Accepted"), "PUT"));
        using var reserve = await Command(owner, path + "/lineup", request with { ExpectedVersion = g.Version }, "PUT");
        Assert.Equal(HttpStatusCode.UnprocessableEntity, reserve.StatusCode);
        g = await Result(await Command(owner, path + "/capacity", new CapacityRequest(Guid.NewGuid(), g.Version, 2), "PUT"));
        g = await Result(await Command(owner, path + "/seat", new SeatRequest(Guid.NewGuid(), g.Version, id, true), "PUT"));
        request = request with { ExpectedVersion = g.Version };
        g = await Result(await Command(owner, path + "/lineup", request, "PUT"));
        Assert.Equal(g.Version, (await Result(await Command(owner, path + "/lineup", request, "PUT"))).Version);
        using var conflict = await Command(owner, path + "/lineup", request with { Positions = [] }, "PUT");
        Assert.Equal(HttpStatusCode.Conflict, conflict.StatusCode);
        g = await Result(await Command(member, path + "/response", new GatheringResponseRequest(Guid.NewGuid(), 1, "Declined"), "PUT"));
        Assert.Null(Assert.Single(g.Positions!).UserId);
    }
}
