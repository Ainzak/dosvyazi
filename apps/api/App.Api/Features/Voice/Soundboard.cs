using System.Security.Claims;
using App.Api.Features.Communities;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Voice;

public sealed class CommunitySound
{
    public Guid Id { get; set; }
    public Guid CommunityId { get; set; }
    public string Name { get; set; } = "";
    public byte[] Pcm { get; set; } = [];
}

public sealed record SoundItem(Guid Id, string Name);
public sealed record SoundList(bool CanManage, SoundItem[] Items);

public sealed partial class VoiceService
{
    public async Task<bool> PlaySoundAsync(Guid community, SoundboardRequest request, ClaimsPrincipal principal,
        CancellationToken ct, Guid? channelId = null)
    {
        var custom = Guid.TryParseExact(request.Sound, "N", out var soundId);
        if (!custom && request.Sound is not ("victory" or "coin" or "drum" or "oops" or "magic" or "countdown"))
            throw new CommunityFailure(422, "Unknown sound.");
        var channel = channelId ?? community;
        await using var tx = await database.Database.BeginTransactionAsync(ct);
        var session = await SessionAsync(principal, ct);
        var access = await AuthorizeAsync(community, session.User, ct, true, channel);
        session = await SessionAsync(principal, ct);
        if (custom && !await database.Set<CommunitySound>().AnyAsync(x => x.Id == soundId && x.CommunityId == community, ct))
            throw Missing();
        var lease = await database.VoiceLeases.SingleOrDefaultAsync(l => l.Id == request.LeaseId && l.Active &&
            l.UserId == session.User && l.AuthSessionId == session.Session && l.CommunityId == community && l.ChannelId == channel, ct)
            ?? throw new CommunityFailure(409, "Voice session ended. Rejoin the room.");
        if (!access.Speak || !lease.CanSpeak) throw new CommunityFailure(403, "Listen only. SpeakVoice is denied.");
        var room = await database.VoiceRooms.SingleAsync(r => r.CommunityId == community && r.ChannelId == channel, ct);
        var now = DateTimeOffset.UtcNow;
        if (room.Status != "Ready" || room.Generation != lease.Generation || lease.ExpiresAt <= now)
            throw new CommunityFailure(409, "Voice access is updating. Rejoin after the transition.");
        if (lease.LastSoundAt > now.AddSeconds(-5))
            throw new CommunityFailure(429, "Wait a few seconds before playing another sound.");
        lease.LastSoundAt = now;
        await database.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);

        // Do not hold a community write lock across LiveKit requests.
        var target = new VoiceRoom(room.Id, room.Generation);
        var members = await gateway.ParticipantsAsync(target, ct);
        if (!members.Any(p => p.Identity == lease.Id.ToString("N") && p.CanPublish))
            throw new CommunityFailure(409, "Voice session ended. Rejoin the room.");
        await gateway.SendSoundAsync(target, lease.Id, request.Sound, ct);
        return true;
    }

    private async Task<bool> SoundAccess(Guid community, Guid channel, ClaimsPrincipal principal, CancellationToken ct)
    {
        var user = (await SessionAsync(principal, ct)).User;
        await AuthorizeAsync(community, user, ct, true, channel);
        var (permissions, _) = await ChannelAccess.BaseAsync(database, community, user, ct);
        const int admin = ChannelAccess.ManageChannels | ChannelAccess.ManageRoles;
        return (permissions & admin) == admin;
    }

    public async Task<SoundList> ListSounds(Guid community, Guid channel, ClaimsPrincipal principal, CancellationToken ct)
    {
        await using var tx = await database.Database.BeginTransactionAsync(ct);
        var admin = await SoundAccess(community, channel, principal, ct);
        var items = await database.Set<CommunitySound>().Where(x => x.CommunityId == community)
            .OrderBy(x => x.Name).Select(x => new SoundItem(x.Id, x.Name)).ToArrayAsync(ct);
        await tx.CommitAsync(ct);
        return new(admin, items);
    }

    public async Task<byte[]> GetSound(Guid community, Guid channel, Guid id, ClaimsPrincipal principal, CancellationToken ct)
    {
        var user = (await SessionAsync(principal, ct)).User;
        var access = options.Value.AdmissionRequired
            ? await RoomAccessAsync(database, community, channel, user, ct)
            : await ChannelAccess.VoiceAsync(database, community, channel, user, ct);
        if (!access.View || !access.Connect) throw Missing();
        return await database.Set<CommunitySound>().Where(x => x.CommunityId == community && x.Id == id)
            .Select(x => x.Pcm).SingleOrDefaultAsync(ct) ?? throw Missing();
    }

    public async Task<SoundItem> AddSound(Guid community, Guid channel, string name, IFormFile audio, ClaimsPrincipal principal, CancellationToken ct)
    {
        name = name.Trim();
        // 24 kHz mono, signed little-endian PCM. No server-side media parser.
        if (name.Length is < 1 or > 40 || name.Any(char.IsControl) || audio.Length is < 4800 or > 240000 || audio.Length % 2 != 0)
            throw new CommunityFailure(422, "Choose a name and a clip between 0.1 and 5 seconds.");
        var bytes = new byte[audio.Length];
        await using (var stream = audio.OpenReadStream()) await stream.ReadExactlyAsync(bytes, ct);
        await using var tx = await database.Database.BeginTransactionAsync(ct);
        if (!await SoundAccess(community, channel, principal, ct)) throw new CommunityFailure(403, "Administrator access required.");
        var sounds = database.Set<CommunitySound>().Where(x => x.CommunityId == community);
        var existing = await sounds.SingleOrDefaultAsync(x => x.Name == name, ct);
        if (existing != null)
        {
            if (existing.Pcm.SequenceEqual(bytes)) return new(existing.Id, name);
            throw new CommunityFailure(409, "This sound name is already in use.");
        }
        if (await sounds.CountAsync(ct) >= 32) throw new CommunityFailure(409, "The community soundboard is full.");
        var sound = new CommunitySound { Id = Guid.NewGuid(), CommunityId = community, Name = name, Pcm = bytes };
        database.Add(sound);
        await database.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return new(sound.Id, name);
    }

    public async Task<bool> DeleteSound(Guid community, Guid channel, Guid id, ClaimsPrincipal principal, CancellationToken ct)
    {
        await using var tx = await database.Database.BeginTransactionAsync(ct);
        if (!await SoundAccess(community, channel, principal, ct)) throw new CommunityFailure(403, "Administrator access required.");
        await database.Set<CommunitySound>().Where(x => x.CommunityId == community && x.Id == id).ExecuteDeleteAsync(ct);
        await tx.CommitAsync(ct);
        return true;
    }
}
