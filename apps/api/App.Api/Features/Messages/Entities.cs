using App.Api.Features.Accounts;
using App.Api.Features.Communities;

namespace App.Api.Features.Messages;

public sealed class Message
{
    public bool IsPoll { get; set; }
    public Guid? ReplyToId { get; set; }
    public Guid[] MentionUserIds { get; set; } = [];
    public Guid Id { get; set; }
    public Guid ChannelId { get; set; }
    public TextChannel Channel { get; set; } = null!;
    public Guid? AuthorId { get; set; }
    public AppUser? Author { get; set; }
    public string? BotCardJson { get; set; }
    public Guid? BotInstallationId { get; set; }
    public string? BotAuthorName { get; set; }
    public string PublicAuthorId => (AuthorId ?? BotInstallationId)!.Value.ToString();
    public string AuthorName => Author?.DisplayName ?? BotAuthorName ?? "";
    public Guid ClientMessageId { get; set; }
    public long Sequence { get; set; }
    public string Content { get; set; } = string.Empty;
    public DateTimeOffset CreatedAt { get; set; }
    public long Version { get; set; } = 1;
    public DateTimeOffset? UpdatedAt { get; set; }
    public bool Deleted { get; set; }
    public string? OriginalContentHash { get; set; }
    public MessageAttachment? Attachment { get; set; }
    public List<MessageReaction> Reactions { get; set; } = [];
    public NpgsqlTypes.NpgsqlTsVector SearchVector { get; set; } = null!;
}

public sealed class MessageReaction
{
    public Guid MessageId { get; set; }
    public Message Message { get; set; } = null!;
    public Guid UserId { get; set; }
    public string Emoji { get; set; } = "";
}
public sealed class ChannelReadState
{
    public Guid ChannelId { get; set; }
    public Guid UserId { get; set; }
    public long Sequence { get; set; }
}
public sealed class CommunityEmoji
{
    public Guid Id { get; set; }
    public Guid CommunityId { get; set; }
    public Guid ClientRequestId { get; set; }
    public string Name { get; set; } = "";
    public string Hash { get; set; } = "";
    public bool Deleted { get; set; }
    public bool Purged { get; set; }
}

public sealed class MessageAttachment
{
    public Guid? PreviewId { get; set; }
    public int? PreviewSize { get; set; }
    public string Kind { get; set; } = "File";
    public string? ContentType { get; set; }
    public int? DurationMs { get; set; }
    public Guid Id { get; set; }
    public Guid MessageId { get; set; }
    public Message Message { get; set; } = null!;
    public string Name { get; set; } = "";
    public string Hash { get; set; } = "";
    public long Size { get; set; }
    public bool Purged { get; set; }
    public Guid? SourceStickerId { get; set; }
    public string? StickerPackName { get; set; }
}

public sealed class ChannelEvent
{
    public string Kind { get; set; } = "message.created";
    public Guid Id { get; set; }
    public Guid ChannelId { get; set; }
    public long Sequence { get; set; }
    public Guid MessageId { get; set; }
    public Message Message { get; set; } = null!;
    public DateTimeOffset CreatedAt { get; set; }
}

public sealed class MessageCommand
{
    public Guid ChannelId { get; set; }
    public Guid ActorId { get; set; }
    public Guid ClientRequestId { get; set; }
    public Guid MessageId { get; set; }
    public string Hash { get; set; } = "";
    public long ResultVersion { get; set; }
}

public sealed class OutboxEntry
{
    public Guid Id { get; set; }
    public Guid EventId { get; set; }
    public ChannelEvent Event { get; set; } = null!;
    public DateTimeOffset? PublishedAt { get; set; }
}
