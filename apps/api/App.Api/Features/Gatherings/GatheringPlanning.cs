using System.ComponentModel.DataAnnotations;
using System.Text.Json;
using App.Api.Features.Communities;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Gatherings;

public sealed record InvitationGames([Required] string[] Games);
public sealed record TeamPosition([Required, StringLength(40)] string Name, Guid? UserId);
public sealed record LineupRequest(Guid ClientRequestId, [Required] string ExpectedVersion, [Required] TeamPosition[] Positions);
public sealed record SeriesRequest([Required] GatheringPlanRequest Plan, int Days, int Count);

public sealed partial class GatheringService
{
    private static TeamPosition[] Positions(Gathering g) =>
        g.LineupJson is null ? [] : JsonSerializer.Deserialize<TeamPosition[]>(g.LineupJson)!;

    private static void ClearVacatedPositions(Gathering g, Guid[]? removed)
    {
        if (g.LineupJson is null) return;
        var eligible = g.Invites.Where(i => i.Active && i.State == "Accepted" && i.HasSeat)
            .Select(i => i.UserId).Append(g.OrganizerId).Except(removed ?? []).ToHashSet();
        g.LineupJson = JsonSerializer.Serialize(Positions(g).Select(p =>
            p.UserId is Guid id && !eligible.Contains(id) ? p with { UserId = null } : p));
    }

    public async Task<GatheringDto> Lineup(Guid community, Guid id, Guid user, LineupRequest request, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var g = await Authorized(community, id, user, ct, true);
        var hash = Hash(new { lineup = id, request });
        if (await Prior(community, user, request.ClientRequestId, hash, ct) is null)
        {
            Scheduled(g);
            Version(g, request.ExpectedVersion);
            if (request.Positions.Length > (g.Capacity ?? 51) ||
                request.Positions.Any(p => p is null || string.IsNullOrWhiteSpace(p.Name) || p.Name.Length > 40 || p.Name.Any(char.IsControl)))
                throw new CommunityFailure(422, "Name each position and stay within the place limit.");
            var assigned = request.Positions.Where(p => p.UserId.HasValue).Select(p => p.UserId!.Value).ToArray();
            var eligible = g.Invites.Where(i => i.Active && i.State == "Accepted" && i.HasSeat)
                .Select(i => i.UserId).Append(g.OrganizerId);
            if (assigned.Except(eligible).Any() || assigned.Distinct().Count() != assigned.Length ||
                await db.Memberships.CountAsync(m => m.CommunityId == community && m.Status == "Active" && assigned.Contains(m.UserId), ct) != assigned.Length)
                throw new CommunityFailure(422, "Assign each confirmed player at most once.");
            g.LineupJson = JsonSerializer.Serialize(request.Positions.Select(p => p with { Name = p.Name.Trim() }));
            g.Version++;
            Command(g, user, request.ClientRequestId, hash);
            Changed(g, user, "lineup");
            await db.SaveChangesAsync(ct);
        }
        var result = await Dto(g, user, ct);
        await tx.CommitAsync(ct);
        return result;
    }

    public async Task<InvitationGames> Preferences(Guid community, Guid user, InvitationGames? request, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await LockCommunity(community, user, ct);
        var member = await db.Memberships.SingleAsync(m => m.CommunityId == community && m.UserId == user, ct);
        if (request is not null)
        {
            if (request.Games.Length > 20 || request.Games.Any(game =>
                string.IsNullOrWhiteSpace(game) || game.Length > 80 || game.Any(char.IsControl)))
                throw new CommunityFailure(422, "Enter up to 20 games, each up to 80 characters.");
            member.GatheringGames = request.Games.Select(x => x.Trim()).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            await db.SaveChangesAsync(ct);
        }
        await tx.CommitAsync(ct);
        return new(member.GatheringGames ?? []);
    }
}
