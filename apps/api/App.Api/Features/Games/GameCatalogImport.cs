using System.Text.Json;
using System.Text.RegularExpressions;
using App.Api.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Games;

internal static partial class GameCatalogImport
{
    internal static readonly Dictionary<string, (Guid Id, string Title, string[] Executables)> BuiltIns = new()
    {
        ["local:dota-2"] = (Guid.Parse("47ac9c20-5f33-4646-a379-edd362728c49"), "Dota 2", ["dota2.exe"]),
        ["local:league-of-legends"] = (Guid.Parse("21052944-fc3b-4d4b-b35a-bb7bc091e516"), "League of Legends", ["league of legends.exe"]),
        ["local:honkai-star-rail"] = (Guid.Parse("3e4feeeb-0883-4462-bd45-7583709e8453"), "Honkai: Star Rail", ["starrail.exe"]),
    };
    internal static readonly string[] BuiltInKeys = BuiltIns.Keys.ToArray();

    internal static Task<int> Store(AppDbContext db, CatalogGame entry, bool update, CancellationToken ct) =>
        db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "CatalogGames" ("Id", "Key", "Title", "SearchText", "Year", "Cover")
            VALUES ({Guid.NewGuid()}, {entry.Key}, {entry.Title}, {entry.SearchText}, {entry.Year}, {entry.Cover})
            ON CONFLICT ("Key") DO UPDATE SET "Title" = EXCLUDED."Title", "SearchText" = EXCLUDED."SearchText",
                "Year" = EXCLUDED."Year", "Cover" = EXCLUDED."Cover" WHERE {update}
            """, ct);

    internal static async Task Run(AppDbContext db, string directory, CancellationToken ct)
    {
        var manifest = new FileInfo(Path.Combine(directory, "games.json"));
        if (manifest.Length > 1024 * 1024) throw new InvalidDataException("Game catalog exceeds 1 MiB.");
        await using var input = manifest.OpenRead();
        var records = await JsonSerializer.DeserializeAsync<ImportEntry[]>(input, new JsonSerializerOptions(JsonSerializerDefaults.Web), ct)
            ?? throw new InvalidDataException("Expected a JSON array of games.");
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var keys = new HashSet<string>();
        foreach (var record in records)
        {
            var title = GameCatalogController.Clean(record.Title, 160);
            if (title is null || record.Key is null || !ImportKey().IsMatch(record.Key) || !keys.Add(record.Key) ||
                record.Year is < 1950 or > 2200 || record.Aliases?.Any(alias => GameCatalogController.Clean(alias, 160) is null) == true)
                throw new InvalidDataException("Invalid or duplicate catalog entry.");
            var search = string.Join(' ', new[] { title }.Concat(record.Aliases ?? [])).ToUpperInvariant();
            if (search.Length > 800) throw new InvalidDataException("Game search text exceeds 800 characters.");
            if (record.Cover is { } cover)
            {
                if (!IsCoverName(cover)) throw new InvalidDataException("Use a local PNG or JPEG filename.");
                using var image = File.OpenRead(Path.Combine(directory, cover));
                var header = new byte[8];
                image.ReadExactly(header);
                var valid = cover.EndsWith(".png", StringComparison.Ordinal)
                    ? header.SequenceEqual(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 })
                    : header.AsSpan(0, 3).SequenceEqual(new byte[] { 255, 216, 255 });
                if (!valid || image.Length > 512 * 1024) throw new InvalidDataException("Use a PNG or JPEG cover up to 512 KiB.");
            }
            await Store(db, new() { Key = "local:" + record.Key, Title = title, SearchText = search, Year = record.Year, Cover = record.Cover }, true, ct);
        }
        await tx.CommitAsync(ct);
    }

    internal static bool IsCoverName(string value) => CoverName().IsMatch(value);

    [GeneratedRegex(@"\A[a-z0-9][a-z0-9-]{0,63}\z")]
    private static partial Regex ImportKey();
    [GeneratedRegex(@"\A[a-zA-Z0-9_-]{1,80}\.(png|jpg|jpeg)\z")]
    private static partial Regex CoverName();
    private sealed record ImportEntry(string? Key, string? Title, string[]? Aliases, int? Year, string? Cover);
}
