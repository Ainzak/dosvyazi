using Microsoft.EntityFrameworkCore;
using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using App.Api.Features.Accounts;
using App.Api.Features.Communities;
using App.Api.Features.Messages;
using App.Api.Features.Integrations;
using App.Api.Features.Voice;
using App.Api.Features.Gatherings;
using App.Api.Features.DirectMessages;
using App.Api.Features.Games;

namespace App.Api.Infrastructure.Persistence;

public sealed class AppDbContext(DbContextOptions<AppDbContext> options) : IdentityUserContext<AppUser, Guid>(options)
{
    public DbSet<App.Api.Features.Threads.ThreadCommand> ThreadCommands => Set<App.Api.Features.Threads.ThreadCommand>();
    public DbSet<App.Api.Features.Forums.ForumTopicCommand> ForumTopicCommands => Set<App.Api.Features.Forums.ForumTopicCommand>();
    public DbSet<App.Api.Features.Navigation.ConversationPreference> ConversationPreferences => Set<App.Api.Features.Navigation.ConversationPreference>();
    public DbSet<App.Api.Features.Navigation.MessageBookmark> MessageBookmarks => Set<App.Api.Features.Navigation.MessageBookmark>();
    public DbSet<App.Api.Features.Navigation.MessageNotice> MessageNotices => Set<App.Api.Features.Navigation.MessageNotice>();
    public DbSet<App.Api.Features.Navigation.NavigationCommand> NavigationCommands => Set<App.Api.Features.Navigation.NavigationCommand>();
    public DbSet<App.Api.Features.Stickers.StickerPack> StickerPacks => Set<App.Api.Features.Stickers.StickerPack>();
    public DbSet<App.Api.Features.Stickers.StickerAsset> StickerAssets => Set<App.Api.Features.Stickers.StickerAsset>();
    public DbSet<App.Api.Features.Stickers.SavedStickerPack> SavedStickerPacks => Set<App.Api.Features.Stickers.SavedStickerPack>();
    public DbSet<DirectConversation> DirectConversations => Set<DirectConversation>();
    public DbSet<DirectMessage> DirectMessages => Set<DirectMessage>();
    public DbSet<DirectAttachment> DirectAttachments => Set<DirectAttachment>();
    public DbSet<DirectEvent> DirectEvents => Set<DirectEvent>();
    public DbSet<DirectReadState> DirectReadStates => Set<DirectReadState>();
    public DbSet<UserBlock> UserBlocks => Set<UserBlock>();
    public DbSet<CatalogGame> CatalogGames => Set<CatalogGame>();
    public DbSet<ProfileGame> ProfileGames => Set<ProfileGame>();
    public DbSet<GameActivity> GameActivities => Set<GameActivity>();
    public DbSet<DirectCommand> DirectCommands => Set<DirectCommand>();
    public DbSet<UserSession> Sessions => Set<UserSession>();
    public DbSet<Community> Communities => Set<Community>();
    public DbSet<Membership> Memberships => Set<Membership>();
    public DbSet<TextChannel> TextChannels => Set<TextChannel>();
    public DbSet<CommunityRole> CommunityRoles => Set<CommunityRole>();
    public DbSet<Category> Categories => Set<Category>();
    public DbSet<MemberRole> MemberRoles => Set<MemberRole>();
    public DbSet<CategoryRoleRule> CategoryRoleRules => Set<CategoryRoleRule>();
    public DbSet<ChannelRoleRule> ChannelRoleRules => Set<ChannelRoleRule>();
    public DbSet<AccessChange> AccessChanges => Set<AccessChange>();
    public DbSet<VoiceRoleRule> VoiceRoleRules => Set<VoiceRoleRule>();
    public DbSet<AuditEntry> AuditEntries => Set<AuditEntry>();
    public DbSet<CommunityInvite> CommunityInvites => Set<CommunityInvite>();
    public DbSet<Message> Messages => Set<Message>();
    public DbSet<BotInstallation> BotInstallations => Set<BotInstallation>();
    public DbSet<BotApplication> BotApplications => Set<BotApplication>();
    public DbSet<McpGrant> McpGrants => Set<McpGrant>();
    public DbSet<McpAccountGrant> McpAccountGrants => Set<McpAccountGrant>();
    public DbSet<BotChangePlan> BotChangePlans => Set<BotChangePlan>();
    public DbSet<BotCommand> BotCommands => Set<BotCommand>();
    public DbSet<BotInteraction> BotInteractions => Set<BotInteraction>();
    public DbSet<MessageAttachment> MessageAttachments => Set<MessageAttachment>();
    public DbSet<Gathering> Gatherings => Set<Gathering>();
    public DbSet<GatheringInvite> GatheringInvites => Set<GatheringInvite>();
    public DbSet<GatheringComment> GatheringComments => Set<GatheringComment>();
    public DbSet<GatheringRevision> GatheringRevisions => Set<GatheringRevision>();
    public DbSet<GatheringCommand> GatheringCommands => Set<GatheringCommand>();
    public DbSet<GatheringNotice> GatheringNotices => Set<GatheringNotice>();
    public DbSet<GatheringEvent> GatheringEvents => Set<GatheringEvent>();
    public DbSet<GatheringCover> GatheringCovers => Set<GatheringCover>();
    public DbSet<GatheringChecklistItem> GatheringChecklistItems => Set<GatheringChecklistItem>();
    public DbSet<GatheringReminder> GatheringReminders => Set<GatheringReminder>();
    public DbSet<GatheringPoll> GatheringPolls => Set<GatheringPoll>();
    public DbSet<GatheringPollOption> GatheringPollOptions => Set<GatheringPollOption>();
    public DbSet<GatheringPollVote> GatheringPollVotes => Set<GatheringPollVote>();
    public DbSet<MessageReaction> MessageReactions => Set<MessageReaction>();
    public DbSet<ChannelReadState> ChannelReadStates => Set<ChannelReadState>();
    public DbSet<CommunityEmoji> CommunityEmojis => Set<CommunityEmoji>();
    public DbSet<MessageCommand> MessageCommands => Set<MessageCommand>();
    public DbSet<ChannelEvent> ChannelEvents => Set<ChannelEvent>();
    public DbSet<OutboxEntry> OutboxEntries => Set<OutboxEntry>();
    public DbSet<VoiceRoomBinding> VoiceRooms => Set<VoiceRoomBinding>();
    public DbSet<VoiceLease> VoiceLeases => Set<VoiceLease>();
    public DbSet<VoiceGrantRequest> VoiceGrantRequests => Set<VoiceGrantRequest>();
    public DbSet<RetiredVoiceRoom> RetiredVoiceRooms => Set<RetiredVoiceRoom>();
    public DbSet<VoiceWebhookReceipt> VoiceWebhookReceipts => Set<VoiceWebhookReceipt>();

