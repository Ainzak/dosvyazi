using System.Globalization;
using System.Security.Claims;
using App.Api.Features.Communities;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;

namespace App.Api.Features.Integrations;

[ApiController, Authorize, ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/v1/bot-applications"), EnableRateLimiting("community-commands"), RequestSizeLimit(20000)]
public sealed class BotApplicationController(BotApplicationService apps) : ControllerBase
{
    private Guid UserId => Guid.Parse(User.FindFirstValue(ClaimTypes.NameIdentifier)!);

    [HttpGet]
    public Task<ActionResult<BotApplicationDto[]>> List(CancellationToken ct) => Run(() => apps.ListAsync(UserId, ct));

    [HttpGet("{id:guid}/dashboard")]
    public Task<ActionResult<DeveloperSummary>> Dashboard(Guid id, [FromServices] BotFailureHistory failures, CancellationToken ct) =>
        Run(() => apps.DashboardAsync(id, UserId, failures, ct));

    [HttpPut("{id:guid}/commands"), RequestSizeLimit(32000)]
    public Task<ActionResult<BotCommandDefinition[]>> Publish(Guid id, PublishBotCommands request, CancellationToken ct) =>
        Run(() => apps.PublishAsync(id, UserId, request, ct));

    [HttpGet("installable-communities")]
    public Task<ActionResult<CommunitySummary[]>> InstallableCommunities(CancellationToken ct) => Run(() => apps.InstallableCommunitiesAsync(UserId, ct));

    [HttpPost]
    [ProducesResponseType<ApplicationCredential>(201)]
    public Task<ActionResult<ApplicationCredential>> Create(CreateBotApplication request, CancellationToken ct) => Run(() => apps.CreateAsync(UserId, request, ct), 201);

    [HttpPost("{id:guid}/rotate")]
    public Task<ActionResult<ApplicationCredential>> Rotate(Guid id, CancellationToken ct) => Run(() => apps.RotateAsync(id, UserId, ct));

    [HttpGet("{id:guid}/install")]
    public Task<ActionResult<BotApplicationDto>> Preview(Guid id, CancellationToken ct) => Run(() => apps.PreviewAsync(id, ct));

    [HttpPost("{id:guid}/install")]
    [ProducesResponseType<RuntimeInstallation>(201)]
    public Task<ActionResult<RuntimeInstallation>> Install(Guid id, InstallBotApplication request, CancellationToken ct) => Run(() => apps.InstallAsync(id, UserId, request, ct), 201);

    private async Task<ActionResult<T>> Run<T>(Func<Task<T>> action, int status = 200)
    {
        try { return StatusCode(status, await action()); }
        catch (CommunityFailure failure) { return Problem(statusCode: failure.Status, title: failure.Message); }
    }
}

[ApiController, Authorize(Policy = "bot-application"), ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/integrations/v1/applications"), EnableRateLimiting("community-commands")]
public sealed class BotApplicationRuntimeController(BotApplicationService apps) : ControllerBase
{
    private Guid Id => Guid.Parse(User.FindFirstValue(ClaimTypes.NameIdentifier)!);
    private int Version => int.Parse(User.FindFirstValue(BotAuthentication.TokenVersionClaim)!, CultureInfo.InvariantCulture);

    [HttpGet("installations")]
    public Task<ActionResult<RuntimeInstallation[]>> Installations(CancellationToken ct) => Run(() => apps.InstallationsAsync(Id, Version, ct));

    [HttpPut("commands"), RequestSizeLimit(20000)]
    public Task<ActionResult<BotCommandDefinition[]>> RegisterCommands(BotCommandRegistration request, CancellationToken ct) =>
        Run(() => apps.RegisterCommandsAsync(Id, Version, request, ct));

    [HttpPost("installations/{id:guid}/token")]
    public Task<ActionResult<RuntimeCredential>> Token(Guid id, CancellationToken ct) => Run(() => apps.ExchangeAsync(Id, Version, id, ct));

    private async Task<ActionResult<T>> Run<T>(Func<Task<T>> action)
    {
        try { return Ok(await action()); }
        catch (CommunityFailure failure) { return Problem(statusCode: failure.Status, title: failure.Message); }
    }
}
