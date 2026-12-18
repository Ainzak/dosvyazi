using App.Api.Features.Communities;
using App.Api.Features.DirectMessages;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;

namespace App.Api.Features.Messages;

[ApiController, Authorize, ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/v1/chat-tools/groups/{container:guid}")]
[Route("api/v1/chat-tools/channels/{community:guid}/{container:guid}")]
public sealed class ChatToolsController(ChatTools tools, DirectService direct) : ControllerBase
{
    private async Task<ActionResult<T>> Run<T>(Func<Guid, Task<T>> action, CancellationToken ct)
    {
        try { return Ok(await action(await direct.SessionAsync(User, ct))); }
        catch (CommunityFailure error) { return Problem(statusCode: error.Status, title: error.Message); }
    }

    [HttpPost("polls"), EnableRateLimiting("direct-commands"), RequestSizeLimit(32768)]
    public Task<ActionResult<Guid>> CreatePoll(Guid container, CreatePollRequest request, CancellationToken ct, [FromRoute] Guid? community = null) =>
        Run(user => tools.CreatePoll(community, container, user, request, ct), ct);

    [HttpGet("polls/{id:guid}")]
    public Task<ActionResult<PollResult>> Results(Guid container, Guid id, CancellationToken ct, [FromRoute] Guid? community = null) =>
        Run(user => tools.Poll(community, container, user, id, null, false, ct), ct);

    [HttpPut("polls/{id:guid}/vote"), EnableRateLimiting("direct-commands"), RequestSizeLimit(32768)]
    public Task<ActionResult<PollResult>> Vote(Guid container, Guid id, VoteRequest request, CancellationToken ct, [FromRoute] Guid? community = null) =>
        Run(user => tools.Poll(community, container, user, id, request.Choice, false, ct), ct);

    [HttpPost("polls/{id:guid}/close"), EnableRateLimiting("direct-commands"), RequestSizeLimit(32768)]
    public Task<ActionResult<PollResult>> Close(Guid container, Guid id, CancellationToken ct, [FromRoute] Guid? community = null) =>
        Run(user => tools.Poll(community, container, user, id, null, true, ct), ct);

    [HttpPost("scheduled"), EnableRateLimiting("direct-commands"), RequestSizeLimit(32768)]
    public Task<ActionResult<ScheduledItem>> Schedule(Guid container, ScheduleRequest request, CancellationToken ct, [FromRoute] Guid? community = null) =>
        Run(user => tools.Schedule(community, container, user, request, ct), ct);

    [HttpGet("scheduled")]
    public Task<ActionResult<ScheduledItem[]>> Scheduled(Guid container, CancellationToken ct, [FromRoute] Guid? community = null) =>
        Run(user => tools.Scheduled(community, container, user, ct), ct);

    [HttpDelete("scheduled/{id:guid}"), EnableRateLimiting("direct-commands"), RequestSizeLimit(32768)]
    public Task<ActionResult<bool>> Cancel(Guid container, Guid id, CancellationToken ct, [FromRoute] Guid? community = null) =>
        Run(user => tools.Cancel(community, container, user, id, ct), ct);
}
