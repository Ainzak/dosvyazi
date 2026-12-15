using System.Net;
using System.Net.Http.Json;
using App.Api.Features.Games;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;

namespace App.IntegrationTests;

public sealed class GameCatalogTests
{
    [Fact]
    public async Task IgdbResultReusesServerCacheAndSuppliesTheCover()
    {
        var http = new CatalogHttp();
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["GameCatalog:IgdbClientId"] = "fixture",
            ["GameCatalog:IgdbClientSecret"] = "synthetic",
        }).Build();
        var catalog = new IgdbCatalog(http, config, NullLogger<IgdbCatalog>.Instance);
        var items = await catalog.Search("Synthetic Game", CancellationToken.None);
        var game = Assert.Single(items!);
        Assert.Equal("igdb:123", game.Key);
        Assert.Equal("cover_fixture", game.Cover);
        Assert.Equal(2024, game.Year);
        Assert.Same(game, await catalog.Find(123, CancellationToken.None));
        Assert.Equal(2, http.Count);
    }

    [Fact]
    public async Task CatalogWorksWithoutProviderCredentials()
    {
        var http = new CatalogHttp();
        var catalog = new IgdbCatalog(http, new ConfigurationBuilder().Build(), NullLogger<IgdbCatalog>.Instance);
        Assert.Null(await catalog.Search("Synthetic Game", CancellationToken.None));
        Assert.Equal(0, http.Count);
    }

    private sealed class CatalogHttp : HttpMessageHandler, IHttpClientFactory
    {
        public int Count { get; private set; }
        public HttpClient CreateClient(string name) => new(this, disposeHandler: false);

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Count++;
            if (request.RequestUri!.Host == "id.twitch.tv")
            {
                Assert.Contains("grant_type=client_credentials", await request.Content!.ReadAsStringAsync(ct));
                return new(HttpStatusCode.OK) { Content = JsonContent.Create(new { access_token = "test", expires_in = 3600 }) };
            }
            Assert.Equal("https://api.igdb.com/v4/games", request.RequestUri.AbsoluteUri);
            Assert.Equal("Bearer test", request.Headers.Authorization?.ToString());
            Assert.Contains("search \"Synthetic Game\"", await request.Content!.ReadAsStringAsync(ct));
            return new(HttpStatusCode.OK)
            {
                Content = JsonContent.Create(new[]
                {
                    new { id = 123, name = "Synthetic Game", first_release_date = 1704067200, cover = new { image_id = "cover_fixture" } },
                }),
            };
        }
    }
}
