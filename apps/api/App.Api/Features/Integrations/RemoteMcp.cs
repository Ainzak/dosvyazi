using System.Security.Claims;
using System.Security.Cryptography.X509Certificates;
using App.Api.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using OpenIddict.Abstractions;
using OpenIddict.Validation.AspNetCore;

namespace App.Api.Features.Integrations;

public sealed class McpGrant
{
    public Guid Id { get; set; }
    public Guid CommunityId { get; set; }
    public Guid BotId { get; set; }
    public Guid UserId { get; set; }
    public string ClientId { get; set; } = "";
    public string SecurityStamp { get; set; } = "";
    public DateTimeOffset ExpiresAt { get; set; }
    public DateTimeOffset? RevokedAt { get; set; }
}

public sealed class McpAccountGrant
{
    public Guid Id { get; set; }
    public Guid UserId { get; set; }
    public Guid[] CommunityIds { get; set; } = [];
    public string ClientId { get; set; } = "";
    public string SecurityStamp { get; set; } = "";
    public DateTimeOffset ExpiresAt { get; set; }
    public DateTimeOffset? RevokedAt { get; set; }
}

public sealed record McpClient(string Id, string Name, string RedirectUri);

public sealed class RemoteMcpOptions(IConfiguration configuration, IHostEnvironment environment)
{
    public const string Read = "structure.read", Plan = "structure.plan", Apply = "structure.apply", ChatRead = "chat.read";
    public const string AccountGrantClaim = "dosvyazi_mcp_account_grant";
    public const string AuthorizationPath = "/oauth/mcp/authorize", TokenPath = "/oauth/mcp/token";
    public const string MetadataPath = "/.well-known/oauth-protected-resource/mcp";
    public static readonly string[] Scopes = [Read, Plan, Apply, ChatRead];

    public bool Enabled => configuration.GetValue<bool>("Mcp:Enabled");
    public bool Development => environment.IsDevelopment();
    public Uri Origin
    {
        get
        {
            if (!Uri.TryCreate(configuration["Mcp:PublicOrigin"], UriKind.Absolute, out var uri) ||
                uri.PathAndQuery != "/" || uri.Fragment != "" || uri.UserInfo != "" ||
                (uri.Scheme != "https" && !(Development && uri.Scheme == "http" && uri.IsLoopback)))
                throw new InvalidOperationException("Configure Mcp:PublicOrigin as an HTTPS origin.");
            return uri;
        }
    }
    public string Resource => new Uri(Origin, "/mcp").AbsoluteUri;
    public McpClient[] Clients => configuration.GetSection("Mcp:Clients").Get<McpClient[]>() ?? [];
    internal X509Certificate2 LoadCertificate(string purpose)
    {
        var path = configuration[$"Mcp:{purpose}CertificatePath"] ?? throw new InvalidOperationException($"Configure the MCP {purpose} certificate.");
        return X509CertificateLoader.LoadPkcs12FromFile(path, configuration[$"Mcp:{purpose}CertificatePassword"], X509KeyStorageFlags.EphemeralKeySet);
    }
}

public static class RemoteMcp
{
    public static void AddRemoteMcp(this IServiceCollection services, RemoteMcpOptions mcp)
    {
        services.AddSingleton(mcp);
        if (!mcp.Enabled) return;
        services.AddHttpContextAccessor();
        services.AddScoped<RemoteMcpTools>();
        services.AddMcpServer().WithHttpTransport(options => options.Stateless = true).WithTools<RemoteMcpTools>();
        services.AddOpenIddict()
            .AddCore(options => options.UseEntityFrameworkCore().UseDbContext<AppDbContext>())
            .AddServer(options =>
            {
                options.SetIssuer(mcp.Origin)
                    .SetConfigurationEndpointUris("/.well-known/oauth-authorization-server", "/.well-known/openid-configuration")
                    .SetAuthorizationEndpointUris(RemoteMcpOptions.AuthorizationPath)
                    .SetTokenEndpointUris(RemoteMcpOptions.TokenPath)
                    .AllowAuthorizationCodeFlow().AllowRefreshTokenFlow()
                    .RequireProofKeyForCodeExchange()
                    .RegisterScopes(RemoteMcpOptions.Scopes)
                    .RegisterResources(mcp.Resource)
                    .SetAccessTokenLifetime(TimeSpan.FromMinutes(15))
                    .SetRefreshTokenLifetime(TimeSpan.FromDays(30));
                var host = options.UseAspNetCore().EnableAuthorizationEndpointPassthrough().EnableTokenEndpointPassthrough();
                if (mcp.Development)
                {
                    options.AddEphemeralSigningKey().AddEphemeralEncryptionKey();
                    if (mcp.Origin.Scheme == "http") host.DisableTransportSecurityRequirement();
                }
                else
                {
                    options.AddSigningCertificate(mcp.LoadCertificate("Signing"));
                    options.AddEncryptionCertificate(mcp.LoadCertificate("Encryption"));
                }
            })
            .AddValidation(options =>
            {
                options.UseLocalServer();
                options.AddAudiences(mcp.Resource);
                options.UseAspNetCore();
                options.EnableTokenEntryValidation();
            });
        services.AddAuthorizationBuilder().AddPolicy("remote-mcp", policy =>
            policy.AddAuthenticationSchemes(OpenIddictValidationAspNetCoreDefaults.AuthenticationScheme).RequireAuthenticatedUser());
    }

