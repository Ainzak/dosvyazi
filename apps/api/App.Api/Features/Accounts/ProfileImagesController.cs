using System.Buffers.Binary;
using System.IO.Compression;
using System.Security.Claims;
using App.Api.Infrastructure.Persistence;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;

namespace App.Api.Features.Accounts;

[ApiController, Authorize, Route("api/v1/profiles"), ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed class ProfileImagesController(AppDbContext db) : ControllerBase
{
    [HttpGet("{id:guid}/images/{kind}")]
    public async Task<IActionResult> Get(Guid id, string kind, CancellationToken ct)
    {
        if (kind is not ("avatar" or "cover")) return NotFound();
        var png = await db.Set<ProfileImage>().Where(x => x.UserId == id && x.Kind == kind)
            .Select(x => x.Png).SingleOrDefaultAsync(ct);
        if (png == null) return NoContent();
        Response.Headers.XContentTypeOptions = "nosniff";
        Response.Headers.ContentSecurityPolicy = "sandbox; default-src 'none'";
        return File(png, "image/png");
    }

    [HttpPut("me/images/{kind}"), EnableRateLimiting("attachment-uploads"), RequestSizeLimit(720 * 240 * 4 + 8192)]
    public async Task<ActionResult<bool>> Save(string kind, IFormFile pixels, CancellationToken ct)
    {
        if (kind is not ("avatar" or "cover")) return NotFound();
        var (width, height) = kind == "avatar" ? (160, 160) : (720, 240);
        if (pixels.Length != width * height * 4) return Problem(statusCode: 422, title: "Invalid image size.");
        await using var stream = pixels.OpenReadStream();
        var rgba = new byte[width * height * 4];
        await stream.ReadExactlyAsync(rgba, ct);
        var png = ProfilePng.Encode(rgba, width, height);
        var id = Guid.Parse(User.FindFirstValue(ClaimTypes.NameIdentifier)!);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "ProfileImage" ("UserId", "Kind", "Png") VALUES ({id}, {kind}, {png})
            ON CONFLICT ("UserId", "Kind") DO UPDATE SET "Png" = EXCLUDED."Png"
            """, ct);
        return Ok(true);
    }

    [HttpDelete("me/images/{kind}"), EnableRateLimiting("community-commands")]
    public async Task<ActionResult<bool>> Remove(string kind, CancellationToken ct)
    {
        if (kind is not ("avatar" or "cover")) return NotFound();
        var id = Guid.Parse(User.FindFirstValue(ClaimTypes.NameIdentifier)!);
        await db.Set<ProfileImage>().Where(x => x.UserId == id && x.Kind == kind).ExecuteDeleteAsync(ct);
        return Ok(true);
    }
}

// Fixed-size RGBA scanlines only. The server never decodes arbitrary uploaded image formats.
internal static class ProfilePng
{
    internal static byte[] Encode(byte[] rgba, int width, int height)
    {
        using var output = new MemoryStream();
        output.Write([137, 80, 78, 71, 13, 10, 26, 10]);
        var header = new byte[13];
        BinaryPrimitives.WriteInt32BigEndian(header, width);
        BinaryPrimitives.WriteInt32BigEndian(header.AsSpan(4), height);
        header[8] = 8;
        header[9] = 6;
        Chunk(output, "IHDR"u8, header);
        using var data = new MemoryStream();
        using (var zlib = new ZLibStream(data, CompressionLevel.Fastest, true))
        {
            for (var y = 0; y < height; y++)
            {
                zlib.WriteByte(0);
                zlib.Write(rgba, y * width * 4, width * 4);
            }
        }
        Chunk(output, "IDAT"u8, data.GetBuffer().AsSpan(0, (int)data.Length));
        Chunk(output, "IEND"u8, []);
        return output.ToArray();
    }

    private static void Chunk(MemoryStream output, ReadOnlySpan<byte> type, ReadOnlySpan<byte> data)
    {
        Span<byte> word = stackalloc byte[4];
        BinaryPrimitives.WriteInt32BigEndian(word, data.Length);
        output.Write(word);
        var start = (int)output.Position;
        output.Write(type);
        output.Write(data);
        var crc = uint.MaxValue;
        foreach (var b in output.GetBuffer().AsSpan(start, type.Length + data.Length))
        {
            crc ^= b;
            for (var i = 0; i < 8; i++) crc = (crc & 1) == 0 ? crc >> 1 : (crc >> 1) ^ 0xedb88320u;
        }
        BinaryPrimitives.WriteUInt32BigEndian(word, ~crc);
        output.Write(word);
    }
}
