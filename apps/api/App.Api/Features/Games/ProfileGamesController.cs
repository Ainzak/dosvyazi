using System.Security.Claims;
using System.Text.Json;
using App.Api.Features.Accounts;
using App.Api.Infrastructure.Persistence;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Games;

public sealed record CollectionEntry(Guid GameId, string List);
public sealed record CollectionCard(GameCard Game, string List);
public sealed record SaveCollection(CollectionEntry[] Entries);
public sealed record ActivityCard(Guid UserId, Guid Id, GameCard Game, bool Automatic, DateTimeOffset StartedAt, DateTimeOffset ExpiresAt, MatchDetails? Details = null, int PresenceRevision = 0);
// Keep the retired duration field so older clients receive an explicit rejection.
public sealed record StartActivity(Guid Id, Guid GameId, bool Automatic, Guid? Replaces, int? Hours);

[ApiController, Authorize, ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/v1/profile-games")]
public sealed class ProfileGamesController(AppDbContext db, TimeProvider time, GameActivityNotifier notifier) : ControllerBase
{
    private Guid Actor => Guid.Parse(User.FindFirstValue(ClaimTypes.NameIdentifier)!);
    private Guid LoginSession => Guid.Parse(User.FindFirstValue(SessionCookieEvents.SessionClaim)!);

    [HttpGet("{user:guid}")]
    public Task<CollectionCard[]> Collection(Guid user, CancellationToken ct) => LoadCollection(user, ct);

    [HttpPut("me"), EnableRateLimiting("community-commands"), RequestSizeLimit(16384)]
    public async Task<ActionResult<CollectionCard[]>> Save(SaveCollection request, CancellationToken ct)
    {
        if (request.Entries is null || request.Entries.Length > 50 || request.Entries.Any(x => x is null || x.List is not ("playing" or "wanted")) ||
            request.Entries.Select(x => x.GameId).Distinct().Count() != request.Entries.Length)
            return Problem(statusCode: 422, title: "Choose up to 50 distinct games.");
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var user = Actor;
        await LockUser(user, ct);
        var games = request.Entries.Select(x => x.GameId).ToArray();
        if (await AvailableGames(user).CountAsync(x => games.Contains(x.Id), ct) != games.Length) return NotFound();
        await db.ProfileGames.Where(x => x.UserId == user).ExecuteDeleteAsync(ct);
        db.ProfileGames.AddRange(request.Entries.Select((entry, position) => new ProfileGame { UserId = user, GameId = entry.GameId, List = entry.List, Position = position }));
        await db.SaveChangesAsync(ct);
        var result = await LoadCollection(user, ct);
        await tx.CommitAsync(ct);
        return result;
    }

    [HttpGet("activity")]
    public async Task<ActionResult<ActivityCard[]>> Activity([FromQuery] Guid[] users, CancellationToken ct)
    {
        if (users.Length > 101) return BadRequest();
        var blocked = Blocked();
        var now = time.GetUtcNow();
        var activity = await db.GameActivities.AsNoTracking().Include(x => x.Game)
            .Where(x => users.Contains(x.UserId) && !blocked.Contains(x.UserId) && x.Automatic && x.ExpiresAt > now &&
                db.Sessions.Any(s => s.Id == x.LoginSession && s.RevokedAt == null && s.ExpiresAt > now)).ToArrayAsync(ct);
        return activity.Select(Card).ToArray();
    }

    [HttpPut("me/activity"), EnableRateLimiting("community-commands"), RequestSizeLimit(4096)]
    public async Task<ActionResult<ActivityCard>> Start(StartActivity request, CancellationToken ct)
    {
        if (request.Id == Guid.Empty || !request.Automatic || request.Hours is not null)
            return Problem(statusCode: 422, title: "Game activity comes from Windows game detection.");
        var actor = Actor;
        var game = await AvailableGames(actor).SingleOrDefaultAsync(x => x.Id == request.GameId, ct);
        if (game is null) return NotFound();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await LockUser(actor, ct);
        var now = time.GetUtcNow();
        var current = (await db.GameActivities.FromSqlInterpolated($"SELECT * FROM \"GameActivities\" WHERE \"UserId\" = {actor} FOR UPDATE")
            .ToArrayAsync(ct)).SingleOrDefault();
        var active = current is { Automatic: true } && current.ExpiresAt > now ? current : null;
        if (active?.Id == request.Id && active.LoginSession == LoginSession)
        {
            if (active.GameId != request.GameId) return Conflict();
            active.Game = game;
            return Card(active);
        }
        if (request.Replaces != active?.Id || (active is not null && active.LoginSession != LoginSession))
            return Problem(statusCode: 409, title: "Game activity changed. Try again.");
        if (current is null)
        {
            current = new() { UserId = actor };
            db.GameActivities.Add(current);
        }
        current.Id = request.Id;
        current.GameId = game.Id;
        current.LoginSession = LoginSession;
        current.Automatic = true;
        current.PresenceJson = null;
        current.PresenceRevision = 0;
        current.StartedAt = now;
        current.ExpiresAt = now.AddMinutes(3);
        await db.SaveChangesAsync(ct);
        var result = new ActivityCard(actor, current.Id, GameCatalogController.Card(game), true, current.StartedAt, current.ExpiresAt);
        await tx.CommitAsync(ct);
        await notifier.Changed(actor);
        return result;
    }

    [HttpPut("me/activity/{id:guid}/lease"), EnableRateLimiting("community-commands")]
    public async Task<IActionResult> Renew(Guid id, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var expiry = now.AddMinutes(3);
        var count = await db.GameActivities.Where(x => x.UserId == Actor && x.Id == id && x.Automatic && x.LoginSession == LoginSession && x.ExpiresAt > now)
            .ExecuteUpdateAsync(set => set.SetProperty(x => x.ExpiresAt, x => x.ExpiresAt > expiry ? x.ExpiresAt : expiry), ct);
        return count == 0 ? NotFound() : NoContent();
    }

    [HttpPut("me/activity/{id:guid}/details"), EnableRateLimiting("community-commands"), RequestSizeLimit(4096)]
    public async Task<IActionResult> UpdateDetails(Guid id, UpdateMatch request, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        if (request.Revision is < 0 or int.MaxValue || request.Details is { } details && !details.Valid(now))
            return Problem(statusCode: 422, title: "Invalid game details.");
        var json = request.Details is null ? null : JsonSerializer.Serialize(request.Details);
        var actor = Actor;
        var session = LoginSession;
        var active = db.GameActivities.Where(x => x.UserId == actor && x.Id == id && x.GameId == request.GameId &&
            x.Automatic && x.LoginSession == session && x.ExpiresAt > now);
        var changed = await active.Where(x => x.PresenceRevision == request.Revision)
            .ExecuteUpdateAsync(set => set.SetProperty(x => x.PresenceJson, json)
                .SetProperty(x => x.PresenceRevision, request.Revision + 1), ct);
        if (changed == 0) return await active.AnyAsync(ct) ? Conflict() : NotFound();
        await notifier.Changed(actor);
        return NoContent();
    }

    [HttpDelete("me/activity/{id:guid}"), EnableRateLimiting("community-commands")]
    public async Task<IActionResult> Stop(Guid id, CancellationToken ct)
    {
        var user = Actor;
        var session = LoginSession;
        var count = await db.GameActivities.Where(x => x.UserId == user && x.Id == id && x.Automatic && x.LoginSession == session)
            .ExecuteDeleteAsync(ct);
        if (count > 0) await notifier.Changed(user);
        return NoContent();
    }

    private IQueryable<CatalogGame> AvailableGames(Guid actor)
    {
        var custom = $"custom:{actor}:";
        return db.CatalogGames.AsNoTracking().Where(x => !x.Key.StartsWith("custom:") || x.Key.StartsWith(custom));
    }

    private async Task LockUser(Guid user, CancellationToken ct) =>
        await db.Database.ExecuteSqlInterpolatedAsync($"SELECT 1 FROM \"AspNetUsers\" WHERE \"Id\" = {user} FOR UPDATE", ct);

    private IQueryable<Guid> Blocked()
    {
        var actor = Actor;
        return db.UserBlocks.AsNoTracking().Where(x => x.UserId == actor || x.BlockedUserId == actor)
            .Select(x => x.UserId == actor ? x.BlockedUserId : x.UserId);
    }

    private async Task<CollectionCard[]> LoadCollection(Guid user, CancellationToken ct)
    {
        var blocked = Blocked();
        var entries = await db.ProfileGames.AsNoTracking().Include(x => x.Game)
            .Where(x => x.UserId == user && !blocked.Contains(x.UserId)).OrderBy(x => x.Position).ToArrayAsync(ct);
        return entries.Select(x => new CollectionCard(GameCatalogController.Card(x.Game), x.List)).ToArray();
    }

    private static ActivityCard Card(GameActivity x) =>
        new(x.UserId, x.Id, GameCatalogController.Card(x.Game), true, x.StartedAt, x.ExpiresAt,
            x.PresenceJson is null ? null : JsonSerializer.Deserialize<MatchDetails>(x.PresenceJson), x.PresenceRevision);
}
