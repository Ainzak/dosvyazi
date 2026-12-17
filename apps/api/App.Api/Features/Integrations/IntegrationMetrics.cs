using System.Diagnostics;
using System.Diagnostics.Metrics;

namespace App.Api.Features.Integrations;

public sealed class IntegrationMetrics(RequestDelegate next, BotFailureHistory failures)
{
    private static readonly Meter Meter = new("Dosvyazi.Integrations");
    private static readonly Counter<long> Requests = Meter.CreateCounter<long>("dosvyazi.integrations.requests");
    private static readonly Histogram<double> Duration = Meter.CreateHistogram<double>("dosvyazi.integrations.request.duration", "ms");
    private static readonly Histogram<int> QueueSize = Meter.CreateHistogram<int>("dosvyazi.integrations.queue.size", "{invocation}");

    internal static void ObserveQueue(int count) => QueueSize.Record(count);

    public async Task InvokeAsync(HttpContext context)
    {
        var path = context.Request.Path;
        if (!path.StartsWithSegments("/api/integrations") && !path.StartsWithSegments("/oauth/mcp") && path != "/mcp" &&
            !path.StartsWithSegments("/api/v1/bot-applications") && context.GetEndpoint()?.Metadata
                .GetMetadata<Microsoft.AspNetCore.Mvc.Controllers.ControllerActionDescriptor>()?.ControllerTypeInfo.Namespace != typeof(IntegrationMetrics).Namespace)
        {
            await next(context);
            return;
        }
        var started = Stopwatch.GetTimestamp();
        context.Response.OnCompleted(() =>
        {
            var tags = new TagList
            {
                { "http.route", (context.GetEndpoint() as RouteEndpoint)?.RoutePattern.RawText ?? "unmatched" },
                { "http.response.status_code", context.Response.StatusCode },
            };
            if (context.Response.StatusCode >= 400 && context.Items[typeof(BotFailureHistory)] is Guid app &&
                context.GetEndpoint()?.Metadata.GetMetadata<Microsoft.AspNetCore.Mvc.Controllers.ControllerActionDescriptor>() is { } action)
                failures.Record(app, action.ActionName, context.Response.StatusCode);
            Requests.Add(1, tags);
            Duration.Record(Stopwatch.GetElapsedTime(started).TotalMilliseconds, tags);
            return Task.CompletedTask;
        });
        await next(context);
    }
}
