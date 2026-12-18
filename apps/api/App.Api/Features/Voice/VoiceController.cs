using App.Api.Features.Communities;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;

namespace App.Api.Features.Voice;

[ApiController, Authorize, Route("api/v1/communities/{id:guid}/voice")]
[Route("api/v1/communities/{id:guid}/voice/channels/{channelId:guid}")]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed class VoiceController(VoiceService voice) : ControllerBase
{
    private async Task<ActionResult<T>> Execute<T>(Func<Task<T>> action)
    {
        try { return Ok(await action()); }
        catch (CommunityFailure error) { return Problem(statusCode: error.Status, title: error.Message,
            extensions: error.Code is null ? null : new Dictionary<string, object?> { ["code"] = error.Code }); }
        catch (VoiceGatewayException) { return Problem(statusCode: 503, title: "Voice service is unavailable. Try again shortly."); }
    }
    [HttpGet]
    public Task<ActionResult<VoiceStateDto>> State(Guid id, CancellationToken ct, [FromQuery] Guid? leaseId = null, [FromRoute] Guid? channelId = null) => Execute(() => voice.StateAsync(id, User, ct, leaseId, channelId));
    [HttpPost("join"), EnableRateLimiting("voice-joins")]
    public Task<ActionResult<VoiceJoinDto>> Join(Guid id, JoinVoiceRequest request, CancellationToken ct, [FromRoute] Guid? channelId = null) => Execute(() => voice.JoinAsync(id, request, User, ct, channelId));
    [HttpPost("leave"), EnableRateLimiting("community-commands")]
    public Task<ActionResult<VoiceStateDto>> Leave(Guid id, VoiceLeaseRequest request, CancellationToken ct, [FromRoute] Guid? channelId = null) => Execute(() => voice.LeaveAsync(id, request, User, ct, channelId));
    [HttpPost("heartbeat"), EnableRateLimiting("community-commands")]
    public Task<ActionResult<bool>> Heartbeat(Guid id, VoiceLeaseRequest request, CancellationToken ct, [FromRoute] Guid? channelId = null) => Execute(() => voice.HeartbeatAsync(id, request, User, ct, channelId));
    [HttpPost("disconnect"), EnableRateLimiting("community-commands")]
    public Task<ActionResult<bool>> Disconnect(Guid id, VoiceLeaseRequest request, CancellationToken ct, [FromRoute] Guid? channelId = null) => Execute(() => voice.DisconnectAsync(id, request, User, ct, channelId));
    [HttpPost("capacity"), EnableRateLimiting("community-commands")]
    public Task<ActionResult<bool>> Capacity(Guid id, CapacityRequest request, CancellationToken ct, [FromRoute] Guid? channelId = null) =>
        Execute(() => voice.CapacityAsync(id, channelId ?? id, request, User, ct));
    [HttpPost("move"), EnableRateLimiting("community-commands")]
    public Task<ActionResult<bool>> Move(Guid id, MoveVoiceRequest request, CancellationToken ct, [FromRoute] Guid? channelId = null) =>
        Execute(() => voice.MoveAsync(id, channelId ?? id, request, User, ct));
    [HttpGet("guests"), EnableRateLimiting("community-commands")]
    public Task<ActionResult<VoicePassInfo[]>> Guests(Guid id, CancellationToken ct, [FromRoute] Guid? channelId = null) =>
        Execute(() => voice.GuestsAsync(id, channelId ?? id, User, ct));
    [HttpPost("guests/invite"), EnableRateLimiting("community-commands")]
    public Task<ActionResult<VoiceCode>> Invite(Guid id, CancellationToken ct, [FromRoute] Guid? channelId = null) =>
        Execute(() => voice.InviteAsync(id, channelId ?? id, User, ct));
    [HttpPost("guests/redeem"), EnableRateLimiting("community-commands")]
    public Task<ActionResult<bool>> Redeem(Guid id, VoiceCode request, CancellationToken ct, [FromRoute] Guid? channelId = null) =>
        Execute(() => voice.RedeemAsync(id, channelId ?? id, request, User, ct));
    [HttpDelete("guests/{passId:guid}"), EnableRateLimiting("community-commands")]
    public Task<ActionResult<bool>> Revoke(Guid id, Guid passId, CancellationToken ct, [FromRoute] Guid? channelId = null) =>
        Execute(() => voice.RevokeAsync(id, channelId ?? id, passId, User, ct));
}
