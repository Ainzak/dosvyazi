using System.ComponentModel.DataAnnotations;
using System.Security.Cryptography;
using System.Text.Json;
using App.Api.Features.Communities;
using App.Api.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Integrations;

public sealed record AppCapabilities(bool ReadStructure, bool SendMessages, bool CommandsEnabled);
public sealed record BotApplicationDto(Guid Id, string Name, string Description, AppCapabilities Capabilities);
public sealed record ApplicationCredential(BotApplicationDto Application, string? Token, DateTimeOffset ExpiresAt);
public sealed record CreateBotApplication(Guid RequestId, [Required, StringLength(40, MinimumLength = 2)] string Name,
    [Required, StringLength(180)] string Description, [Required] AppCapabilities Capabilities);
public sealed record InstallBotApplication(Guid CommunityId, Guid RoleId, Guid[] ChannelIds, [Required] AppCapabilities Capabilities);
public sealed record RuntimeInstallation(Guid Id, Guid CommunityId);
public sealed record RuntimeCredential(string Token, DateTimeOffset ExpiresAt);

public sealed partial class BotApplicationService(AppDbContext db, BotService bots, BotRuntimeTokens tokens, IntegrationAvailability availability)
{
    private static CommunityFailure Missing() => new(404, "Bot application or installation is unavailable.");
    private static BotApplicationDto Dto(BotApplication app) =>
        new(app.Id, app.Name, app.Description, new(app.ReadStructure, app.SendMessages, app.CommandsEnabled));
    private void RequireEnabled()
    {
        if (!availability.Enabled) throw Missing();
    }
    private static ApplicationCredential Issue(BotApplication app)
    {
        var token = $"app.{app.Id:D}.{Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32))}";
        app.TokenHash = BotAuthentication.Hash(token);
        app.ExpiresAt = DateTimeOffset.UtcNow.AddDays(90);
        return new(Dto(app), token, app.ExpiresAt);
    }

    public async Task<BotApplicationDto[]> ListAsync(Guid owner, CancellationToken ct)
    {
        RequireEnabled();
        return (await db.BotApplications.AsNoTracking().Where(a => a.OwnerId == owner).OrderBy(a => a.Name).ToArrayAsync(ct)).Select(Dto).ToArray();
    }

    public async Task<BotApplicationDto> PreviewAsync(Guid id, CancellationToken ct)
    {
        RequireEnabled();
        return Dto(await db.BotApplications.AsNoTracking().SingleOrDefaultAsync(a => a.Id == id, ct) ?? throw Missing());
    }

    public async Task<CommunitySummary[]> InstallableCommunitiesAsync(Guid user, CancellationToken ct)
    {
        RequireEnabled();
        var roles = db.CommunityRoles.Where(role => role.Id == role.CommunityId ||
            db.MemberRoles.Any(m => m.CommunityId == role.CommunityId && m.UserId == user && m.RoleId == role.Id));
        var candidates = await (
            from community in db.Communities.AsNoTracking()
            where community.Members.Any(m => m.UserId == user && m.Status == "Active")
            where community.OwnerId == user ||
                (roles.Any(r => r.CommunityId == community.Id && (r.Grants & ChannelAccess.ManageRoles) != 0) &&
                 roles.Any(r => r.CommunityId == community.Id && (r.Grants & ChannelAccess.ManageChannels) != 0))
            orderby community.CreatedAt, community.Id
            select new { community.Id, community.Name, IsOwner = community.OwnerId == user }).ToArrayAsync(ct);
        return candidates.Where(c => availability.Allows(c.Id))
            .Select(c => new CommunitySummary(c.Id.ToString(), c.Name, c.IsOwner ? "Owner" : "Member")).ToArray();
    }

    public async Task<ApplicationCredential> CreateAsync(Guid user, CreateBotApplication request, CancellationToken ct)
    {
        RequireEnabled();
        var name = request.Name.Trim();
        var description = request.Description.Trim();
        if (request.RequestId == Guid.Empty || name.Length < 2 || name.Any(char.IsControl) || description.Length == 0 || description.Any(char.IsControl))
            throw new CommunityFailure(422, "Choose an application name and description.");
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Users.FromSqlInterpolated($"SELECT * FROM \"AspNetUsers\" WHERE \"Id\" = {user} FOR UPDATE").SingleAsync(ct);
        var existing = await db.BotApplications.SingleOrDefaultAsync(a => a.OwnerId == user && a.RequestId == request.RequestId, ct);
        if (existing is not null)
        {
            if (existing.Name != name || existing.Description != description || Dto(existing).Capabilities != request.Capabilities)
                throw new CommunityFailure(409, "The request ID was used to create a different application.");
            return new(Dto(existing), null, existing.ExpiresAt);
        }
        if (await db.BotApplications.CountAsync(a => a.OwnerId == user, ct) >= 10)
            throw new CommunityFailure(409, "This account has reached its application limit.");
        var app = new BotApplication
        {
            Id = Guid.NewGuid(), OwnerId = user, RequestId = request.RequestId, Name = name, Description = description,
            ReadStructure = request.Capabilities.ReadStructure, SendMessages = request.Capabilities.SendMessages, CommandsEnabled = request.Capabilities.CommandsEnabled,
        };
        var credential = Issue(app);
        db.BotApplications.Add(app);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return credential;
    }

    public async Task<ApplicationCredential> RotateAsync(Guid id, Guid owner, CancellationToken ct)
    {
        RequireEnabled();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var app = await LockApplicationAsync(id, ct);
        if (app.OwnerId != owner) throw Missing();
        app.TokenVersion = checked(app.TokenVersion + 1);
        var credential = Issue(app);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return credential;
    }