    public static async Task MapRemoteMcpAsync(this WebApplication app, RemoteMcpOptions mcp)
    {
        if (!mcp.Enabled) return;
        await using var scope = app.Services.CreateAsyncScope();
        var manager = scope.ServiceProvider.GetRequiredService<IOpenIddictApplicationManager>();
        var clients = mcp.Clients;
        if (clients.Select(c => c.Id).Distinct(StringComparer.Ordinal).Count() != clients.Length)
            throw new InvalidOperationException("Use distinct MCP client IDs.");
        foreach (var client in clients)
        {
            if (string.IsNullOrWhiteSpace(client.Id) || client.Id.Length > 100 ||
                string.IsNullOrWhiteSpace(client.Name) || client.Name.Length > 100 ||
                !Uri.TryCreate(client.RedirectUri, UriKind.Absolute, out var redirect) || redirect.UserInfo != "" || redirect.Fragment != "" ||
                (redirect.Scheme != "https" && !(redirect.IsLoopback && redirect.Scheme == "http")))
                throw new InvalidOperationException("Configure exact MCP client IDs and redirect URLs.");
            var descriptor = new OpenIddictApplicationDescriptor
            {
                ClientId = client.Id, DisplayName = client.Name, ClientType = OpenIddictConstants.ClientTypes.Public,
                ConsentType = OpenIddictConstants.ConsentTypes.Explicit,
            };
            descriptor.RedirectUris.Add(redirect);
            descriptor.Permissions.UnionWith([
                OpenIddictConstants.Permissions.Endpoints.Authorization, OpenIddictConstants.Permissions.Endpoints.Token,
                OpenIddictConstants.Permissions.GrantTypes.AuthorizationCode, OpenIddictConstants.Permissions.GrantTypes.RefreshToken,
                OpenIddictConstants.Permissions.ResponseTypes.Code,
            ]);
            foreach (var item in RemoteMcpOptions.Scopes) descriptor.Permissions.Add(OpenIddictConstants.Permissions.Prefixes.Scope + item);
            descriptor.Permissions.Add(OpenIddictConstants.Permissions.Prefixes.Resource + mcp.Resource);
            var existing = await manager.FindByClientIdAsync(client.Id);
            if (existing is null) await manager.CreateAsync(descriptor);
            else await manager.UpdateAsync(existing, descriptor);
        }
        app.MapGet(RemoteMcpOptions.MetadataPath, () => Results.Json(new
        {
            resource = mcp.Resource, authorization_servers = new[] { mcp.Origin.GetLeftPart(UriPartial.Authority) },
            scopes_supported = RemoteMcpOptions.Scopes, bearer_methods_supported = new[] { "header" },
        }));
        app.MapMcp("/mcp").RequireAuthorization("remote-mcp").RequireRateLimiting("community-commands");
    }

    internal static async Task<McpGrant?> CurrentGrantAsync(AppDbContext db, ClaimsPrincipal principal, CancellationToken ct)
    {
        if (!Guid.TryParse(principal.FindFirstValue("dosvyazi_mcp_grant"), out var id) ||
            !Guid.TryParse(principal.FindFirstValue(OpenIddictConstants.Claims.Subject), out var user)) return null;
        return await db.McpGrants.AsNoTracking().SingleOrDefaultAsync(g => g.Id == id && g.UserId == user &&
            g.RevokedAt == null && g.ExpiresAt > DateTimeOffset.UtcNow &&
            db.Users.Any(u => u.Id == g.UserId && u.SecurityStamp == g.SecurityStamp) &&
            db.Communities.Any(c => c.Id == g.CommunityId && c.OwnerId == g.UserId) &&
            db.Memberships.Any(m => m.CommunityId == g.CommunityId && m.UserId == g.UserId && m.Status == "Active"), ct);
    }

    internal static Task<McpAccountGrant?> CurrentAccountGrantAsync(AppDbContext db, ClaimsPrincipal principal, CancellationToken ct)
    {
        if (!principal.HasScope(RemoteMcpOptions.ChatRead) ||
            !Guid.TryParse(principal.FindFirstValue(RemoteMcpOptions.AccountGrantClaim), out var id) ||
            !Guid.TryParse(principal.FindFirstValue(OpenIddictConstants.Claims.Subject), out var user))
            return Task.FromResult<McpAccountGrant?>(null);
        return db.McpAccountGrants.AsNoTracking().SingleOrDefaultAsync(g => g.Id == id && g.UserId == user &&
            g.RevokedAt == null && g.ExpiresAt > DateTimeOffset.UtcNow &&
            db.Users.Any(u => u.Id == user && u.SecurityStamp == g.SecurityStamp), ct);
    }
}
