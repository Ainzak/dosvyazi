using System.Security.Claims;
using App.Api.Infrastructure.Persistence;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Games;

public sealed record GameCard(Guid? Id, string Title, int? Year, string? Thumbnail, string? Cover, long? IgdbId);
public sealed record SelectGameRequest(long? IgdbId, string? Title);
public sealed record GameSearch(GameCard[] Games, bool ExternalAvailable);
public sealed record GameRule(string Executable, GameCard Game);

[ApiController, Authorize, ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/v1/games")]
public sealed class GameCatalogController(AppDbContext db, IgdbCatalog igdb, IConfiguration configuration) : ControllerBase
{
    [HttpGet]
    [EnableRateLimiting("community-commands")]
    public async Task<ActionResult<GameSearch>> Search([FromQuery] string? q, CancellationToken ct)
    {
        var term = Clean(q, 80);
        if (term is null || term.Length < 2) return BadRequest();
        var normalized = term.ToUpperInvariant();
        var local = await db.CatalogGames.AsNoTracking().Where(x => !x.Key.StartsWith("custom:") && x.SearchText.Contains(normalized))
            .OrderByDescending(x => x.Title.ToUpper() == normalized).ThenBy(x => x.Title).ThenBy(x => x.Id).Take(12).ToArrayAsync(ct);
        var external = local.Length < 12 ? await igdb.Search(term, ct) : [];
        var remote = (external ?? []).Where(game => !local.Any(saved => saved.Cover is not null &&
            GameCatalogImport.BuiltInKeys.Contains(saved.Key) && saved.SearchText == game.SearchText)).ToArray();
        var primary = local.Where(saved => saved.Cover is not null || !GameCatalogImport.BuiltInKeys.Contains(saved.Key) ||
            !remote.Any(game => game.SearchText == saved.SearchText && game.Cover is not null));
        return new GameSearch(primary.Concat(remote).DistinctBy(x => x.Key).Take(12).Select(Card).ToArray(), external is not null);
    }

    [HttpPost]
    [EnableRateLimiting("community-commands"), RequestSizeLimit(4096)]
    public async Task<ActionResult<GameCard>> Select(SelectGameRequest request, CancellationToken ct)
    {
        CatalogGame? candidate;
        if (request is { IgdbId: > 0, Title: null })
        {
            var key = $"igdb:{request.IgdbId}";
            var existing = await db.CatalogGames.AsNoTracking().SingleOrDefaultAsync(x => x.Key == key, ct);
            if (existing is not null) return Card(existing);
            candidate = await igdb.Find(request.IgdbId.Value, ct);
            if (candidate is null) return Problem(statusCode: 503, title: "Game catalog is unavailable. Try again or add a custom title.");
            var seed = GameCatalogImport.BuiltIns.FirstOrDefault(x => x.Value.Title.Equals(candidate.Title, StringComparison.OrdinalIgnoreCase));
            if (seed.Key is not null)
            {
                var entry = db.CatalogGames.Where(game => game.Id == seed.Value.Id);
                var cover = candidate.Cover is null ? null : $"{key}:{candidate.Cover}";
                await entry.ExecuteUpdateAsync(update => update
                    .SetProperty(game => game.Year, game => game.Year ?? candidate.Year)
                    .SetProperty(game => game.Cover, game => game.Cover ?? cover), ct);
                return Card(await entry.AsNoTracking().SingleAsync(ct));
            }
        }
        else if (request.IgdbId is null && Clean(request.Title, 100) is { } title)
            candidate = new() { Key = $"custom:{User.FindFirstValue(ClaimTypes.NameIdentifier)}:{title.ToUpperInvariant()}", Title = title, SearchText = title.ToUpperInvariant() };
        else
            return Problem(statusCode: 422, title: "Choose a catalog game or enter a game title.");
        await GameCatalogImport.Store(db, candidate, update: false, ct);
        return Card(await db.CatalogGames.AsNoTracking().SingleAsync(x => x.Key == candidate.Key, ct));
    }

    [HttpGet("windows-rules")]
    public async Task<GameRule[]> Rules(CancellationToken ct)
    {
        var games = await db.CatalogGames.AsNoTracking().Where(x => GameCatalogImport.BuiltInKeys.Contains(x.Key)).ToArrayAsync(ct);
        return games.SelectMany(game => GameCatalogImport.BuiltIns[game.Key].Executables.Select(executable => new GameRule(executable, Card(game)))).ToArray();
    }

    [HttpGet("{id:guid}/cover")]
    public async Task<IActionResult> Cover(Guid id, CancellationToken ct)
    {
        var asset = await db.CatalogGames.Where(game => game.Id == id && game.Key.StartsWith("local:")).Select(game => game.Cover).SingleOrDefaultAsync(ct);
        var folder = configuration["GameCatalog:Directory"];
        if (folder is null || asset is null || !GameCatalogImport.IsCoverName(asset)) return NotFound();
        var path = Path.GetFullPath(Path.Combine(folder, asset));
        if (!System.IO.File.Exists(path)) return NotFound();
        Response.Headers.CacheControl = "private, max-age=3600";
        Response.Headers.XContentTypeOptions = "nosniff";
        return PhysicalFile(path, Path.GetExtension(asset) == ".png" ? "image/png" : "image/jpeg");
    }

    internal static string? Clean(string? value, int maxLength) =>
        value?.Trim() is { Length: > 0 } text && text.Length <= maxLength && !text.Any(char.IsControl) ? text : null;

    internal static GameCard Card(CatalogGame game)
    {
        long? source = game.Key.StartsWith("igdb:") && long.TryParse(game.Key[5..], out var igdb) ? igdb : null;
        var image = game.Cover;
        if (image?.StartsWith("igdb:") == true && image.Split(':', 3) is [_, var providerId, var asset] && long.TryParse(providerId, out var storedId))
        {
            source = storedId;
            image = asset;
        }
        var local = game.Key.StartsWith("local:") && game.Cover is { } file && GameCatalogImport.IsCoverName(file) ? $"/api/v1/games/{game.Id}/cover" : null;
        const string cdn = "https://images.igdb.com/igdb/image/upload";
        var thumbnail = source.HasValue && image is not null ? $"{cdn}/t_cover_small/{image}.jpg" : local;
        var cover = source.HasValue && image is not null ? $"{cdn}/t_cover_big/{image}.jpg" : local;
        return new(game.Id == Guid.Empty ? null : game.Id, game.Title, game.Year, thumbnail, cover, source);
    }
}