    protected override void OnModelCreating(ModelBuilder builder)
    {
        base.OnModelCreating(builder);
        builder.Entity<App.Api.Features.Voice.CommunitySound>(sound =>
        {
            sound.HasOne<App.Api.Features.Communities.Community>().WithMany().HasForeignKey(x => x.CommunityId);
            sound.HasIndex(x => new { x.CommunityId, x.Name }).IsUnique();
            sound.Property(x => x.Name).HasMaxLength(40);
        });
        builder.Entity<ProfileImage>(image =>
        {
            image.HasKey(x => new { x.UserId, x.Kind });
            image.Property(x => x.Kind).HasMaxLength(6);
            image.HasOne<AppUser>().WithMany().HasForeignKey(x => x.UserId);
        });
        GameModel.Configure(builder);
        App.Api.Features.Stickers.StickerModel.Configure(builder);
        DirectModel.Configure(builder);
        ChatToolsModel.Configure(builder);
        DirectCallModel.Configure(builder);
        App.Api.Features.Navigation.NavigationModel.Configure(builder);
        PreparationModel.Configure(builder);
        AttendanceModel.Configure(builder);
        builder.Entity<MessageAttachment>().ToTable(t => t.HasCheckConstraint("CK_MessageAttachment_Preview", "(\"PreviewId\" IS NULL AND \"PreviewSize\" IS NULL) OR (\"PreviewId\" IS NOT NULL AND \"PreviewSize\" IS NOT NULL AND \"PreviewSize\" BETWEEN 1 AND 98304)"));
        builder.Entity<DirectAttachment>().ToTable(t => t.HasCheckConstraint("CK_DirectAttachment_Preview", "(\"PreviewId\" IS NULL AND \"PreviewSize\" IS NULL) OR (\"PreviewId\" IS NOT NULL AND \"PreviewSize\" IS NOT NULL AND \"PreviewSize\" BETWEEN 1 AND 98304)"));
        builder.Entity<Gathering>(g =>
        {
            g.HasAlternateKey(x => new { x.CommunityId, x.Id });
            g.Property(x => x.Title).HasMaxLength(80); g.Property(x => x.Description).HasMaxLength(2000); g.Property(x => x.Game).HasMaxLength(80);
            g.Property(x => x.LocalStart).HasMaxLength(16); g.Property(x => x.TimeZoneId).HasMaxLength(100); g.Property(x => x.Status).HasMaxLength(16);
            g.HasIndex(x => new { x.CommunityId, x.CreatedAt, x.Id });
            g.HasOne<Community>().WithMany().HasForeignKey(x => x.CommunityId).OnDelete(DeleteBehavior.Restrict);
            g.HasOne<AppUser>().WithMany().HasForeignKey(x => x.OrganizerId).OnDelete(DeleteBehavior.Restrict);
            g.ToTable(t => t.HasCheckConstraint("CK_Gatherings_State", "\"Revision\" > 0 AND \"Version\" > 0 AND \"Status\" IN ('Scheduled','Cancelled','Completed')"));
        });
        builder.Entity<GatheringInvite>(i =>
        {
            i.HasKey(x => new { x.GatheringId, x.UserId }); i.Property(x => x.State).HasMaxLength(20);
            i.HasOne(x => x.Gathering).WithMany(x => x.Invites).HasForeignKey(x => x.GatheringId).OnDelete(DeleteBehavior.Restrict);
            i.HasOne<AppUser>().WithMany().HasForeignKey(x => x.UserId).OnDelete(DeleteBehavior.Restrict);
            i.ToTable(t => t.HasCheckConstraint("CK_GatheringInvites_State", "\"State\" IN ('Pending','Accepted','Declined','NeedsClarification')"));
        });
        builder.Entity<GatheringComment>(c =>
        {
            c.Property(x => x.Text).HasMaxLength(2000); c.HasIndex(x => new { x.GatheringId, x.CreatedAt, x.Id });
            c.HasIndex(x => new { x.GatheringId, x.Sequence }).IsUnique();
            c.HasOne<Gathering>().WithMany().HasForeignKey(x => x.GatheringId).OnDelete(DeleteBehavior.Restrict);
            c.HasOne<AppUser>().WithMany().HasForeignKey(x => x.AuthorId).OnDelete(DeleteBehavior.Restrict);
        });
        builder.Entity<GatheringRevision>().HasKey(x => new { x.GatheringId, x.Revision });
        builder.Entity<GatheringRevision>().HasOne<Gathering>().WithMany().HasForeignKey(x => x.GatheringId).OnDelete(DeleteBehavior.Restrict);
        builder.Entity<GatheringCommand>(c =>
        {
            c.HasKey(x => new { x.CommunityId, x.ActorId, x.ClientRequestId }); c.Property(x => x.Hash).HasMaxLength(64);
            c.HasOne<Gathering>().WithMany().HasForeignKey(x => new { x.CommunityId, x.GatheringId }).HasPrincipalKey(x => new { x.CommunityId, x.Id }).OnDelete(DeleteBehavior.Restrict);
            c.HasOne<AppUser>().WithMany().HasForeignKey(x => x.ActorId).OnDelete(DeleteBehavior.Restrict);
        });
        builder.Entity<GatheringNotice>(n =>
        {
            n.Property(x => x.Kind).HasMaxLength(32); n.HasIndex(x => new { x.UserId, x.CreatedAt });
            n.HasOne<Gathering>().WithMany().HasForeignKey(x => x.GatheringId).OnDelete(DeleteBehavior.Restrict);
            n.HasOne<AppUser>().WithMany().HasForeignKey(x => x.UserId).OnDelete(DeleteBehavior.Restrict);
        });
        builder.Entity<GatheringEvent>().HasIndex(x => x.PublishedAt).HasFilter("\"PublishedAt\" IS NULL");
        builder.Entity<GatheringEvent>().HasOne<Gathering>().WithMany().HasForeignKey(x => new { x.CommunityId, x.GatheringId }).HasPrincipalKey(x => new { x.CommunityId, x.Id }).OnDelete(DeleteBehavior.Restrict);
        builder.Entity<GatheringCover>().HasOne<Gathering>().WithMany().HasForeignKey(x => x.GatheringId).OnDelete(DeleteBehavior.Restrict);
        builder.Entity<GatheringCover>().Property(x => x.ContentType).HasMaxLength(20);
        builder.Entity<Message>().HasGeneratedTsVectorColumn(m => m.SearchVector, "simple", m => m.Content).HasIndex(m => m.SearchVector).HasMethod("GIN");
        builder.Entity<MessageReaction>(reaction =>
        {
            reaction.HasKey(r => new { r.MessageId, r.UserId, r.Emoji });
            reaction.Property(r => r.Emoji).HasMaxLength(80);
            reaction.HasOne(r => r.Message).WithMany(m => m.Reactions).HasForeignKey(r => r.MessageId).OnDelete(DeleteBehavior.Cascade);
            reaction.HasOne<AppUser>().WithMany().HasForeignKey(r => r.UserId).OnDelete(DeleteBehavior.Restrict);
        });
        builder.Entity<ChannelReadState>(state =>
        {
            state.HasKey(s => new { s.ChannelId, s.UserId });
            state.HasOne<TextChannel>().WithMany().HasForeignKey(s => s.ChannelId).OnDelete(DeleteBehavior.Cascade);
            state.HasOne<AppUser>().WithMany().HasForeignKey(s => s.UserId).OnDelete(DeleteBehavior.Restrict);
            state.ToTable(t => t.HasCheckConstraint("CK_ChannelReadStates_Sequence", "\"Sequence\" >= 0"));
        });
        builder.Entity<CommunityEmoji>(emoji =>
        {
            emoji.Property(e => e.Name).HasMaxLength(32); emoji.Property(e => e.Hash).HasMaxLength(64);
            emoji.HasIndex(e => new { e.CommunityId, e.Name }).IsUnique().HasFilter("NOT \"Deleted\"");
            emoji.HasIndex(e => new { e.CommunityId, e.ClientRequestId }).IsUnique();
            emoji.HasOne<Community>().WithMany().HasForeignKey(e => e.CommunityId).OnDelete(DeleteBehavior.Restrict);
        });
        builder.Entity<AppUser>().Property(u => u.About).HasMaxLength(1000);
        builder.Entity<AppUser>().Property(u => u.Interests).HasMaxLength(500);
        builder.Entity<AppUser>().Property(u => u.Games).HasMaxLength(500);
        builder.Entity<AppUser>().Property(u => u.LookingFor).HasMaxLength(500);
        builder.Entity<MessageAttachment>(attachment =>
        {
            attachment.HasOne(a => a.Message).WithOne(m => m.Attachment).HasForeignKey<MessageAttachment>(a => a.MessageId).OnDelete(DeleteBehavior.Restrict);
            attachment.Property(a => a.Name).HasMaxLength(120);
            attachment.Property(a => a.Hash).HasMaxLength(64);
            attachment.Property(a => a.Kind).HasMaxLength(8);
            attachment.Property(a => a.ContentType).HasMaxLength(32);
            attachment.ToTable(t => t.HasCheckConstraint("CK_MessageAttachments_Media", "(\"Kind\" = 'File' AND \"ContentType\" IS NULL AND \"DurationMs\" IS NULL) OR (\"Kind\" = 'Voice' AND \"ContentType\" IS NOT NULL AND \"ContentType\" = 'audio/webm;codecs=opus' AND \"DurationMs\" IS NOT NULL AND \"DurationMs\" BETWEEN 1 AND 60000 AND \"Size\" <= 2097152) OR (\"Kind\" = 'Sticker' AND \"ContentType\" IS NOT NULL AND \"ContentType\" IN ('image/png', 'image/gif') AND \"DurationMs\" IS NULL AND \"SourceStickerId\" IS NOT NULL AND \"StickerPackName\" IS NOT NULL AND ((\"ContentType\" = 'image/png' AND \"Size\" <= 1048576) OR (\"ContentType\" = 'image/gif' AND \"Size\" <= 3145728)))"));
            attachment.Property(x => x.StickerPackName).HasMaxLength(32);
            attachment.HasOne<App.Api.Features.Stickers.StickerAsset>().WithMany().HasForeignKey(x => x.SourceStickerId).OnDelete(DeleteBehavior.Restrict);
            attachment.ToTable(t => t.HasCheckConstraint("CK_MessageAttachments_Size", "\"Size\" BETWEEN 1 AND 5242880"));
        });
        builder.Entity<CommunityRole>(role =>
        {
            role.HasAlternateKey(r => new { r.CommunityId, r.Id });
            role.Property(r => r.Name).HasMaxLength(80);
            role.HasOne<Community>().WithMany().HasForeignKey(r => r.CommunityId).OnDelete(DeleteBehavior.Restrict);
            role.ToTable(t => t.HasCheckConstraint("CK_CommunityRoles_Grants", "\"Grants\" BETWEEN 0 AND 65535 AND (\"Grants\" & 280) = 0 AND \"Rank\" BETWEEN 0 AND 1000"));
        });
        builder.Entity<Category>(category =>
        {
            category.HasAlternateKey(c => new { c.CommunityId, c.Id });
            category.Property(c => c.Name).HasMaxLength(80);
            category.HasOne<Community>().WithMany().HasForeignKey(c => c.CommunityId).OnDelete(DeleteBehavior.Restrict);
        });
        builder.Entity<TextChannel>().HasAlternateKey(c => new { c.CommunityId, c.Id });
        builder.Entity<TextChannel>().HasOne<Category>().WithMany().HasForeignKey(c => new { c.CommunityId, c.CategoryId })
            .HasPrincipalKey(c => new { c.CommunityId, c.Id }).OnDelete(DeleteBehavior.Restrict);
        builder.Entity<MemberRole>(member =>
        {
            member.HasKey(m => new { m.CommunityId, m.UserId, m.RoleId });
            member.HasOne<Membership>().WithMany().HasForeignKey(m => new { m.CommunityId, m.UserId }).OnDelete(DeleteBehavior.Cascade);
            member.HasOne<CommunityRole>().WithMany().HasForeignKey(m => new { m.CommunityId, m.RoleId }).HasPrincipalKey(r => new { r.CommunityId, r.Id }).OnDelete(DeleteBehavior.Restrict);
        });
        builder.Entity<CategoryRoleRule>(rule =>
        {
            rule.HasKey(r => new { r.CommunityId, r.CategoryId, r.RoleId });
            rule.HasOne<Category>().WithMany().HasForeignKey(r => new { r.CommunityId, r.CategoryId }).HasPrincipalKey(c => new { c.CommunityId, c.Id }).OnDelete(DeleteBehavior.Restrict);
            rule.HasOne<CommunityRole>().WithMany().HasForeignKey(r => new { r.CommunityId, r.RoleId }).HasPrincipalKey(r => new { r.CommunityId, r.Id }).OnDelete(DeleteBehavior.Restrict);
            rule.ToTable(t => t.HasCheckConstraint("CK_CategoryRoleRules_Bits", "\"Allow\" BETWEEN 0 AND 65535 AND \"Deny\" BETWEEN 0 AND 65535 AND ((\"Allow\" | \"Deny\") & 280) = 0"));
        });
        builder.Entity<ChannelRoleRule>(rule =>
        {
            rule.HasKey(r => new { r.CommunityId, r.ChannelId, r.RoleId });
            rule.HasOne<TextChannel>().WithMany().HasForeignKey(r => new { r.CommunityId, r.ChannelId }).HasPrincipalKey(c => new { c.CommunityId, c.Id }).OnDelete(DeleteBehavior.Restrict);
            rule.HasOne<CommunityRole>().WithMany().HasForeignKey(r => new { r.CommunityId, r.RoleId }).HasPrincipalKey(r => new { r.CommunityId, r.Id }).OnDelete(DeleteBehavior.Restrict);
            rule.ToTable(t => t.HasCheckConstraint("CK_ChannelRoleRules_Bits", "\"Allow\" BETWEEN 0 AND 65535 AND \"Deny\" BETWEEN 0 AND 65535 AND ((\"Allow\" | \"Deny\") & 280) = 0"));
        });
        builder.Entity<Community>().HasOne<Category>().WithMany().HasForeignKey(c => new { c.Id, c.VoiceCategoryId }).HasPrincipalKey(c => new { c.CommunityId, c.Id }).OnDelete(DeleteBehavior.Restrict);
        builder.Entity<VoiceRoleRule>(rule =>
        {
            rule.HasKey(r => new { r.CommunityId, r.ChannelId, r.RoleId });
            rule.HasOne<VoiceRoomBinding>().WithMany().HasForeignKey(r => new { r.CommunityId, r.ChannelId }).HasPrincipalKey(r => new { r.CommunityId, r.ChannelId }).OnDelete(DeleteBehavior.Restrict);
            rule.HasOne<CommunityRole>().WithMany().HasForeignKey(r => new { r.CommunityId, r.RoleId }).HasPrincipalKey(r => new { r.CommunityId, r.Id }).OnDelete(DeleteBehavior.Restrict);
            rule.ToTable(t => t.HasCheckConstraint("CK_VoiceRoleRules_Bits", "\"Allow\" BETWEEN 0 AND 65535 AND \"Deny\" BETWEEN 0 AND 65535 AND ((\"Allow\" | \"Deny\") & 280) = 0"));
        });
        builder.Entity<AuditEntry>(audit =>
        {
            audit.Property(a => a.Action).HasMaxLength(80);
            audit.HasIndex(a => new { a.CommunityId, a.CreatedAt, a.Id });
            audit.HasOne<Community>().WithMany().HasForeignKey(a => a.CommunityId).OnDelete(DeleteBehavior.Restrict);
            audit.HasOne<AppUser>().WithMany().HasForeignKey(a => a.ActorId).OnDelete(DeleteBehavior.Restrict);
        });
        builder.Entity<AccessChange>(change =>
        {
            change.HasKey(c => new { c.CommunityId, c.ClientRequestId });
            change.Property(c => c.Hash).HasMaxLength(64);
            change.HasOne<Community>().WithMany().HasForeignKey(c => c.CommunityId).OnDelete(DeleteBehavior.Restrict);
            change.HasOne<AppUser>().WithMany().HasForeignKey(c => c.ActorId).OnDelete(DeleteBehavior.Restrict);
        });
        builder.Entity<VoiceWebhookReceipt>(receipt =>
        {
            receipt.Property(item => item.Id).HasMaxLength(128);
            receipt.Property(item => item.BodyHash).HasMaxLength(64);
        });
        builder.Entity<VoiceRoomBinding>(room =>
        {
            room.HasKey(item => item.ChannelId);
            room.HasAlternateKey(item => new { item.CommunityId, item.ChannelId });
            room.Property(item => item.Name).HasMaxLength(80);
            room.HasIndex(item => new { item.CommunityId, item.Name }).IsUnique().HasFilter("\"TemporaryEndsAt\" IS NULL");
            room.HasIndex(item => item.Id).IsUnique();
            room.HasIndex(item => item.NextCheckAt);
            room.Property(item => item.Status).HasMaxLength(10);
            room.HasOne<Community>().WithMany().HasForeignKey(item => item.CommunityId).OnDelete(DeleteBehavior.Restrict);
            room.HasOne<Category>().WithMany().HasForeignKey(item => new { item.CommunityId, item.CategoryId }).HasPrincipalKey(item => new { item.CommunityId, item.Id }).OnDelete(DeleteBehavior.Restrict);
            room.ToTable(table => table.HasCheckConstraint("CK_VoiceRooms_State", "\"Generation\" > 0 AND \"Status\" IN ('Ready', 'Pending')"));
        });
        builder.Entity<VoicePass>(pass =>
        {
            pass.HasOne<VoiceRoomBinding>().WithMany().HasForeignKey(p => p.ChannelId).OnDelete(DeleteBehavior.Cascade);
            pass.HasIndex(p => new { p.ChannelId, p.UserId });
            pass.HasIndex(p => p.Digest).IsUnique();
        });
        builder.Entity<VoiceLease>(lease =>
        {
            lease.HasOne<VoiceRoomBinding>().WithMany().HasForeignKey(item => new { item.CommunityId, item.ChannelId }).HasPrincipalKey(item => new { item.CommunityId, item.ChannelId }).OnDelete(DeleteBehavior.Restrict);
            lease.HasIndex(item => item.UserId).IsUnique().HasFilter("\"Active\"");
            lease.HasIndex(item => new { item.CommunityId, item.Active });
            lease.HasOne<AppUser>().WithMany().HasForeignKey(item => item.UserId).OnDelete(DeleteBehavior.Restrict);
            lease.HasOne<Community>().WithMany().HasForeignKey(item => item.CommunityId).OnDelete(DeleteBehavior.Restrict);
            lease.HasOne<UserSession>().WithMany().HasForeignKey(item => item.AuthSessionId).OnDelete(DeleteBehavior.Restrict);
            lease.Property(item => item.SecurityStamp).HasMaxLength(256);
        });
        builder.Entity<VoiceGrantRequest>(request =>
        {
            request.HasKey(item => new { item.UserId, item.ClientRequestId });
            request.HasOne(item => item.Lease).WithMany().HasForeignKey(item => item.LeaseId).OnDelete(DeleteBehavior.Restrict);
        });
        builder.Entity<RetiredVoiceRoom>(room =>
        {
            room.HasKey(item => new { item.RoomId, item.Generation });
            room.HasOne<Community>().WithMany().HasForeignKey(item => item.CommunityId).OnDelete(DeleteBehavior.Restrict);
        });
        builder.Entity<BotInstallation>(bot =>
        {
            bot.HasOne<Community>().WithMany().HasForeignKey(item => item.CommunityId).OnDelete(DeleteBehavior.Restrict);
            bot.HasOne<BotApplication>().WithMany().HasForeignKey(item => item.ApplicationId).OnDelete(DeleteBehavior.Restrict);
            bot.HasIndex(item => new { item.ApplicationId, item.CommunityId }).IsUnique().HasFilter("\"ApplicationId\" IS NOT NULL AND \"DisabledAt\" IS NULL");
            bot.HasIndex(item => new { item.CommunityId, item.RequestId }).IsUnique();
            bot.Property(item => item.Name).HasMaxLength(40);
            bot.Property(item => item.TokenHash).HasMaxLength(64);
        });
        builder.Entity<BotApplication>(app =>
        {
            app.HasOne<AppUser>().WithMany().HasForeignKey(item => item.OwnerId).OnDelete(DeleteBehavior.Restrict);
            app.HasIndex(item => new { item.OwnerId, item.RequestId }).IsUnique();
            app.Property(item => item.Name).HasMaxLength(40);
            app.Property(item => item.Description).HasMaxLength(180);
            app.Property(item => item.TokenHash).HasMaxLength(64);
            app.Property(item => item.CommandDefinitions).HasColumnType("jsonb");
        });
        builder.Entity<McpGrant>(grant =>
        {
            grant.HasOne<BotInstallation>().WithMany().HasForeignKey(item => item.BotId).OnDelete(DeleteBehavior.Restrict);
            grant.HasIndex(item => new { item.CommunityId, item.ExpiresAt });
            grant.Property(item => item.ClientId).HasMaxLength(100);
            grant.Property(item => item.SecurityStamp).HasMaxLength(256);
        });
        builder.Entity<McpAccountGrant>(grant =>
        {
            grant.HasOne<AppUser>().WithMany().HasForeignKey(item => item.UserId).OnDelete(DeleteBehavior.Cascade);
            grant.HasIndex(item => new { item.UserId, item.ExpiresAt });
            grant.Property(item => item.ClientId).HasMaxLength(100);
            grant.Property(item => item.SecurityStamp).HasMaxLength(256);
        });
        builder.Entity<BotCommand>(command =>
        {
            command.HasKey(item => new { item.BotId, item.Name });
            command.HasOne<BotInstallation>().WithMany().HasForeignKey(item => item.BotId).OnDelete(DeleteBehavior.Restrict);
            command.Property(item => item.Name).HasMaxLength(32);
            command.Property(item => item.Definition).HasColumnType("jsonb");
        });
        builder.Entity<BotInteraction>(interaction =>
        {
            interaction.HasOne<BotInstallation>().WithMany().HasForeignKey(item => item.BotId).OnDelete(DeleteBehavior.Restrict);
            interaction.HasIndex(item => new { item.BotId, item.Sequence }).IsUnique();
            interaction.HasIndex(item => new { item.BotId, item.CallerId, item.RequestId }).IsUnique();
            interaction.HasIndex(item => item.CreatedAt);
            interaction.Property(item => item.CommandName).HasMaxLength(32);
            interaction.Property(item => item.Arguments).HasColumnType("jsonb");
            interaction.Property(item => item.Response).HasMaxLength(4000);
            interaction.Property(item => item.Sequence).UseIdentityAlwaysColumn();
        });
        builder.Entity<BotChangePlan>(plan =>
        {
            plan.HasOne<BotInstallation>().WithMany().HasForeignKey(item => item.BotId).OnDelete(DeleteBehavior.Restrict);
            plan.HasIndex(item => new { item.BotId, item.RequestId }).IsUnique();
            plan.HasIndex(item => new { item.CommunityId, item.ExpiresAt });
            plan.HasIndex(item => new { item.BotId, item.ApplyRequestId }).IsUnique();
            plan.Property(item => item.RequestHash).HasMaxLength(64);
            plan.Property(item => item.Changes).HasColumnType("jsonb");
        });
        builder.Entity<Message>(message =>
        {
            message.Property(item => item.Content).HasMaxLength(4000).IsRequired();
            message.HasOne(item => item.Channel).WithMany().HasForeignKey(item => item.ChannelId).OnDelete(DeleteBehavior.Restrict);
            message.HasOne(item => item.Author).WithMany().HasForeignKey(item => item.AuthorId).OnDelete(DeleteBehavior.Restrict);
            message.HasIndex(item => new { item.AuthorId, item.ChannelId, item.ClientMessageId }).IsUnique();
            message.HasOne<BotInstallation>().WithMany().HasForeignKey(item => item.BotInstallationId).OnDelete(DeleteBehavior.Restrict);
            message.HasIndex(item => new { item.BotInstallationId, item.ChannelId, item.ClientMessageId }).IsUnique();
            message.Property(item => item.BotAuthorName).HasMaxLength(40);
            message.ToTable(table => table.HasCheckConstraint("CK_Messages_OneAuthor",
                "(\"AuthorId\" IS NOT NULL AND \"BotInstallationId\" IS NULL AND \"BotAuthorName\" IS NULL) OR (\"AuthorId\" IS NULL AND \"BotInstallationId\" IS NOT NULL AND \"BotAuthorName\" IS NOT NULL)"));
            message.HasIndex(item => new { item.ChannelId, item.Sequence }).IsUnique();
            message.HasAlternateKey(item => new { item.Id, item.ChannelId });
            message.Property(item => item.OriginalContentHash).HasMaxLength(64);
            message.ToTable(table => table.HasCheckConstraint("CK_Messages_Sequence", "\"Sequence\" > 0"));
        });
        builder.Entity<ChannelEvent>(change =>
        {
            change.HasOne(item => item.Message).WithMany().HasForeignKey(item => new { item.MessageId, item.ChannelId })
                .HasPrincipalKey(item => new { item.Id, item.ChannelId }).OnDelete(DeleteBehavior.Restrict);
            change.Property(item => item.Kind).HasMaxLength(32);
            change.HasIndex(item => new { item.ChannelId, item.Sequence }).IsUnique();
        });
        builder.Entity<MessageCommand>(command =>
        {
            command.HasKey(c => new { c.ChannelId, c.ActorId, c.ClientRequestId });
            command.Property(c => c.Hash).HasMaxLength(64);
            command.HasOne<Message>().WithMany().HasForeignKey(c => new { c.MessageId, c.ChannelId }).HasPrincipalKey(m => new { m.Id, m.ChannelId }).OnDelete(DeleteBehavior.Restrict);
            command.HasOne<AppUser>().WithMany().HasForeignKey(c => c.ActorId).OnDelete(DeleteBehavior.Restrict);
        });
        builder.Entity<OutboxEntry>(entry =>
        {
            entry.HasOne(item => item.Event).WithMany().HasForeignKey(item => item.EventId).OnDelete(DeleteBehavior.Restrict);
            entry.HasIndex(item => item.EventId).IsUnique();
            entry.HasIndex(item => item.PublishedAt).HasFilter("\"PublishedAt\" IS NULL");
        });
        builder.Entity<Community>(community =>
        {
            community.Property(item => item.Name).HasMaxLength(80).IsRequired();
            community.HasOne<AppUser>().WithMany().HasForeignKey(item => item.OwnerId).OnDelete(DeleteBehavior.Restrict);
            community.HasIndex(item => new { item.OwnerId, item.ClientRequestId }).IsUnique();
        });
        builder.Entity<Membership>(member =>
        {
            member.HasKey(item => new { item.CommunityId, item.UserId });
            member.Property(item => item.Status).HasMaxLength(10).IsRequired();
            member.HasOne(item => item.Community).WithMany(item => item.Members).HasForeignKey(item => item.CommunityId).OnDelete(DeleteBehavior.Cascade);
            member.HasOne(item => item.User).WithMany().HasForeignKey(item => item.UserId).OnDelete(DeleteBehavior.Restrict);
            member.ToTable(table => table.HasCheckConstraint("CK_Memberships_Status", "\"Status\" IN ('Active', 'Banned', 'Left')"));
        });
        builder.Entity<TextChannel>(channel =>
        {
            channel.Property(c => c.DiscussionCreatorId).HasColumnName("ThreadCreatorId");
            channel.Property(c => c.DiscussionCreatedAt).HasColumnName("ThreadCreatedAt");
            channel.Property(c => c.DiscussionArchived).HasColumnName("ThreadArchived");
            channel.Property(c => c.DiscussionVersion).HasColumnName("ThreadVersion").HasDefaultValue(1L);
            channel.Property(c => c.DiscussionSequence).HasColumnName("ThreadSequence");
            channel.Property(c => c.LastDiscussionNumber).HasColumnName("LastThreadNumber");
            channel.Property(c => c.Kind).HasMaxLength(20).HasDefaultValue("Text");
            channel.Property(item => item.Name).HasMaxLength(80).IsRequired();
            channel.HasOne(item => item.Community).WithMany(item => item.Channels).HasForeignKey(item => item.CommunityId).OnDelete(DeleteBehavior.Cascade);
            channel.HasIndex(item => new { item.CommunityId, item.Name }).IsUnique().HasFilter("\"ParentChannelId\" IS NULL");
            channel.HasIndex(c => new { c.ParentChannelId, c.RootMessageId }).IsUnique().HasFilter("\"ParentChannelId\" IS NOT NULL");
            channel.HasIndex(c => new { c.ParentChannelId, c.DiscussionSequence }).HasDatabaseName("IX_TextChannels_ParentChannelId_ThreadSequence").IsUnique().HasFilter("\"ParentChannelId\" IS NOT NULL");
            channel.HasOne<TextChannel>().WithMany().HasForeignKey(c => new { c.CommunityId, c.ParentChannelId }).HasPrincipalKey(c => new { c.CommunityId, c.Id }).OnDelete(DeleteBehavior.Restrict);
            channel.HasOne<Message>().WithMany().HasForeignKey(c => new { c.RootMessageId, c.ParentChannelId }).HasPrincipalKey(m => new { m.Id, m.ChannelId }).OnDelete(DeleteBehavior.Restrict);
            channel.HasOne<AppUser>().WithMany().HasForeignKey(c => c.DiscussionCreatorId).HasConstraintName("FK_TextChannels_AspNetUsers_ThreadCreatorId").OnDelete(DeleteBehavior.Restrict);
            channel.ToTable(t => t.HasCheckConstraint("CK_TextChannels_Discussion", "\"LastThreadNumber\" BETWEEN 0 AND 1000 AND \"ThreadVersion\" > 0 AND ((\"Kind\" IN ('Text', 'Forum') AND \"ParentChannelId\" IS NULL AND \"RootMessageId\" IS NULL AND \"ThreadCreatorId\" IS NULL AND \"ThreadCreatedAt\" IS NULL AND \"ThreadSequence\" = 0 AND NOT \"ThreadArchived\") OR (\"ParentChannelId\" IS NOT NULL AND \"ParentChannelId\" <> \"Id\" AND ((\"Kind\" = 'MessageThread' AND \"RootMessageId\" IS NOT NULL) OR (\"Kind\" = 'ForumTopic' AND \"RootMessageId\" IS NULL)) AND \"ThreadCreatorId\" IS NOT NULL AND \"ThreadCreatedAt\" IS NOT NULL AND \"ThreadSequence\" BETWEEN 1 AND 1000 AND \"LastThreadNumber\" = 0 AND \"CategoryId\" IS NULL))"));
        });
        builder.Entity<App.Api.Features.Forums.ForumTopicCommand>(command =>
        {
            command.HasKey(c => new { c.ForumId, c.ActorId, c.ClientRequestId });
            command.Property(c => c.Hash).HasMaxLength(64);
            command.HasOne<TextChannel>().WithMany().HasForeignKey(c => c.ForumId).OnDelete(DeleteBehavior.Restrict);
            command.HasOne<TextChannel>().WithMany().HasForeignKey(c => c.TopicId).OnDelete(DeleteBehavior.Restrict);
            command.HasOne<AppUser>().WithMany().HasForeignKey(c => c.ActorId).OnDelete(DeleteBehavior.Restrict);
        });
        builder.Entity<App.Api.Features.Threads.ThreadCommand>(command =>
        {
            command.HasKey(c => new { c.ParentChannelId, c.ActorId, c.ClientRequestId });
            command.Property(c => c.Hash).HasMaxLength(64);
            command.HasOne<TextChannel>().WithMany().HasForeignKey(c => c.ParentChannelId).OnDelete(DeleteBehavior.Restrict);
            command.HasOne<TextChannel>().WithMany().HasForeignKey(c => c.ThreadId).OnDelete(DeleteBehavior.Restrict);
            command.HasOne<AppUser>().WithMany().HasForeignKey(c => c.ActorId).OnDelete(DeleteBehavior.Restrict);
        });
        builder.Entity<CommunityInvite>(invite =>
        {
            invite.Property(item => item.CodeHash).HasMaxLength(64).IsRequired();
            invite.Property(item => item.ProtectedCode).IsRequired();
            invite.HasOne(item => item.Community).WithMany().HasForeignKey(item => item.CommunityId).OnDelete(DeleteBehavior.Cascade);
            invite.HasIndex(item => item.CodeHash).IsUnique();
            invite.HasIndex(item => new { item.CommunityId, item.ClientRequestId }).IsUnique();
            invite.ToTable(table => table.HasCheckConstraint("CK_CommunityInvites_Limits", "\"Uses\" >= 0 AND (\"MaxUses\" IS NULL OR (\"Uses\" <= \"MaxUses\" AND \"MaxUses\" BETWEEN 1 AND 100)) AND \"LifetimeHours\" BETWEEN 1 AND 168"));
        });
        builder.Entity<AppUser>(user =>
        {
            user.Property(item => item.DisplayName).HasMaxLength(40).IsRequired();
            user.Property(item => item.Email).IsRequired();
            user.Property(item => item.NormalizedEmail).IsRequired();
            user.HasIndex(item => item.NormalizedEmail).IsUnique();
        });
        builder.Entity<UserSession>(session =>
        {
            session.HasKey(item => item.Id);
            session.HasOne(item => item.User).WithMany().HasForeignKey(item => item.UserId).OnDelete(DeleteBehavior.Cascade);
            session.HasIndex(item => new { item.UserId, item.ExpiresAt });
        });
    }
}
