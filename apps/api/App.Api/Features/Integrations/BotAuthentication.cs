using System.Globalization;
using System.Net.Http.Headers;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using App.Api.Infrastructure.Persistence;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace App.Api.Features.Integrations;

public sealed class BotAuthentication(
    IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory logger, UrlEncoder encoder,
    AppDbContext db, IntegrationAvailability availability, BotRuntimeTokens runtimeTokens) : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
{
    public const string SchemeName = "DosvyaziBot";
    internal const string CommunityClaim = "bot_community";
    internal const string TokenVersionClaim = "bot_token_version";
    internal const string AppVersionClaim = "bot_app_version";
    internal const string CredentialKind = "bot_credential_kind";

    internal static string Hash(string value) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(value)));

    protected override async Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        if (!AuthenticationHeaderValue.TryParse(Request.Headers.Authorization, out var header) ||
            !header.Scheme.Equals("Bearer", StringComparison.OrdinalIgnoreCase) || header.Parameter is not { Length: <= 768 } token)
            return AuthenticateResult.NoResult();
        if (token.StartsWith("dza.", StringComparison.Ordinal)) return await AuthenticateRuntimeAsync(token[4..]);
        if (token.StartsWith("app.", StringComparison.Ordinal))
        {
            if (!availability.Enabled || token.Length != 105 || !Guid.TryParseExact(token[4..40], "D", out var appId)) return Invalid();
            var app = await db.BotApplications.AsNoTracking().SingleOrDefaultAsync(a => a.Id == appId, Context.RequestAborted);
            if (app is null || app.ExpiresAt <= DateTimeOffset.UtcNow || !Matches(app.TokenHash, token)) return Invalid();
            Context.Items[typeof(BotFailureHistory)] = appId;
            return Ticket([new(ClaimTypes.NameIdentifier, appId.ToString()), new(TokenVersionClaim, app.TokenVersion.ToString(CultureInfo.InvariantCulture)),
                new(CredentialKind, "application")]);
        }
        if (token.Length != 101 || token[36] != '.' ||
            !Guid.TryParseExact(token[..36], "D", out var id))
            return AuthenticateResult.NoResult();

        var bot = await db.BotInstallations.AsNoTracking().SingleOrDefaultAsync(item => item.Id == id, Context.RequestAborted);
        if (bot is null || bot.ApplicationId.HasValue || !availability.Allows(bot.CommunityId) || bot.DisabledAt is not null ||
            bot.ExpiresAt <= DateTimeOffset.UtcNow || !Matches(bot.TokenHash, token)) return Invalid();
        return InstallationTicket(bot, 0);
    }

    private async Task<AuthenticateResult> AuthenticateRuntimeAsync(string payload)
    {
        var lease = runtimeTokens.Read(payload);
        if (lease is null || lease.ExpiresAt <= DateTimeOffset.UtcNow) return Invalid();
        var bot = await db.BotInstallations.AsNoTracking().SingleOrDefaultAsync(b => b.Id == lease.Id, Context.RequestAborted);
        if (bot is null || bot.DisabledAt.HasValue || bot.TokenVersion != lease.Version || bot.ApplicationId is not Guid app ||
            !availability.Allows(bot.CommunityId) || !await db.BotApplications.AnyAsync(a => a.Id == app && a.TokenVersion == lease.AppVersion && a.ExpiresAt > DateTimeOffset.UtcNow, Context.RequestAborted)) return Invalid();
        Context.Items[typeof(BotFailureHistory)] = app;
        return InstallationTicket(bot, lease.AppVersion, lease.ExpiresAt);
    }

    private static AuthenticateResult InstallationTicket(BotInstallation bot, int appVersion, DateTimeOffset? expires = null) =>
        Ticket([
            new Claim(ClaimTypes.NameIdentifier, bot.Id.ToString()),
            new Claim("bot_exp", (expires ?? bot.ExpiresAt).ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture)),
            new Claim(CommunityClaim, bot.CommunityId.ToString()),
            new Claim(TokenVersionClaim, bot.TokenVersion.ToString(CultureInfo.InvariantCulture)),
            new Claim(AppVersionClaim, appVersion.ToString(CultureInfo.InvariantCulture)),
            new Claim(CredentialKind, "installation"),
        ]);

    private static AuthenticateResult Ticket(Claim[] claims) =>
        AuthenticateResult.Success(new(new ClaimsPrincipal(new ClaimsIdentity(claims, SchemeName)), SchemeName));
    private static AuthenticateResult Invalid() => AuthenticateResult.Fail("Invalid integration credential.");
    private static bool Matches(string hash, string token) =>
        CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(hash), Encoding.ASCII.GetBytes(Hash(token)));
}

public sealed class IntegrationAvailability(IConfiguration config)
{
    public bool Enabled => config.GetValue("Integrations:Enabled", true);
    public bool Allows(Guid community) =>
        Enabled &&
        (string.IsNullOrEmpty(config["Integrations:CommunityId"]) ||
         (Guid.TryParse(config["Integrations:CommunityId"], out var configured) && configured == community));
}

internal sealed record BotRuntimeLease(Guid Id, int Version, int AppVersion, DateTimeOffset ExpiresAt);

public sealed class BotRuntimeTokens(IDataProtectionProvider provider)
{
    private readonly IDataProtector protector = provider.CreateProtector("Dosvyazi.BotInstallation.Runtime.v1");

    internal string Issue(BotRuntimeLease lease) => "dza." + protector.Protect(System.Text.Json.JsonSerializer.Serialize(lease));

    internal BotRuntimeLease? Read(string value)
    {
        try { return System.Text.Json.JsonSerializer.Deserialize<BotRuntimeLease>(protector.Unprotect(value)); }
        catch (Exception error) when (error is CryptographicException or FormatException or System.Text.Json.JsonException) { return null; }
    }
}
