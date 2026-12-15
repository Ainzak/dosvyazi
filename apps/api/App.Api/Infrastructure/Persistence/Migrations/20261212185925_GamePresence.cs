using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace App.Api.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class GamePresence : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "PresenceJson",
                table: "GameActivities",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "PresenceRevision",
                table: "GameActivities",
                type: "integer",
                nullable: false,
                defaultValue: 0);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "PresenceJson",
                table: "GameActivities");

            migrationBuilder.DropColumn(
                name: "PresenceRevision",
                table: "GameActivities");
        }
    }
}
