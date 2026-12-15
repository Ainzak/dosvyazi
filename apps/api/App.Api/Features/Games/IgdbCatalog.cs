using System.Globalization;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Caching.Memory;

namespace App.Api.Features.Games;

public sealed partial class IgdbCatalog(IHttpClientFactory clients, IConfiguration configuration, ILogger<IgdbCatalog> logger)
{
    private readonly SemaphoreSlim gate = new(1);
    private readonly MemoryCache cache = new(new MemoryCacheOptions { SizeLimit = 256 });
    private (string Value, DateTimeOffset Expires)? token;
    private DateTimeOffset nextRequest;
    private DateTimeOffset retryAfter;
    private const string Fields = "fields name, first_release_date, cover.image_id;";

    public Task<CatalogGame[]?> Search(string query, CancellationToken ct) =>
        Load("search:" + query.ToUpperInvariant(), $"{Fields} search {Quoted(query)}; limit 12;", ct);

    public async Task<CatalogGame?> Find(long id, CancellationToken ct) =>
        (await Load($"game:{id}", $"{Fields} where id = {id.ToString(CultureInfo.InvariantCulture)}; limit 1;", ct))?.SingleOrDefault();

    private static string Quoted(string value) => "\"" + value.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace(";", " ") + "\"";

    private async Task<CatalogGame[]?> Load(string key, string query, CancellationToken ct)
    {
        var clientId = configuration["GameCatalog:IgdbClientId"];
        var secret = configuration["GameCatalog:IgdbClientSecret"];
        if (string.IsNullOrWhiteSpace(clientId) || string.IsNullOrWhiteSpace(secret)) return null;
        if (cache.TryGetValue<CatalogGame[]>(key, out var saved)) return saved;
        if (!await gate.WaitAsync(TimeSpan.FromMilliseconds(600), ct)) return null;
        try
        {
            if (cache.TryGetValue<CatalogGame[]>(key, out saved)) return saved;
            if (retryAfter > DateTimeOffset.UtcNow) return null;
            using var http = clients.CreateClient("game-catalog");
            if (token is null || token.Value.Expires <= DateTimeOffset.UtcNow)
            {
                using var form = new FormUrlEncodedContent(new Dictionary<string, string>
                {
                    ["client_id"] = clientId, ["client_secret"] = secret, ["grant_type"] = "client_credentials",
                });
                using var auth = await http.PostAsync("https://id.twitch.tv/oauth2/token", form, ct);
                auth.EnsureSuccessStatusCode();
                var grant = await auth.Content.ReadFromJsonAsync<Token>(ct) ?? throw new InvalidDataException();
                token = (grant.AccessToken, DateTimeOffset.UtcNow.AddSeconds(Math.Max(0, grant.ExpiresIn - 60)));
            }
            var delay = nextRequest - DateTimeOffset.UtcNow;
            if (delay > TimeSpan.Zero) await Task.Delay(delay, ct);
            nextRequest = DateTimeOffset.UtcNow.AddMilliseconds(300);
            using var request = new HttpRequestMessage(HttpMethod.Post, "https://api.igdb.com/v4/games");
            request.Headers.Add("Client-ID", clientId);
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token.Value.Value);
            request.Content = new StringContent(query, Encoding.UTF8, "text/plain");
            using var response = await http.SendAsync(request, ct);
            if (response.StatusCode == System.Net.HttpStatusCode.Unauthorized) token = null;
            response.EnsureSuccessStatusCode();
            var games = (await response.Content.ReadFromJsonAsync<SourceGame[]>(ct) ?? [])
                .Where(x => x.Id > 0 && x.Name is { Length: > 0 and <= 160 } && !x.Name.Any(char.IsControl))
                .Select(x => new CatalogGame
                {
                    Key = $"igdb:{x.Id}", Title = x.Name, SearchText = x.Name.ToUpperInvariant(),
                    Year = x.FirstReleaseDate is >= 0 and < 7258118400 ? DateTimeOffset.FromUnixTimeSeconds(x.FirstReleaseDate.Value).Year : null,
                    Cover = x.Cover?.ImageId is { } image && AssetId().IsMatch(image) ? image : null,
                }).ToArray();
            var duration = TimeSpan.FromMinutes(10);
            cache.Set(key, games, new MemoryCacheEntryOptions { Size = 1, AbsoluteExpirationRelativeToNow = duration });
            foreach (var game in games)
                cache.Set("game:" + game.Key[5..], new[] { game }, new MemoryCacheEntryOptions { Size = 1, AbsoluteExpirationRelativeToNow = duration });
            return games;
        }
        catch (Exception error) when (!ct.IsCancellationRequested && error is HttpRequestException or OperationCanceledException or System.Text.Json.JsonException or InvalidDataException)
        {
            retryAfter = DateTimeOffset.UtcNow.AddSeconds(15);
            logger.LogWarning("IGDB catalog access failed ({ErrorType}).", error.GetType().Name);
            return null;
        }
        finally { gate.Release(); }
    }

    [GeneratedRegex(@"\A[a-zA-Z0-9_]{1,48}\z")]
    private static partial Regex AssetId();
    private sealed record SourceGame(long Id, string Name, [property: JsonPropertyName("first_release_date")] long? FirstReleaseDate, SourceCover? Cover);
    private sealed record SourceCover([property: JsonPropertyName("image_id")] string ImageId);
    private sealed record Token([property: JsonPropertyName("access_token")] string AccessToken, [property: JsonPropertyName("expires_in")] int ExpiresIn);
}
