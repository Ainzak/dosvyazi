using App.Api.Features.Communities;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Messages;

public sealed partial class ChatTools
{
    private static ScheduledItem Item(ScheduledMessage row) => new(row.Id, row.Content, row.DueAt, row.Status);

    public async Task<ScheduledItem> Schedule(Guid? community, Guid container, Guid user, ScheduleRequest request, CancellationToken ct)
    {
        var due = request.DueAt.ToUniversalTime();
        var content = request.Content.Trim();
        if (request.ClientRequestId == Guid.Empty || content.Length is < 1 or > 4000 || content.Contains('\0'))
            throw new CommunityFailure(400, "Enter a message.");
        var hash = Hash(new { community, container, content, due });
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        if (community != null) await direct.LockParticipants([user], ct);
        await Access(community, container, user, true, ct);
        var rows = db.Set<ScheduledMessage>().Where(x => x.AuthorId == user);
        var existing = await rows.SingleOrDefaultAsync(x => x.ClientRequestId == request.ClientRequestId, ct);
        if (existing != null)
        {
            if (existing.Hash != hash) throw new CommunityFailure(409, "Request ID already used.");
            return Item(existing);
        }
        var now = DateTimeOffset.UtcNow;
        if (due <= now || due > now.AddDays(30))
            throw new CommunityFailure(400, "Choose a future time within 30 days.");
        if (await rows.CountAsync(x => x.Status == "Pending", ct) >= 50)
            throw new CommunityFailure(409, "You can schedule up to 50 messages.");
        var row = new ScheduledMessage { Id = Guid.NewGuid(), AuthorId = user, ContainerId = container,
            CommunityId = community, ClientRequestId = request.ClientRequestId, Content = content, DueAt = due, Hash = hash };
        db.Add(row);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Item(row);
    }

    public async Task<ScheduledItem[]> Scheduled(Guid? community, Guid container, Guid user, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await Access(community, container, user, false, ct);
        var rows = await db.Set<ScheduledMessage>().AsNoTracking()
            .Where(x => x.AuthorId == user && x.ContainerId == container && x.CommunityId == community &&
                (x.Status == "Pending" || x.Status == "Failed"))
            .OrderBy(x => x.DueAt).ToArrayAsync(ct);
        await tx.CommitAsync(ct);
        return rows.Select(Item).ToArray();
    }

    public async Task<bool> Cancel(Guid? community, Guid container, Guid user, Guid id, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var row = await db.Set<ScheduledMessage>().FromSqlInterpolated(
            $"""SELECT * FROM "ScheduledMessages" WHERE "Id" = {id} AND "AuthorId" = {user} FOR UPDATE""")
            .SingleOrDefaultAsync(x => x.ContainerId == container && x.CommunityId == community, ct) ?? throw Missing();
        if (row.Status == "Sent") throw new CommunityFailure(409, "Message already sent.");
        row.Status = "Cancelled";
        row.Content = "";
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return true;
    }

    public async Task<bool> DeliverNext(CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var rows = await db.Set<ScheduledMessage>().FromSqlRaw("""
            SELECT * FROM "ScheduledMessages" WHERE "Status" = 'Pending' AND "DueAt" <= now()
            ORDER BY "DueAt", "Id" LIMIT 1 FOR UPDATE SKIP LOCKED
            """).ToArrayAsync(ct);
        if (rows.Length == 0) return false;
        var row = rows[0];
        await tx.CreateSavepointAsync("delivery", ct);
        try
        {
            var target = await Access(row.CommunityId, row.ContainerId, row.AuthorId, true, ct);
            await Publish(target, row.AuthorId, new(row.Id, row.Content), null, ct);
            row.Status = "Sent";
            row.Content = "";
        }
        catch (CommunityFailure error) when (error.Status is >= 400 and < 500)
        {
            await tx.RollbackToSavepointAsync("delivery", ct);
            db.ChangeTracker.Clear();
            db.Attach(row);
            row.Status = "Failed";
        }
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return true;
    }
}

public sealed class ScheduledMessageWorker(IServiceScopeFactory scopes, ILogger<ScheduledMessageWorker> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(3));
        while (await timer.WaitForNextTickAsync(ct))
        {
            try
            {
                for (var i = 0; i < 20; i++)
                {
                    await using var scope = scopes.CreateAsyncScope();
                    if (!await scope.ServiceProvider.GetRequiredService<ChatTools>().DeliverNext(ct)) break;
                }
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                log.LogError("Scheduled delivery interrupted ({Kind}). Retrying on next tick.", ex.GetType().Name);
            }
        }
    }
}
