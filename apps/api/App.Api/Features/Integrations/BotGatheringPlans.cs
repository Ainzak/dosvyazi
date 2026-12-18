using App.Api.Features.Communities;
using App.Api.Features.Gatherings;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Integrations;

public sealed record GatheringProposal(string Title, string LocalStart, string TimeZoneId, string[] Recipients,
    string Game = "", string Description = "", int? ReminderMinutes = null, bool VoiceRoom = false);
public sealed record PlanRecipient(Guid Id, string Name);
public sealed record ReviewedGathering(Guid OrganizerId, GatheringProposal Proposal, DateTimeOffset StartAt, PlanRecipient[] Invitees);

public sealed partial class ChangePlanService
{
    private static GatheringPlanRequest Request(Guid id, GatheringProposal proposal, PlanRecipient[] invitees) =>
        new(id, "0", proposal.Title, proposal.Description, proposal.Game, proposal.LocalStart,
            proposal.TimeZoneId, invitees.Select(x => x.Id).ToArray());

    private async Task<StructureChange> PreviewGatheringAsync(Community community, BotInstallation bot, GatheringProposal p, CancellationToken ct)
    {
        await RolesAsync(bot, ct);
        if (p.Recipients is not { Length: >= 1 and <= 50 } || p.Recipients.Any(x => string.IsNullOrWhiteSpace(x) || x.Length > 40) ||
            string.IsNullOrWhiteSpace(p.Title) || p.Title.Any(char.IsControl) || p.LocalStart is not { Length: 16 } || string.IsNullOrWhiteSpace(p.TimeZoneId) ||
            p.TimeZoneId.Length > 100 || p.ReminderMinutes is not (null or 5 or 15 or 60 or 1440)) throw Invalid();

        var names = p.Recipients.Select(x => x.Trim()).Where(x => !Guid.TryParse(x, out _)).ToArray();
        var ids = p.Recipients.Select(x => Guid.TryParse(x, out var guid) ? guid : Guid.Empty).ToArray();
        var matches = await db.Users.Where(u => (ids.Contains(u.Id) || names.Contains(u.DisplayName)) &&
            db.Memberships.Any(m => m.CommunityId == community.Id && m.UserId == u.Id && m.Status == "Active"))
            .Select(u => new PlanRecipient(u.Id, u.DisplayName)).Take(51).ToArrayAsync(ct);
        var invitees = p.Recipients.Select((value, index) =>
        {
            var found = matches.Where(m => ids[index] != Guid.Empty ? m.Id == ids[index] : m.Name == value.Trim()).ToArray();
            if (matches.Length > 50 || found.Length != 1)
                throw new CommunityFailure(422, "Use an exact, unique member name or member ID for each invitee.");
            return found[0];
        }).ToArray();
        var id = Guid.NewGuid();
        var start = await gatherings.ValidatePlan(community.Id, community.OwnerId, Request(id, p, invitees), ct);
        if (start <= DateTimeOffset.UtcNow.AddMinutes(p.ReminderMinutes ?? 0))
            throw new CommunityFailure(422, "Choose a future time for the gathering and reminder.");
        return new("createGathering", id, "Gathering", null, p.Title.Trim(), null, null, null, null,
            Gathering: new(community.OwnerId, p, start, invitees));
    }

    private async Task CheckInviteesAsync(Community community, ReviewedGathering plan, CancellationToken ct)
    {
        var ids = plan.Invitees.Select(x => x.Id).ToArray();
        var current = await db.Users.Where(u => ids.Contains(u.Id) &&
            db.Memberships.Any(m => m.CommunityId == community.Id && m.UserId == u.Id && m.Status == "Active"))
            .ToDictionaryAsync(u => u.Id, u => u.DisplayName, ct);
        if (plan.OrganizerId != community.OwnerId || plan.Invitees.Any(x => current.GetValueOrDefault(x.Id) != x.Name) ||
            plan.StartAt <= DateTimeOffset.UtcNow.AddMinutes(plan.Proposal.ReminderMinutes ?? 0)) throw Stale();
    }

    private async Task ApplyGatheringAsync(Community community, BotInstallation bot, Guid id, ReviewedGathering plan, CancellationToken ct)
    {
        await RolesAsync(bot, ct);
        await CheckInviteesAsync(community, plan, ct);
        await gatherings.CreateReviewedAsync(community.Id, community.OwnerId, id, Request(id, plan.Proposal, plan.Invitees),
            plan.StartAt, plan.Proposal.ReminderMinutes, plan.Proposal.VoiceRoom, voiceOptions.Value.AdmissionRequired, ct);
    }
}
