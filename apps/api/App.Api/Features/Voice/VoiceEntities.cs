namespace App.Api.Features.Voice;

public sealed class VoiceRoomBinding
{
    public Guid ChannelId { get; set; }
    public int Capacity { get; set; } = 16;
    public string Name { get; set; } = "Voice room";
    public Guid? CategoryId { get; set; }
    public bool AdmissionProtected { get; set; }
    public Guid? AdmissionAttempt { get; set; }
    public DateTimeOffset? AdmissionDeadline { get; set; }
    public Guid CommunityId { get; set; }
    public Guid Id { get; set; }
    public long Generation { get; set; } = 1;
    public string Status { get; set; } = "Ready";
    public Guid? OperationId { get; set; }
    public DateTimeOffset? CompletedAt { get; set; }
    public bool ControlUnavailable { get; set; }
    public DateTimeOffset NextCheckAt { get; set; }
    public Guid? GatheringId { get; set; }
    public DateTimeOffset? TemporaryStartsAt { get; set; }
    public DateTimeOffset? TemporaryEndsAt { get; set; }
}

public sealed class VoiceLease
{
    public DateTimeOffset? LastSoundAt { get; set; }
    public Guid ChannelId { get; set; }
    public Guid? MoveTo { get; set; }
    public DateTimeOffset? MoveUntil { get; set; }
    public bool DisconnectedByModerator { get; set; }
    public bool CanSpeak { get; set; } = true;
    public bool CanShareScreen { get; set; }
    public bool CanUseCamera { get; set; }
    public Guid Id { get; set; }
    public Guid UserId { get; set; }
    public Guid CommunityId { get; set; }
    public Guid AuthSessionId { get; set; }
    public string SecurityStamp { get; set; } = "";
    public long Generation { get; set; }
    public bool Active { get; set; } = true;
    public DateTimeOffset ExpiresAt { get; set; }
}

public sealed class VoiceGrantRequest
{
    public Guid UserId { get; set; }
    public Guid ClientRequestId { get; set; }
    public Guid LeaseId { get; set; }
    public VoiceLease Lease { get; set; } = null!;
    public string ProtectedToken { get; set; } = "";
    public DateTimeOffset ExpiresAt { get; set; }
}

public sealed class RetiredVoiceRoom
{
    public Guid RoomId { get; set; }
    public Guid CommunityId { get; set; }
    public long Generation { get; set; }
    public DateTimeOffset LastCleanupAt { get; set; }
}

public sealed record JoinVoiceRequest(Guid ClientRequestId);
public sealed record SoundboardRequest(Guid LeaseId, string Sound);
public sealed record VoiceLeaseRequest(Guid LeaseId);
public sealed record VoiceJoinDto(string LeaseId, string Identity, string Generation, string Url, string Token, DateTimeOffset ExpiresAt, bool CanSpeak = true, bool CanShareScreen = false, bool CanUseCamera = false);
public sealed record VoiceMemberDto(string Identity, string DisplayName, bool SpeakingAllowed, int AudioTracks);
public sealed record VoiceStateDto(string Status, string Generation, string? OperationId, DateTimeOffset? CompletedAt,
    bool ControlUnavailable, string? MyLeaseId, VoiceMemberDto[] Participants, bool CanConnect = true, bool CanSpeak = true, bool CanModerate = false, string? DeniedBy = null, bool DisconnectedByModerator = false, bool CanShareScreen = false, bool CanUseCamera = false, DateTimeOffset? ClosingAt = null, int Capacity = 16, int Occupied = 0, bool CanManageRoom = false, bool ProtectedRoom = false, string? RoomName = null, VoiceDestination? Move = null, bool Guest = false, bool CanInviteGuests = false);

public sealed class VoiceOptions
{
    public bool AdmissionRequired { get; set; }
    public bool Enabled { get; set; }
    public bool WorkerEnabled { get; set; } = true;
    public string ControlUrl { get; set; } = "http://127.0.0.1:7880";
    public string BrowserUrl { get; set; } = "ws://127.0.0.1:7880";
    public string ApiKey { get; set; } = "";
    public string ApiSecret { get; set; } = "";
}

public sealed class VoicePass
{
    public Guid Id { get; set; }
    public Guid ChannelId { get; set; }
    public string Digest { get; set; } = "";
    public Guid? UserId { get; set; }
    public DateTimeOffset ExpiresAt { get; set; }
}

public sealed record VoiceDestination(Guid Id, string Name);
public sealed record MoveVoiceRequest(Guid LeaseId, Guid Destination);
public sealed record CapacityRequest(int Capacity);
public sealed record VoiceCode(string Code);
public sealed record VoicePassInfo(Guid Id, string? Name, DateTimeOffset ExpiresAt);
