using Microsoft.AspNetCore.DataProtection;
using System.ComponentModel.DataAnnotations;
using System.Globalization;
using System.Security.Claims;
using App.Api.Features.Communities;
using App.Api.Features.Messages;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;

namespace App.Api.Features.Integrations;

[ApiController, Authorize, ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/v1/communities/{community:guid}/integrations")]
[EnableRateLimiting("community-commands"), RequestSizeLimit(20000)]
public sealed class BotManagementController(BotService bots, ChangePlanService plans, BotCommandService commands) : ControllerBase
{
    private Guid UserId => Guid.Parse(User.FindFirstValue(ClaimTypes.NameIdentifier)!);

    [HttpGet]
    public Task<ActionResult<BotDto[]>> List(Guid community, CancellationToken ct) => Run(() => bots.ListAsync(community, UserId, ct));

    [HttpPost]
    [ProducesResponseType<BotCredential>(201)]
    public Task<ActionResult<BotCredential>> Create(Guid community, CreateBotRequest request, CancellationToken ct) =>
        Run(() => bots.CreateAsync(community, UserId, request, ct), 201);

    [HttpPut("{id:guid}")]
    public Task<ActionResult<BotCredential>> Update(Guid community, Guid id, BotSettings settings, CancellationToken ct) =>
        Run(() => bots.UpdateAsync(community, id, UserId, "settings", settings, ct));

    [HttpPost("{id:guid}/webhooks/{channel:guid}")]
    public Task<ActionResult<WebhookCredential>> Webhook(Guid community, Guid id, Guid channel,
        [FromServices] IDataProtectionProvider protection, CancellationToken ct) =>
        Run(() => bots.IssueWebhookAsync(community, UserId, id, channel, protection, ct));

    [HttpPost("{id:guid}/rotate")]
    public Task<ActionResult<BotCredential>> Rotate(Guid community, Guid id, CancellationToken ct) =>
        Run(() => bots.UpdateAsync(community, id, UserId, "rotated", null, ct));

    [HttpDelete("{id:guid}")]
    public Task<ActionResult<BotCredential>> Disable(Guid community, Guid id, CancellationToken ct) =>
        Run(() => bots.UpdateAsync(community, id, UserId, "disabled", null, ct));

    [HttpPost("{id:guid}/test-message")]
    [ProducesResponseType<MessageDto>(201)]
    public Task<ActionResult<MessageDto>> TestMessage(Guid community, Guid id, BotTestRequest request, CancellationToken ct) =>
        Run(() => bots.PostAsync(null, community, id, request.ChannelId, request.RequestId, request.Content, UserId, ct), 201);

    [HttpGet("limits")]
    public Task<ActionResult<BotLimits>> Limits(Guid community, CancellationToken ct) =>
        Run(() => plans.LimitsAsync(community, UserId, null, ct));

    [HttpPut("limits")]
    public Task<ActionResult<BotLimits>> SetLimits(Guid community, BotLimits limits, CancellationToken ct) =>
        Run(() => plans.LimitsAsync(community, UserId, limits, ct));

    [HttpGet("roles/{role:guid}/preview")]
    public Task<ActionResult<RolePreview>> RolePreview(Guid community, Guid role, CancellationToken ct) =>
        Run(() => plans.OwnerViewAsync(community, UserId, role, ct));

    [HttpGet("change-plans")]
    public Task<ActionResult<StructurePlanDto[]>> Plans(Guid community, CancellationToken ct) => Run(() => plans.ListAsync(community, UserId, ct));

    [HttpPut("change-plans/{id:guid}/review")]
    public Task<ActionResult<StructurePlanDto>> Review(Guid community, Guid id, PlanReviewRequest review, CancellationToken ct) =>
        Run(() => plans.ReviewAsync(community, id, UserId, review, ct));

    [HttpGet("{id:guid}/commands")]
    public Task<ActionResult<ManagedBotCommand[]>> Commands(Guid community, Guid id, CancellationToken ct) =>
        Run(() => commands.ManageAsync(community, id, UserId, ct));

    [HttpPut("{id:guid}/commands/{name}")]
    public Task<ActionResult<ManagedBotCommand>> CommandPolicy(Guid community, Guid id, string name, BotCommandPolicy policy, CancellationToken ct) =>
        Run(() => commands.SetPolicyAsync(community, id, name, UserId, policy, ct));

    private async Task<ActionResult<T>> Run<T>(Func<Task<T>> action, int status = 200)
    {
        try { return StatusCode(status, await action()); }
        catch (CommunityFailure failure) { return Problem(statusCode: failure.Status, title: failure.Message); }
    }
}

public sealed record BotTestRequest(Guid ChannelId, Guid RequestId, [Required, StringLength(4000, MinimumLength = 1)] string Content);

[ApiController, Authorize(Policy = "bot-installation")]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/integrations/v1")]
[EnableRateLimiting("community-commands"), RequestSizeLimit(20000)]
public sealed class BotApiController(BotService bots, ChangePlanService plans, BotCommandService commands) : ControllerBase
{
    private BotActor Actor => new(Guid.Parse(User.FindFirstValue(ClaimTypes.NameIdentifier)!),
        Guid.Parse(User.FindFirstValue(BotAuthentication.CommunityClaim)!),
        int.Parse(User.FindFirstValue(BotAuthentication.TokenVersionClaim)!, CultureInfo.InvariantCulture),
        int.Parse(User.FindFirstValue(BotAuthentication.AppVersionClaim)!, CultureInfo.InvariantCulture));

    [HttpGet("community/roles/{role:guid}/preview")]
    public Task<ActionResult<RolePreview>> PreviewRole(Guid role, CancellationToken ct) =>
        Run(() => plans.BotViewAsync(Actor, role, ct));

    [HttpGet("community/roles")]
    public Task<ActionResult<BotRoleList>> Roles(CancellationToken ct) => Run(() => plans.ListRolesAsync(Actor, ct));

    [HttpGet("community/roles/{role:guid}/channels/{channel:guid}")]
    public Task<ActionResult<RoleAccess>> Explain(Guid role, Guid channel, CancellationToken ct) => Run(() => plans.ExplainAsync(Actor, role, channel, ct));

    [HttpGet("community/structure")]
    public Task<ActionResult<BotStructure>> Structure(CancellationToken ct) => Run(() => bots.StructureAsync(Actor, ct));

    [HttpPut("channels/{channel:guid}/messages/{message:guid}")]
    public Task<ActionResult<MessageDto>> EditMessage(Guid channel, Guid message, BotMessageEdit request, CancellationToken ct) =>
        Run(() => bots.EditAsync(Actor, channel, message, request, ct));

    [HttpPost("channels/{channel:guid}/messages")]
    [ProducesResponseType<MessageDto>(201)]
    public Task<ActionResult<MessageDto>> PostMessage(Guid channel, [FromHeader(Name = "Idempotency-Key")] Guid key, BotPostRequest request, CancellationToken ct)
    {
        var actor = Actor;
        return Run(() => bots.PostAsync(actor, actor.CommunityId, actor.Id, channel, key, request.Content, null, ct, request.Card), 201);
    }

    [HttpPost("community/change-plans")]
    [ProducesResponseType<StructurePlanDto>(201)]
    public Task<ActionResult<StructurePlanDto>> Preview([FromHeader(Name = "Idempotency-Key")] Guid key, StructurePlanRequest request, CancellationToken ct) =>
        Run(() => plans.PreviewAsync(Actor, key, request, ct), 201);

    [HttpPost("community/change-plans/{id:guid}/apply")]
    public Task<ActionResult<StructurePlanDto>> Apply(Guid id, [FromHeader(Name = "Idempotency-Key")] Guid key, CancellationToken ct) =>
        Run(() => plans.ApplyAsync(Actor, id, key, ct));

    [HttpPut("commands")]
    public Task<ActionResult<BotCommandDefinition[]>> Register(BotCommandRegistration request, CancellationToken ct) =>
        Run(() => commands.RegisterAsync(Actor, request, ct));

    [AllowAnonymous, HttpPost("webhooks")]
    public async Task<IActionResult> Receive([FromHeader(Name = "Idempotency-Key")] Guid key, WebhookNotification request,
        [FromServices] IDataProtectionProvider protection, CancellationToken ct)
    {
        var scope = BotService.ReadWebhook(protection, Request.Headers.Authorization);
        if (scope is null) return Unauthorized();
        try
        {
            await bots.PostAsync(new(scope.Bot, scope.Community, scope.Version), scope.Community, scope.Bot,
                scope.Channel, key, request.Content, null, ct);
            return NoContent();
        }
        catch (CommunityFailure failure) { return Problem(statusCode: failure.Status, title: failure.Message); }
    }

    [HttpGet("events/stream")]
    public async Task<IActionResult> StreamEvents([FromQuery] Guid? after, [FromHeader(Name = "Last-Event-ID")] Guid? last,
        [FromServices] BotStreams streams, [FromServices] IServiceScopeFactory scopes, CancellationToken ct)
    {
        var expiry = DateTimeOffset.FromUnixTimeSeconds(long.Parse(User.FindFirstValue("bot_exp")!, CultureInfo.InvariantCulture));
        var status = await streams.ServeAsync(Actor, last ?? after, expiry, Response, scopes, ct);
        return Response.HasStarted ? new EmptyResult() : StatusCode(status);
    }

    [HttpGet("events")]
    public Task<ActionResult<BotEventPage>> Events([FromQuery] Guid? after, CancellationToken ct) =>
        Run(() => commands.EventsAsync(Actor, after, ct));

    [HttpPost("interactions/{id:guid}/respond")]
    public Task<ActionResult<BotInvocation>> Respond(Guid id, BotPostRequest request, CancellationToken ct) =>
        Run(() => commands.RespondAsync(Actor, id, request.Content, ct));

    private async Task<ActionResult<T>> Run<T>(Func<Task<T>> action, int status = 200)
    {
        try { return StatusCode(status, await action()); }
        catch (CommunityFailure failure) { return Problem(statusCode: failure.Status, title: failure.Message); }
    }
}

[ApiController, Authorize, ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/v1/communities/{community:guid}/channels/{channel:guid}/bot-commands")]
[EnableRateLimiting("community-commands"), RequestSizeLimit(20000)]
public sealed class BotInteractionController(BotCommandService commands) : ControllerBase
{
    private Guid UserId => Guid.Parse(User.FindFirstValue(ClaimTypes.NameIdentifier)!);

    [HttpGet]
    public Task<ActionResult<AvailableBotCommand[]>> Available(Guid community, Guid channel, CancellationToken ct) =>
        Run(() => commands.AvailableAsync(community, channel, UserId, ct));

    [HttpPost]
    [ProducesResponseType<BotInvocation>(201)]
    public Task<ActionResult<BotInvocation>> Invoke(Guid community, Guid channel, BotInvocationRequest request, CancellationToken ct) =>
        Run(() => commands.InvokeAsync(community, channel, UserId, request, ct), 201);

    [HttpGet("{id:guid}")]
    public Task<ActionResult<BotInvocation>> Status(Guid community, Guid channel, Guid id, CancellationToken ct) =>
        Run(() => commands.StatusAsync(community, channel, UserId, id, ct));

    private async Task<ActionResult<T>> Run<T>(Func<Task<T>> action, int status = 200)
    {
        try { return StatusCode(status, await action()); }
        catch (CommunityFailure failure) { return Problem(statusCode: failure.Status, title: failure.Message); }
    }
}
