using System.Security.Cryptography;
using System.Text.Json;
using App.Api.Features.Communities;
using App.Api.Features.DirectMessages;
using App.Api.Features.Messages;
using App.Api.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Navigation;

// Invoked inside the existing send transaction and resource lock. Only references, never quotation copies.
public static class MessageNavigation
{
    public static Guid[] Mentions(SendMessageRequest request)
    {
        var ids = request.MentionUserIds ?? [];
        if (request.ReplyToId == Guid.Empty || ids.Length > 10 || ids.Contains(Guid.Empty) || ids.Distinct().Count() != ids.Length)
            throw new CommunityFailure(422, "Choose up to 10 distinct members and an available reply source.");
        return ids.Order().ToArray();
    }
    public static string RequestHash(string original, SendMessageRequest request, Guid[] mentions) => request.ReplyToId is null && mentions.Length == 0 ? original
        : Convert.ToHexStringLower(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new { original, request.ReplyToId, mentions })));

    public static async Task ChannelAsync(AppDbContext db, TextChannel channel, Message message, CancellationToken ct)
    {
        Guid? replyAuthor = null;
        if (message.ReplyToId.HasValue)
            replyAuthor = (await db.Messages.Where(m => m.Id == message.ReplyToId && m.ChannelId == channel.Id && !m.Deleted)
                .Select(m => new { m.AuthorId }).SingleOrDefaultAsync(ct)
                ?? throw new CommunityFailure(404, "Reply source is unavailable.")).AuthorId;
        foreach (var user in message.MentionUserIds)
            if (!(await ChannelAccess.ResolveAsync(db, channel.CommunityId, channel, user, ct)).View)
                throw new CommunityFailure(422, "A mentioned member cannot view this conversation.");
        var settings = await db.ConversationPreferences.AsNoTracking().Where(p =>
            (p.Kind == "channel" && p.ContainerId == channel.Id) || (p.Kind == "default" && p.ContainerId == channel.CommunityId))
            .Select(p => new { p.UserId, p.Kind, p.Mode }).ToListAsync(ct);
        var modes = settings.GroupBy(p => p.UserId).ToDictionary(g => g.Key, g => g.OrderByDescending(p => p.Kind == "channel").First().Mode);
        var mentions = message.MentionUserIds.ToHashSet();
        if (replyAuthor.HasValue) mentions.Add(replyAuthor.Value);
        foreach (var user in modes.Where(x => x.Value == "all").Select(x => x.Key).Union(mentions))
        {
            if (user == message.AuthorId || modes.GetValueOrDefault(user) == "quiet" ||
                !(await ChannelAccess.ResolveAsync(db, channel.CommunityId, channel, user, ct)).View) continue;
            db.MessageNotices.Add(new() { Id = Guid.NewGuid(), UserId = user, Kind = "channel", ContainerId = channel.Id,
                MessageId = message.Id, CreatedAt = message.CreatedAt, Mention = mentions.Contains(user) });
        }
    }
    public static async Task DirectAsync(AppDbContext db, DirectConversation conversation, DirectMessage message, CancellationToken ct)
    {
        Guid? replyAuthor = null;
        if (message.ReplyToId.HasValue)
            replyAuthor = await db.DirectMessages.Where(m => m.Id == message.ReplyToId && m.ConversationId == conversation.Id && !m.Deleted).Select(m => (Guid?)m.AuthorId).SingleOrDefaultAsync(ct)
                ?? throw new CommunityFailure(404, "Reply source is unavailable.");
        Guid[] members = conversation.GroupName == null ? [conversation.LowerUserId!.Value, conversation.UpperUserId!.Value] :
            await db.Set<DirectGroupMember>().Where(m => m.ConversationId == conversation.Id).Select(m => m.UserId).ToArrayAsync(ct);
        if (message.MentionUserIds.Except(members).Any()) throw new CommunityFailure(422, "A mentioned member cannot view this conversation.");
        if (conversation.GroupName != null)
        {
            var blocked = await db.UserBlocks.Where(b =>
                (b.UserId == message.AuthorId && members.Contains(b.BlockedUserId)) ||
                (b.BlockedUserId == message.AuthorId && members.Contains(b.UserId)))
                .Select(b => b.UserId == message.AuthorId ? b.BlockedUserId : b.UserId).ToArrayAsync(ct);
            members = members.Except(blocked).ToArray();
        }
        foreach (var other in members.Where(u => u != message.AuthorId))
            await NoticeAsync(db, other, "direct", conversation.Id, message.Id, message.CreatedAt, message.MentionUserIds.Contains(other) || replyAuthor == other, ct);
    }
    private static async Task NoticeAsync(AppDbContext db, Guid user, string kind, Guid container, Guid message, DateTimeOffset created, bool mention, CancellationToken ct)
    {
        var mode = await db.ConversationPreferences.Where(p => p.UserId == user && p.Kind == kind && p.ContainerId == container).Select(p => p.Mode).SingleOrDefaultAsync(ct) ?? (kind == "direct" ? "all" : "mentions");
        if (mode == "quiet" || (mode == "mentions" && !mention)) return;
        db.MessageNotices.Add(new() { Id = Guid.NewGuid(), UserId = user, Kind = kind, ContainerId = container, MessageId = message, CreatedAt = created, Mention = mention });
    }
}
