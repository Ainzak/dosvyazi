namespace App.Api.Features.Integrations;

public sealed class BotInstallation
{
    public Guid Id { get; set; }
    public Guid CommunityId { get; set; }
    public Guid? ApplicationId { get; set; }
    public Guid RequestId { get; set; }
    public Guid RoleId { get; set; }
    public string Name { get; set; } = "";
    public Guid[] ChannelIds { get; set; } = [];
    public bool ReadStructure { get; set; }
    public bool SendMessages { get; set; }
    public bool PlanChanges { get; set; }
    public bool ApplyChanges { get; set; }
    public bool CommandsEnabled { get; set; }
    public Guid[] AutomaticCategoryIds { get; set; } = [];
    public string TokenHash { get; set; } = "";
    public int TokenVersion { get; set; } = 1;
    public DateTimeOffset ExpiresAt { get; set; }
    public DateTimeOffset? LastUsedAt { get; set; }
    public DateTimeOffset? DisabledAt { get; set; }
}

public sealed class BotApplication
{
    public Guid Id { get; set; }
    public Guid OwnerId { get; set; }
    public Guid RequestId { get; set; }
    public string Name { get; set; } = "";
    public string Description { get; set; } = "";
    public string TokenHash { get; set; } = "";
    public int TokenVersion { get; set; } = 1;
    public DateTimeOffset ExpiresAt { get; set; }
    public bool ReadStructure { get; set; }
    public bool SendMessages { get; set; }
    public bool CommandsEnabled { get; set; }
    public string? CommandDefinitions { get; set; }
}

public sealed class BotCommand
{
    public Guid BotId { get; set; }
    public string Name { get; set; } = "";
    public string Definition { get; set; } = "";
    public Guid[] RoleIds { get; set; } = [];
    public Guid[] ChannelIds { get; set; } = [];
}

public sealed class BotInteraction
{
    public Guid? SourceMessageId { get; set; }
    public long? SourceVersion { get; set; }
    public Guid Id { get; set; }
    public Guid BotId { get; set; }
    public Guid ChannelId { get; set; }
    public Guid CallerId { get; set; }
    public Guid RequestId { get; set; }
    public long Sequence { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public string CommandName { get; set; } = "";
    public string Arguments { get; set; } = "";
    public bool PublicResponse { get; set; }
    public string? Response { get; set; }
    public Guid? MessageId { get; set; }
}

public sealed class BotChangePlan
{
    public Guid Id { get; set; }
    public Guid BotId { get; set; }
    public Guid? McpGrantId { get; set; }
    public Guid CommunityId { get; set; }
    public long Revision { get; set; }
    public Guid RequestId { get; set; }
    public string RequestHash { get; set; } = "";
    public string Changes { get; set; } = "";
    public DateTimeOffset ExpiresAt { get; set; }
    public Guid? ReviewerId { get; set; }
    public bool Rejected { get; set; }
    public Guid? ApplyRequestId { get; set; }
    public long? AppliedRevision { get; set; }
}
