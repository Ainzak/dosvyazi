using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace App.Api.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class GatheringPlanning : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string[]>(
                name: "GatheringGames",
                table: "Memberships",
                type: "text[]",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "LineupJson",
                table: "Gatherings",
                type: "text",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "GatheringGames",
                table: "Memberships");

            migrationBuilder.DropColumn(
                name: "LineupJson",
                table: "Gatherings");
        }
    }
}
