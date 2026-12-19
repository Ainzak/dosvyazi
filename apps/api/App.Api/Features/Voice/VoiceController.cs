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
    [HttpGet("soundboard")]
    public Task<ActionResult<SoundList>> Sounds(Guid id, CancellationToken ct, [FromRoute] Guid? channelId = null) =>
        Execute(() => voice.ListSounds(id, channelId ?? id, User, ct));
    [HttpGet("soundboard/{soundId:guid}")]
    public async Task<IActionResult> Sound(Guid id, Guid soundId, CancellationToken ct, [FromRoute] Guid? channelId = null)
    {
        try { return File(await voice.GetSound(id, channelId ?? id, soundId, User, ct), "application/octet-stream"); }
        catch (CommunityFailure error) { return Problem(statusCode: error.Status, title: error.Message); }
    }
    [HttpPost("soundboard/clips"), EnableRateLimiting("attachment-uploads"), RequestSizeLimit(250000)]
    public Task<ActionResult<SoundItem>> AddSound(Guid id, [FromForm] string name, IFormFile audio, CancellationToken ct, [FromRoute] Guid? channelId = null) =>
        Execute(() => voice.AddSound(id, channelId ?? id, name, audio, User, ct));
    [HttpDelete("soundboard/{soundId:guid}"), EnableRateLimiting("community-commands")]
    public Task<ActionResult<bool>> DeleteSound(Guid id, Guid soundId, CancellationToken ct, [FromRoute] Guid? channelId = null) =>
        Execute(() => voice.DeleteSound(id, channelId ?? id, soundId, User, ct));
    [HttpPost("soundboard"), EnableRateLimiting("community-commands"), RequestSizeLimit(1024)]
    public Task<ActionResult<bool>> PlaySound(Guid id, SoundboardRequest request, CancellationToken ct, [FromRoute] Guid? channelId = null) =>
        Execute(() => voice.PlaySoundAsync(id, request, User, ct, channelId));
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
