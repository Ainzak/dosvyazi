using App.Api.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using App.Api.Features.Accounts;
using App.Api.Features.Communities;
using App.Api.Features.Messages;
using App.Api.Features.Voice;
using App.Api.Features.Gatherings;
using App.Api.Features.DirectMessages;
using App.Api.Features.Integrations;
using App.Api.Features.Games;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using System.Threading.RateLimiting;
using System.Globalization;
using Microsoft.AspNetCore.HttpOverrides;
using System.Net;

CultureInfo.DefaultThreadCurrentUICulture = CultureInfo.GetCultureInfo("en");

var builder = WebApplication.CreateBuilder(args);

// Trust one explicitly configured TLS proxy; never trust arbitrary forwarding sources.
builder.Services.Configure<ForwardedHeadersOptions>(options =>
{
    options.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
    options.ForwardLimit = 1;
    options.KnownIPNetworks.Clear();
    options.KnownProxies.Clear();
    options.KnownProxies.Add(IPAddress.Loopback);
    options.KnownProxies.Add(IPAddress.IPv6Loopback);
    foreach (var value in builder.Configuration.GetSection("ReverseProxy:KnownProxies").Get<string[]>() ?? [])
    {
        if (!IPAddress.TryParse(value, out var address)) throw new InvalidOperationException("Configure explicit IP addresses for trusted proxies.");
        options.KnownProxies.Add(address);
    }
});

builder.Services.AddControllers(options => options.Filters.Add<CsrfFilter>());
builder.Services.AddProblemDetails();
builder.Services.AddOpenApi(options => options.AddSchemaTransformer((schema, context, _) =>
{
    if (context.JsonTypeInfo.Type == typeof(Dictionary<string, System.Text.Json.JsonElement>))
        schema.AdditionalProperties = new Microsoft.OpenApi.OpenApiSchema
        {
            Type = Microsoft.OpenApi.JsonSchemaType.String | Microsoft.OpenApi.JsonSchemaType.Boolean | Microsoft.OpenApi.JsonSchemaType.Number,
        };
    return Task.CompletedTask;
}));
builder.Services.AddDbContext<AppDbContext>(options =>
{
    options.UseNpgsql(builder.Configuration.GetConnectionString("Dosvyazi"), postgres => postgres.SetPostgresVersion(18, 0));
    options.UseOpenIddict();
});
var remoteMcp = new RemoteMcpOptions(builder.Configuration, builder.Environment);
builder.Services.AddRemoteMcp(remoteMcp);
builder.Services.AddHealthChecks()
    .AddCheck<PostgresHealthCheck>("database", tags: ["ready"], timeout: TimeSpan.FromSeconds(3));

builder.Services.AddIdentityCore<AppUser>(options =>
{
    options.User.RequireUniqueEmail = true;
    options.User.AllowedUserNameCharacters = string.Empty;
    options.Password.RequiredLength = 12;
    options.Password.RequiredUniqueChars = 4;
    options.Password.RequireDigit = false;
    options.Password.RequireUppercase = false;
    options.Password.RequireLowercase = false;
    options.Password.RequireNonAlphanumeric = false;
    options.Lockout.MaxFailedAccessAttempts = 5;
    options.Lockout.DefaultLockoutTimeSpan = TimeSpan.FromMinutes(15);
}).AddEntityFrameworkStores<AppDbContext>().AddSignInManager().AddDefaultTokenProviders();
builder.Services.Configure<DataProtectionTokenProviderOptions>(options => options.TokenLifespan = TimeSpan.FromMinutes(15));
builder.Services.AddScoped<AccountService>();
builder.Services.AddScoped<CommunityService>();
builder.Services.AddScoped<AccessService>();
builder.Services.AddScoped<AdministrationService>();
builder.Services.AddScoped<App.Api.Features.Threads.ThreadService>();
builder.Services.AddScoped<App.Api.Features.Forums.ForumService>();
builder.Services.AddScoped<MessageService>();
builder.Services.AddScoped<ChatTools>();
if (builder.Configuration.GetValue("Messages:ScheduleWorkerEnabled", true))
    builder.Services.AddHostedService<ScheduledMessageWorker>();
