using App.Api.Features.Accounts;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Games;

public sealed class CatalogGame
{
    public Guid Id { get; set; }
    public string Key { get; set; } = "";
    public string Title { get; set; } = "";
    public string SearchText { get; set; } = "";
    public int? Year { get; set; }
    public string? Cover { get; set; }
}

public sealed class ProfileGame
{
    public Guid UserId { get; set; }
    public Guid GameId { get; set; }
    public CatalogGame Game { get; set; } = null!;
    public string List { get; set; } = "";
    public int Position { get; set; }
}

public sealed class GameActivity
{
    public Guid UserId { get; set; }
    public Guid Id { get; set; }
    public Guid GameId { get; set; }
    public CatalogGame Game { get; set; } = null!;
    public Guid LoginSession { get; set; }
    public bool Automatic { get; set; }
    public string? PresenceJson { get; set; }
    public int PresenceRevision { get; set; }
    public DateTimeOffset StartedAt { get; set; }
    public DateTimeOffset ExpiresAt { get; set; }
}

public static class GameModel
{
    public static void Configure(ModelBuilder builder)
    {
        builder.Entity<CatalogGame>(game =>
        {
            game.HasIndex(x => x.Key).IsUnique();
            game.Property(x => x.Key).HasMaxLength(160);
            game.Property(x => x.Title).HasMaxLength(160);
            game.Property(x => x.SearchText).HasMaxLength(800);
            game.Property(x => x.Cover).HasMaxLength(96);
            game.HasData(GameCatalogImport.BuiltIns.Select(pair => new CatalogGame
            {
                Id = pair.Value.Id, Key = pair.Key, Title = pair.Value.Title, SearchText = pair.Value.Title.ToUpperInvariant(),
            }));
        });
        builder.Entity<ProfileGame>(entry =>
        {
            entry.HasKey(x => new { x.UserId, x.GameId });
            entry.Property(x => x.List).HasMaxLength(10);
            entry.HasOne<AppUser>().WithMany().HasForeignKey(x => x.UserId);
            entry.HasOne(x => x.Game).WithMany().HasForeignKey(x => x.GameId).OnDelete(DeleteBehavior.Restrict);
        });
        builder.Entity<GameActivity>(activity =>
        {
            activity.HasKey(x => x.UserId);
            activity.HasIndex(x => x.ExpiresAt);
            activity.HasOne<AppUser>().WithMany().HasForeignKey(x => x.UserId);
            activity.HasOne(x => x.Game).WithMany().HasForeignKey(x => x.GameId).OnDelete(DeleteBehavior.Restrict);
        });
    }
}
