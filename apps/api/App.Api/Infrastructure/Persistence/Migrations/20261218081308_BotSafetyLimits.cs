using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace App.Api.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class BotSafetyLimits : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "BotMessagesPerMinute",
                table: "Communities",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "BotPlansPerHour",
                table: "Communities",
                type: "integer",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "BotMessagesPerMinute",
                table: "Communities");

            migrationBuilder.DropColumn(
                name: "BotPlansPerHour",
                table: "Communities");
        }
    }
}