builder.Services.AddScoped<App.Api.Features.Integrations.BotService>();
builder.Services.AddScoped<App.Api.Features.Integrations.ChangePlanService>();
builder.Services.AddScoped<App.Api.Features.Integrations.BotCommandService>();
builder.Services.AddSingleton<App.Api.Features.Integrations.BotStreams>();
builder.Services.AddScoped<App.Api.Features.Integrations.BotApplicationService>();
builder.Services.AddSingleton<BotFailureHistory>();
builder.Services.AddSingleton<App.Api.Features.Integrations.BotRuntimeTokens>();
builder.Services.AddSingleton<App.Api.Features.Integrations.IntegrationAvailability>();
builder.Services.AddHostedService<IntegrationCleanup>();
builder.Services.AddScoped<App.Api.Features.Navigation.NavigationService>();
builder.Services.AddScoped<DirectService>();
builder.Services.AddScoped<DirectCallService>();
builder.Services.AddScoped<DirectCallAdmission>();
builder.Services.AddHostedService<DirectCallWorker>();
builder.Services.AddSingleton<DirectConnections>();
builder.Services.AddScoped<DirectPublisher>();
builder.Services.AddHostedService<DirectWorker>();
builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddScoped<GatheringService>();
builder.Services.AddSingleton<GatheringConnections>();
builder.Services.AddScoped<GatheringPublisher>();
builder.Services.AddHostedService<GatheringWorker>();
builder.Services.AddSingleton<AttachmentStore>();
if (builder.Configuration.GetValue("Files:WorkerEnabled", true)) builder.Services.AddHostedService<AttachmentCleanup>();
builder.Services.AddOptions<VoiceOptions>().Bind(builder.Configuration.GetSection("Voice"))
    .Validate(voice => !voice.Enabled || (!string.IsNullOrWhiteSpace(voice.ApiKey) && voice.ApiSecret.Length >= 32 &&
        Uri.TryCreate(voice.ControlUrl, UriKind.Absolute, out var control) && control.Scheme is "http" or "https" &&
        Uri.TryCreate(voice.BrowserUrl, UriKind.Absolute, out var browser) && browser.Scheme is "ws" or "wss"),
        "Configure valid voice credentials and control/browser URLs.").ValidateOnStart();
builder.Services.AddHttpClient("voice-control", http => http.Timeout = TimeSpan.FromSeconds(3));
builder.Services.AddScoped<IVoiceGateway>(provider =>
{
    var voice = provider.GetRequiredService<Microsoft.Extensions.Options.IOptions<VoiceOptions>>().Value;
    return voice.Enabled ? new LiveKitGateway(provider.GetRequiredService<IHttpClientFactory>().CreateClient("voice-control"),
        new Uri(voice.ControlUrl), voice.ApiKey, voice.ApiSecret) : new UnavailableVoiceGateway();
});
builder.Services.AddScoped<VoiceAdmission>();
builder.Services.AddScoped<VoiceService>();
builder.Services.AddScoped<VoiceReconciler>();
builder.Services.AddHostedService<VoiceWorker>();
builder.Services.AddScoped<EventPublisher>();
builder.Services.AddSingleton<MessageConnections>();
builder.Services.AddHostedService<OutboxWorker>();
builder.Services.AddSignalR(options => { options.EnableDetailedErrors = false; options.MaximumReceiveMessageSize = 4096; });
builder.Services.AddSingleton<GameWatches>();
builder.Services.AddScoped<GameActivityNotifier>();
builder.Services.AddHostedService<GameActivityExpiry>();
builder.Services.AddSingleton<IgdbCatalog>();
builder.Services.AddHttpClient("game-catalog", http => http.Timeout = TimeSpan.FromSeconds(2))
    .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
builder.Services.AddScoped<SessionCookieEvents>();
builder.Services.AddAuthentication(IdentityConstants.ApplicationScheme)
    .AddCookie(IdentityConstants.ApplicationScheme, options =>
    {
        options.Cookie.Name = "dosvyazi.session";
        options.Cookie.HttpOnly = true;
        options.Cookie.SameSite = SameSiteMode.Strict;
        options.Cookie.SecurePolicy = builder.Environment.IsDevelopment() ? CookieSecurePolicy.SameAsRequest : CookieSecurePolicy.Always;
        options.Cookie.Path = "/";
        options.ExpireTimeSpan = TimeSpan.FromHours(12);
        options.SlidingExpiration = false;
        options.EventsType = typeof(SessionCookieEvents);
    }).AddScheme<Microsoft.AspNetCore.Authentication.AuthenticationSchemeOptions, App.Api.Features.Integrations.BotAuthentication>(
        App.Api.Features.Integrations.BotAuthentication.SchemeName, _ => { });
