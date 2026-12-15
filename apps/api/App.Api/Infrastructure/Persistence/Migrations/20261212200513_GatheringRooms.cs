using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace App.Api.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class GatheringRooms : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex("IX_VoiceRooms_CommunityId_Name", "VoiceRooms");
            migrationBuilder.AddColumn<DateTimeOffset>("TemporaryStartsAt", "VoiceRooms", nullable: true);
            migrationBuilder.AddColumn<DateTimeOffset>("TemporaryEndsAt", "VoiceRooms", nullable: true);
            migrationBuilder.CreateIndex("IX_VoiceRooms_CommunityId_Name", "VoiceRooms", new[] { "CommunityId", "Name" }, unique: true, filter: "\"TemporaryEndsAt\" IS NULL");
            migrationBuilder.AddColumn<Guid>(
                name: "GatheringId",
                table: "VoiceRooms",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "ReadyCheckId",
                table: "Gatherings",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<bool>(
                name: "VoiceEnabled",
                table: "Gatherings",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<Guid>(
                name: "ReadyFor",
                table: "GatheringInvites",
                type: "uuid",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex("IX_VoiceRooms_CommunityId_Name", "VoiceRooms");
            migrationBuilder.DropColumn("TemporaryStartsAt", "VoiceRooms");
            migrationBuilder.DropColumn("TemporaryEndsAt", "VoiceRooms");
            migrationBuilder.CreateIndex("IX_VoiceRooms_CommunityId_Name", "VoiceRooms", new[] { "CommunityId", "Name" }, unique: true);
            migrationBuilder.DropColumn(
                name: "GatheringId",
                table: "VoiceRooms");

            migrationBuilder.DropColumn(
                name: "ReadyCheckId",
                table: "Gatherings");

            migrationBuilder.DropColumn(
                name: "VoiceEnabled",
                table: "Gatherings");

            migrationBuilder.DropColumn(
                name: "ReadyFor",
                table: "GatheringInvites");
        }
    }
}
