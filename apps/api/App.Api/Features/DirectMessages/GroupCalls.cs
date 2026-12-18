using System.Security.Claims;
using App.Api.Features.Communities;
using App.Api.Features.Voice;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;

namespace App.Api.Features.DirectMessages;

public sealed partial class DirectCallService
{
    private IQueryable<DirectCall> VisibleCalls(Guid user) => db.Set<DirectCall>().AsNoTracking().Where(c =>
        c.RecipientId == null ? db.Set<DirectGroupMember>().Any(m => m.ConversationId == c.ConversationId && m.UserId == user)
            : c.CallerId == user || c.RecipientId == user);

    private Task LockAccount(Guid user, CancellationToken ct) =>
        db.Users.FromSqlInterpolated($"SELECT * FROM \"AspNetUsers\" WHERE \"Id\" = {user} FOR NO KEY UPDATE").AnyAsync(ct);

    private async Task RequireGroupMember(Guid conversation, Guid user, CancellationToken ct)
    {
        if (!await db.Set<DirectGroupMember>().AnyAsync(m => m.ConversationId == conversation && m.UserId == user, ct)) throw Missing();
    }

    private static void Dismiss(DirectCall call, Guid user)
    {
        if (!call.Dismissed.Contains(user)) call.Dismissed = [..call.Dismissed, user];
    }

    private async Task<DirectCallDto> StartGroup(Guid conversation, StartCallRequest request, ClaimsPrincipal principal,
        IDbContextTransaction tx, CancellationToken ct)
    {
        var user = Actor(principal);
        await LockAccount(user, ct);
        await db.DirectConversations.FromSqlInterpolated($"SELECT * FROM \"DirectConversations\" WHERE \"Id\" = {conversation} FOR UPDATE").AnyAsync(ct);
        await direct.SessionAsync(principal, ct);
        await RequireGroupMember(conversation, user, ct);
        var calls = db.Set<DirectCall>();
        var call = await calls.SingleOrDefaultAsync(c => c.CallerId == user && c.ClientRequestId == request.ClientRequestId, ct);
        if (call != null)
        {
            if (call.ConversationId != conversation || !await db.Set<DirectCallMember>().AnyAsync(m =>
                m.CallId == call.Id && m.UserId == user && m.SessionId == Session(principal), ct))
                throw new CommunityFailure(409, "This call request belongs to a different session or conversation.");
            await RefreshAsync(call, ct);
        }
        else
        {
            if (await calls.AnyAsync(c => c.ConversationId == conversation && c.Status != "Ended", ct))
                throw new CommunityFailure(409, "A group call is already in progress.");
            if (await Busy(user, null, ct)) throw new CommunityFailure(409, "Leave your current voice channel or call before answering.");
            if (!await db.Set<DirectGroupMember>().AnyAsync(m => m.ConversationId == conversation && m.UserId != user, ct))
                throw new CommunityFailure(409, "Add another member to start a call.");
            var now = DateTimeOffset.UtcNow;
            call = new DirectCall { Id = Guid.NewGuid(), ConversationId = conversation, CallerId = user, Status = "Active",
                ClientRequestId = request.ClientRequestId, CreatedAt = now, RingUntil = now.AddSeconds(45), NextCheckAt = now, Dismissed = [user] };
            db.Add(call);
            db.Add(Member(call, principal));
        }
        await db.SaveChangesAsync(ct);
        var result = await GroupDto(call, principal, ct);
        await tx.CommitAsync(ct);
        return result;
    }

    private async Task<DirectCallDto[]> GroupInbox(Guid user, Guid session, CancellationToken ct)
    {
        var calls = await (from membership in db.Set<DirectGroupMember>()
            join groupChat in db.DirectConversations on membership.ConversationId equals groupChat.Id
            join call in db.Set<DirectCall>() on groupChat.Id equals call.ConversationId
            where membership.UserId == user && call.RecipientId == null && call.Status == "Active"
            orderby call.CreatedAt descending
            select new
            {
                call.Id, call.ConversationId, call.CallerId, groupChat.GroupName, call.RingUntil, call.Dismissed,
                Mine = db.Set<DirectCallMember>().Where(m => m.CallId == call.Id && m.UserId == user).Select(m => (Guid?)m.SessionId).FirstOrDefault(),
                Count = db.Set<DirectCallMember>().Count(m => m.CallId == call.Id),
                Blocked = db.UserBlocks.Any(b => b.UserId == user && b.BlockedUserId == call.CallerId ||
                    b.BlockedUserId == user && b.UserId == call.CallerId)
            }).Take(50).ToArrayAsync(ct);
        return calls.Where(c => c.Count > 0).Select(c => new DirectCallDto(c.Id.ToString(), c.ConversationId.ToString(),
            c.CallerId.ToString(), c.GroupName!, "Active", c.RingUntil, "", c.Mine == session, true, c.Count,
            c.Mine == null && !c.Blocked && !c.Dismissed.Contains(user) && c.RingUntil > DateTimeOffset.UtcNow, c.Mine != null)).ToArray();
    }

