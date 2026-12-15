using App.Api.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Integrations;

public sealed class IntegrationCleanup(IServiceScopeFactory scopes, ILogger<IntegrationCleanup> logger, IntegrationAvailability availability) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!availability.Enabled) return;
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(15));
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
                var cutoff = DateTimeOffset.UtcNow.AddDays(-1);
                await db.BotInteractions.Where(i => i.CreatedAt < cutoff).ExecuteDeleteAsync(stoppingToken);
                await db.BotChangePlans.Where(p => p.ExpiresAt < cutoff).ExecuteDeleteAsync(stoppingToken);
                await db.McpGrants.Where(g => g.ExpiresAt < cutoff).ExecuteDeleteAsync(stoppingToken);
                await db.McpAccountGrants.Where(g => g.ExpiresAt < cutoff).ExecuteDeleteAsync(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { return; }
            catch (Exception error) { logger.LogWarning(error, "Integration cleanup will retry on its next interval."); }
        }
    }
}
