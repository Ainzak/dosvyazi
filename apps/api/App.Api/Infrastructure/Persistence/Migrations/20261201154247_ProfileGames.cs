using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

#pragma warning disable CA1814 // Prefer jagged arrays over multidimensional

namespace App.Api.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class ProfileGames : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "CatalogGames",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    Key = table.Column<string>(type: "character varying(160)", maxLength: 160, nullable: false),
                    Title = table.Column<string>(type: "character varying(160)", maxLength: 160, nullable: false),
                    SearchText = table.Column<string>(type: "character varying(800)", maxLength: 800, nullable: false),
                    Year = table.Column<int>(type: "integer", nullable: true),
                    Cover = table.Column<string>(type: "character varying(96)", maxLength: 96, nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_CatalogGames", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "GameActivities",
                columns: table => new
                {
                    UserId = table.Column<Guid>(type: "uuid", nullable: false),
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    GameId = table.Column<Guid>(type: "uuid", nullable: false),
                    LoginSession = table.Column<Guid>(type: "uuid", nullable: false),
                    Automatic = table.Column<bool>(type: "boolean", nullable: false),
                    StartedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    ExpiresAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_GameActivities", x => x.UserId);
                    table.ForeignKey(
                        name: "FK_GameActivities_AspNetUsers_UserId",
                        column: x => x.UserId,
                        principalTable: "AspNetUsers",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_GameActivities_CatalogGames_GameId",
                        column: x => x.GameId,
                        principalTable: "CatalogGames",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "ProfileGames",
                columns: table => new
                {
                    UserId = table.Column<Guid>(type: "uuid", nullable: false),
                    GameId = table.Column<Guid>(type: "uuid", nullable: false),
                    List = table.Column<string>(type: "character varying(10)", maxLength: 10, nullable: false),
                    Position = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ProfileGames", x => new { x.UserId, x.GameId });
                    table.ForeignKey(
                        name: "FK_ProfileGames_AspNetUsers_UserId",
                        column: x => x.UserId,
                        principalTable: "AspNetUsers",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_ProfileGames_CatalogGames_GameId",
                        column: x => x.GameId,
                        principalTable: "CatalogGames",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.InsertData(
                table: "CatalogGames",
                columns: new[] { "Id", "Cover", "Key", "SearchText", "Title", "Year" },
                values: new object[,]
                {
                    { new Guid("21052944-fc3b-4d4b-b35a-bb7bc091e516"), null, "local:league-of-legends", "LEAGUE OF LEGENDS", "League of Legends", null },
                    { new Guid("3e4feeeb-0883-4462-bd45-7583709e8453"), null, "local:honkai-star-rail", "HONKAI: STAR RAIL", "Honkai: Star Rail", null },
                    { new Guid("47ac9c20-5f33-4646-a379-edd362728c49"), null, "local:dota-2", "DOTA 2", "Dota 2", null }
                });

            migrationBuilder.CreateIndex(
                name: "IX_CatalogGames_Key",
                table: "CatalogGames",
                column: "Key",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_GameActivities_ExpiresAt",
                table: "GameActivities",
                column: "ExpiresAt");

            migrationBuilder.CreateIndex(
                name: "IX_GameActivities_GameId",
                table: "GameActivities",
                column: "GameId");

            migrationBuilder.CreateIndex(
                name: "IX_ProfileGames_GameId",
                table: "ProfileGames",
                column: "GameId");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "GameActivities");

            migrationBuilder.DropTable(
                name: "ProfileGames");

            migrationBuilder.DropTable(
                name: "CatalogGames");
        }
    }
}
