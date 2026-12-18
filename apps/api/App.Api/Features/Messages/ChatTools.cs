using System.Security.Cryptography;
using System.Text.Json;
using App.Api.Features.Communities;
using App.Api.Features.DirectMessages;
using App.Api.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Messages;

public sealed partial class ChatTools(AppDbContext db, MessageService messages, DirectService direct)
{
    internal sealed record Destination(TextChannel? Channel, DirectConversation? Group);
    private static CommunityFailure Missing() => new(404, "Conversation is unavailable.");
    private static string Hash(object data) => Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(data)));

    private async Task<Destination> Access(Guid? community, Guid container, Guid user, bool write, CancellationToken ct)
    {
        if (community is Guid id)
        {
            var channel = await messages.LockAuthorizedAsync(id, container, user, ct);
            if (channel.Kind != "Text") throw Missing();
            if (write && !(await ChannelAccess.ResolveAsync(db, id, channel, user, ct)).Send)
                throw new CommunityFailure(403, "You cannot send messages in this channel.");
            return new(channel, null);
        }
        await direct.LockParticipants([user], ct);
        return new(null, await direct.LockGroup(container, user, ct));
    }

    private async Task<Guid> Publish(Destination destination, Guid author, SendMessageRequest request, string? pollHash, CancellationToken ct)
    {
        if (destination.Channel is TextChannel channel)
        {
            var message = await messages.SendLockedAsync(channel, author, request, ct, pollHash);
            if (message.Deleted) throw Missing();
            return Guid.Parse(message.Id);
        }
        var result = await direct.SendLockedAsync(destination.Group!, author, request, ct, pollHash);
        if (result.Deleted) throw Missing();
        return Guid.Parse(result.Id);
    }

    public async Task<Guid> CreatePoll(Guid? community, Guid container, Guid user, CreatePollRequest request, CancellationToken ct)
    {
        var question = request.Question.Trim();
        var choices = request.Choices.Select(x => x?.Trim() ?? "").ToArray();
        if (request.ClientRequestId == Guid.Empty || question.Length is < 1 or > 240 || question.Any(char.IsControl) ||
            choices.Length is < 2 or > 10 || choices.Any(x => x.Length is < 1 or > 100 || x.Any(char.IsControl)) ||
            choices.Distinct(StringComparer.OrdinalIgnoreCase).Count() != choices.Length)
            throw new CommunityFailure(400, "Use a question and 2–10 distinct options.");
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var target = await Access(community, container, user, true, ct);
        var hash = Hash(new { question, choices, request.PublicVotes });
        var id = await Publish(target, user, new(request.ClientRequestId, question), hash, ct);
        if (!await db.Set<ChatPoll>().AnyAsync(p => p.Id == id, ct))
        {
            db.Add(new ChatPoll { Id = id, CommunityId = community, ContainerId = container, AuthorId = user,
                Choices = choices, PublicVotes = request.PublicVotes });
            await db.SaveChangesAsync(ct);
        }
        await tx.CommitAsync(ct);
        return id;
    }

    public async Task<PollResult> Poll(Guid? community, Guid container, Guid user, Guid id, int? choice, bool close, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var target = await Access(community, container, user, choice != null, ct);
        var poll = await db.Set<ChatPoll>().SingleOrDefaultAsync(p => p.Id == id && p.ContainerId == container && p.CommunityId == community, ct) ?? throw Missing();
        var channelMessage = community == null ? null : await db.Messages.SingleOrDefaultAsync(m => m.ChannelId == container && m.Id == id && !m.Deleted && m.IsPoll, ct);
        var groupMessage = community != null ? null : await db.DirectMessages.SingleOrDefaultAsync(m => m.ConversationId == container && m.Id == id && !m.Deleted && m.IsPoll, ct);
        if (channelMessage == null && groupMessage == null) throw Missing();
        var changed = false;
        if (close)
        {
            if (poll.AuthorId != user) throw new CommunityFailure(403, "Only the author can close this poll.");
            changed = !poll.Closed;
            poll.Closed = true;
        }
        if (choice is int index)
        {
            if (poll.Closed) throw new CommunityFailure(409, "Voting has ended.");
            if (index < 0 || index >= poll.Choices.Length) throw new CommunityFailure(400, "Choose a poll option.");
            var vote = await db.Set<ChatVote>().SingleOrDefaultAsync(v => v.PollId == id && v.UserId == user, ct);
            changed = vote?.Choice != index;
            if (vote == null) db.Add(new ChatVote { PollId = id, UserId = user, Choice = index });
            else vote.Choice = index;
        }
        if (changed)
        {
            if (channelMessage != null)
            {
                channelMessage.Version++;
                var change = new ChannelEvent { Id = Guid.NewGuid(), ChannelId = container, Message = channelMessage,
                    Sequence = ++target.Channel!.LastSequence, Kind = "message.edited", CreatedAt = DateTimeOffset.UtcNow };
                db.ChannelEvents.Add(change);
                db.OutboxEntries.Add(new() { Id = Guid.NewGuid(), Event = change });
            }
            else
            {
                groupMessage!.Version++;
                direct.Event(target.Group!, "message.edited", id);
            }
            await db.SaveChangesAsync(ct);
        }
        var votes = db.Set<ChatVote>().Where(v => v.PollId == id);
        var totals = await votes.GroupBy(v => v.Choice).Select(g => new { Choice = g.Key, Count = g.Count() }).ToDictionaryAsync(g => g.Choice, g => g.Count, ct);
        var mine = await votes.Where(v => v.UserId == user).Select(v => (int?)v.Choice).SingleOrDefaultAsync(ct);
        string[][]? voters = null;
        if (poll.PublicVotes)
        {
            var names = await votes.Join(db.Users, v => v.UserId, u => u.Id, (v, u) => new { v.Choice, u.DisplayName }).OrderBy(x => x.DisplayName).ToListAsync(ct);
            voters = poll.Choices.Select((_, i) => names.Where(x => x.Choice == i).Select(x => x.DisplayName).ToArray()).ToArray();
        }
        await tx.CommitAsync(ct);
        return new(id, poll.Choices, poll.Choices.Select((_, i) => totals.GetValueOrDefault(i)).ToArray(), voters, mine, poll.Closed, poll.AuthorId == user);
    }
}
