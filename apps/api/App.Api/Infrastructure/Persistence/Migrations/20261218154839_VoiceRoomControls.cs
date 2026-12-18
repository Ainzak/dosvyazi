using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace App.Api.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class VoiceRoomControls : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "Capacity",
                table: "VoiceRooms",
                type: "integer",
                nullable: false,
                defaultValue: 16);

            migrationBuilder.AddColumn<Guid>(
                name: "MoveTo",
                table: "VoiceLeases",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "MoveUntil",
                table: "VoiceLeases",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "VoicePass",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    ChannelId = table.Column<Guid>(type: "uuid", nullable: false),
                    Digest = table.Column<string>(type: "text", nullable: false),
                    UserId = table.Column<Guid>(type: "uuid", nullable: true),
                    ExpiresAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_VoicePass", x => x.Id);
                    table.ForeignKey(
                        name: "FK_VoicePass_VoiceRooms_ChannelId",
                        column: x => x.ChannelId,
                        principalTable: "VoiceRooms",
                        principalColumn: "ChannelId",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_VoicePass_ChannelId_UserId",
                table: "VoicePass",
                columns: new[] { "ChannelId", "UserId" });

            migrationBuilder.CreateIndex(
                name: "IX_VoicePass_Digest",
                table: "VoicePass",
                column: "Digest",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "VoicePass");

            migrationBuilder.DropColumn(
                name: "Capacity",
                table: "VoiceRooms");

            migrationBuilder.DropColumn(
                name: "MoveTo",
                table: "VoiceLeases");

            migrationBuilder.DropColumn(
                name: "MoveUntil",
                table: "VoiceLeases");
        }
    }
}