builder.Services.AddAuthorization(options =>
{
    options.AddPolicy("bot-installation", policy => policy.AddAuthenticationSchemes(App.Api.Features.Integrations.BotAuthentication.SchemeName)
        .RequireClaim("bot_credential_kind", "installation"));
    options.AddPolicy("bot-application", policy => policy.AddAuthenticationSchemes(App.Api.Features.Integrations.BotAuthentication.SchemeName)
        .RequireClaim("bot_credential_kind", "application"));
});
builder.Services.AddAntiforgery(options =>
{
    options.HeaderName = "X-CSRF-TOKEN";
    options.Cookie.Name = "dosvyazi.csrf";
    options.Cookie.HttpOnly = true;
    options.Cookie.SameSite = SameSiteMode.Strict;
    options.Cookie.SecurePolicy = builder.Environment.IsDevelopment() ? CookieSecurePolicy.SameAsRequest : CookieSecurePolicy.Always;
});
var keysPath = builder.Configuration["DataProtection:KeyPath"];
if (string.IsNullOrWhiteSpace(keysPath))
{
    if (!builder.Environment.IsDevelopment()) throw new InvalidOperationException("Configure a persistent DataProtection:KeyPath.");
    keysPath = Path.Combine(Path.GetFullPath("../../..", builder.Environment.ContentRootPath), ".local", "data-protection");
}
var protection = builder.Services.AddDataProtection().SetApplicationName("Dosvyazi").PersistKeysToFileSystem(new DirectoryInfo(keysPath));
if (OperatingSystem.IsWindows()) protection.ProtectKeysWithDpapi();
builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    options.AddPolicy("direct-starts", context => RateLimitPartition.GetFixedWindowLimiter(
        context.User.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)?.Value ?? "anonymous", _ => new FixedWindowRateLimiterOptions
        { PermitLimit = 12, Window = TimeSpan.FromMinutes(1), QueueLimit = 0, AutoReplenishment = true }));
    options.AddPolicy("direct-commands", context => RateLimitPartition.GetFixedWindowLimiter(
        context.User.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)?.Value ?? "anonymous", _ => new FixedWindowRateLimiterOptions
        { PermitLimit = 60, Window = TimeSpan.FromMinutes(1), QueueLimit = 0, AutoReplenishment = true }));
    options.AddPolicy("direct-reads", context => RateLimitPartition.GetFixedWindowLimiter(
        context.User.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)?.Value ?? "anonymous", _ => new FixedWindowRateLimiterOptions
        { PermitLimit = 120, Window = TimeSpan.FromMinutes(1), QueueLimit = 0, AutoReplenishment = true }));
    options.AddPolicy("call-reads", context => RateLimitPartition.GetFixedWindowLimiter(
        context.User.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)?.Value ?? "anonymous", _ => new FixedWindowRateLimiterOptions
        { PermitLimit = 120, Window = TimeSpan.FromMinutes(1), QueueLimit = 0, AutoReplenishment = true }));
    options.AddPolicy("attachment-uploads", _ => RateLimitPartition.GetConcurrencyLimiter("uploads", _ => new ConcurrencyLimiterOptions
        { PermitLimit = 2, QueueLimit = 0 }));
    options.AddPolicy("voice-joins", context => RateLimitPartition.GetFixedWindowLimiter(
        context.User.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)?.Value ?? "anonymous", _ => new FixedWindowRateLimiterOptions
        { PermitLimit = 12, Window = TimeSpan.FromMinutes(1), QueueLimit = 0, AutoReplenishment = true }));
    options.AddPolicy("community-commands", context => RateLimitPartition.GetFixedWindowLimiter(
        context.User.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)?.Value ?? "anonymous", _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = 60, Window = TimeSpan.FromMinutes(1), QueueLimit = 0, AutoReplenishment = true,
        }));
    options.AddPolicy("accounts", context => RateLimitPartition.GetFixedWindowLimiter(
        context.Connection.RemoteIpAddress?.ToString() ?? "local", _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = builder.Configuration.GetValue("Accounts:PermitLimit", 30),
            Window = TimeSpan.FromMinutes(1), QueueLimit = 0, AutoReplenishment = true,
        }));
    options.OnRejected = async (context, cancellationToken) =>
    {
        var upload = context.HttpContext.GetEndpoint()?.Metadata.GetMetadata<Microsoft.AspNetCore.RateLimiting.EnableRateLimitingAttribute>()?.PolicyName == "attachment-uploads";
        context.HttpContext.Response.Headers.RetryAfter = upload ? "2" : "60";
        await Results.Problem(statusCode: 429, title: upload ? "Uploads are busy. Try again shortly." : "Too many attempts. Try again in a minute.").ExecuteAsync(context.HttpContext);
    };
});

