using System.Text.Json.Serialization;

namespace App.Api.Features.Games;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record UpdateMatch(Guid GameId, int Revision, MatchDetails? Details);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record MatchDetails(string? Mode, string? Map, string? Phase, int? PartySize, int? PartyMax, long? StartedAt)
{
    public bool Valid(DateTimeOffset now) =>
        (Mode != null || Map != null || Phase != null || PartySize != null) &&
        Label(Mode) && Label(Map) && Label(Phase) &&
        ((PartySize == null && PartyMax == null) ||
            (PartySize is >= 1 && PartyMax is <= 100 && PartySize <= PartyMax)) &&
        (StartedAt == null || StartedAt >= now.AddDays(-1).ToUnixTimeSeconds() && StartedAt <= now.AddMinutes(1).ToUnixTimeSeconds());

    private static bool Label(string? text) => text is null ||
        (text.Length is > 0 and <= 48 && text.Trim() == text &&
         text.All(c => char.IsLetterOrDigit(c) || " -_()+'#".Contains(c)));
}
