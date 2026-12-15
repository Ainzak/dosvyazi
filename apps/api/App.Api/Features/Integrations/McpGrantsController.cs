using System.Security.Claims;
using App.Api.Features.Communities;
using App.Api.Infrastructure.Persistence;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Integrations;

public sealed record McpGrantDto(Guid Id, Guid BotId, string ClientName, DateTimeOffset ExpiresAt);
public sealed record McpAccountGrantDto(Guid Id, string ClientName, DateTimeOffset ExpiresAt, string[] CommunityNames);
public sealed record McpAccountGrantsResult(bool Enabled, McpAccountGrantDto[] Grants);

[ApiController, Authorize, ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/v1/communities/{community:guid}/integrations/mcp-grants"), EnableRateLimiting("community-commands")]
public sealed class McpGrantsController(AppDbContext db, BotService bots, RemoteMcpOptions options) : ControllerBase
{
    private Guid UserId => Guid.Parse(User.FindFirstValue(ClaimTypes.NameIdentifier)!);

    [HttpGet]
    public async Task<ActionResult<McpGrantDto[]>> List(Guid community, CancellationToken ct)
    {
        if (!options.Enabled) return Ok(Array.Empty<McpGrantDto>());
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        try { await bots.RequireOwnerAsync(community, UserId, ct); }
        catch (CommunityFailure error) { return Problem(statusCode: error.Status, title: error.Message); }
        var rows = await db.McpGrants.AsNoTracking().Where(g => g.CommunityId == community && g.RevokedAt == null && g.ExpiresAt > DateTimeOffset.UtcNow)
            .OrderByDescending(g => g.ExpiresAt).Take(100).ToArrayAsync(ct);
        await tx.CommitAsync(ct);
        return Ok(rows.Select(row => new McpGrantDto(row.Id, row.BotId, options.Clients.FirstOrDefault(c => c.Id == row.ClientId)?.Name ?? row.ClientId, row.ExpiresAt)));
    }

    [HttpDelete("{id:guid}")]
    public async Task<IActionResult> Revoke(Guid community, Guid id, CancellationToken ct)
    {
        if (!options.Enabled) return NotFound();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        try { await bots.RequireOwnerAsync(community, UserId, ct); }
        catch (CommunityFailure error) { return Problem(statusCode: error.Status, title: error.Message); }
        var grant = await db.McpGrants.SingleOrDefaultAsync(g => g.CommunityId == community && g.Id == id, ct);
        if (grant is null) return NotFound();
        if (!grant.RevokedAt.HasValue)
        {
            grant.RevokedAt = DateTimeOffset.UtcNow;
            CommunityAudit.Add(db, community, UserId, "bot.mcp-revoked", id, grant.BotId);
            await db.SaveChangesAsync(ct);
        }
        await tx.CommitAsync(ct);
        return NoContent();
    }
}

[ApiController, Authorize, ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/v1/account/mcp-grants"), EnableRateLimiting("community-commands")]
public sealed class McpAccountGrantsController(AppDbContext db, CommunityService communities, RemoteMcpOptions options) : ControllerBase
{
    private Guid UserId => Guid.Parse(User.FindFirstValue(ClaimTypes.NameIdentifier)!);

    [HttpGet]
    public async Task<ActionResult<McpAccountGrantsResult>> List(CancellationToken ct)
    {
        if (!options.Enabled) return Ok(new McpAccountGrantsResult(false, []));
        var user = UserId;
        var rows = await db.McpAccountGrants.AsNoTracking().Where(g => g.UserId == user && g.RevokedAt == null && g.ExpiresAt > DateTimeOffset.UtcNow)
            .OrderByDescending(g => g.ExpiresAt).Take(20).ToArrayAsync(ct);
        if (rows.Length == 0) return Ok(new McpAccountGrantsResult(true, []));
        var visible = await communities.ListAsync(user, ct);
        return Ok(new McpAccountGrantsResult(true, rows.Select(row => new McpAccountGrantDto(row.Id,
            options.Clients.FirstOrDefault(c => c.Id == row.ClientId)?.Name ?? row.ClientId, row.ExpiresAt,
            visible.Where(c => row.CommunityIds.Contains(Guid.Parse(c.Id))).Select(c => c.Name).ToArray())).ToArray()));
    }

    [HttpDelete("{id:guid}")]
    public async Task<IActionResult> Revoke(Guid id, CancellationToken ct)
    {
        var user = UserId;
        var grant = db.McpAccountGrants.Where(g => g.Id == id && g.UserId == user);
        if (!await grant.AnyAsync(ct)) return NotFound();
        var now = DateTimeOffset.UtcNow;
        await grant.Where(g => g.RevokedAt == null).ExecuteUpdateAsync(update => update.SetProperty(g => g.RevokedAt, now), ct);
        return NoContent();
    }
}