var app = builder.Build();

// Schema changes are explicit commands, never automatic on normal API startup.
if (args.Contains("--migrate", StringComparer.Ordinal))
{
    using var scope = app.Services.CreateScope();
    await scope.ServiceProvider.GetRequiredService<AppDbContext>().Database.MigrateAsync();
    return;
}

if (args.Contains("--import-games", StringComparer.Ordinal))
{
    using var scope = app.Services.CreateScope();
    var directory = app.Configuration["GameCatalog:Directory"] ?? throw new InvalidOperationException("Set GameCatalog:Directory first.");
    await GameCatalogImport.Run(scope.ServiceProvider.GetRequiredService<AppDbContext>(), directory, CancellationToken.None);
    return;
}

// Temporary recovery without email delivery. Only an operator with host/database/key
// access can issue a production link. Never expose this preview on a public endpoint.
var recoveryIndex = Array.IndexOf(args, "--create-password-reset-link");
if (recoveryIndex >= 0)
{
    if (recoveryIndex + 1 >= args.Length || !Uri.TryCreate(builder.Configuration["Accounts:RecoveryBaseUrl"], UriKind.Absolute, out var origin) ||
        origin.Scheme != "https" || origin.AbsolutePath != "/" || !string.IsNullOrEmpty(origin.Query) || !string.IsNullOrEmpty(origin.Fragment) || !string.IsNullOrEmpty(origin.UserInfo))
        throw new InvalidOperationException("Supply an email and configure Accounts:RecoveryBaseUrl as the trusted HTTPS origin.");
    using var scope = app.Services.CreateScope();
    var link = await scope.ServiceProvider.GetRequiredService<AccountService>().CreateResetLinkAsync(args[recoveryIndex + 1]);
    if (link is null) throw new InvalidOperationException("Account not found.");
    Console.WriteLine(new Uri(origin, link));
    return;
}

// Keep dependency failures observable without exposing configuration or exception details.
if (builder.Configuration.GetValue<bool>("ReverseProxy:Enabled")) app.UseForwardedHeaders();
app.UseExceptionHandler();
app.UseStatusCodePages();
if (!app.Environment.IsDevelopment())
{
    app.UseHsts();
    app.UseHttpsRedirection();
}
app.UseWebSockets(new WebSocketOptions { KeepAliveInterval = TimeSpan.FromSeconds(30) });
app.UseRouting();
app.UseMiddleware<IntegrationMetrics>();
app.UseMiddleware<SameOriginMiddleware>();
if (remoteMcp.Enabled) app.Use(async (context, next) =>
{
    if (context.Request.Path.StartsWithSegments("/mcp"))
        context.Response.OnStarting(() =>
        {
            if (context.Response.StatusCode == 401)
                context.Response.Headers.WWWAuthenticate = $"Bearer resource_metadata=\"{new Uri(remoteMcp.Origin, RemoteMcpOptions.MetadataPath)}\"";
            return Task.CompletedTask;
        });
    await next(context);
});
app.UseAuthentication();
app.UseAuthorization();
app.UseRateLimiter();
if (app.Environment.IsDevelopment())
{
    app.MapOpenApi();
}

app.MapControllers();
await app.MapRemoteMcpAsync(remoteMcp);
app.MapHub<MessagesHub>("/hubs/messages", options => options.CloseOnAuthenticationExpiration = true);
app.MapHub<DirectHub>("/hubs/direct-messages", options => options.CloseOnAuthenticationExpiration = true);
app.MapHub<GatheringsHub>("/hubs/gatherings", options => options.CloseOnAuthenticationExpiration = true);
app.MapHub<GameActivityHub>("/hubs/game-activity", options => options.CloseOnAuthenticationExpiration = true);
app.Run();

// Integration tests exercise the real host/pipeline.
public partial class Program;
