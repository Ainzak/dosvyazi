using System.Security.Claims;
using App.Api.Features.Accounts;
using App.Api.Infrastructure.Persistence;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace App.Api.Features.Games;

public sealed record GameWatch(string Connection, Guid User, Guid Session, string Stamp, HashSet<Guid> Subjects);

public sealed class GameWatches
{
    private readonly Dictionary<string, GameWatch> watches = [];
    private readonly object gate = new();

    public bool Replace(GameWatch watch)
    {
        lock (gate)
        {
            if (watch.Subjects.Count == 0) { watches.Remove(watch.Connection); return true; }
            if (!watches.ContainsKey(watch.Connection) && (watches.Count >= 500 || watches.Values.Count(x => x.User == watch.User) >= 8))
                return false;
            watches[watch.Connection] = watch;
            return true;
        }
    }

    public void Remove(string connection) { lock (gate) watches.Remove(connection); }
    public GameWatch[] Watching(Guid subject) { lock (gate) return watches.Values.Where(x => x.Subjects.Contains(subject)).ToArray(); }
}

[Authorize]
public sealed class GameActivityHub(GameWatches watches, IOptions<IdentityOptions> identity) : Hub
{
    public void Watch(Guid[] subjects)
    {
        if (subjects is null || subjects.Length > 101 ||
            !Guid.TryParse(Context.UserIdentifier, out var user) ||
            !Guid.TryParse(Context.User?.FindFirstValue(SessionCookieEvents.SessionClaim), out var session))
            throw new HubException("Game activity is unavailable.");
        var now = DateTimeOffset.UtcNow;
        var previous = Context.Items.TryGetValue("game-watch", out var value) ? (DateTimeOffset)value! : DateTimeOffset.MinValue;
        if (now - previous < TimeSpan.FromMilliseconds(300)) throw new HubException("Try again shortly.");
        Context.Items["game-watch"] = now;
        var stamp = Context.User!.FindFirstValue(identity.Value.ClaimsIdentity.SecurityStampClaimType) ?? "";
        if (!watches.Replace(new(Context.ConnectionId, user, session, stamp, subjects.ToHashSet())))
            throw new HubException("Game activity is unavailable.");
    }

    public override Task OnDisconnectedAsync(Exception? exception)
    {
        watches.Remove(Context.ConnectionId);
        return base.OnDisconnectedAsync(exception);
    }
}

public sealed class GameActivityNotifier(AppDbContext db, GameWatches watches, IHubContext<GameActivityHub> hub, ILogger<GameActivityNotifier> logger)
{
    public async Task Changed(Guid subject, Guid? contact = null)
    {
        var watching = watches.Watching(subject).Where(x => !contact.HasValue || x.User == contact).ToArray();
        if (watching.Length == 0) return;
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(2));
        var ct = deadline.Token;
        try
        {
            var sessions = watching.Select(x => x.Session).Distinct().ToArray();
            var now = DateTimeOffset.UtcNow;
            var active = await db.Sessions.AsNoTracking().Where(s => sessions.Contains(s.Id) && s.RevokedAt == null && s.ExpiresAt > now)
                .Select(s => new { s.Id, s.UserId, s.User.SecurityStamp }).ToDictionaryAsync(s => s.Id, ct);
            var viewers = watching.Select(x => x.User).Distinct().ToArray();
            Guid[] blocked = contact.HasValue ? [] : await db.UserBlocks.AsNoTracking()
                .Where(x => (x.UserId == subject && viewers.Contains(x.BlockedUserId)) || (x.BlockedUserId == subject && viewers.Contains(x.UserId)))
                .Select(x => x.UserId == subject ? x.BlockedUserId : x.UserId).ToArrayAsync(ct);
            var allowed = watching.Where(x => !blocked.Contains(x.User) && active.TryGetValue(x.Session, out var session) &&
                session.UserId == x.User && session.SecurityStamp == x.Stamp).Select(x => x.Connection).ToArray();
            if (allowed.Length > 0)
                await hub.Clients.Clients(allowed).SendAsync(contact.HasValue ? "GameVisibilityChanged" : "GameActivityChanged", subject, ct);
        }
        catch (Exception ex) { logger.LogWarning(ex, "Game activity notification failed."); }
    }
}

public sealed class GameActivityExpiry(IServiceScopeFactory scopes, TimeProvider time, ILogger<GameActivityExpiry> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(5), time);
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                using var scope = scopes.CreateScope();
                var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
                var notifier = scope.ServiceProvider.GetRequiredService<GameActivityNotifier>();
                var now = time.GetUtcNow();
                var stale = db.GameActivities.Where(x => !x.Automatic || x.ExpiresAt <= now ||
                    !db.Sessions.Any(s => s.Id == x.LoginSession && s.RevokedAt == null && s.ExpiresAt > now));
                var expired = await stale.AsNoTracking()
                    .OrderBy(x => x.ExpiresAt).Select(x => x.UserId).Take(100).ToArrayAsync(stoppingToken);
                if (expired.Length == 0) continue;
                await stale.Where(x => expired.Contains(x.UserId)).ExecuteDeleteAsync(stoppingToken);
                foreach (var subject in expired) await notifier.Changed(subject);
            }
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                logger.LogWarning(ex, "Failed to clean up expired game activity.");
            }
        }
    }
}
