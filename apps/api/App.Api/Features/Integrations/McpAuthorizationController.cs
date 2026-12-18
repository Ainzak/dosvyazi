using System.Security.Claims;
using System.Text;
using System.Text.Encodings.Web;
using App.Api.Features.Communities;
using App.Api.Infrastructure.Persistence;
using Microsoft.AspNetCore;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http.Extensions;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using OpenIddict.Abstractions;
using OpenIddict.Server.AspNetCore;
using static OpenIddict.Abstractions.OpenIddictConstants;

namespace App.Api.Features.Integrations;

[AllowAnonymous, ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[EnableRateLimiting("accounts"), RequestSizeLimit(16384)]
public sealed class McpAuthorizationController(AppDbContext db, BotService bots, CommunityService communities, RemoteMcpOptions mcp, IntegrationAvailability availability,
    IAntiforgery antiforgery) : Controller
{
    private const string ServerScheme = OpenIddictServerAspNetCoreDefaults.AuthenticationScheme;

    [AcceptVerbs("GET", "POST")]
    [Route(RemoteMcpOptions.AuthorizationPath)]
    public async Task<IActionResult> Consent(CancellationToken ct)
    {
        if (!mcp.Enabled) return NotFound();
        var request = HttpContext.GetOpenIddictServerRequest()!;
        var client = mcp.Clients.FirstOrDefault(c => c.Id == request.ClientId);
        if (client is null || !ValidResource(request)) return Reject(Errors.InvalidTarget, "Use the configured Dosvyazi MCP resource.");
        if (!string.Equals(request.RedirectUri, client.RedirectUri, StringComparison.Ordinal))
            return BadRequest("The redirect URI must exactly match the registered URI.");
        if (request.CodeChallengeMethod != CodeChallengeMethods.Sha256) return Reject(Errors.InvalidRequest, "Use PKCE with S256.");
        if (!Guid.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var user))
            return LocalRedirect(QueryHelpers.AddQueryString("/login", "mcpReturn", Request.GetEncodedPathAndQuery()));
        var scopes = request.GetScopes();
        var readChat = scopes.Contains(RemoteMcpOptions.ChatRead);
        if (readChat ? scopes.Any(scope => scope is RemoteMcpOptions.Read or RemoteMcpOptions.Plan or RemoteMcpOptions.Apply) :
            !scopes.Contains(RemoteMcpOptions.Read) || scopes.Contains(RemoteMcpOptions.Apply) && !scopes.Contains(RemoteMcpOptions.Plan))
            return Reject(Errors.InvalidScope, "Request chat.read or structure.read with optional plan and apply.");
        var chatChoices = readChat
            ? (await communities.ListAsync(user, ct)).Where(c => availability.Allows(Guid.Parse(c.Id))).ToArray()
            : [];
        var choices = readChat ? [] : await (from bot in db.BotInstallations
            join community in db.Communities on bot.CommunityId equals community.Id
            where community.OwnerId == user && bot.ApplicationId == null && bot.DisabledAt == null && bot.ReadStructure &&
                (!scopes.Contains(RemoteMcpOptions.Plan) || bot.PlanChanges) && (!scopes.Contains(RemoteMcpOptions.Apply) || bot.ApplyChanges) &&
                db.Memberships.Any(member => member.CommunityId == community.Id && member.UserId == user && member.Status == "Active")
            orderby community.Name, bot.Name
            select new { bot.Id, bot.CommunityId, bot.Name, Community = community.Name }).ToArrayAsync(ct);
        choices = choices.Where(row => availability.Allows(row.CommunityId)).ToArray();
        if (HttpMethods.IsPost(Request.Method))
        {
            var form = await Request.ReadFormAsync(ct);
            if (form["decision"] != "approve") return Reject(Errors.AccessDenied, "The user declined access.");
            if (readChat)
            {
                var selected = form["communities"].Distinct(StringComparer.Ordinal).ToArray();
                var allowed = chatChoices.Where(c => selected.Contains(c.Id, StringComparer.Ordinal)).Select(c => Guid.Parse(c.Id)).ToArray();
                if (selected.Length is < 1 or > 50 || selected.Length != allowed.Length)
                    return Reject(Errors.AccessDenied, "Choose between one and 50 available communities.");
                await using var accountTx = await db.Database.BeginTransactionAsync(ct);
                var account = await db.Users.FromSqlInterpolated($"SELECT * FROM \"AspNetUsers\" WHERE \"Id\" = {user} FOR NO KEY UPDATE")
                    .SingleOrDefaultAsync(ct);
                if (account is null) return Reject(Errors.AccessDenied, "The account is unavailable.");
                if (await db.McpAccountGrants.CountAsync(g => g.UserId == user && g.RevokedAt == null && g.ExpiresAt > DateTimeOffset.UtcNow, ct) >= 20)
                    return Reject(Errors.AccessDenied, "Disconnect an existing client before adding another.");
                var accountGrant = new McpAccountGrant { Id = Guid.NewGuid(), UserId = user, CommunityIds = allowed, ClientId = client.Id,
                    SecurityStamp = account.SecurityStamp ?? "", ExpiresAt = DateTimeOffset.UtcNow.AddDays(30) };
                db.McpAccountGrants.Add(accountGrant);
                await db.SaveChangesAsync(ct);
                await accountTx.CommitAsync(ct);
                return Issue(user, RemoteMcpOptions.AccountGrantClaim, accountGrant.Id, scopes);
            }
            if (!Guid.TryParse(form["installation"], out var id) || choices.FirstOrDefault(row => row.Id == id) is not { } choice)
                return Reject(Errors.AccessDenied, "Choose an available installation.");
            await using var tx = await db.Database.BeginTransactionAsync(ct);
            try { await bots.RequireOwnerAsync(choice.CommunityId, user, ct); }
            catch (CommunityFailure) { return Reject(Errors.AccessDenied, "Choose an available installation."); }
            if (!await db.BotInstallations.AnyAsync(bot => bot.Id == id && bot.CommunityId == choice.CommunityId &&
                bot.ApplicationId == null && bot.DisabledAt == null && bot.ReadStructure &&
                (!scopes.Contains(RemoteMcpOptions.Plan) || bot.PlanChanges) && (!scopes.Contains(RemoteMcpOptions.Apply) || bot.ApplyChanges), ct))
                return Reject(Errors.AccessDenied, "Choose an available installation.");
            if (await db.McpGrants.CountAsync(g => g.CommunityId == choice.CommunityId && g.RevokedAt == null && g.ExpiresAt > DateTimeOffset.UtcNow, ct) >= 100)
                return Reject(Errors.AccessDenied, "Disconnect an existing client before adding another.");
            var stamp = await db.Users.Where(u => u.Id == user).Select(u => u.SecurityStamp).SingleAsync(ct);
            var grant = new McpGrant { Id = Guid.NewGuid(), BotId = id, CommunityId = choice.CommunityId, UserId = user,
                ClientId = client.Id, SecurityStamp = stamp ?? "", ExpiresAt = DateTimeOffset.UtcNow.AddDays(30) };
            db.McpGrants.Add(grant);
            CommunityAudit.Add(db, choice.CommunityId, user, "bot.mcp-authorized", grant.Id, id);
            await db.SaveChangesAsync(ct);
            await tx.CommitAsync(ct);
            return Issue(user, "dosvyazi_mcp_grant", grant.Id, scopes);
        }

        var language = Request.Headers.AcceptLanguage.ToString().StartsWith("ru", StringComparison.OrdinalIgnoreCase) ? "ru" : "en";
        string T(string english, string russian) => language == "ru" ? russian : english;
        var encoder = HtmlEncoder.Default;
        var csrf = antiforgery.GetAndStoreTokens(HttpContext);
        var html = new StringBuilder($"""
            <!doctype html><html lang="{language}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
            <title>Dosvyazi</title><body><main>
            <h1>{T("Connect an AI client", "Подключить ИИ-клиент")}</h1>
            <p>{T("Application", "Приложение")} · {encoder.Encode(client.Name)}</p>
            <p>{T("Requested permissions", "Запрашиваемые права")} · {encoder.Encode(string.Join(", ", scopes.Where(RemoteMcpOptions.Scopes.Contains)))}</p>
            <form method="post" action="{RemoteMcpOptions.AuthorizationPath}">
            """);
        if (scopes.Contains(RemoteMcpOptions.Plan) || scopes.Contains(RemoteMcpOptions.Apply))
            html.Append($"<p>{T("Administration includes gathering proposals with exact member lookup. Invitations and rollbacks need separate owner approval.", "Управление включает подготовку сборов с поиском участников по точному имени или ID. Приглашения и откаты требуют отдельного подтверждения владельца.")}</p>");
        foreach (var parameter in Request.Query)
            foreach (var value in parameter.Value)
                html.Append($"""<input type="hidden" name="{encoder.Encode(parameter.Key)}" value="{encoder.Encode(value ?? "")}">""");
        html.Append($"""<input type="hidden" name="{encoder.Encode(csrf.FormFieldName)}" value="{encoder.Encode(csrf.RequestToken!)}">""");
        if (readChat)
        {
            html.Append($"<p>{T("The client can read text channels you can access in the communities you select. It can transfer messages to its service.", "Клиент сможет читать доступные вам текстовые каналы в выбранных сообществах и передавать сообщения в свой сервис.")}</p>");
            if (chatChoices.Length == 0) html.Append($"<p>{T("There are no communities you can share with this client.", "Нет сообществ, к которым можно дать доступ этому клиенту.")}</p>");
            else
            {
                html.Append($"<fieldset><legend>{T("Select communities", "Выберите сообщества")}</legend>");
                foreach (var item in chatChoices)
                    html.Append($"""<div><label><input type="checkbox" name="communities" value="{item.Id}"> {encoder.Encode(item.Name)}</label></div>""");
                html.Append($"</fieldset><button name=\"decision\" value=\"approve\">{T("Allow", "Разрешить")}</button>");
            }
        }
        else if (choices.Length == 0) html.Append($"<p>{T("Create an eligible private bot first.", "Сначала создайте частного бота с нужными правами.")}</p>");
        else
        {
            html.Append($"<label>{T("Community and integration", "Сообщество и интеграция")} <select name=\"installation\">");
            foreach (var item in choices) html.Append($"""<option value="{item.Id}">{encoder.Encode(item.Community)} · {encoder.Encode(item.Name)}</option>""");
            html.Append($"</select></label><button name=\"decision\" value=\"approve\">{T("Allow", "Разрешить")}</button>");
        }
        html.Append($"<button name=\"decision\" value=\"deny\">{T("Deny", "Отклонить")}</button></form></main></body></html>");
        var callbackOrigin = new Uri(client.RedirectUri).GetLeftPart(UriPartial.Authority);
        Response.Headers.ContentSecurityPolicy = $"default-src 'none'; frame-ancestors 'none'; form-action 'self' {callbackOrigin}; base-uri 'none'";
        // Native form navigation needs a same-origin Origin header. Send only the
        // origin as the referrer so OAuth parameters cannot leak after redirects.
        Response.Headers["Referrer-Policy"] = "strict-origin";
        return Content(html.ToString(), "text/html; charset=utf-8");
    }

    [HttpPost(RemoteMcpOptions.TokenPath)]
    public async Task<IActionResult> Exchange(CancellationToken ct)
    {
        if (!mcp.Enabled) return NotFound();
        var request = HttpContext.GetOpenIddictServerRequest()!;
        if (!mcp.Clients.Any(c => c.Id == request.ClientId) || !ValidResource(request)) return Reject(Errors.InvalidTarget, "Use the configured Dosvyazi MCP resource.");
        var result = await HttpContext.AuthenticateAsync(ServerScheme);
        if (result.Principal?.HasScope(RemoteMcpOptions.ChatRead) == true)
        {
            if (await RemoteMcp.CurrentAccountGrantAsync(db, result.Principal, ct) is not { } accountGrant ||
                accountGrant.ClientId != request.ClientId || !availability.Enabled)
                return Reject(Errors.InvalidGrant, "The Dosvyazi connection is no longer available.");
            return SignIn(result.Principal, ServerScheme);
        }
        if (result.Principal is null || await RemoteMcp.CurrentGrantAsync(db, result.Principal, ct) is not { } grant ||
            grant.ClientId != request.ClientId || !availability.Allows(grant.CommunityId) ||
            !await db.BotInstallations.AnyAsync(b => b.Id == grant.BotId && b.DisabledAt == null, ct))
            return Reject(Errors.InvalidGrant, "The Dosvyazi connection is no longer available.");
        return SignIn(result.Principal, ServerScheme);
    }

    private IActionResult Issue(Guid user, string grantClaim, Guid grantId, IEnumerable<string> scopes)
    {
        var principal = new ClaimsPrincipal(new ClaimsIdentity(ServerScheme));
        principal.SetClaim(Claims.Subject, user.ToString());
        principal.SetClaim(grantClaim, grantId.ToString());
        principal.SetScopes(scopes);
        principal.SetResources(mcp.Resource);
        principal.SetDestinations(_ => [Destinations.AccessToken]);
        return SignIn(principal, ServerScheme);
    }

    private bool ValidResource(OpenIddictRequest request) => (string?)request.GetParameter("resource") == mcp.Resource;

    private IActionResult Reject(string error, string description) => Forbid(new AuthenticationProperties(new Dictionary<string, string?>
    {
        [OpenIddictServerAspNetCoreConstants.Properties.Error] = error,
        [OpenIddictServerAspNetCoreConstants.Properties.ErrorDescription] = description,
    }), ServerScheme);
}
