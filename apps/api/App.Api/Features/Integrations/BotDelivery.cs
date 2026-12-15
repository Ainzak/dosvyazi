using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading.Channels;
using App.Api.Features.Communities;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Integrations;

public sealed record WebhookCredential(string Token);
internal sealed record WebhookScope(Guid Community, Guid Bot, Guid Channel, int Version);

public sealed partial class BotService
{
    internal async Task<WebhookCredential> IssueWebhookAsync(Guid community, Guid user, Guid id, Guid channel,
        IDataProtectionProvider protection, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var (_, permissions, rank) = await RequireManagerAsync(community, user, ct);
        var bot = await db.BotInstallations.SingleOrDefaultAsync(b => b.CommunityId == community && b.Id == id, ct) ?? throw Missing();
        await RequireDelegationAsync(user, permissions, rank, bot, ct);
        if (bot.ApplicationId.HasValue || bot.DisabledAt.HasValue || bot.ExpiresAt <= DateTimeOffset.UtcNow ||
            !bot.SendMessages || !bot.ChannelIds.Contains(channel)) throw Missing();
        var scope = new WebhookScope(community, id, channel, bot.TokenVersion);
        var token = protection.CreateProtector("Dosvyazi.IncomingWebhook.v1").Protect(JsonSerializer.Serialize(scope));
        CommunityAudit.Add(db, community, user, "bot.webhook", bot.Id);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return new(token);
    }

    internal static WebhookScope? ReadWebhook(IDataProtectionProvider protection, string? header)
    {
        if (header is not { Length: > 7 and <= 768 } || !header.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase)) return null;
        try
        {
            return JsonSerializer.Deserialize<WebhookScope>(protection.CreateProtector("Dosvyazi.IncomingWebhook.v1").Unprotect(header[7..]));
        }
        catch (CryptographicException) { return null; }
    }
}

// Notifications are hints only. The persisted queue remains authoritative after a restart or missed signal.
public sealed class BotStreams
{
    private readonly ConcurrentDictionary<Guid, Channel<bool>> listeners = new();
    public void Notify(Guid id)
    {
        if (listeners.TryGetValue(id, out var channel)) channel.Writer.TryWrite(true);
    }

    internal async Task<int> ServeAsync(BotActor actor, Guid? cursor, DateTimeOffset expiry,
        HttpResponse response, IServiceScopeFactory scopes, CancellationToken ct)
    {
        var signal = Channel.CreateBounded<bool>(1);
        if (!listeners.TryAdd(actor.Id, signal)) return 409;
        try
        {
            var end = DateTimeOffset.UtcNow.AddMinutes(5);
            if (expiry < end) end = expiry;
            response.ContentType = "text/event-stream";
            response.Headers.CacheControl = "no-store, no-transform";
            response.Headers["X-Accel-Buffering"] = "no";
            while (!ct.IsCancellationRequested && DateTimeOffset.UtcNow < end)
            {
                BotEventPage page;
                await using (var scope = scopes.CreateAsyncScope())
                    page = await scope.ServiceProvider.GetRequiredService<BotCommandService>().EventsAsync(actor, cursor, ct);
                if (DateTimeOffset.UtcNow >= expiry) break;
                var changed = page.NextCursor != cursor;
                cursor = page.NextCursor;
                await response.WriteAsync(changed
                    ? $"id: {cursor}\ndata: {JsonSerializer.Serialize(page, JsonSerializerOptions.Web)}\n\n"
                    : ": connected\n\n", ct);
                await response.Body.FlushAsync(ct);
                if (changed) continue;
                using var wake = CancellationTokenSource.CreateLinkedTokenSource(ct);
                wake.CancelAfter(TimeSpan.FromSeconds(15));
                try { await signal.Reader.ReadAsync(wake.Token); }
                catch (OperationCanceledException) when (!ct.IsCancellationRequested) { }
            }
            return response.HasStarted ? 200 : 401;
        }
        catch (CommunityFailure failure) { return failure.Status; }
        finally { listeners.TryRemove(actor.Id, out _); }
    }
}

public sealed record WebhookNotification([System.ComponentModel.DataAnnotations.Required] string Content);