    private async Task<DirectCallDto> GroupDto(DirectCall call, ClaimsPrincipal principal, CancellationToken ct)
    {
        var user = Actor(principal);
        var title = await db.DirectConversations.Where(c => c.Id == call.ConversationId).Select(c => c.GroupName).SingleAsync(ct);
        var participants = await db.Set<DirectCallMember>().Where(m => m.CallId == call.Id).Select(m => new { m.UserId, m.SessionId }).ToArrayAsync(ct);
        var mine = participants.SingleOrDefault(m => m.UserId == user);
        var notify = call.Status == "Active" && mine == null && !call.Dismissed.Contains(user) && call.RingUntil > DateTimeOffset.UtcNow &&
            !await db.UserBlocks.AnyAsync(b => b.UserId == user && b.BlockedUserId == call.CallerId ||
                b.BlockedUserId == user && b.UserId == call.CallerId, ct);
        return new(call.Id.ToString(), call.ConversationId.ToString(), call.CallerId.ToString(), title!, call.Status,
            call.RingUntil, call.EndReason, call.Status == "Active" && mine?.SessionId == Session(principal), true, participants.Length, notify, mine != null);
    }

    private async Task RefreshGroup(DirectCall call, CancellationToken ct)
    {
        if (call.AdmissionAttempt != null && (call.AdmissionDeadline == null || call.AdmissionDeadline <= DateTimeOffset.UtcNow))
        {
            call.AdmissionAttempt = null;
            call.AdmissionDeadline = null;
        }
        var members = db.Set<DirectCallMember>().Where(m => m.CallId == call.Id);
        var expired = await members.Where(m => m.ExpiresAt <= DateTimeOffset.UtcNow ||
            !db.Set<DirectGroupMember>().Any(g => g.ConversationId == call.ConversationId && g.UserId == m.UserId) ||
            !db.Sessions.Any(s => s.Id == m.SessionId && s.UserId == m.UserId && s.RevokedAt == null &&
                s.ExpiresAt > DateTimeOffset.UtcNow && s.User.SecurityStamp == m.SecurityStamp)).ToArrayAsync(ct);
        if (expired.Length > 0) db.RemoveRange(expired);
        if (await members.CountAsync(ct) == expired.Length) End(call, "Hangup");
        await db.SaveChangesAsync(ct);
    }

    private async Task RemoveDeparted(Guid callId, CancellationToken ct)
    {
        var room = new VoiceRoom(callId, 1);
        var actual = await gateway.ParticipantsAsync(room, ct);
        if (actual.Count == 0) return;
        // Read allowed identities after the SFU snapshot so a concurrent join is never evicted.
        var allowed = await db.Set<DirectCallMember>().Where(m => m.CallId == callId).Select(m => m.Id).ToArrayAsync(ct);
        foreach (var participant in actual)
            if (Guid.TryParseExact(participant.Identity, "N", out var id) && !allowed.Contains(id))
                await gateway.RemoveParticipantAsync(room, id, ct);
    }

    public async Task<MissedCallDto[]> MissedAsync(ClaimsPrincipal principal, CancellationToken ct)
    {
        var user = await direct.SessionAsync(principal, ct);
        return await db.Set<DirectCall>().Where(c => c.RecipientId == user && c.Status == "Ended" && c.EndReason == "Missed")
            .OrderByDescending(c => c.CreatedAt).ThenByDescending(c => c.Id).Take(50)
            .Select(c => new MissedCallDto(c.Id, c.ConversationId, db.Users.Where(u => u.Id == c.CallerId)
                .Select(u => u.DisplayName).Single(), c.CreatedAt)).ToArrayAsync(ct);
    }
}