    public async Task<RuntimeInstallation> InstallAsync(Guid application, Guid owner, InstallBotApplication request, CancellationToken ct)
    {
        RequireEnabled();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var app = await LockApplicationAsync(application, ct);
        var (community, permissions, rank) = await bots.RequireManagerAsync(request.CommunityId, owner, ct);
        var prior = await db.BotInstallations.SingleOrDefaultAsync(b => b.ApplicationId == application && b.CommunityId == community.Id && b.DisabledAt == null, ct);
        if (prior is not null)
        {
            await bots.RequireDelegationAsync(owner, permissions, rank, prior, ct);
            return new(prior.Id, community.Id);
        }
        if (await db.BotInstallations.CountAsync(b => b.CommunityId == community.Id, ct) >= 100)
            throw new CommunityFailure(409, "This community has reached its integration limit.");
        var caps = request.Capabilities;
        if (caps.ReadStructure && !app.ReadStructure || caps.SendMessages && !app.SendMessages || caps.CommandsEnabled && !app.CommandsEnabled)
            throw new CommunityFailure(422, "Choose permissions requested by the application.");
        var bot = new BotInstallation
        {
            Id = Guid.NewGuid(), CommunityId = community.Id, ApplicationId = app.Id, RequestId = Guid.NewGuid(),
            Name = app.Name, ExpiresAt = DateTimeOffset.MaxValue,
        };
        var settings = new BotSettings(request.RoleId, request.ChannelIds, caps.ReadStructure, caps.SendMessages, CommandsEnabled: caps.CommandsEnabled);
        await bots.RequireDelegationAsync(community.Id, owner, permissions, rank, settings, ct);
        await bots.SetSettingsAsync(bot, settings, ct);
        db.BotInstallations.Add(bot);
        if (app.CommandDefinitions is { } definitions)
            await BotCommandService.SyncDefinitionsAsync(db, bot.Id, JsonSerializer.Deserialize<BotCommandDefinition[]>(definitions)!, ct);
        CommunityAudit.Add(db, community.Id, owner, "bot.installed", bot.Id);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return new(bot.Id, community.Id);
    }

    public async Task<RuntimeInstallation[]> InstallationsAsync(Guid application, int appVersion, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await RequireCredentialAsync(application, appVersion, ct);
        var list = await db.BotInstallations.AsNoTracking().Where(b => b.ApplicationId == application && b.DisabledAt == null)
            .OrderBy(b => b.Id).Select(b => new RuntimeInstallation(b.Id, b.CommunityId)).ToArrayAsync(ct);
        await tx.CommitAsync(ct);
        return list.Where(item => availability.Allows(item.CommunityId)).ToArray();
    }

    public async Task<RuntimeCredential> ExchangeAsync(Guid application, int appVersion, Guid installation, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await RequireCredentialAsync(application, appVersion, ct);
        var bot = await db.BotInstallations.AsNoTracking().SingleOrDefaultAsync(b => b.ApplicationId == application && b.Id == installation && b.DisabledAt == null, ct);
        if (bot is null || !availability.Allows(bot.CommunityId)) throw Missing();
        var expiry = DateTimeOffset.UtcNow.AddMinutes(15);
        var credential = tokens.Issue(new(bot.Id, bot.TokenVersion, appVersion, expiry));
        await tx.CommitAsync(ct);
        return new(credential, expiry);
    }

    public async Task<BotCommandDefinition[]> RegisterCommandsAsync(Guid application, int version, BotCommandRegistration request, CancellationToken ct)
    {
        BotCommandService.ValidateRegistration(request);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var app = await RequireCredentialAsync(application, version, ct);
        await SyncCommandsAsync(app, request, ct);
        await tx.CommitAsync(ct);
        return request.Commands;
    }

    private async Task SyncCommandsAsync(BotApplication app, BotCommandRegistration request, CancellationToken ct)
    {
        var application = app.Id;
        if (!app.CommandsEnabled) throw new CommunityFailure(403, "The application cannot register commands.");
        var definition = JsonSerializer.Serialize(request.Commands);
        if (app.CommandDefinitions is { } current && JsonElement.DeepEquals(
            JsonSerializer.Deserialize<JsonElement>(current), JsonSerializer.Deserialize<JsonElement>(definition))) return;

        // Match installation's application-before-community lock order. Preserve each installation's command rules by name.
        var communities = db.BotInstallations.Where(b => b.ApplicationId == application && b.DisabledAt == null)
            .Select(b => b.CommunityId).Distinct();
        var communityIds = await communities.ToArrayAsync(ct);
        await db.Communities.FromSqlInterpolated($"SELECT * FROM \"Communities\" WHERE \"Id\" = ANY({communityIds}) ORDER BY \"Id\" FOR UPDATE")
            .AsNoTracking().ToArrayAsync(ct);
        var installations = await db.BotInstallations.Where(b => b.ApplicationId == application && b.DisabledAt == null).Select(b => b.Id).ToArrayAsync(ct);
        foreach (var installation in installations)
            await BotCommandService.SyncDefinitionsAsync(db, installation, request.Commands, ct);
        app.CommandDefinitions = definition;
        await db.SaveChangesAsync(ct);
    }

    private async Task<BotApplication> RequireCredentialAsync(Guid application, int version, CancellationToken ct)
    {
        var app = await LockApplicationAsync(application, ct);
        if (!availability.Enabled || app.TokenVersion != version || app.ExpiresAt <= DateTimeOffset.UtcNow)
            throw new CommunityFailure(401, "Invalid integration credential.");
        return app;
    }

    private async Task<BotApplication> LockApplicationAsync(Guid id, CancellationToken ct) =>
        await db.BotApplications.FromSqlInterpolated($"SELECT * FROM \"BotApplications\" WHERE \"Id\" = {id} FOR UPDATE").SingleOrDefaultAsync(ct) ?? throw Missing();
}
