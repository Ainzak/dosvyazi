using System.ComponentModel.DataAnnotations;
using System.Text.Json;
using App.Api.Features.Communities;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Integrations;

public sealed record PublishBotCommands([Required] string Revision, [Required] BotCommandDefinition[] Commands);
public sealed record DeliveryFailure(DateTimeOffset At, string Operation, int Status);
public sealed record DeveloperSummary(string Revision, BotCommandDefinition[] Commands, DateTimeOffset KeyExpiresAt,
    int Installations, int Invocations, int Answered, int Expired, DeliveryFailure[] Failures);

// Only server-defined endpoint names and status codes. Retention is bounded across all applications.
public sealed class BotFailureHistory
{
    private readonly Queue<(Guid App, DeliveryFailure Failure)> recent = new();

    internal void Record(Guid app, string operation, int status)
    {
        lock (recent)
        {
            if (recent.Count >= 512) recent.Dequeue();
            recent.Enqueue((app, new(DateTimeOffset.UtcNow, operation, status)));
        }
    }

    internal DeliveryFailure[] Read(Guid app, DateTimeOffset since)
    {
        lock (recent)
            return recent.Reverse().Where(x => x.App == app && x.Failure.At >= since)
                .Take(10).Select(x => x.Failure).ToArray();
    }
}

public sealed partial class BotApplicationService
{
    private static string Revision(BotApplication app) => BotAuthentication.Hash(app.CommandDefinitions ?? "unregistered");

    public async Task<DeveloperSummary> DashboardAsync(Guid id, Guid owner, BotFailureHistory failures, CancellationToken ct)
    {
        RequireEnabled();
        var app = await db.BotApplications.AsNoTracking().SingleOrDefaultAsync(a => a.Id == id && a.OwnerId == owner, ct)
            ?? throw Missing();
        var now = DateTimeOffset.UtcNow;
        var since = now.AddHours(-24);
        var deadline = now.AddMinutes(-15);
        var installations = db.BotInstallations.Where(b => b.ApplicationId == id && b.DisabledAt == null);
        var events = db.BotInteractions.Where(i => i.CreatedAt >= since && installations.Any(b => b.Id == i.BotId));
        var usage = await events.GroupBy(i => 1).Select(g => new {
            Count = g.Count(), Answered = g.Count(i => i.Response != null),
            Expired = g.Count(i => i.Response == null && i.CreatedAt <= deadline)
        }).SingleOrDefaultAsync(ct);
        return new(Revision(app), JsonSerializer.Deserialize<BotCommandDefinition[]>(app.CommandDefinitions ?? "[]")!,
            app.ExpiresAt, await installations.CountAsync(ct), usage?.Count ?? 0, usage?.Answered ?? 0,
            usage?.Expired ?? 0, failures.Read(id, since));
    }

    public async Task<BotCommandDefinition[]> PublishAsync(Guid id, Guid owner, PublishBotCommands request, CancellationToken ct)
    {
        RequireEnabled();
        var registration = new BotCommandRegistration(request.Commands);
        BotCommandService.ValidateRegistration(registration);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var app = await LockApplicationAsync(id, ct);
        if (app.OwnerId != owner) throw Missing();
        if (Revision(app) != request.Revision && !(app.CommandDefinitions is { } current && JsonElement.DeepEquals(
            JsonSerializer.Deserialize<JsonElement>(current), JsonSerializer.SerializeToElement(request.Commands))))
            throw new CommunityFailure(409, "Commands changed. Reload the current commands before publishing.");
        await SyncCommandsAsync(app, registration, ct);
        await tx.CommitAsync(ct);
        return request.Commands;
    }
}
