using System.ComponentModel.DataAnnotations;
using App.Api.Features.Accounts;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Messages;

public sealed class ChatPoll
{
    public Guid Id { get; set; }
    public Guid ContainerId { get; set; }
    public Guid? CommunityId { get; set; }
    public Guid AuthorId { get; set; }
    public string[] Choices { get; set; } = [];
    public bool PublicVotes { get; set; }
    public bool Closed { get; set; }
}

public sealed class ChatVote
{
    public Guid PollId { get; set; }
    public Guid UserId { get; set; }
    public int Choice { get; set; }
}

public sealed class ScheduledMessage
{
    public Guid Id { get; set; }
    public Guid AuthorId { get; set; }
    public Guid ClientRequestId { get; set; }
    public Guid ContainerId { get; set; }
    public Guid? CommunityId { get; set; }
    public DateTimeOffset DueAt { get; set; }
    public string Content { get; set; } = "";
    public string Hash { get; set; } = "";
    public string Status { get; set; } = "Pending";
}

public static class ChatToolsModel
{
    public static void Configure(ModelBuilder builder)
    {
        builder.Entity<ChatVote>(v =>
        {
            v.HasKey(x => new { x.PollId, x.UserId });
            v.HasOne<ChatPoll>().WithMany().HasForeignKey(x => x.PollId);
            v.HasOne<AppUser>().WithMany().HasForeignKey(x => x.UserId);
        });
        builder.Entity<ScheduledMessage>(s =>
        {
            s.ToTable("ScheduledMessages");
            s.HasIndex(x => new { x.AuthorId, x.ClientRequestId }).IsUnique();
            s.HasIndex(x => x.DueAt).HasFilter("\"Status\" = 'Pending'");
            s.Property(x => x.Content).HasMaxLength(4000);
            s.HasOne<AppUser>().WithMany().HasForeignKey(x => x.AuthorId);
        });
    }
}

public sealed record CreatePollRequest(Guid ClientRequestId, [Required, StringLength(240)] string Question,
    [Required, MinLength(2), MaxLength(10)] string[] Choices, bool PublicVotes);
public sealed record VoteRequest(int Choice);
public sealed record PollResult(Guid Id, string[] Choices, int[] Counts, string[][]? Voters, int? Mine, bool Closed, bool CanClose);
public sealed record ScheduleRequest(Guid ClientRequestId, [Required, StringLength(4000)] string Content, DateTimeOffset DueAt);
public sealed record ScheduledItem(Guid Id, string Content, DateTimeOffset DueAt, string Status);
